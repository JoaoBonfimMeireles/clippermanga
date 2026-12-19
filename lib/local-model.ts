// MODELO LOCAL de recorte (roda na placa de vídeo do dono, sem gastar IA): treinado com os ajustes dele, corrige a caixa
// que a IA propôs. É o passo 4 do estúdio (depois da validação e antes do render) e pode ser desfeito. O treino fica fora do
// app, em ../modelo-recorte (retreinar.py). Este arquivo também diz quais recortes o piso de tamanho não pode mexer: os
// ajustados à mão e os do modelo local.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { QUALITY, cropMetrics } from './crop-quality';
import { touchCrops, type TouchResult } from './crop-touch';
import { readJsonRetry, writeJsonAtomic } from './json-file';
import { bulkSaves, logEdits, logFile } from './learning';
import { lockedSet } from './lock';
import { readNotes } from './page-notes';
import { dedupeScenes } from './scene-dedupe';
import { projectDir, readProject, updateProject } from './store';
import type { JobCtx } from './jobs';
import type { Rect, Shot, StudioPage } from './types';
import { suspendable } from './pause';

const modelDir = () => process.env.CROP_MODEL_DIR || path.resolve(process.cwd(), '..', 'modelo-recorte');
const python = () => path.join(modelDir(), '.venv', 'Scripts', 'python.exe');
export const localModelReady = () => fs.existsSync(python()) && fs.existsSync(path.join(modelDir(), 'modelo.pt'));

type View = Pick<Shot, 'focus' | 'stretch' | 'zoom' | 'fit'>;
interface Applied { pageId: string; before: View; after: View; at: string }
/** Histórico por parte (nunca apagado: o treino usa para saber qual era a caixa original da IA). */
type State = Record<string, Applied[]>;
const stateFile = (id: string) => path.join(projectDir(id), '.progress', 'modelo-local.json');
const readState = (id: string): State => (fs.existsSync(stateFile(id)) ? readJsonRetry<State>(stateFile(id)) : {});

/** Por parte já conferida no retoque com IA: o recorte e a fala daquele momento. */
type Touched = Record<string, { focus: Rect; text: string }>;
const touchedFile = (id: string) => path.join(projectDir(id), '.progress', 'retoque.json');
const readTouched = (id: string): Touched => (fs.existsSync(touchedFile(id)) ? readJsonRetry<Touched>(touchedFile(id)) : {});

const sameRect =(a: Rect, b: Rect) => (['x0', 'y0', 'x1', 'y1'] as const).every((k) => Math.abs(a[k] - b[k]) < 0.002);

/** Caixa que a IA propôs, voltando pelas passagens do modelo local. */
function aiFocus(list: Applied[] | undefined, focus: Rect): Rect {
  let f = focus;
  for (let i = (list?.length ?? 0) - 1; i >= 0; i--) if (sameRect(list![i].after.focus, f)) f = list![i].before.focus;
  return f;
}

/** Por parte: o primeiro recorte antes das mãos do dono e o último que ele deixou (salvamentos em lote são do app e não contam). */
export function manualEdits(projectId: string): Map<string, { from?: Rect; to: Rect; swapped: boolean }> {
  const out = new Map<string, { from?: Rect; to: Rect; swapped: boolean }>();
  let raw = '';
  try {
    raw = fs.readFileSync(logFile(projectId), 'utf8');
  } catch {
    return out;
  }
  const entries = raw.split('\n').flatMap((l) => {
    try {
      return l ? [JSON.parse(l) as { at: string; kind: string; id: string; changes?: { focus?: [Rect, Rect]; pageId?: unknown } }] : [];
    } catch {
      return [];
    }
  });
  const bulk = bulkSaves(entries);
  for (const e of entries) {
    const f = e.changes?.focus;
    if (e.kind !== 'change' || !f?.[1] || bulk.has(e.at)) continue;
    const old = out.get(e.id);
    out.set(e.id, { from: old ? old.from : f[0], to: f[1], swapped: !!old?.swapped || !!e.changes?.pageId });
  }
  return out;
}

