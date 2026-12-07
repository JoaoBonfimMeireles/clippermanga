// Linha do tempo para a descrição de um projeto de junção (parte 1 + parte 2 + ...): minutagem do início, de cada parte juntada
// (com um resumo curto) e de dois destaques (cenas de impacto). Os tempos vêm do último render (onde cada imagem começa no vídeo final).
import type { StudioProject } from './types';
import { extractJson } from '@clipper/editing-planner';
import { cleanSpeechText } from './speech-text';
import type { JobCtx } from './jobs';

type LLMLike = { complete: (o: { system: string; prompt: string; maxTokens: number; temperature: number; signal?: AbortSignal }) => Promise<string> };

const SYSTEM = `Você escreve textos curtíssimos para a descrição de um vídeo do YouTube de mangá, em português do Brasil.
Recebe as partes juntadas (com as primeiras falas de cada uma) e alguns momentos de destaque (com a fala da cena).
Responda SOMENTE JSON: {"partes":[{"parte":"Parte 2","resumo":"..."}],"destaques":[{"titulo":"..."}]}
- resumo de cada parte: UMA frase curta, até 12 palavras, sem spoiler do final.
- titulo de cada destaque: até 7 palavras, chamativo e fiel à cena, sem spoiler grave.
Na mesma ordem em que foram dados.`;

const pad = (n: number) => String(n).padStart(2, '0');
/** 0:00, 12:34 ou 1:02:03 (formato que o YouTube reconhece na descrição). */
export function fmtStamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`;
}

/** Início de cada imagem no vídeo final: pelo último render; sem render, soma das durações. */
function startsOf(p: StudioProject): number[] {
  const segs = new Map((p.lastRender?.segments ?? []).map((g) => [g.id, g.start]));
  let acc = 0;
  return p.shots.map((s) => {
    const at = segs.get(s.id);
    const t = at ?? acc;
    acc = t + (s.duration / (s.speed ?? 1));
    return t;
  });
}

/** Destaques: as imagens de maior impacto, sem as duas pontas e com pelo menos 5 min entre elas. */
function highlights(p: StudioProject, starts: number[], n: number): number[] {
  const total = starts.length ? starts[starts.length - 1] + 5 : 0;
  const order = p.shots
    .map((s, i) => ({ i, impact: s.impact ?? 0, t: starts[i] }))
    .filter((x) => x.t > total * 0.03 && x.t < total * 0.95 && p.shots[x.i].text.trim())
    .sort((a, b) => b.impact - a.impact || a.t - b.t);
  const picked: number[] = [];
  for (const c of order) {
    if (picked.length >= n) break;
    if (picked.every((k) => Math.abs(starts[k] - c.t) >= 300)) picked.push(c.i);
  }
  return picked;
}

/** Texto da linha do tempo para a descrição. Vazio se o projeto não é de junção. */
export async function joinTimelineText(p: StudioProject, llm: LLMLike, ctx: JobCtx, signal?: AbortSignal): Promise<string> {
  if (!p.joinOf?.ids.length) return '';
  const starts = startsOf(p);
  const labels = p.joinOf.labels;
  // início de cada parte: a primeira imagem que veio dela
  const parts: { label: string; at: number; firstLines: string[] }[] = [];
  p.joinOf.ids.forEach((id, n) => {
    const idx = p.shots.findIndex((s) => s.src === id);
    if (idx < 0) return;
    const lines = p.shots.slice(idx, idx + 40).map((s) => cleanSpeechText(s.text).trim()).filter(Boolean).slice(0, 3);
    parts.push({ label: labels[n] ?? `Parte ${n + 1}`, at: starts[idx], firstLines: lines });
  });
  const hl = highlights(p, starts, 2);

  let partLines = parts.map((x) => x.label + ' — ' + '');
  let hlTitles = hl.map((i) => p.shots[i].text.replace(/\s+/g, ' ').trim().slice(0, 60));
  try {
    const raw = await llm.complete({
      system: SYSTEM,
      prompt: `Partes:\n${parts.map((x) => `${x.label}: "${x.firstLines.join(' ').slice(0, 300)}"`).join('\n')}\n\nDestaques:\n${hl.map((i, k) => `${k + 1}. "${p.shots[i].text.replace(/\s+/g, ' ').trim().slice(0, 240)}"`).join('\n')}`,
      maxTokens: 500,
      temperature: 0.5,
      signal,
    });
    const j = extractJson(raw) as { partes?: { parte?: string; resumo?: string }[]; destaques?: { titulo?: string }[] };
    partLines = parts.map((x, k) => `${x.label} — ${cleanSpeechText(String(j.partes?.[k]?.resumo ?? '')).trim() || x.firstLines[0]?.slice(0, 70) || ''}`);
    hlTitles = hl.map((_, k) => cleanSpeechText(String(j.destaques?.[k]?.titulo ?? '')).trim() || hlTitles[k]);
  } catch (e) {
    if (signal?.aborted) throw e;
    ctx.log(`Resumos da linha do tempo não saíram (${(e as Error).message.slice(0, 120)}): usei o começo de cada parte`);
    partLines = parts.map((x, k) => `${x.label} — ${x.firstLines[0]?.slice(0, 70) ?? ''}`);
  }

  const entries: { at: number; line: string }[] = [{ at: 0, line: '0:00 Início' }];
  hl.forEach((i, k) => entries.push({ at: starts[i], line: `${fmtStamp(starts[i])} Destaque: ${hlTitles[k]}` }));
  parts.forEach((x, k) => {
    if (k === 0) return; // a primeira parte começa no início do vídeo
    entries.push({ at: x.at, line: `${fmtStamp(x.at)} ${partLines[k]}` });
  });
  entries.sort((a, b) => a.at - b.at);
  return ['⏱ Linha do tempo', ...entries.map((e) => e.line)].join('\n');
}
