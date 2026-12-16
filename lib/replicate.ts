// "Replicar meus ajustes": estuda o que o dono fez nas partes 1..N deste projeto e aplica o mesmo jeito nas seguintes.
// 1) o estado antes das edições sai do registro (editlog) e é comparado, em imagem, com o que o dono deixou;
// 2) um perfil de edição é escrito para esta obra; 3) o Haiku reedita o restante, página por página;
// 4) opcional: falas seguidas da mesma cena passam a dividir uma imagem. Usa a assinatura do Claude. Dá para desfazer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLLM, type LLMImage } from '@clipper/ai-providers';
import { getAppSettings } from '@clipper/shared/server';
import { extractJson } from '@clipper/editing-planner';
import { runFfmpeg } from '@clipper/video-processing';
import { meter, type MeteredLLM } from './ai-meter';
import { withClaudeAccounts } from './claude-accounts';
import { createAntigravityVisionProvider } from './llm';
import { QUALITY } from './crop-quality';
import { logFile } from './learning';
import { lockedSet } from './lock';
import { readNotes } from './page-notes';
import { panelBands } from './panel-detect';
import { pool } from './pool';
import { projectDir, readProject, updateProject } from './store';
import type { JobCtx } from './jobs';
import type { Rect, Shot, ShotView, StudioPage, StudioProject } from './types';

export type StudyModel = 'sonnet' | 'haiku';
export interface ReplicateOptions {
  /** Última parte revisada pelo dono (1..upTo são o material de estudo e não mudam). */
  upTo: number;
  /** Última parte a reeditar (padrão: a última). */
  to?: number;
  study?: StudyModel;
  /** Juntar falas seguidas da mesma cena numa imagem só (padrão: sim). */
  scenes?: boolean;
}
const MIN_CHANGED = 30;
const CONC = 3;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const round = (r: Rect) => ({ x0: r3(r.x0), y0: r3(r.y0), x1: r3(r.x1), y1: r3(r.y1) });
const view = (s: Shot | ShotView) => ({ focus: round(s.focus), fit: s.fit ?? 'contain', rotate: s.rotate ?? 0, stretch: r3(s.stretch ?? 1), zoom: r3(s.zoom ?? 1), scroll: s.scroll ?? null });
const fullView = (s: Shot) => ({ ...view(s), ...(s.extra?.length ? { extra: s.extra.map((x) => ({ pageId: x.pageId, ...view(x) })) } : {}) });

/** Como cada parte estava antes de qualquer edição registrada (o primeiro "antes" de cada campo). */
function originals(projectId: string): (s: Shot) => Shot {
  const first = new Map<string, Map<string, unknown>>();
  const file = logFile(projectId);
  for (const line of fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : []) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as { kind: string; id: string; changes?: Record<string, [unknown, unknown]> };
      if (e.kind !== 'change') continue;
      const m = first.get(e.id) ?? new Map<string, unknown>();
      first.set(e.id, m);
      for (const [k, [a]] of Object.entries(e.changes ?? {})) if (!m.has(k)) m.set(k, a);
    } catch {
      /* linha cortada */
    }
  }
  return (s) => {
    const o = structuredClone(s) as unknown as Record<string, unknown>;
    const m = first.get(s.id);
    for (const [k, a] of m ?? []) {
      if (a === undefined || a === null) delete o[k];
      else o[k] = a;
    }
    // registros antigos não anotavam o scroll: ele sai do movimento "pan"
    if (!m?.has('scroll')) {
      if (o.motion === 'pan') o.scroll = s.scroll ?? 'down';
      else delete o.scroll;
    }
    return o as unknown as Shot;
  };
}

type Content = { images: LLMImage[]; text: string[] };
/** Texto e imagens de uma chamada: as imagens são numeradas e citadas no texto. */
const content = (): Content => ({ images: [], text: [] });
const say = (c: Content, t: string) => c.text.push(t);

