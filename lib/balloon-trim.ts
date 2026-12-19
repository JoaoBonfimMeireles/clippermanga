// Tira os balões das bordas dos recortes de um projeto (o balão que encosta em cima ou embaixo fica fora) e apara a
// sobra lisa. Usa as caixas gravadas por ../teste-limpeza/scripts/projeto.py. Não mexe em recorte ajustado à mão.
// Cada mudança entra no histórico do modelo local: dá para desfazer na aba IA do editor.
// Usado pelo job "balloons" do app e por scripts/cortar-baloes.ts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type SharpType from 'sharp';
import { trimBorders } from './autoedit';
import { shownPage } from './balloons';
import { QUALITY, cropMetrics } from './crop-quality';
import type { JobCtx } from './jobs';
import { writeJsonAtomic } from './json-file';
import { keptCrops } from './local-model';
import { lockedSet } from './lock';
import { projectDir, readProject, updateProject } from './store';
import type { Rect, Shot, StudioPage } from './types';
import { suspendable } from './pause';

type View = Pick<Shot, 'pageId' | 'focus' | 'stretch' | 'zoom' | 'fit' | 'rotate' | 'scroll'>;
export type Boxes = Record<string, [number, number, number, number][]>;

const sharp = process
  .getBuiltinModule('node:module')
  .createRequire(path.join(process.env.VIDEOS_DIR ? path.resolve(process.env.VIDEOS_DIR) : path.resolve(process.cwd(), '../videos'), 'node_modules', 'x.js'))('sharp') as typeof SharpType;

type Box = [number, number, number, number];
type Gray = { data: Buffer; width: number; height: number };
let gray: (Gray & { file: string }) | undefined;
async function loadGray(file: string) {
  if (gray?.file !== file) {
    const { data, info } = await sharp(file).greyscale().raw().toBuffer({ resolveWithObject: true });
    gray = { file, data, width: info.width, height: info.height };
  }
  return gray;
}

/** Fração de pixels com traço fora dos balões numa faixa: fundo liso dá quase zero; rosto ou corpo ao lado, não. */
function artBeside(g: Gray, f: Rect, top: number, bottom: number, list: Box[]): number {
  let seen = 0, edges = 0;
  for (let y = Math.floor(top * g.height); y < Math.floor(bottom * g.height); y += 2) {
    for (let x = Math.floor(f.x0 * g.width); x < Math.floor(f.x1 * g.width) - 2; x += 2) {
      const u = x / g.width, v = y / g.height;
      if (list.some(([x0, y0, x1, y1]) => u >= x0 - 0.02 && u <= x1 + 0.02 && v >= y0 - 0.005 && v <= y1 + 0.005)) continue;
      seen++;
      if (Math.abs(g.data[y * g.width + x] - g.data[y * g.width + x + 2]) > 24) edges++;
    }
  }
  return seen ? edges / seen : 0;
}

/** Quanto da largura do recorte os balões daquela faixa ocupam. */
function covered(f: Rect, top: number, bottom: number, list: Box[]): number {
  const spans = list.filter(([, y0, , y1]) => y1 > top && y0 < bottom).map(([x0, , x1]) => [Math.max(x0, f.x0), Math.min(x1, f.x1)]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  let total = 0, end = f.x0;
  for (const [a, b] of spans) { total += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); }
  return total / (f.x1 - f.x0);
}

/**
 * Anda o topo/base para depois do balão que encosta ali. Balão no meio da cena ou estreito fica. Balão que ocupa só um
 * lado, com desenho (muitas vezes o rosto) do outro, também fica: a cena vai inteira.
 */
function cutBalloons(g: Gray, f: Rect, list: Box[], held: () => void): Rect {
  const w = f.x1 - f.x0, h = f.y1 - f.y0;
  let { y0, y1 } = f;
  const wide = list.filter(([x0, , x1]) => Math.min(x1, f.x1) - Math.max(x0, f.x0) >= 0.3 * w);
  const free = (top: number, bottom: number) => covered(f, top, bottom, list) >= 0.7 || artBeside(g, f, top, bottom, list) < 0.04 || (held(), false);
  for (let again = true; again; ) {
    again = false;
    for (const [, top, , bottom] of wide) {
      if (top <= y0 + 0.08 * h && bottom > y0 + 0.01 * h && bottom <= f.y0 + 0.4 * h && free(y0, bottom)) { y0 = bottom; again = true; }
      if (bottom >= y1 - 0.08 * h && top < y1 - 0.01 * h && top >= f.y1 - 0.4 * h && free(top, y1)) { y1 = top; again = true; }
    }
  }
  return y1 - y0 >= 0.55 * h ? { ...f, y0, y1 } : f;
}

