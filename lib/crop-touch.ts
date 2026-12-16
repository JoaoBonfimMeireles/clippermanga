// RETOQUE FINAL: o computador enquadra e o Claude (Sonnet) dá o acabamento quando a cena pede. Balões e caixas de texto
// não contam. Várias partes por chamada, para gastar menos do limite.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLLM, type LLMImage } from '@clipper/ai-providers';
import { getAppSettings } from '@clipper/shared/server';
import { extractJson } from '@clipper/editing-planner';
import { runFfmpeg } from '@clipper/video-processing';
import { meter } from './ai-meter';
import { withClaudeAccounts } from './claude-accounts';
import { createAntigravityVisionProvider, isModelUnavailableError, isQuotaError } from './llm';
import { pool } from './pool';
import { projectDir } from './store';
import type { JobCtx } from './jobs';
import type { Rect, StudioPage, StudioProject } from './types';

export const TOUCH_BATCH = 12;
const CONC = 3;

export interface TouchItem { shotId: string; part: number; page: StudioPage; box: Rect }
export interface TouchResult {
  /** Por parte conferida: o recorte final (o mesmo da entrada quando a IA não mexeu). */
  boxes: Map<string, Rect>;
  changed: number;
  failed: number;
  /** O limite do plano acabou no meio: o resto ficou sem retoque. */
  limit: boolean;
  report: string;
}

const SYSTEM = `Você dá o acabamento em recortes de um vídeo de resumo de manhwa (tela 16:9), já enquadrados por um computador.
Prioridade única: a CENA — os personagens, o enquadramento deles, o que está acontecendo e o assunto da fala (se fala do dragão, o dragão), sem cortar rosto à toa, sem pegar sobra de quadro vizinho nem faixas vazias.
BALÕES DE FALA E CAIXAS DE TEXTO NÃO TÊM NENHUMA RELEVÂNCIA: podem ser cortados à vontade. Nunca ajuste nem aumente um recorte por causa deles.
Ajuste as bordas ou a região SÓ se a cena ficar melhor; se já está boa, changed false (diferença de gosto não conta).
Coordenadas são frações da página (0 a 1); os tracinhos azuis à esquerda marcam cada 10% da altura (o mais comprido é 50%).`;

const r3 = (r: Rect) => JSON.stringify({ x0: +r.x0.toFixed(3), y0: +r.y0.toFixed(3), x1: +r.x1.toFixed(3), y1: +r.y1.toFixed(3) });
const area = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
const overlap = (a: Rect, b: Rect) => {
  const i = area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
  return i / (area(a) + area(b) - i || 1);
};

async function image(file: string, vf: string): Promise<LLMImage> {
  const out = path.join(os.tmpdir(), `manga-retoque-${randomUUID().slice(0, 8)}.jpg`);
  try {
    await runFfmpeg(['-y', '-i', file, '-vf', vf, '-frames:v', '1', '-q:v', '4', out]);
    return { mimeType: 'image/jpeg', base64: fs.readFileSync(out).toString('base64') };
  } finally {
    fs.rmSync(out, { force: true });
  }
}

/** Página com tracinhos a cada 10% da altura e o recorte em vermelho; depois, só o recorte. */
async function views(file: string, pg: StudioPage, f: Rect): Promise<LLMImage[]> {
  const W = Math.max(120, Math.round(Math.min(520, (7800 * pg.width) / pg.height)));
  const H = Math.max(1, Math.round((W * pg.height) / pg.width));
  const vf = [`scale=${W}:${H}`];
  for (let i = 1; i < 10; i++) vf.push(`drawbox=x=0:y=${Math.round((H * i) / 10)}:w=${i === 5 ? 40 : 20}:h=2:color=blue:t=fill`);
  vf.push(`drawbox=x=${Math.round(f.x0 * W)}:y=${Math.round(f.y0 * H)}:w=${Math.max(2, Math.round((f.x1 - f.x0) * W))}:h=${Math.max(2, Math.round((f.y1 - f.y0) * H))}:color=red:t=3`);
  const w = Math.min(pg.width, Math.max(2, Math.round((f.x1 - f.x0) * pg.width))), h = Math.min(pg.height, Math.max(2, Math.round((f.y1 - f.y0) * pg.height)));
  return [
    await image(file, vf.join(',')),
    await image(file, `crop=${w}:${h}:${Math.round(f.x0 * pg.width)}:${Math.round(f.y0 * pg.height)},scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease`),
  ];
}