/** Página com tracinhos a cada 10% da altura e caixas por cima. */
async function draw(c: Content, p: StudioProject, pageId: string, boxes: { f: Rect; color: string }[]) {
  const pg = p.pages.find((x) => x.id === pageId);
  if (!pg) return;
  const W = Math.max(120, Math.round(Math.min(520, (7800 * pg.width) / pg.height)));
  const H = Math.max(1, Math.round((W * pg.height) / pg.width));
  const out = path.join(os.tmpdir(), `manga-replica-${randomUUID().slice(0, 8)}.jpg`);
  const vf = [`scale=${W}:${H}`];
  for (let i = 1; i < 10; i++) vf.push(`drawbox=x=0:y=${Math.round((H * i) / 10)}:w=${i === 5 ? 40 : 20}:h=2:color=blue:t=fill`);
  for (const { f, color } of boxes) vf.push(`drawbox=x=${Math.round(f.x0 * W)}:y=${Math.round(f.y0 * H)}:w=${Math.max(2, Math.round((f.x1 - f.x0) * W))}:h=${Math.max(2, Math.round((f.y1 - f.y0) * H))}:color=${color}:t=3`);
  try {
    await runFfmpeg(['-y', '-i', path.join(projectDir(p.id), pg.file), '-vf', vf.join(','), '-frames:v', '1', '-q:v', '4', out]);
    c.images.push({ mimeType: 'image/jpeg', base64: fs.readFileSync(out).toString('base64') });
    say(c, `[a imagem ${c.images.length} é a página ${pageId}]`);
  } finally {
    fs.rmSync(out, { force: true });
  }
}

function claude(model: StudyModel): MeteredLLM {
  const vision = createAntigravityVisionProvider();
  if (vision) return meter(vision);
  const llm = createLLM({ ...getAppSettings(), aiProvider: 'claude-code', claudeCodeModel: model }, 'edit');
  if (!llm) throw new Error('Claude Code não encontrado neste computador');
  return meter(withClaudeAccounts(llm));
}

const FORMAT = `As páginas são tiras verticais. Coordenadas são frações da página (0 a 1). Os tracinhos azuis na borda esquerda marcam cada 10% da altura (o mais comprido é 50%). As imagens vêm na ordem em que são citadas.
Campos de um enquadramento: focus {x0,y0,x1,y1}; fit "contain" (quadro inteiro, laterais desfocadas) ou "cover" (tela cheia); rotate 0/90/180/270 (graus no sentido horário aplicados ao recorte); stretch (esticar na horizontal, 1 a ${QUALITY.maxStretch}); zoom; scroll null/"down"/"up" (a tela percorre um recorte alto durante a fala; vem com fit "cover"); extra (outras imagens mostradas em sequência durante a mesma fala). A tela do vídeo é horizontal 16:9.`;
const ROTATE = `GIRO: gire só arte deitada. Depois de girar, a cabeça tem de ficar em cima e os pés embaixo: cabeça apontando para a ESQUERDA no original = rotate 90; cabeça apontando para a DIREITA = rotate 270.`;

const ratio = (p: StudioProject, s: Shot) => {
  const pg = p.pages.find((x) => x.id === s.pageId);
  return pg ? ((s.focus.y1 - s.focus.y0) * pg.height) / ((s.focus.x1 - s.focus.x0) * pg.width) : 1;
};
const quant = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? [0.1, 0.25, 0.5, 0.75, 0.9].map((q) => r3(s[Math.floor(q * (s.length - 1))])) : [];
};
const spread = <T>(a: T[], n: number) => (a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.floor(((i + 0.5) * a.length) / n)]));
const sameImage = (a: Shot, b: Shot) => a.pageId === b.pageId && JSON.stringify(a.focus) === JSON.stringify(b.focus);

type Item = { s: Shot; n: number };