/** Diz se o recorte atual de uma parte é do dono ou do modelo local (então o piso de tamanho não o corta). */
export function keptCrops(projectId: string): (shotId: string, focus: Rect) => boolean {
  const manual = manualEdits(projectId);
  const state = readState(projectId);
  return (shotId, focus) => {
    const m = manual.get(shotId)?.to;
    return (!!m && sameRect(m, focus)) || (state[shotId] ?? []).some((a) => sameRect(a.after.focus, focus));
  };
}

/** Esticar e encaixe para a caixa nova, sem passar do teto de esticar. */
export function fitView(focus: Rect, page: StudioPage, cur: Shot, horizontal: boolean): View {
  const w = (focus.x1 - focus.x0) * page.width, h = (focus.y1 - focus.y0) * page.height;
  let stretch = Math.min(cur.stretch ?? 1, QUALITY.maxStretch);
  if (h / w >= 1.4) stretch = Math.max(stretch, QUALITY.tallStretch);
  if (h / w < 9 / 16) stretch = 1;
  else {
    while (stretch < QUALITY.maxStretch && cropMetrics(focus, page, { stretch, zoom: 1 }).area < QUALITY.minArea) stretch = Math.min(QUALITY.maxStretch, Math.round((stretch + 0.05) * 100) / 100);
  }
  const nearScreen = horizontal && Math.abs((w * stretch) / h / (16 / 9) - 1) < 0.02;
  return { focus, stretch, zoom: 1, fit: nearScreen ? 'cover' : cur.fit };
}

/** Roda o programa do modelo e leva o andamento dele para a barra do app. */
function runModel(input: string, output: string, ctx: JobCtx): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(python(), ['-u', '-W', 'ignore', 'aplicar.py', input, output], {
      cwd: modelDir(),
      signal: ctx.signal,
      env: { ...process.env, PYTHONUTF8: '1', TORCH_HOME: path.join(modelDir(), 'pesos') },
    });
    suspendable(child, { timeoutMs: 2 * 60 * 60_000 });
    let buf = '', err = '';
    child.stdout.on('data', (d: Buffer) => {
      const lines = (buf + d.toString('utf8')).split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const m = /^PROGRESSO ([\d.]+) (.+)$/.exec(line);
        if (!m) continue;
        ctx.progress(Number(m[1]), m[2]);
        ctx.log(m[2]);
      }
    });
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString('utf8')).slice(-2000)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split('\n').slice(-3).join(' ') || `o modelo local parou (código ${code})`))));
  });
}

interface Learned { correções: number; aceitas: number; usou: 'geral' | 'projeto'; motivo?: string; medidas?: number; perto_geral?: number; perto_projeto?: number; tempo?: string; tempo_ajuste?: string; memoria?: boolean; ridge?: boolean }

function learnedText(l: Learned): string {
  const base = `Aprendizado: ${l.correções} correções e ${l.aceitas} partes aceitas por você`;
  if (l.motivo) return `${base} · ${l.motivo}: usei o modelo geral`;
  const what = [l.memoria && 'memória de correções parecidas', l.ridge && 'ajuste fino da obra'].filter(Boolean).join(' + ');
  return `${base} em ${l.tempo} · conferindo página a página nas ${l.medidas} correções, cortes perto dos seus: modelo geral ${l.perto_geral}%, com o que aprendi ${l.perto_projeto}% · usei ${l.usou === 'projeto' ? what : 'o modelo geral (o aprendizado não ficou melhor)'} · levou ${l.tempo_ajuste}`;
}

/**
 * Passa as partes (todas ou o trecho) pelo modelo local. Não mexe no que o dono ajustou à mão nem em páginas protegidas.
 * Com `learnUpTo`, antes aprende com as partes 1 a learnUpTo, que o dono revisou: o que ele mudou e o que deixou como estava.
 */