const held = new Map<Rect, string>(); // recortes em que a trava do balão de lado segurou o corte
/** Tira a tira do quadro vizinho que sobra em cima ou embaixo: pedaço pequeno separado por uma faixa branca ou preta. */
function dropSlivers(g: Gray, f: Rect): Rect {
  const top = Math.floor(f.y0 * g.height), bottom = Math.floor(f.y1 * g.height);
  const left = Math.floor(f.x0 * g.width), right = Math.floor(f.x1 * g.width);
  const flat: boolean[] = [];
  for (let y = top; y < bottom; y++) {
    let white = 0, black = 0, n = 0;
    for (let x = left; x < right; x += 2, n++) { const v = g.data[y * g.width + x]; if (v > 240) white++; else if (v < 15) black++; }
    flat.push(white >= n * 0.97 || black >= n * 0.97);
  }
  const gap = Math.max(4, Math.round(g.width * 0.006));
  const parts: [number, number][] = [];
  let start = -1, run = 0;
  for (let i = 0; i <= flat.length; i++) {
    if (i < flat.length && !flat[i]) { if (start < 0) start = i; run = 0; continue; }
    run++;
    if (start >= 0 && (run >= gap || i === flat.length)) { parts.push([start, i - run + 1]); start = -1; }
  }
  if (parts.length < 2) return f;
  const big = Math.max(...parts.map(([a, b]) => b - a));
  const small = ([a, b]: [number, number]) => b - a < 0.3 * big && b - a < 0.22 * flat.length;
  while (parts.length > 1 && small(parts[0])) parts.shift();
  while (parts.length > 1 && small(parts[parts.length - 1])) parts.pop();
  const y0 = (top + parts[0][0]) / g.height, y1 = (top + parts[parts.length - 1][1]) / g.height;
  return { ...f, y0: Math.max(f.y0, y0), y1: Math.min(f.y1, y1) };
}

const changed = (a: Rect, b: Rect) => (['x0', 'y0', 'x1', 'y1'] as const).some((k) => Math.abs(a[k] - b[k]) > 0.004);

async function newView(id: string, boxes: Boxes, v: View, pg: StudioPage): Promise<Pick<Shot, 'focus' | 'stretch' | 'zoom' | 'fit'> | null> {
  if (v.rotate || v.scroll || v.fit === 'cover') return null;
  const img = shownPage(id, pg.file);
  // primeiro sai a sobra lisa (o balão já branco conta como fundo), depois o balão encostado, depois a sobra de novo
  const g = await loadGray(img);
  const trimmed = dropSlivers(g, await trimBorders(img, pg, v.focus));
  const cut = cutBalloons(g, trimmed, boxes[pg.id] ?? [], () => held.set(v.focus, pg.id));
  const focus = await trimBorders(img, pg, cut);
  if (!changed(v.focus, focus)) return null;
  const w = (focus.x1 - focus.x0) * pg.width, h = (focus.y1 - focus.y0) * pg.height;
  const was = (v.focus.y1 - v.focus.y0) * pg.height;
  if (h < was * 0.45 || h < w * 0.3) return null; // sobraria pouco da cena: fica como está
  let stretch = Math.min(v.stretch ?? 1, QUALITY.maxStretch);
  if (h / w >= 1.4) stretch = Math.max(stretch, QUALITY.tallStretch);
  if (h / w < 9 / 16) stretch = 1;
  else while (stretch < QUALITY.maxStretch && cropMetrics(focus, pg, { stretch, zoom: 1 }).area < QUALITY.minArea) stretch = Math.min(QUALITY.maxStretch, Math.round((stretch + 0.05) * 100) / 100);
  return { focus, stretch, zoom: 1, fit: v.fit };
}


export interface TrimOptions {
  apply?: boolean;
  /** Passar também no que o dono ajustou à mão. */
  all?: boolean;
  only?: number[];
  log?: (m: string) => void;
  progress?: (x: number) => void;
  signal?: AbortSignal;
}

export async function trimBalloons(id: string, boxesFile: string, opts: TrimOptions = {}): Promise<string> {
const { apply, all, only } = opts;
const log = opts.log ?? (() => {});
const boxes = JSON.parse(fs.readFileSync(boxesFile, 'utf8')) as Boxes;
const p = readProject(id);
if (!p) throw new Error('Projeto não encontrado');
held.clear();
gray = undefined;
const pages = new Map(p.pages.map((x) => [x.id, x]));
const kept = keptCrops(id), locked = lockedSet(p);
// recorte que o dono ajustou à mão (ou página protegida) não muda; o que o modelo local fez pode ser aparado
const statePath = path.join(projectDir(id), '.progress', 'modelo-local.json');
const state: Record<string, unknown[]> = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};
const manual = new Set<string>();
const logPath = path.join(projectDir(id), '.progress', 'editlog.jsonl');
if (fs.existsSync(logPath)) {
  const log = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { at: string; id: string; kind: string; changes?: { focus?: unknown } });
  const n = new Map<string, number>();
  for (const e of log) n.set(e.at, (n.get(e.at) ?? 0) + 1);
  // vale o saldo: ajuste desfeito (voltou ao recorte de antes) não conta como mão do dono
  const net = new Map<string, [Rect, Rect]>();
  for (const e of log) {
    const f = e.changes?.focus as [Rect, Rect] | undefined;
    if (e.kind === 'change' && f?.[1] && n.get(e.at)! < 30) net.set(e.id, [net.get(e.id)?.[0] ?? f[0], f[1]]);
  }
  for (const [sid, [from, to]] of net) if (!from || changed(from, to)) manual.add(sid);
}