async function study(p: StudioProject, items: Item[], orig: (s: Shot) => Shot, model: StudyModel, llm: MeteredLLM, ctx: JobCtx): Promise<string> {
  const changed = (s: Shot) => JSON.stringify(fullView(orig(s))) !== JSON.stringify(fullView(s));
  const ch = items.filter((x) => changed(x.s)), same = items.filter((x) => !changed(x.s));
  if (ch.length < MIN_CHANGED) throw new Error(`Só ${ch.length} parte(s) ajustadas por você até a parte escolhida: preciso de pelo menos ${MIN_CHANGED} para aprender o seu jeito.`);
  const picked = new Map<number, Item>();
  const add = (a: Item[]) => a.forEach((x) => picked.set(x.n, x));
  add(spread(ch.filter((x) => x.s.scroll || orig(x.s).scroll), 16));
  add(spread(ch.filter((x) => (x.s.rotate ?? 0) !== (orig(x.s).rotate ?? 0)), 24));
  add(spread(ch.filter((x) => x.s.extra?.length), 22));
  add(spread(ch.filter((x) => !picked.has(x.n)), 52));
  add(spread(same, 14));
  const list = [...picked.values()].sort((a, b) => a.n - b.n);
  const c = (f: (x: Item) => boolean) => ch.filter(f).length;
  const stats = {
    partes: items.length, alteradas: ch.length, mantidas: same.length,
    larguraTodaDepois: c((x) => x.s.focus.x1 - x.s.focus.x0 > 0.99),
    maisBaixo: c((x) => { const o = orig(x.s).focus; return x.s.focus.y1 - x.s.focus.y0 < o.y1 - o.y0 - 0.01; }),
    maisAlto: c((x) => { const o = orig(x.s).focus; return x.s.focus.y1 - x.s.focus.y0 > o.y1 - o.y0 + 0.01; }),
    comScroll: items.filter((x) => x.s.scroll).length, comExtra: items.filter((x) => x.s.extra?.length).length, giradas: items.filter((x) => x.s.rotate).length,
    repetemAImagemAnterior: items.filter((x, i) => i && sameImage(x.s, items[i - 1].s)).length,
    proporcaoAlturaLarguraSemScroll: quant(items.filter((x) => !x.s.scroll && !x.s.rotate).map((x) => ratio(p, x.s))),
    proporcaoAlturaLarguraComScroll: quant(items.filter((x) => x.s.scroll).map((x) => ratio(p, x.s))),
    esticarFinal: quant(items.map((x) => x.s.stretch ?? 1)),
  };
  ctx.log(`Estudo: ${ch.length} parte(s) ajustadas e ${same.length} mantidas por você; ${list.length} exemplos vistos em imagem (${model})`);
  const batches = Array.from({ length: Math.ceil(list.length / 10) }, (_, k) => list.slice(k * 10, k * 10 + 10));
  const obs: string[] = [];
  let done = 0;
  await pool(batches, CONC, async (b, k) => {
    const q = content();
    for (const { s, n } of b) {
      const o = orig(s);
      say(q, `PARTE ${n} — fala: "${s.text}"\n${changed(s) ? 'O dono MUDOU.' : 'O dono APROVOU sem mudar.'}\nIA (vermelho): ${JSON.stringify(fullView(o))}\nDono (verde; ciano = imagens extras): ${JSON.stringify(fullView(s))}`);
      await draw(q, p, s.pageId, [{ f: o.focus, color: 'red' }, { f: s.focus, color: 'lime' }, ...(s.extra ?? []).filter((x) => x.pageId === s.pageId).map((x) => ({ f: x.focus, color: 'cyan' }))]);
    }
    say(q, 'Para cada exemplo, explique em uma ou duas linhas o que o dono fez e por quê, olhando a imagem. Depois liste os padrões deste lote como regras com condição observável (quando X na imagem/fala, faça Y, com números).');
    obs[k] = await llm.complete({ system: `Você estuda como o dono de um canal de resumo de manhwa reenquadra os recortes de um vídeo. ${FORMAT}`, prompt: q.text.join('\n\n'), images: q.images, maxTokens: 6000, signal: ctx.signal });
    ctx.progress((++done / batches.length) * 0.3, `Estudando seus ajustes: lote ${done} de ${batches.length}`);
  }, ctx.signal);
  ctx.progress(0.32, 'Escrevendo o perfil de edição desta obra');
  return llm.complete({
    system: `Você escreve o manual de um editor de recortes, a partir das correções do dono. ${FORMAT}`,
    prompt: `Números medidos nas partes revisadas pelo dono:\n${JSON.stringify(stats)}\n\nObservações dos lotes:\n${obs.join('\n\n---\n\n')}\n\nEscreva o PERFIL DE EDIÇÃO desta obra: regras práticas, em ordem de importância, cada uma com condição observável e ação com números (recorte, largura, altura, bordas de quadro, balões, scroll, girar, imagens extras, repetir a imagem entre falas da mesma cena, esticar, fit, quando NÃO mexer). Diga a frequência esperada de cada ação rara para não exagerar. Máximo 1200 palavras, só o perfil.`,
    maxTokens: 6000,
    signal: ctx.signal,
  });
}