export async function applyLocalModel(projectId: string, ctx: JobCtx, opts: { from?: number; to?: number; learnUpTo?: number; touch?: boolean } = {}): Promise<string> {
  if (!localModelReady()) throw new Error(`Modelo local não encontrado em ${modelDir()}`);
  const p = readProject(projectId);
  if (!p) throw new Error('Projeto não encontrado');
  const pages = new Map(p.pages.map((x) => [x.id, x]));
  const locked = lockedSet(p);
  const manual = manualEdits(projectId);
  const state = readState(projectId);
  const from = opts.from ?? 1, to = opts.to ?? p.shots.length;
  // parte que já passou pelo retoque e continua igual: não gasta IA de novo nem perde o acabamento
  const touched = readTouched(projectId);
  const alreadyTouched = (s: Shot) => !!touched[s.id] && touched[s.id].text === s.text && sameRect(touched[s.id].focus, s.focus);
  // modelo v2: a fala da parte e as caixas da IA das partes vizinhas na mesma página (o dono corta seguindo a leitura)
  const shotAt = new Map(p.shots.map((s, i) => [s.id, i]));
  const aiOf = (s: Shot) => aiFocus(state[s.id], manual.get(s.id)?.from ?? s.focus);
  const near = (s: Shot, d: number) => {
    const o = p.shots[(shotAt.get(s.id) ?? -2) + d];
    return o && o.pageId === s.pageId ? aiOf(o) : null;
  };
  const row = (s: Shot, pg: StudioPage, before: Rect) => ({
    projectId, shotId: s.id, pageId: pg.id, image: path.join(projectDir(projectId), pg.file), width: pg.width, height: pg.height, before,
    text: s.text.slice(0, 400), prev: near(s, -1), next: near(s, 1),
  });
  // tela cheia, rolagem, giro e capa seguem outra regra
  const usable = (s: Shot) => (s.rotate || s.scroll || s.fit === 'cover' || s.hook ? undefined : pages.get(s.pageId));
  const rows = p.shots.flatMap((s, i) => {
    const pg = usable(s), m = manual.get(s.id);
    if (i + 1 < from || i + 1 > to || !pg || locked.has(s.pageId) || (m && sameRect(m.to, s.focus))) return [];
    if (opts.touch && alreadyTouched(s)) return [];
    // sem aprendizado novo, o que o modelo já ajustou fica (com retoque, só ganha o acabamento); com aprendizado, é refeito a partir da caixa da IA
    if (!opts.learnUpTo && !opts.touch &&(state[s.id] ?? []).some((a) => sameRect(a.after.focus, s.focus))) return [];
    return [row(s, pg, aiFocus(state[s.id], s.focus))];
  });
  if (!rows.length) return 'Modelo local: nenhuma parte para ajustar';
  const train = opts.learnUpTo
    ? p.shots.slice(0, opts.learnUpTo).flatMap((s) => {
        const pg = pages.get(s.pageId), m = manual.get(s.id);
        if (!pg || s.rotate || s.scroll || s.hook) return [];
        if (m) {
          if (m.swapped || !m.from) return [];
          const before = aiFocus(state[s.id], m.from);
          return sameRect(before, m.to) ? [] : [{ ...row(s, pg, before), after: m.to, accepted: false }];
        }
        // "aceito" só se ainda é a caixa da IA: a que uma máquina mexeu e o dono só deixou passar não é aprovação
        const ai = aiFocus(state[s.id], s.focus);
        return s.fit === 'cover' || !sameRect(ai, s.focus) ? [] : [{ ...row(s, pg, ai), after: s.focus, accepted: true }];
      })
    : undefined;
  ctx.progress(0, `Modelo local: ${rows.length} recortes`);
  const base = path.join(projectDir(projectId), '.progress');
  fs.mkdirSync(base, { recursive: true });
  const input = path.join(base, 'modelo-local.entrada.json'), output = path.join(base, 'modelo-local.saida.json');
  let result: { boxes: Record<string, Rect>; learning: Learned | null };
  const sent = new Map(p.shots.map((s) => [s.id, s.focus]));
  try {
    fs.writeFileSync(input, JSON.stringify({ train, apply: rows }), 'utf8');
    fs.rmSync(output, { force: true });
    // com retoque, o computador ocupa a primeira metade da barra
    await runModel(input, output, opts.touch ? { ...ctx, progress: (x, m) => ctx.progress(x * 0.5, m) } : ctx);
    result = JSON.parse(fs.readFileSync(output, 'utf8')) as typeof result;
  } finally {
    fs.rmSync(input, { force: true });
    fs.rmSync(output, { force: true });
  }
  if (result.learning) ctx.log(learnedText(result.learning));
  const asked = new Set(rows.map((r) => r.shotId));
  // caixa do computador; degenerada ou quase igual à atual não conta
  const proposal = (id: string, was: Rect): Rect => {
    const b = result.boxes[id];
    // sem aprendizado novo, o retoque parte do que o modelo já tinha ajustado
    if (!b || (!opts.learnUpTo && (state[id] ?? []).some((a) => sameRect(a.after.focus, was)))) return was;
    return b.x1 - b.x0 < 0.05 || b.y1 - b.y0 < 0.01 || overlap(b, was) >= 0.97 ? was : b;
  };
  let touch: TouchResult | undefined;
  if (opts.touch) {
    // Opção 2: focar a IA nos recortes onde o modelo local alterou a caixa, recortes muito apertados ou com dúvidas marcadas
    const allItems = rows.map((r) => {
      const was = sent.get(r.shotId)!;
      const box = proposal(r.shotId, was);
      const changed = !sameRect(box, was);
      const isNarrow = (box.x1 - box.x0) < 0.18 || (box.y1 - box.y0) < 0.10;
      const isEdge = (box.x0 <= 0.02 || box.x1 >= 0.98) && isNarrow;
      const hasDoubt = (p.doubts ?? []).some((d) => d.shotId === r.shotId);
      const needsReview = changed || isNarrow || isEdge || hasDoubt;
      return {
        item: { shotId: r.shotId, part: p.shots.findIndex((s) => s.id === r.shotId) + 1, page: pages.get(r.pageId)!, box },
        needsReview,
      };
    });
    const items = allItems.filter((x) => x.needsReview).map((x) => x.item);
    ctx.log(`Retoque com IA: ${items.length} recortes com alteração ou dúvida selecionados (de ${rows.length} totais)`);
    if (items.length > 0) {
      touch = await touchCrops(p, items, { ...ctx, progress: (x, m) => ctx.progress(0.5 + x * 0.49, m) });
      ctx.log(touch.report);
    }
  }
  const at = new Date().toISOString();
  const done = new Set<string>();
  updateProject(projectId, (cur) => {
    const now = readState(projectId);
    const seen = readTouched(projectId);
    for (const s of cur.shots) {
      const was = sent.get(s.id), pg = pages.get(s.pageId);
      // a parte mudou enquanto o modelo rodava: fica como está
      if (!asked.has(s.id) || !was || !pg || !sameRect(s.focus, was)) continue;
      const checked = touch?.boxes.get(s.id);
      const box = checked ?? proposal(s.id, was);
      if (checked) seen[s.id] = { focus: box, text: s.text };
      if (sameRect(box, was)) continue;
      const before: View = { focus: s.focus, stretch: s.stretch, zoom: s.zoom, fit: s.fit };
      const after = fitView(box, pg, s, cur.format === 'horizontal');
      Object.assign(s, after);
      (now[s.id] ??= []).push({ pageId: s.pageId, before, after, at });
      done.add(s.id);
    }
    // grava o histórico antes de o projeto ser salvo: sem ele o recorte novo não ficaria protegido nem teria como voltar
    writeJsonAtomic(stateFile(projectId), now);
    if (touch) writeJsonAtomic(touchedFile(projectId), seen);
    syncDoubts(cur, done);
  });
  const pAfter = readProject(projectId);
  let dedupeNote = '';
  if (pAfter) {
    const deduped = await dedupeScenes(pAfter.shots, { locked, notes: readNotes(projectId) });
    if (deduped.removedShots > 0 || deduped.reallocatedPanels > 0) {
      updateProject(projectId, (cur) => { cur.shots = deduped.shots; });
      dedupeNote = ` · ${deduped.removedShots} cena(s) duplicada(s) fundidas${deduped.reallocatedPanels ? `, ${deduped.reallocatedPanels} realocadas` : ''}`;
    }
  }
  const finish = touch ? ` · retoque com IA: ${touch.boxes.size} conferidos, ${touch.changed} retocados${touch.failed ? `, ${touch.failed} falharam` : ''}${touch.limit ? ' · o limite do Claude acabou antes do fim: rode de novo depois para retocar o resto' : ''}` : '';
  const msg = `Modelo local: ${done.size} de ${rows.length} recortes ajustados (dá para desfazer na aba IA do editor)${dedupeNote}${finish}`;
  ctx.log(msg);
  return result.learning ? `${msg} · ${learnedText(result.learning)}` : msg;
}