/** A caixa da resposta, se for válida e ainda for a mesma cena (retoque não troca de cena). */
export function touchedBox(v: unknown, from: Rect): Rect | null {
  const f = v as Partial<Rect> | undefined;
  const nums = [f?.x0, f?.y0, f?.x1, f?.y1].map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const [x0, y0, x1, y1] = nums.map((n) => Math.min(1, Math.max(0, n)));
  const r = { x0, y0, x1, y1 };
  return x1 - x0 > 0.05 && y1 - y0 > 0.01 && overlap(r, from) >= 0.35 ? r : null;
}

export async function touchCrops(p: StudioProject, items: TouchItem[], ctx: JobCtx): Promise<TouchResult> {
  const vision = createAntigravityVisionProvider();
  if (vision) vision.onNotice = ctx.log;
  const fallbackClaude = () => {
    const c = ctx.noClaude ? null : createLLM({ ...getAppSettings(), aiProvider: 'claude-code', claudeCodeModel: 'haiku' }, 'edit');
    if (!c) return null;
    c.onNotice = ctx.log;
    return withClaudeAccounts(c);
  };
  const base = vision ?? fallbackClaude();
  if (!base) throw new Error('Provedor de IA para retoque não encontrado');
  const llm = meter(base);
  const boxes = new Map<string, Rect>();
  let changed = 0, failed = 0, done = 0, limit = false, consecutiveErrors = 0;
  let fatalError: Error | null = null;
  const calls = Array.from({ length: Math.ceil(items.length / TOUCH_BATCH) }, (_, k) => items.slice(k * TOUCH_BATCH, (k + 1) * TOUCH_BATCH));
  await pool(calls, CONC, async (call) => {
    if (limit || fatalError) return;
    const shown = new Map<string, LLMImage[]>();
    for (const it of call) shown.set(it.shotId, await views(path.join(projectDir(p.id), it.page.file), it.page, it.box));
    // a IA às vezes responde só parte do bloco: o que faltar é pedido de novo
    let pending = call;
    for (let attempt = 1; pending.length; attempt++) {
      if (limit || fatalError) break;
      const images: LLMImage[] = [];
      const text = pending.map((it) => {
        images.push(...shown.get(it.shotId)!);
        return `PARTE ${it.part} — imagem ${images.length - 1}: a página, com o recorte atual em vermelho ${r3(it.box)}; imagem ${images.length}: o recorte como aparece.\nFala anterior: "${p.shots[it.part - 2]?.text ?? ''}"\nFALA DESTE RECORTE: "${p.shots[it.part - 1]?.text ?? ''}"\nPróxima fala: "${p.shots[it.part]?.text ?? ''}"`;
      });
      text.push(`Responda SOMENTE JSON com ${pending.length} entrada(s), uma para CADA parte (${pending.map((it) => it.part).join(', ')}), também para as que não mudam: {"r":[{"part":1,"changed":false,"focus":null},{"part":2,"changed":true,"focus":{"x0":0,"y0":0.1,"x1":1,"y1":0.4}}]}`);
      try {
        const raw = await llm.complete({ system: SYSTEM, prompt: text.join('\n\n'), images, maxTokens: 3000, signal: ctx.signal });
        consecutiveErrors = 0;
        for (const r of (extractJson(raw) as { r?: { part?: number; changed?: boolean; focus?: unknown }[] }).r ?? []) {
          const it = call.find((x) => x.part === Number(r.part));
          if (!it || boxes.has(it.shotId)) continue;
          const next = r.changed ? touchedBox(r.focus, it.box) : null;
          if (next) changed++;
          boxes.set(it.shotId, next ?? it.box);
        }
        pending = pending.filter((it) => !boxes.has(it.shotId));
        if (pending.length && attempt >= 3) throw new Error('a IA não respondeu por todas as partes');
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        const msg = (e as Error).message;
        if (isModelUnavailableError(e) || /não está logado|not logged in|auth/i.test(msg)) {
          fatalError = e as Error;
          ctx.log(`Retoque interrompido: API do Google indisponível (${msg.slice(0, 140)})`);
          break;
        }
        if (isQuotaError(e)) {
          limit = true;
          ctx.log('Limite de cota atingido no retoque: o resto fica com o enquadramento do computador');
          break;
        }
        if (attempt >= 3) {
          failed += pending.length;
          consecutiveErrors++;
          ctx.log(`Retoque das partes ${pending.map((it) => it.part).join(', ')} falhou (${msg.slice(0, 120)})`);
          if (consecutiveErrors >= 3) {
            fatalError = new Error(`Retoque interrompido após ${consecutiveErrors} falhas seguidas: ${msg.slice(0, 160)}`);
            ctx.log(fatalError.message);
          }
          break;
        }
      }
    }
    ctx.progress(++done / calls.length, `Retoque com IA: ${done} de ${calls.length} blocos`);
  }, ctx.signal);
  if (fatalError) throw fatalError;
  return { boxes, changed, failed, limit, report: llm.report() };
}
