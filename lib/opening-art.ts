// Capa/arte de abertura de capítulo (ilustração com o título da obra e/ou créditos de produção) NÃO é história: nunca pode
// virar cena, recorte, imagem extra nem ser narrada. Ela costuma ocupar o topo da 1ª página do capítulo, acima de quadros
// reais, então só a FAIXA é cortada da imagem (a página original fica em .progress/capas/). Depois disso nenhuma etapa
// (leitura, roteiro, edição, modelo local, shorts) tem como usar a capa, porque os pixels não existem mais na página.
// Quem diz se é capa é a IA de visão; o corte é ajustado à sarjeta lisa mais próxima.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { imageFromFile } from '@clipper/ai-providers';
import { extractJson } from '@clipper/editing-planner';
import { runFfmpeg } from '@clipper/video-processing';
import { jobLLM } from './ai-meter';
import type { JobCtx } from './jobs';
import { projectDir, readProject, updateProject } from './store';
import type { StudioPage } from './types';

const W = 200; // largura de análise
const MAX_RATIO = 2.4; // quanto do topo (em larguras) é mostrado à IA
const BATCH = 5;

const SYSTEM = `Você separa CAPA DE ABERTURA DE CAPÍTULO de história em webtoon.
Cada imagem é o TOPO da primeira página de um capítulo.
CAPA = ilustração de abertura/divulgação: tem o título da obra escrito por cima e/ou créditos de produção ("Comic Production", "Editor", "Artist", "Translation", "Typesetting", nome de estúdio), selo/logo da editora. Também é capa a página só de créditos ou aviso do grupo de tradução.
NÃO é capa: quadros com a história acontecendo (personagens conversando ou agindo, balões de fala, caixas de narração), mesmo que bonitos.
Para cada imagem responda se ela COMEÇA com uma capa e, se sim, onde a capa TERMINA: "end" = fração 0..1 da altura DESSA imagem em que começa a história (1 = a imagem inteira é capa). Inclua no corte o título e os créditos; nunca inclua quadro de história.
Responda SOMENTE JSON: {"images":[{"n":1,"cover":true,"end":0.4,"why":"título e créditos"}]}`;

interface Band {
  y0: number; // fração da altura da página
  y1: number;
}