const num = (v: unknown, lo: number, hi: number, d: number) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
function rect(v: unknown): Rect | null {
  const f = v as Partial<Rect> | undefined;
  if (!f) return null;
  const r = { x0: num(f.x0, 0, 1, NaN), y0: num(f.y0, 0, 1, NaN), x1: num(f.x1, 0, 1, NaN), y1: num(f.y1, 0, 1, NaN) };
  return r.x1 - r.x0 > 0.05 && r.y1 - r.y0 > 0.02 ? r : null;
}
const turn = (v: unknown) => ([90, 180, 270].includes(Number(v)) ? Number(v) : 0);

type Answer = { part?: number; focus?: unknown; rotate?: unknown; stretch?: unknown; zoom?: unknown; fit?: string; scroll?: string | null; extra?: unknown; conf?: string };
/** A resposta da IA em cima da parte como está hoje. */
function proposed(s: Shot, r: Answer): Shot {
  const n = structuredClone(s);
  n.focus = rect(r.focus) ?? s.focus;
  n.rotate = turn(r.rotate);
  n.stretch = num(r.stretch, 1, QUALITY.maxStretch, s.stretch ?? 1);
  n.zoom = num(r.zoom, 0.2, 3, s.zoom ?? 1);
  n.fit = r.fit === 'cover' ? 'cover' : 'contain';
  delete n.solo;
  if (r.scroll === 'down' || r.scroll === 'up') Object.assign(n, { scroll: r.scroll, fit: 'cover', motion: 'pan', stretch: 1, rotate: 0 });
  else {
    delete n.scroll;
    if (n.motion === 'pan') n.motion = 'zoom-in';
    if (s.scroll) n.zoom = 1;
  }
  if (Array.isArray(r.extra)) {
    const ex: ShotView[] = [];
    for (const x of r.extra as Answer[]) {
      const f = rect(x?.focus);
      if (f) ex.push({ pageId: n.pageId, focus: f, fit: x.fit === 'cover' ? 'cover' : 'contain', rotate: turn(x.rotate), stretch: num(x.stretch, 1, QUALITY.maxStretch, 1), zoom: 1, motion: 'zoom-in', bgBand: 'bottom' });
    }
    if (ex.length) n.extra = ex;
    else delete n.extra;
  }
  return n;
}

/**
 * Um recorte que junta falas não pode atravessar um vão grande entre quadros (faixa preta ou branca no meio) nem virar
 * uma tira comprida: nesses casos cada fala fica com o seu recorte.
 */
export async function wholeScene(image: string, page: Pick<StudioPage, 'width' | 'height'>, f: Rect): Promise<boolean> {
  const w = 400, h = Math.max(1, Math.round((w * page.height) / page.width));
  const fw = (f.x1 - f.x0) * w, fh = (f.y1 - f.y0) * h;
  if (fh / fw > 2.1) return false;
  const raw = path.join(os.tmpdir(), `manga-cena-${randomUUID().slice(0, 8)}.rgba`);
  try {
    await runFfmpeg(['-y', '-i', image, '-vf', `scale=${w}:${h},format=rgba`, '-f', 'rawvideo', '-frames:v', '1', raw]);
    const art = panelBands(fs.readFileSync(raw), w, h)
      .map((b) => ({ y0: Math.max(b.y0, f.y0), y1: Math.min(b.y1, f.y1) }))
      .filter((b) => (b.y1 - b.y0) * h > w * 0.08)
      .sort((a, b) => a.y0 - b.y0);
    return !art.some((b, i) => i > 0 && (b.y0 - art[i - 1].y1) * h > w * 0.15);
  } finally {
    fs.rmSync(raw, { force: true });
  }
}

