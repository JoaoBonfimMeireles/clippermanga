// Um quadro por parte: recorte que pega 2+ quadros (calha branca ou preta atravessando) é separado. A IA de visão diz qual
// quadro acompanha cada frase da fala; a fala não é reescrita, só dividida entre os quadros escolhidos, na ordem de leitura.
// Quadro mais largo que a tela (16:9) não é alargado até pegar os vizinhos: corta as laterais, e a IA diz onde fica a janela.
// Não mexe em gancho, página protegida, recorte ajustado à mão, scroll, giro ou parte com imagens extras.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type SharpType from 'sharp';
import { imageFromFile } from '@clipper/ai-providers';
import { extractJson } from '@clipper/editing-planner';
import { jobLLM } from './ai-meter';
import { QUALITY, cropMetrics } from './crop-quality';
import type { JobCtx } from './jobs';
import { writeJsonAtomic } from './json-file';
import { fitView, manualEdits } from './local-model';
import { lockedSet } from './lock';
import { projectDir, readProject, updateProject } from './store';
import type { Rect, Shot, StudioPage } from './types';

const sharp = process
  .getBuiltinModule('node:module')
  .createRequire(path.join(process.env.VIDEOS_DIR ? path.resolve(process.env.VIDEOS_DIR) : path.resolve(process.cwd(), '../videos'), 'node_modules', 'x.js'))('sharp') as typeof SharpType;

type Box = [number, number, number, number]; // px da página
type Gray = { data: Buffer; width: number; height: number };

const BATCH = 5;
const WORKERS = 3;
const COLORS = ['#00e000', '#0060ff', '#ff00ff', '#00e0e0', '#ffd000'];

/** Trechos de conteúdo separados por calhas lisas (brancas ou pretas) ao longo de um eixo. */
function split(g: Gray, [x0, y0, x1, y1]: Box, axis: 'x' | 'y'): Box[] {
  const len = axis === 'y' ? y1 - y0 : x1 - x0;
  const cross = axis === 'y' ? x1 - x0 : y1 - y0;
  const segs: [number, number][] = [];
  let start = 0, run = 0;
  for (let i = 0; i < len; i++) {
    let white = 0, black = 0;
    for (let j = 0; j < cross; j++) {
      const v = axis === 'y' ? g.data[(y0 + i) * g.width + x0 + j] : g.data[(y0 + j) * g.width + x0 + i];
      if (v > 244) white++;
      else if (v < 12) black++;
    }
    if (white >= cross * 0.96 || black >= cross * 0.985) {
      run++;
      continue;
    }
    if (run >= 7) {
      if (i - run > start) segs.push([start, i - run]);
      start = i;
    }
    run = 0;
  }
  if (len - run > start) segs.push([start, len - run]);
  const o = axis === 'y' ? y0 : x0;
  return segs
    .filter(([a, b]) => b - a >= Math.max(60, len * 0.1))
    .map(([a, b]): Box => (axis === 'y' ? [x0, o + a, x1, o + b] : [o + a, y0, o + b, y1]));
}

/** Quadros dentro do recorte, em ordem de leitura. */
function panelsOf(g: Gray, box: Box): Box[] {
  const or = (b: Box, list: Box[]) => (list.length ? list : [b]);
  return split(g, box, 'y')
    .flatMap((b) => or(b, split(g, b, 'x')))
    .flatMap((b) => or(b, split(g, b, 'y')));
}

