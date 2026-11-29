// MODELO LOCAL de recorte (roda na placa de vídeo do dono, sem gastar IA): treinado com os ajustes dele, corrige a caixa
// que a IA propôs. É o passo 4 do estúdio (depois da validação e antes do render) e pode ser desfeito. O treino fica fora do
// app, em ../modelo-recorte (retreinar.py). Este arquivo também diz quais recortes o piso de tamanho não pode mexer: os
// ajustados à mão e os do modelo local.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { QUALITY, cropMetrics } from './crop-quality';
import { readJsonRetry, writeJsonAtomic } from './json-file';
import { bulkSaves, logFile } from './learning';
import { lockedSet } from './lock';
import { projectDir, readProject, updateProject } from './store';
import type { JobCtx } from './jobs';
import type { Rect, Shot, StudioPage } from './types';

const modelDir = () => process.env.CROP_MODEL_DIR || path.resolve(process.cwd(), '..', 'modelo-recorte');
const python = () => path.join(modelDir(), '.venv', 'Scripts', 'python.exe');
export const localModelReady = () => fs.existsSync(python()) && fs.existsSync(path.join(modelDir(), 'modelo.pt'));

type View = Pick<Shot, 'focus' | 'stretch' | 'zoom' | 'fit'>;
interface Applied { pageId: string; before: View; after: View; at: string }
/** Histórico por parte (nunca apagado: o treino usa para saber qual era a caixa original da IA). */
type State = Record<string, Applied[]>;
const stateFile = (id: string) => path.join(projectDir(id), '.progress', 'modelo-local.json');
const readState = (id: string): State => (fs.existsSync(stateFile(id)) ? readJsonRetry<State>(stateFile(id)) : {});

const sameRect = (a: Rect, b: Rect) => (['x0', 'y0', 'x1', 'y1'] as const).every((k) => Math.abs(a[k] - b[k]) < 0.002);

/** Caixa que a IA propôs, voltando pelas passagens do modelo local. */
function aiFocus(list: Applied[] | undefined, focus: Rect): Rect {
  let f = focus;
  for (let i = (list?.length ?? 0) - 1; i >= 0; i--) if (sameRect(list![i].after.focus, f)) f = list![i].before.focus;
  return f;
}

/** Por parte: o primeiro recorte antes das mãos do dono e o último que ele deixou (salvamentos em lote são do app e não contam). */
function manualEdits(projectId: string): Map<string, { from?: Rect; to: Rect; swapped: boolean }> {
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
function fitView(focus: Rect, page: StudioPage, cur: Shot, horizontal: boolean): View {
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
      timeout: 2 * 60 * 60_000,
      env: { ...process.env, PYTHONUTF8: '1', TORCH_HOME: path.join(modelDir(), 'pesos') },
    });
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

interface Learned { correções: number; aceitas: number; usou: 'geral' | 'projeto'; motivo?: string; medidas?: number; perto_geral?: number; perto_projeto?: number; tempo?: string; tempo_ajuste?: string }

function learnedText(l: Learned): string {
  const base = `Aprendizado: ${l.correções} correções e ${l.aceitas} partes aceitas por você`;
  if (l.motivo) return `${base} · ${l.motivo}: usei o modelo geral`;
  return `${base} em ${l.tempo} · em ${l.medidas} correções separadas para conferir, cortes perto dos seus: modelo geral ${l.perto_geral}%, ajustado a este projeto ${l.perto_projeto}% · usei o ${l.usou === 'projeto' ? 'ajustado a este projeto' : 'modelo geral (o ajuste não ficou melhor)'} · ajuste levou ${l.tempo_ajuste}`;
}

/**
 * Passa as partes (todas ou o trecho) pelo modelo local. Não mexe no que o dono ajustou à mão nem em páginas protegidas.
 * Com `learnUpTo`, antes aprende com as partes 1 a learnUpTo, que o dono revisou: o que ele mudou e o que deixou como estava.
 */
export async function applyLocalModel(projectId: string, ctx: JobCtx, opts: { from?: number; to?: number; learnUpTo?: number } = {}): Promise<string> {
  if (!localModelReady()) throw new Error(`Modelo local não encontrado em ${modelDir()}`);
  const p = readProject(projectId);
  if (!p) throw new Error('Projeto não encontrado');
  const pages = new Map(p.pages.map((x) => [x.id, x]));
  const locked = lockedSet(p);
  const manual = manualEdits(projectId);
  const state = readState(projectId);
  const from = opts.from ?? 1, to = opts.to ?? p.shots.length;
  const row = (s: Shot, pg: StudioPage, before: Rect) => ({ projectId, shotId: s.id, pageId: pg.id, image: path.join(projectDir(projectId), pg.file), width: pg.width, height: pg.height, before });
  // tela cheia, rolagem, giro e capa seguem outra regra
  const usable = (s: Shot) => (s.rotate || s.scroll || s.fit === 'cover' || s.hook ? undefined : pages.get(s.pageId));
  const rows = p.shots.flatMap((s, i) => {
    const pg = usable(s), m = manual.get(s.id);
    if (i + 1 < from || i + 1 > to || !pg || locked.has(s.pageId) || (m && sameRect(m.to, s.focus))) return [];
    // sem aprendizado novo, o que o modelo já ajustou fica; com aprendizado, é refeito a partir da caixa da IA
    if (!opts.learnUpTo && (state[s.id] ?? []).some((a) => sameRect(a.after.focus, s.focus))) return [];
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
        return s.fit === 'cover' ? [] : [{ ...row(s, pg, aiFocus(state[s.id], s.focus)), after: s.focus, accepted: true }];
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
    await runModel(input, output, ctx);
    result = JSON.parse(fs.readFileSync(output, 'utf8')) as typeof result;
  } finally {
    fs.rmSync(input, { force: true });
    fs.rmSync(output, { force: true });
  }
  if (result.learning) ctx.log(learnedText(result.learning));
  const asked = new Set(rows.map((r) => r.shotId));
  const at = new Date().toISOString();
  const done = new Set<string>();
  updateProject(projectId, (cur) => {
    const now = readState(projectId);
    for (const s of cur.shots) {
      const box = result.boxes[s.id], was = sent.get(s.id), pg = pages.get(s.pageId);
      // a parte mudou enquanto o modelo rodava, caixa degenerada ou quase igual à atual: fica como está
      if (!asked.has(s.id) || !box || !was || !pg || !sameRect(s.focus, was) || box.x1 - box.x0 < 0.05 || box.y1 - box.y0 < 0.01 || overlap(box, was) >= 0.9) continue;
      const before: View = { focus: s.focus, stretch: s.stretch, zoom: s.zoom, fit: s.fit };
      const after = fitView(box, pg, s, cur.format === 'horizontal');
      Object.assign(s, after);
      (now[s.id] ??= []).push({ pageId: s.pageId, before, after, at });
      done.add(s.id);
    }
    // grava o histórico antes de o projeto ser salvo: sem ele o recorte novo não ficaria protegido nem teria como voltar
    writeJsonAtomic(stateFile(projectId), now);
    syncDoubts(cur, done);
  });
  const msg = `Modelo local: ${done.size} de ${rows.length} recortes ajustados (dá para desfazer na aba IA do editor)`;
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