export async function replicateEdits(projectId: string, ctx: JobCtx, opts: ReplicateOptions): Promise<string> {
  const p = readProject(projectId);
  if (!p) throw new Error('Projeto não encontrado');
  const upTo = Math.floor(opts.upTo), to = Math.min(p.shots.length, Math.floor(opts.to ?? p.shots.length));
  if (!(upTo >= MIN_CHANGED && upTo < to)) throw new Error(`Informe até que parte você revisou (entre ${MIN_CHANGED} e ${to - 1}).`);
  const orig = originals(projectId);
  const locked = lockedSet(p);
  const spoken = (s: Shot) => p.narration === 'mic' || !!s.text.trim();
  const studyItems = p.shots.slice(0, upTo).map((s, i) => ({ s, n: i + 1 })).filter((x) => spoken(x.s));
  const targets = p.shots.slice(upTo, to).map((s, i) => ({ s, n: upTo + i + 1 })).filter((x) => spoken(x.s) && !locked.has(x.s.pageId) && !x.s.newImage);
  if (!targets.length) return 'Nada para reeditar depois da parte escolhida';
  const studyModel: StudyModel = opts.study === 'haiku' ? 'haiku' : 'sonnet';
  const studyLLM = claude(studyModel), editLLM = claude('haiku');

  // 1) estudo
  const profile = await study(p, studyItems, orig, studyModel, studyLLM, ctx);
  fs.writeFileSync(path.join(projectDir(projectId), '.progress', 'perfil-edicao.md'), profile);
  ctx.log(studyLLM.report());

  // 2) reedição pelo Haiku
  const notes = readNotes(projectId);
  const examples = studyItems.filter((x) => JSON.stringify(fullView(orig(x.s))) !== JSON.stringify(fullView(x.s)));
  const fixed = [examples.find((x) => x.s.scroll), examples.find((x) => x.s.rotate), examples.find((x) => x.s.extra?.length), spread(examples.filter((x) => !x.s.scroll && !x.s.rotate && !x.s.extra), 3)[1]].filter((x): x is Item => !!x);
  const system = `Você é o editor de recortes deste canal. Receba o recorte feito por uma IA e entregue como o dono deixaria. ${FORMAT}\n\n${ROTATE}\n\nPERFIL DE EDIÇÃO DO DONO:\n${profile}`;
  const groups: { pageId: string; items: Item[] }[] = [];
  for (const x of targets) {
    const g = groups.at(-1);
    if (g && g.pageId === x.s.pageId) g.items.push(x);
    else groups.push({ pageId: x.s.pageId, items: [x] });
  }
  const calls: (typeof groups)[] = [];
  for (const g of groups) {
    const c = calls.at(-1);
    if (c && c.length < 3 && c.reduce((a, x) => a + x.items.length, 0) + g.items.length <= 7) c.push(g);
    else calls.push([g]);
  }
  const result = new Map<number, Shot>();
  const doubtful: number[] = [];
  let done = 0, failed = 0;
  await pool(calls, CONC, async (call) => {
    const q = content();
    for (const { s, n } of fixed) {
      say(q, `EXEMPLO do dono (parte ${n}) — fala: "${s.text}"\nIA (vermelho): ${JSON.stringify(fullView(orig(s)))}\nDono (verde): ${JSON.stringify(fullView(s))}`);
      await draw(q, p, s.pageId, [{ f: orig(s).focus, color: 'red' }, { f: s.focus, color: 'lime' }]);
    }
    say(q, 'AGORA EDITE estas partes (caixa vermelha = recorte atual):');
    for (const g of call) {
      const panels = (notes[g.pageId]?.panels ?? []).map((x) => ({ box: round(x.box), what: x.what }));
      say(q, `PÁGINA com as partes ${g.items.map((x) => x.n).join(', ')}. Quadros lidos na página (referência de bordas): ${JSON.stringify(panels)}\nFala anterior: "${p.shots[g.items[0].n - 2]?.text ?? ''}"\n${g.items.map((x) => `Parte ${x.n} — fala: "${x.s.text}"\n  atual: ${JSON.stringify(fullView(x.s))}`).join('\n')}`);
      await draw(q, p, g.pageId, g.items.map((x) => ({ f: x.s.focus, color: 'red' })));
    }
    say(q, 'Responda SOMENTE JSON: {"r":[{"part":1,"focus":{"x0":0,"y0":0.1,"x1":1,"y1":0.4},"fit":"contain","rotate":0,"stretch":1,"zoom":1,"scroll":null,"extra":[],"conf":"alta"}]}. Uma entrada para CADA parte pedida. "extra" só quando houver (na mesma página); lista vazia tira as extras. conf "baixa" quando tiver dúvida.');
    for (let attempt = 0; ; attempt++) {
      try {
        const raw = await editLLM.complete({ system, prompt: q.text.join('\n\n'), images: q.images, tier: 'small', maxTokens: 6000, signal: ctx.signal });
        for (const r of (extractJson(raw) as { r?: Answer[] }).r ?? []) {
          const x = call.flatMap((g) => g.items).find((i) => i.n === Number(r.part));
          if (!x) continue;
          result.set(x.n, proposed(x.s, r));
          if (r.conf === 'baixa') doubtful.push(x.n);
        }
        break;
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        // limite do plano: para tudo (nada foi gravado ainda); outra falha: tenta de novo e, na terceira, mantém
        if (/limite|limit|quota|cota/i.test((e as Error).message)) throw e;
        if (attempt >= 2) {
          failed++;
          ctx.log(`Partes ${call[0].items[0].n}–${call.at(-1)!.items.at(-1)!.n}: falhou (${(e as Error).message.slice(0, 140)}); mantidas`);
          break;
        }
      }
    }
    ctx.progress(0.35 + (++done / calls.length) * 0.5, `Replicando seus ajustes: ${done} de ${calls.length} blocos`);
  }, ctx.signal);

  // 3) falas seguidas da mesma cena dividem uma imagem
  let joined = 0;
  if (opts.scenes !== false) {
    const merged = targets.map((x) => ({ n: x.n, s: result.get(x.n) ?? x.s }));
    const own = studyItems.map((x) => x.s);
    const runs: Shot[][] = [];
    for (let i = 0; i < own.length; ) {
      let j = i + 1;
      while (j < own.length && sameImage(own[j], own[i])) j++;
      if (j - i > 1) runs.push(own.slice(i, j));
      i = j;
    }
    const sample = runs.length ? spread(runs, 8).map((r, k) => `EXEMPLO ${k + 1} (o dono usou UMA imagem para estas falas): ${r.map((s) => `"${s.text}"`).join(' / ')}`).join('\n') : '';
    const chunks = Array.from({ length: Math.ceil(merged.length / 24) }, (_, k) => merged.slice(k * 24, k * 24 + 24));
    let c = 0;
    await pool(chunks, CONC, async (chunk) => {
      try {
        const q = content();
        if (sample) say(q, sample);
        const seen = new Set<string>();
        for (const { s, n } of chunk) {
          say(q, `PARTE ${n} — fala: "${s.text}"\npágina ${s.pageId}, recorte ${JSON.stringify(round(s.focus))}`);
          if (seen.has(s.pageId)) continue;
          seen.add(s.pageId);
          await draw(q, p, s.pageId, chunk.filter((x) => x.s.pageId === s.pageId).map((x) => ({ f: x.s.focus, color: 'red' })));
        }
        say(q, 'Junte falas SEGUIDAS que acontecem no MESMO quadro ou em quadros colados, do mesmo momento, e podem dividir uma imagem mostrando tudo. NÃO junte quadros separados por faixa preta ou branca, cenas diferentes nem arte girada. Na dúvida, não junte. Responda SOMENTE JSON: {"grupos":[[1,2]]} apenas com os grupos de 2 a 4 falas.');
        const raw = await editLLM.complete({ system: `Você é o montador de um canal de resumo de manhwa. Decide quais falas seguidas dividem a mesma imagem. ${FORMAT}`, prompt: q.text.join('\n\n'), images: q.images, tier: 'small', maxTokens: 2000, signal: ctx.signal });
        for (const g of (extractJson(raw) as { grupos?: number[][] }).grupos ?? []) {
          const items = (Array.isArray(g) ? g : []).map((n) => chunk.find((x) => x.n === Number(n))).filter((x): x is (typeof chunk)[number] => !!x);
          if (items.length < 2 || items.length > 4 || items.some((x, i) => (i && x.n !== items[i - 1].n + 1) || x.s.rotate || x.s.scroll || x.s.extra?.length)) continue;
          const ids = [...new Set(items.map((x) => x.s.pageId))];
          const one = content();
          say(one, `Falas que vão dividir UMA imagem:\n${items.map((x) => `Parte ${x.n}: "${x.s.text}" (página ${x.s.pageId}, recorte ${JSON.stringify(round(x.s.focus))})`).join('\n')}`);
          for (const id of ids) await draw(one, p, id, items.filter((x) => x.s.pageId === id).map((x) => ({ f: x.s.focus, color: 'red' })));
          say(one, 'Escolha UMA página e UM recorte que mostre o que essas falas contam, sem atravessar faixas pretas ou brancas entre quadros. Se não der, responda {"nao":true}. Senão SOMENTE JSON: {"pageId":"...","focus":{"x0":0,"y0":0.2,"x1":1,"y1":0.7},"stretch":1}');
          const a = extractJson(await editLLM.complete({ system, prompt: one.text.join('\n\n'), images: one.images, tier: 'small', maxTokens: 1000, signal: ctx.signal })) as { pageId?: string; focus?: unknown; stretch?: unknown };
          const f = rect(a.focus);
          const page = p.pages.find((x) => x.id === a.pageId);
          if (!f || !page || !ids.includes(page.id) || !(await wholeScene(path.join(projectDir(p.id), page.file), page, f))) continue;
          const bgBand = items[0].s.bgBand;
          for (const x of items) {
            const n: Shot = { ...x.s, pageId: page.id, focus: f, fit: 'contain', motion: 'zoom-in', rotate: 0, stretch: num(a.stretch, 1, QUALITY.maxStretch, 1), zoom: 1, bgBand };
            delete n.solo;
            result.set(x.n, n);
            joined++;
          }
        }
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        ctx.log(`Junção por cena falhou nas partes ${chunk[0].n}–${chunk.at(-1)!.n} (${(e as Error).message.slice(0, 120)})`);
      }
      ctx.progress(0.86 + (++c / chunks.length) * 0.13, `Juntando falas da mesma cena: ${c} de ${chunks.length}`);
    }, ctx.signal);
  }
  ctx.log(editLLM.report());

  // 4) grava, com cópia para desfazer. Parte que você mexeu enquanto o processo rodava fica como está
  let changed = 0, skipped = 0;
  const before: Shot[] = [], after: Shot[] = [];
  updateProject(projectId, (cur) => {
    const wanted = new Map(targets.filter((x) => result.has(x.n)).map((x) => [x.s.id, { was: x.s, next: result.get(x.n)! }]));
    cur.shots = cur.shots.map((s) => {
      const w = wanted.get(s.id);
      if (!w) return s;
      if (JSON.stringify(s) !== JSON.stringify(w.was)) {
        skipped++;
        return s;
      }
      const next = structuredClone(w.next);
      if (JSON.stringify(next) === JSON.stringify(s)) return s;
      before.push(s);
      after.push(next);
      changed++;
      return next;
    });
  });
  fs.writeFileSync(path.join(projectDir(projectId), '.progress', `antes-de-replicar-${Date.now()}.json`), JSON.stringify({ upTo, to, before, after }));
  return `Seus ajustes replicados da parte ${upTo + 1} à ${to}: ${changed} parte(s) mudadas${joined ? `, ${joined} dividindo imagem por cena` : ''}${doubtful.length ? ` · confira: ${doubtful.sort((a, b) => a - b).slice(0, 40).join(', ')}${doubtful.length > 40 ? '…' : ''}` : ''}${skipped ? ` · ${skipped} mexidas por você durante o processo ficaram como estavam` : ''}${failed ? ` · ${failed} bloco(s) falharam` : ''}`;
}

/** Volta as partes da última replicação ao que eram antes (só as que continuam como a replicação deixou). */
export function undoReplicate(projectId: string): { restored: number; kept: number } {
  const dir = path.join(projectDir(projectId), '.progress');
  const file = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => /^antes-de-replicar-\d+\.json$/.test(f)).sort().at(-1);
  if (!file) throw new Error('Não há replicação para desfazer neste projeto');
  const bk = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as { before: Shot[]; after: Shot[] };
  const was = new Map(bk.before.map((s) => [s.id, s]));
  const made = new Map(bk.after.map((s) => [s.id, JSON.stringify(s)]));
  let restored = 0, kept = 0;
  updateProject(projectId, (cur) => {
    cur.shots = cur.shots.map((s) => {
      const old = was.get(s.id);
      if (!old) return s;
      if (JSON.stringify(s) !== made.get(s.id)) {
        kept++;
        return s;
      }
      restored++;
      return old;
    });
  });
  fs.renameSync(path.join(dir, file), path.join(dir, file.replace('antes-de', 'desfeito')));
  return { restored, kept };
}