/** Sarjetas: faixas de linhas lisas (quase uma cor só), claras ou escuras, na largura toda. Em frações da página. */
async function gutters(file: string, pg: StudioPage): Promise<Band[]> {
  const H = Math.max(8, Math.round((pg.height / pg.width) * W));
  const raw = path.join(os.tmpdir(), `manga-capa-${randomUUID().slice(0, 8)}.gray`);
  try {
    await runFfmpeg(['-i', file, '-vf', `scale=${W}:${H},format=gray`, '-f', 'rawvideo', '-frames:v', '1', raw]);
    const px = fs.readFileSync(raw);
    const flat = (y: number) => {
      let min = 255, max = 0;
      for (let x = 2; x < W - 2; x++) {
        const v = px[y * W + x];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      return max - min <= 14 && (min >= 230 || max <= 25);
    };
    const out: Band[] = [];
    let start = -1;
    for (let y = 0; y <= H; y++) {
      if (y < H && flat(y)) {
        if (start < 0) start = y;
      } else if (start >= 0) {
        if (y - start >= 2) out.push({ y0: start / H, y1: y / H });
        start = -1;
      }
    }
    return out;
  } finally {
    fs.rmSync(raw, { force: true });
  }
}

/**
 * Corta a faixa [0, y1] (fração da altura) do topo de uma página, guardando a original. Página que sobra pequena demais
 * sai do projeto (junto com as partes dela). Devolve o que aconteceu.
 */
export async function cutPageTop(projectId: string, pageId: string, y1: number): Promise<'cortada' | 'removida' | 'nada'> {
  const p = readProject(projectId);
  const pg = p?.pages.find((x) => x.id === pageId);
  if (!pg || y1 <= 0) return 'nada';
  const dir = projectDir(projectId);
  const file = path.join(dir, pg.file);
  const backup = path.join(dir, '.progress', 'capas', pg.file.replace(/[\\/]/g, '_'));
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  const top = Math.min(pg.height, Math.round(pg.height * y1));
  const rest = pg.height - top;
  if (rest < pg.width * 0.2) {
    updateProject(projectId, (cur) => {
      cur.pages = cur.pages.filter((x) => x.id !== pageId);
      cur.shots = cur.shots.filter((s) => s.pageId !== pageId);
    });
    fs.rmSync(file, { force: true });
    return 'removida';
  }
  const tmp = `${file}.tmp.jpg`;
  await runFfmpeg(['-y', '-i', file, '-vf', `crop=${pg.width}:${rest}:0:${top}`, '-q:v', '3', '-frames:v', '1', tmp]);
  fs.rmSync(file, { force: true });
  fs.renameSync(tmp, file);
  updateProject(projectId, (cur) => {
    const x = cur.pages.find((q) => q.id === pageId);
    if (x) x.height = rest;
  });
  return 'cortada';
}

/** Confere a 1ª página de cada capítulo recém-baixado e corta a capa de abertura. Falha da IA nunca derruba a importação. */
export async function stripOpeningArt(projectId: string, newPageIds: Set<string>, ctx: JobCtx): Promise<number> {
  if (process.env.MANGA_CAPAS === '0') return 0;
  const p = readProject(projectId);
  if (!p) return 0;
  const seen = new Set<string>();
  const firsts = p.pages.filter((pg) => newPageIds.has(pg.id) && !seen.has(pg.chapter) && !!seen.add(pg.chapter));
  if (!firsts.length) return 0;
  const dir = projectDir(projectId);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-capas-'));
  let done = 0;
  const missed: string[] = [];
  try {
    const llm = jobLLM(ctx);
    for (let i = 0; i < firsts.length; i += BATCH) {
      if (ctx.signal?.aborted) throw new Error('Cancelado');
      const batch = firsts.slice(i, i + BATCH);
      ctx.progress(0.97, `Procurando capas de abertura (${i + batch.length}/${firsts.length} capítulos)`);
      const tops: number[] = []; // fração da página mostrada em cada imagem
      const images = [];
      for (const [k, pg] of batch.entries()) {
        const h = Math.min(pg.height, Math.round(pg.width * MAX_RATIO));
        tops.push(h / pg.height);
        const out = path.join(tmp, `${i + k}.jpg`);
        await runFfmpeg(['-y', '-i', path.join(dir, pg.file), '-vf', `crop=${pg.width}:${h}:0:0,scale=500:-2`, '-q:v', '5', '-frames:v', '1', out]);
        images.push(imageFromFile(out));
      }
      let got: { n?: number; cover?: boolean; end?: number }[] = [];
      for (let attempt = 1; attempt <= 2 && !got.length; attempt++) {
        try {
          const raw = await llm.complete({ system: SYSTEM, prompt: `${batch.length} imagem(ns), na ordem: ${batch.map((pg, k) => `${k + 1} = ${pg.chapter}`).join('; ')}.`, images, tier: 'small', maxTokens: 900, temperature: 0, signal: ctx.signal });
          got = (extractJson(raw) as { images?: typeof got }).images ?? [];
        } catch (e) {
          if (ctx.signal?.aborted) throw new Error('Cancelado');
          ctx.log(`Capas: a IA falhou (${(e as Error).message.slice(0, 120)})`);
        }
      }
      for (const [k, pg] of batch.entries()) {
        const a = got.find((x) => Number(x.n) === k + 1);
        if (!a) {
          missed.push(pg.chapter);
          continue;
        }
        if (!a.cover) continue;
        const end = Math.max(0, Math.min(1, Number(a.end) || 0)) * tops[k];
        if (!end) continue;
        // ajusta à sarjeta: a primeira que começa perto do fim estimado (ou depois dele, até 0,35 largura)
        const slack = (pg.width * 0.25) / pg.height;
        const g = (await gutters(path.join(dir, pg.file), pg)).find((b) => b.y1 >= end - slack && b.y0 <= end + slack * 1.4);
        const cut = g ? g.y1 : end;
        const what = await cutPageTop(projectId, pg.id, cut);
        if (what !== 'nada') {
          done++;
          ctx.log(`Capa de abertura fora: ${pg.chapter} (${what === 'removida' ? 'página inteira' : `topo até ${Math.round(cut * 100)}% da página${g ? '' : ', sem sarjeta: confira'}`})`);
        }
      }
    }
  } catch (e) {
    if (ctx.signal?.aborted) throw e;
    ctx.log(`Capas de abertura não conferidas: ${(e as Error).message.slice(0, 160)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (missed.length) ctx.log(`Capas: sem resposta da IA para ${missed.join(', ')}; confira à mão`);
  if (done) ctx.log(`${done} capa(s) de abertura cortada(s); originais em .progress/capas/`);
  return done;
}