const plan = new Map<string, { main?: NonNullable<Awaited<ReturnType<typeof newView>>>; extra: Map<number, NonNullable<Awaited<ReturnType<typeof newView>>>> }>();
const sent = new Map<string, string>();
let n = 0, skipped = 0;
for (const [i, s] of p.shots.entries()) {
  if (only && !only.includes(i + 1)) continue;
  opts.signal?.throwIfAborted();
  opts.progress?.(i / p.shots.length);
  if (s.hook || locked.has(s.pageId) || (!all && manual.has(s.id) && kept(s.id, s.focus))) { skipped++; continue; }
  const item = { main: undefined as Awaited<ReturnType<typeof newView>> | undefined, extra: new Map() };
  for (const [k, v] of [s as View, ...((s.extra ?? []) as View[])].entries()) {
    const pg = pages.get(v.pageId);
    const r = pg && (await newView(id, boxes, v, pg));
    if (!r) continue;
    if (k === 0) item.main = r; else item.extra.set(k - 1, r);
    if (only) log(`parte ${i + 1} antes ${JSON.stringify(v.focus)} depois ${JSON.stringify(r.focus)} ${r.stretch}`);
  }
  if (item.main || item.extra.size) { plan.set(s.id, item as never); sent.set(s.id, JSON.stringify([s.focus, s.extra])); }
  if (++n % 100 === 0) log(`${n} partes analisadas, ${plan.size} com mudança`);
}
log(`${plan.size} de ${p.shots.length} partes mudam · ${skipped} preservadas (ajuste seu, abertura ou protegida)`);
fs.writeFileSync(path.join(path.dirname(boxesFile), `plano-${id.slice(0, 8)}.json`), JSON.stringify(p.shots.flatMap((s, i) => { const m = plan.get(s.id)?.main; return m ? [{ part: i + 1, pageId: s.pageId, before: s.focus, after: m.focus }] : []; })));

fs.writeFileSync(path.join(path.dirname(boxesFile), `segurados-${id.slice(0, 8)}.json`), JSON.stringify(p.shots.flatMap((s, i) => (held.has(s.focus) ? [{ part: i + 1, pageId: s.pageId, before: s.focus, after: plan.get(s.id)?.main?.focus ?? s.focus }] : []))));
log(`${held.size} recortes mantidos inteiros por balão ao lado de desenho`);

if (apply && plan.size) {
  const at = new Date().toISOString();
  let done = 0;
  updateProject(id, (cur) => {
    for (const s of cur.shots) {
      const item = plan.get(s.id);
      if (!item || sent.get(s.id) !== JSON.stringify([s.focus, s.extra])) continue;
      if (item.main) {
        const before = { focus: s.focus, stretch: s.stretch, zoom: s.zoom, fit: s.fit };
        Object.assign(s, item.main);
        (state[s.id] ??= []).push({ pageId: s.pageId, before, after: item.main, at });
      }
      for (const [k, v] of item.extra) Object.assign(s.extra![k], v);
      done++;
    }
    writeJsonAtomic(statePath, state);
  });
  log(`aplicado em ${done} partes`);
}
return `${plan.size} de ${p.shots.length} recortes ${apply ? 'ajustados' : 'mudariam'} (balões das bordas); ${held.size} mantidos inteiros por balão ao lado de desenho`;
}

/** Job do app: detecta os balões (Python, placa de vídeo) e tira os das bordas dos recortes. */
export async function runBalloonTrim(id: string, ctx: JobCtx): Promise<string> {
  const dir = process.env.BALLOON_DIR || path.resolve(process.cwd(), '..', 'teste-limpeza');
  const python = path.join(dir, '.venv', 'Scripts', 'python.exe');
  if (!fs.existsSync(python)) throw new Error(`Detector de balões não instalado em ${dir}`);
  ctx.progress(0.02, 'Procurando os balões nas páginas…');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(python, ['-u', '-W', 'ignore', path.join('scripts', 'projeto.py'), id], { cwd: dir, signal: ctx.signal });
    suspendable(child);
    let err = '';
    child.stdout.on('data', (d: Buffer) => {
      const m = /(\d+)\/(\d+)\s*$/.exec(d.toString().trim());
      if (m) ctx.progress(0.02 + (Number(m[1]) / Number(m[2])) * 0.68, `Procurando os balões (${m[1]}/${m[2]} páginas)`);
    });
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-600)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Detector de balões falhou: ${err.trim().slice(-300)}`))));
  });
  return trimBalloons(id, path.join(dir, 'saida', `baloes-${id.slice(0, 8)}.json`), {
    apply: true,
    log: ctx.log,
    signal: ctx.signal,
    progress: (x) => ctx.progress(0.7 + x * 0.3, 'Ajustando os recortes…'),
  });
}