/** Volta as partes que ainda estão como o modelo deixou: até o corte da IA, ou (`last`) só a última passagem. */
export function undoLocalModel(projectId: string, opts: { last?: boolean } = {}): { restored: number; kept: number } {
  if (!fs.existsSync(stateFile(projectId))) throw new Error('O modelo local ainda não ajustou nada neste projeto');
  const state = readState(projectId);
  const latest = Object.values(state).flat().reduce((m, a) => (a.at > m ? a.at : m), '');
  let restored = 0, kept = 0;
  const done = new Set<string>();
  updateProject(projectId, (cur) => {
    for (const s of cur.shots) {
      const list = state[s.id]?.filter((a) => !opts.last || a.at === latest);
      if (!list?.length) continue;
      // várias passagens seguidas: volta até a caixa original
      let found = false;
      for (let i = list.length - 1; i >= 0; i--) {
        const a = list[i];
        if (a.pageId !== s.pageId || !sameRect(a.after.focus, s.focus)) continue;
        Object.assign(s, a.before);
        found = true;
      }
      if (found) (restored++, done.add(s.id));
      else if (!list.some((a) => sameRect(a.before.focus, s.focus))) kept++;
    }
    syncDoubts(cur, done);
  });
  return { restored, kept };
}

/** Nas partes mexidas, a 1ª opção da dúvida passa a ser o corte atual, senão o modal acha que foi o dono que ajustou. */
function syncDoubts(cur: { shots: Shot[]; doubts?: { shotId: string; options: { pageId: string; focus: Rect }[] }[] }, ids: Set<string>) {
  const byId = new Map(cur.shots.map((s) => [s.id, s]));
  for (const d of cur.doubts ?? []) {
    const s = ids.has(d.shotId) ? byId.get(d.shotId) : undefined;
    if (s && d.options[0]) d.options[0] = { ...d.options[0], pageId: s.pageId, focus: s.focus };
  }
}

