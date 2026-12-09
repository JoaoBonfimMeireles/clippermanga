// Energia de abertura de cada parte (usada pelo Diretor de Shorts): nota 1..10 da fala dos primeiros 2,5 s, medida no
// áudio já renderizado do vídeo longo. O áudio inteiro é extraído UMA vez (PCM mono 8 kHz em memória) e cada parte é
// fatiada pelos tempos de lastRender.segments. Sem áudio, cai numa nota pelo texto. Só servidor (usa fs e ffmpeg).
import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg } from '@clipper/video-processing';
import { projectDir } from './store';
import type { StudioProject } from './types';

const RATE = 8000;
/** Janela de 20 ms. */
const WIN = 160;
const OPEN_S = 2.5;
const SHOCK_RE = /!|\?|\b(não|impossível|impossivel|morr|mata|sangue|grit|socorro|nunca|espada|golpe|explod|ataque)/i;

/** Nota pelo texto (fallback sem áudio): exclamação/interrogação, palavra de choque, reticências no início puxam para baixo. */
export function textHookScore(text: string): number {
  const t = text.replace(/\s+/g, ' ').trim();
  let s = 4;
  if (/[!?]/.test(t)) s += 2;
  if (SHOCK_RE.test(t)) s += 2;
  if (/^(\.\.\.|…)/.test(t)) s -= 2;
  return Math.max(1, Math.min(10, s));
}

/**
 * Nota 1..10 da abertura de uma parte: 60% = fração de janelas com voz ativa (RMS a até 22 dB do pico e poucos
 * cruzamentos de zero, típico de fala); 40% = energia RMS média das janelas com voz (normalizada).
 */
export function energyScore(pcm: Int16Array, from: number, len: number): number {
  const a = Math.max(0, from);
  const b = Math.min(pcm.length, from + len);
  const ws: { rms: number; zcr: number }[] = [];
  for (let s = a; s + WIN <= b; s += WIN) {
    let sum = 0;
    let zc = 0;
    for (let i = 0; i < WIN; i++) {
      const v = pcm[s + i];
      sum += v * v;
      if (i && v >= 0 !== pcm[s + i - 1] >= 0) zc++;
    }
    ws.push({ rms: Math.sqrt(sum / WIN), zcr: zc / WIN });
  }
  if (!ws.length) return 1;
  const peak = Math.max(...ws.map((w) => w.rms));
  if (peak < 1) return 1;
  const thr = peak * 10 ** (-22 / 20);
  const active = ws.filter((w) => w.rms > thr && w.zcr < 0.25);
  const frac = active.length / ws.length;
  const meanActive = active.length ? active.reduce((x, w) => x + w.rms, 0) / active.length : 0;
  const norm = Math.min(1, meanActive / 8000);
  return Math.max(1, Math.min(10, Math.round(1 + 9 * (0.6 * frac + 0.4 * norm))));
}

/** Nota de abertura de cada parte (mesma ordem de p.shots). Sem áudio do último render, usa o texto. */
export async function hookScores(p: StudioProject, signal?: AbortSignal): Promise<number[]> {
  const byText = p.shots.map((s) => textHookScore(s.text));
  const lr = p.lastRender;
  if (!lr?.file || !lr.segments?.length) return byText;
  const file = path.isAbsolute(lr.file) ? lr.file : path.join(projectDir(p.id), lr.file);
  if (!fs.existsSync(file)) return byText;
  const dir = path.join(projectDir(p.id), '.progress');
  fs.mkdirSync(dir, { recursive: true });
  const raw = path.join(dir, 'hook-energy.s16le');
  try {
    await runFfmpeg(['-y', '-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', raw], { signal });
    const buf = fs.readFileSync(raw);
    const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + Math.floor(buf.byteLength / 2) * 2));
    const seg = new Map(lr.segments.map((g) => [g.id, g]));
    return p.shots.map((s, i) => {
      const g = seg.get(s.id);
      if (!g) return byText[i];
      return energyScore(pcm, Math.round(g.start * RATE), Math.round(Math.min(g.dur, OPEN_S) * RATE));
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    return byText;
  } finally {
    fs.rmSync(raw, { force: true });
  }
}

/**
 * Instante (s) do pico de voz de um áudio, para o punch-in dos shorts: a janela de 0,2 s de maior RMS entre o início e
 * maxT. Null se não houver pico que se destaque (RMS < 2x a média) ou o áudio não puder ser lido.
 */
export async function speechPeakAt(wav: string, maxT: number, signal?: AbortSignal): Promise<number | null> {
  const raw = `${wav}.s16le`;
  try {
    await runFfmpeg(['-y', '-i', wav, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', raw], { signal });
    const buf = fs.readFileSync(raw);
    const n = Math.floor(buf.byteLength / 2);
    const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + n * 2));
    const win = Math.round(0.2 * RATE);
    const lim = Math.min(n, Math.floor(maxT * RATE));
    const step = Math.round(0.05 * RATE);
    let best = -1;
    let bestAt: number | null = null;
    let sum = 0;
    let cnt = 0;
    for (let s = 0; s + win <= lim; s += step) {
      let acc = 0;
      for (let k = 0; k < win; k++) acc += pcm[s + k] * pcm[s + k];
      const r = Math.sqrt(acc / win);
      sum += r;
      cnt++;
      if (r > best) {
        best = r;
        bestAt = (s + win / 2) / RATE;
      }
    }
    if (!cnt || best < 1500 || best < 2 * (sum / cnt)) return null;
    return bestAt;
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  } finally {
    fs.rmSync(raw, { force: true });
  }
}