/** Frases da fala; frase muito curta vai junto da anterior. */
function sentences(text: string): string[] {
  const out: string[] = [];
  for (const s of text.trim().split(/(?<=[.!?…]["”']?)\s+/)) {
    if (out.length && (s.split(/\s+/).length < 4 || out[out.length - 1].split(/\s+/).length < 4)) out[out.length - 1] += ` ${s}`;
    else out.push(s);
  }
  return out;
}

interface Job {
  id: string;
  pageId: string;
  text: string;
  said: string[];
  box: Box;
  panels: Box[];
}

const SYSTEM = `Você edita um vídeo narrado de webtoon. Cada imagem é um recorte que hoje mostra VÁRIOS quadros, contornados e numerados.
Para cada imagem você recebe a fala dividida em frases. Para CADA frase diga o número do ÚNICO quadro que deve ficar na tela enquanto ela é dita: o que mostra o que a frase conta.
Regras: os números nunca voltam (ordem de leitura); prefira quadro com personagem ou ação a quadro só de balão ou texto; se várias frases falam da mesma cena, repita o número.
Responda SOMENTE JSON: {"items":[{"i":1,"panels":[2]}]} (uma entrada por imagem; "panels" tem um número por frase).`;

const SCREEN = 16 / 9;
const wide = (b: Box) => (b[2] - b[0]) / (b[3] - b[1]) > SCREEN * 1.02;
/** Janela 16:9 de um quadro largo, centrada em `cx` (0..1 da largura do quadro). */
function windowOf(b: Box, cx: number): Box {
  const w = Math.round((b[3] - b[1]) * SCREEN);
  const x = Math.round(Math.max(b[0], Math.min(b[2] - w, b[0] + cx * (b[2] - b[0]) - w / 2)));
  return [x, b[1], x + w, b[3]];
}

const AIM = `Você enquadra quadros largos de webtoon para um vídeo 16:9: só uma janela da largura aparece, o resto é cortado.
Cada imagem é um quadro inteiro. Você recebe a fala que toca e a fração da largura que cabe na janela.
Diga o centro da janela, de 0 (borda esquerda) a 100 (borda direita): mostre quem ou o que a fala conta, com o rosto inteiro, nunca cortado ao meio. Balão de fala pode ficar de fora.
Responda SOMENTE JSON: {"items":[{"i":1,"x":50}]} (uma entrada por imagem).`;

const rectOf = (b: Box, pg: StudioPage): Rect => {
  const r = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 10000) / 10000;
  return { x0: r(b[0] / pg.width), y0: r(b[1] / pg.height), x1: r(b[2] / pg.width), y1: r(b[3] / pg.height) };
};

export async function onePanelPerShot(id: string, ctx: JobCtx): Promise<string> {
  const p = readProject(id);
  if (!p) throw new Error('Projeto não encontrado');
  const dir = projectDir(id);
  const pages = new Map(p.pages.map((x) => [x.id, x]));
  const manual = manualEdits(id), locked = lockedSet(p);
  const grays = new Map<string, Gray>();
  const jobs: Job[] = [];
  for (const [i, s] of p.shots.entries()) {
    ctx.signal?.throwIfAborted();
    if (i % 50 === 0) ctx.progress((i / p.shots.length) * 0.2, `Procurando recortes com mais de um quadro (${i}/${p.shots.length})`);
    const pg = pages.get(s.pageId);
    if (!pg || !s.text.trim() || s.hook || locked.has(s.pageId) || s.extra?.length || s.scroll || s.rotate) continue;
    const hand = manual.get(s.id)?.to; // só o que o dono fez à mão: ajuste do modelo e dos balões pode ser separado
    if (hand && (Object.keys(hand) as (keyof Rect)[]).every((k) => Math.abs(hand[k] - s.focus[k]) < 0.002)) continue;
    let g = grays.get(pg.id);
    if (!g) {
      const { data, info } = await sharp(path.join(dir, pg.file)).greyscale().raw().toBuffer({ resolveWithObject: true });
      grays.clear(); // uma página por vez na memória
      grays.set(pg.id, (g = { data, width: info.width, height: info.height }));
    }
    const f = s.focus;
    const box: Box = [Math.round(f.x0 * g.width), Math.round(f.y0 * g.height), Math.round(f.x1 * g.width), Math.round(f.y1 * g.height)];
    const found = panelsOf(g, box);
    if (found.length < 2) continue;
    // quadro estreito ou minúsculo demais ficaria abaixo do piso de tela: não é opção
    const screen = p.format === 'horizontal';
    // pedaço baixo encostado no topo ou na base do recorte é sobra do quadro vizinho, não é opção
    const tallest = Math.max(...found.map((x) => x[3] - x[1]));
    const whole = found.filter((b) => !(b[3] - b[1] < tallest * 0.45 && (b[1] <= box[1] + 2 || b[3] >= box[3] - 2)));
    const panels = whole.filter((b) => (screen && wide(b)) || cropMetrics(rectOf(b, pg), pg).area >= QUALITY.minArea).slice(0, COLORS.length);
    if (panels.length) jobs.push({ id: s.id, pageId: s.pageId, text: s.text, said: sentences(s.text), box, panels });
  }
  if (!jobs.length) return 'Nenhum recorte com mais de um quadro';
  ctx.log(`${jobs.length} de ${p.shots.length} recortes mostram mais de um quadro`);

  const llm = jobLLM(ctx);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-quadro-'));
  const picks = new Map<string, number[]>();
  let next = 0, done = 0, missed = 0;
  const batches: Job[][] = [];
  const ask = jobs.filter((j) => j.panels.length > 1);
  for (let i = 0; i < ask.length; i += BATCH) batches.push(ask.slice(i, i + BATCH));

  const runBatch = async (batch: Job[], n: number) => {
    const images = [];
    for (const [k, j] of batch.entries()) {
      const pg = pages.get(j.pageId)!;
      const [x0, y0, x1, y1] = j.box;
      const w = x1 - x0, h = y1 - y0, t = Math.max(4, Math.round(w / 100));
      const marks = j.panels
        .map((b, i) => {
          const x = b[0] - x0, y = b[1] - y0;
          return `<rect x="${x + t}" y="${y + t}" width="${Math.max(1, b[2] - b[0] - 2 * t)}" height="${Math.max(1, b[3] - b[1] - 2 * t)}" fill="none" stroke="${COLORS[i]}" stroke-width="${t}"/><rect x="${x}" y="${y}" width="${t * 9}" height="${t * 9}" fill="${COLORS[i]}"/><text x="${x + t * 2.5}" y="${y + t * 7}" font-size="${t * 7}" font-family="Arial" fill="#000">${i + 1}</text>`;
        })
        .join('');
      const full = await sharp(path.join(dir, pg.file))
        .extract({ left: x0, top: y0, width: w, height: h })
        .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${marks}</svg>`) }])
        .png()
        .toBuffer();
      const out = path.join(tmp, `${n}-${k}.jpg`);
      await sharp(full).resize(700, 900, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toFile(out);
      images.push(imageFromFile(out));
    }
    const prompt = batch.map((j, k) => `Imagem ${k + 1} (${j.panels.length} quadros). Frases:\n${j.said.map((s, i) => `  ${i + 1}) ${s}`).join('\n')}`).join('\n');
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const raw = await llm.complete({ system: SYSTEM, prompt, images, tier: 'small', maxTokens: 900, temperature: 0, signal: ctx.signal });
        const items = (extractJson(raw) as { items?: { i?: unknown; panels?: unknown }[] }).items ?? [];
        for (const [k, j] of batch.entries()) {
          const got = items.find((x) => Number(x.i) === k + 1)?.panels;
          if (Array.isArray(got) && got.length) picks.set(j.id, got.map(Number));
        }
        if (batch.every((j) => picks.has(j.id))) return;
      } catch (e) {
        if (ctx.signal?.aborted) throw new Error('Cancelado');
        ctx.log(`Quadros: a IA falhou (${(e as Error).message.slice(0, 120)})`);
      }
    }
  };
  const aims = new Map<string, number>(); // "parte:quadro" -> centro da janela
  async function aimWindows() {
    const list = jobs.flatMap((j) => {
      const used = j.panels.length > 1 ? new Set((picks.get(j.id) ?? []).map((n) => Math.max(0, Math.min(j.panels.length - 1, n - 1)))) : new Set([0]);
      if (!used.size) j.panels.forEach((_, i) => used.add(i));
      return [...used].filter((i) => wide(j.panels[i])).map((i) => ({ j, i }));
    });
    for (let at = 0; at < list.length; at += BATCH) {
      ctx.signal?.throwIfAborted();
      ctx.progress(0.95 + (at / list.length) * 0.04, `Enquadrando os quadros largos (${at}/${list.length})`);
      const batch = list.slice(at, at + BATCH);
      const images = [], lines = [];
      for (const [k, { j, i }] of batch.entries()) {
        const b = j.panels[i];
        const out = path.join(tmp, `janela-${at + k}.jpg`);
        await sharp(path.join(dir, pages.get(j.pageId)!.file)).extract({ left: b[0], top: b[1], width: b[2] - b[0], height: b[3] - b[1] }).jpeg({ quality: 82 }).toFile(out);
        images.push(imageFromFile(out));
        lines.push(`Imagem ${k + 1} (cabem ${Math.round(((b[3] - b[1]) * SCREEN * 100) / (b[2] - b[0]))}% da largura). Fala: ${j.text}`);
      }
      try {
        const raw = await llm.complete({ system: AIM, prompt: lines.join('\n'), images, tier: 'small', maxTokens: 500, temperature: 0, signal: ctx.signal });
        for (const x of (extractJson(raw) as { items?: { i?: unknown; x?: unknown }[] }).items ?? []) {
          const t = batch[Number(x.i) - 1];
          if (t && Number.isFinite(Number(x.x))) aims.set(`${t.j.id}:${t.i}`, Number(x.x) / 100);
        }
      } catch (e) {
        if (ctx.signal?.aborted) throw new Error('Cancelado');
        ctx.log(`Enquadramento: a IA falhou, janela no centro (${(e as Error).message.slice(0, 120)})`);
      }
    }
  }
  try {
    // espera todos os trabalhadores antes de apagar a pasta temporária
    const ends = await Promise.allSettled(
      Array.from({ length: Math.min(WORKERS, batches.length) }, async () => {
        while (next < batches.length) {
          ctx.signal?.throwIfAborted();
          const n = next++;
          await runBatch(batches[n], n);
          done += batches[n].length;
          ctx.progress(0.2 + (done / ask.length) * 0.75, `Escolhendo o quadro de cada fala (${done}/${ask.length})`);
        }
      }),
    );
    const bad = ends.find((e) => e.status === 'rejected');
    if (bad) throw (bad as PromiseRejectedResult).reason;
    if (p.format === 'horizontal') await aimWindows();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }

  writeJsonAtomic(path.join(dir, '.progress', 'antes-um-quadro.json'), readProject(id)!.shots);
  const byId = new Map(jobs.map((j) => [j.id, j]));
  let changed = 0, added = 0;
  updateProject(id, (cur) => {
    const out: Shot[] = [];
    for (const s of cur.shots) {
      const j = byId.get(s.id);
      if (!j || j.text !== s.text) {
        out.push(s);
        continue;
      }
      const pg = pages.get(j.pageId)!;
      const pick = picks.get(j.id);
      const largest = j.panels.reduce((best, b, i) => ((b[2] - b[0]) * (b[3] - b[1]) > (j.panels[best][2] - j.panels[best][0]) * (j.panels[best][3] - j.panels[best][1]) ? i : best), 0);
      if (!pick && j.panels.length > 1) missed++;
      // um número por frase, sem voltar na leitura; frases seguidas do mesmo quadro ficam na mesma parte
      const groups: { panel: number; text: string }[] = [];
      let last = 0;
      for (const [k, sentence] of j.said.entries()) {
        const n = pick ? (pick[Math.min(k, pick.length - 1)] ?? 1) - 1 : largest;
        const panel = Math.max(last, Math.min(j.panels.length - 1, Number.isFinite(n) ? Math.max(0, n) : largest));
        last = panel;
        const g = groups[groups.length - 1];
        if (g && g.panel === panel) g.text += ` ${sentence}`;
        else groups.push({ panel, text: sentence });
      }
      const chars = groups.reduce((t, g) => t + g.text.length, 0);
      for (const [k, g] of groups.entries()) {
        out.push({
          ...s,
          ...fitView(rectOf(cur.format === 'horizontal' && wide(j.panels[g.panel]) ? windowOf(j.panels[g.panel], aims.get(`${j.id}:${g.panel}`) ?? 0.5) : j.panels[g.panel], pg), pg, s, cur.format === 'horizontal'),
          id: k ? Math.random().toString(36).slice(2, 10) : s.id,
          text: groups.length > 1 ? g.text : s.text,
          duration: groups.length > 1 ? Math.max(1, Math.round(s.duration * (g.text.length / chars) * 10) / 10) : s.duration,
          audioCuts: groups.length > 1 ? undefined : s.audioCuts,
        });
      }
      changed++;
      added += groups.length - 1;
    }
    cur.shots = out;
  });
  return `${changed} recortes agora mostram um quadro só · ${added} parte(s) a mais (fala dividida entre quadros)${missed ? ` · ${missed} sem resposta da IA ficaram com o maior quadro` : ''}`;
}