function overlap(a: Rect, b: Rect): number {
  const area = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
  const i = area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
  return i / (area(a) + area(b) - i || 1);
}

// ---- Revisão visual do que o modelo mudou (tela /p/<id>/revisao-ia) ----

export interface ReviewItem {
  shotId: string;
  part: number;
  text: string;
  page: { id: string; file: string; width: number; height: number };
  /** Caixa que a IA propôs (antes do modelo local). */
  ai: Rect;
  /** Caixa que o modelo local deixou. */
  model: Rect;
  /** Caixa que está valendo agora no projeto. */
  current: Rect;
  /** modelo = como o modelo deixou · ia = você voltou ao da IA · seu = corte feito por você. */
  status: 'modelo' | 'ia' | 'seu';
  verdict?: 'ok' | 'voltei' | 'ajustei';
}

const reviewFile = (id: string) => path.join(projectDir(id), '.progress', 'modelo-revisao.json');
const readVerdicts = (id: string): Record<string, NonNullable<ReviewItem['verdict']>> => (fs.existsSync(reviewFile(id)) ? readJsonRetry(reviewFile(id)) : {});

const areaOf = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
function iouOf(a: Rect, b: Rect): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  const i = w > 0 && h > 0 ? w * h : 0;
  const u = areaOf(a) + areaOf(b) - i;
  return u > 0 ? i / u : 1;
}

/** Partes que o modelo local mexeu, da que mais mudou para a que menos mudou. */
export function reviewList(projectId: string): ReviewItem[] {
  const p = readProject(projectId);
  if (!p) throw new Error('Projeto não encontrado');
  const state = readState(projectId), verdicts = readVerdicts(projectId);
  const pages = new Map(p.pages.map((x) => [x.id, x]));
  const out: (ReviewItem & { delta: number })[] = [];
  p.shots.forEach((s, i) => {
    const list = state[s.id];
    const pg = pages.get(s.pageId);
    if (!list?.length || !pg || list[0].pageId !== s.pageId) return;
    const ai = list[0].before.focus, model = list[list.length - 1].after.focus;
    out.push({
      shotId: s.id, part: i + 1, text: s.text.slice(0, 280), page: { id: pg.id, file: pg.file, width: pg.width, height: pg.height },
      ai, model, current: s.focus, status: sameRect(s.focus, model) ? 'modelo' : sameRect(s.focus, ai) ? 'ia' : 'seu', verdict: verdicts[s.id], delta: 1 - iouOf(ai, model),
    });
  });
  return out.sort((a, b) => b.delta - a.delta).map(({ delta: _d, ...r }) => r);
}

/** Decisão do dono sobre UM recorte do modelo: voltar ao da IA, ficar com o do modelo, aprovar ou desenhar o certo. Entra no registro de correções do editor. */
export function reviewAct(projectId: string, shotId: string, action: 'ai' | 'model' | 'ok' | 'set', focus?: Rect): ReviewItem['verdict'] {
  const list = readState(projectId)[shotId];
  if (!list?.length) throw new Error('O modelo local não mexeu nesta parte');
  const verdict: NonNullable<ReviewItem['verdict']> = action === 'ai' ? 'voltei' : action === 'set' ? 'ajustei' : 'ok';
  if (action === 'set') {
    const f = focus;
    const good = f && [f.x0, f.y0, f.x1, f.y1].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) && f.x1 - f.x0 >= 0.05 && f.y1 - f.y0 >= 0.01;
    if (!good) throw new Error('Corte inválido: desenhe um retângulo dentro da página');
  }
  if (action !== 'ok') {
    updateProject(projectId, (cur) => {
      const s = cur.shots.find((x) => x.id === shotId);
      const pg = s && cur.pages.find((x) => x.id === s.pageId);
      if (!s || !pg) throw new Error('Parte não encontrada');
      const snapshot = JSON.parse(JSON.stringify(cur.shots)) as Shot[];
      if (action === 'ai') Object.assign(s, list[0].before);
      else if (action === 'model') Object.assign(s, list[list.length - 1].after);
      else Object.assign(s, fitView(focus!, pg, s, cur.format === 'horizontal'));
      try {
        logEdits(projectId, snapshot, cur.shots); // conta como correção do dono (uma só parte por vez, nunca "lote")
      } catch {
        /* log é só aprendizado */
      }
    });
  }
  writeJsonAtomic(reviewFile(projectId), { ...readVerdicts(projectId), [shotId]: verdict });
  return verdict;
}
