// Revisão do gestor (Opus) NO FIM de cada etapa, em vez de a cada chamada: 1 chamada só, texto puro, com uma amostra
// espalhada pelo projeto inteiro (início, meio e fim de vários capítulos). Funciona igual para 10 ou 500 capítulos.
// Leitura das páginas e roteiro passam por aqui; edição e validação já têm a auditoria do lote (lib/manager.ts).
import { extractJson } from '@clipper/editing-planner';
import { jobLLM } from './ai-meter';
import { SPEECH_WPS } from './page-weight';
import { cleanSpeechText } from './speech-text';
import type { JobCtx } from './jobs';
import { readCast, readNotes } from './page-notes';
import { noteReview } from './review';
import { readProject, updateProject } from './store';

export type StageName = 'leitura' | 'roteiro';
const LABEL: Record<StageName, string> = { leitura: 'leitura das páginas', roteiro: 'roteiro' };
const MAX_ITEMS = 24;

const SYSTEM = `Você é o GESTOR (Opus) de uma empresa de edição de vídeos de resumo de mangá/manhwa para YouTube (canal brasileiro). Recebe uma AMOSTRA espalhada pelo trabalho inteiro de uma etapa (só texto) e dá o parecer do conjunto.
Cada trecho da amostra foi encurtado para caber aqui: "…" no fim quer dizer cortado pela amostra, NÃO pelo trabalhador (não aponte isso como frase cortada).
Procure padrões, não detalhes isolados: nomes de personagem inconsistentes ou genéricos ("um homem") quando deveria ser o nome, fatos inventados ou que contradizem outras partes, frases cortadas no meio, repetição, final que parece encerrar a história no meio do vídeo, quebra de continuidade entre trechos vizinhos, português ruim.
Responda SOMENTE JSON: {"ok":true|false,"summary":"parecer geral em 1-2 frases","issues":["problema concreto, com o trecho"],"lesson":"regra curta e geral para a próxima rodada (ou vazio)","find":["no roteiro: palavra ou expressão EXATA que localiza todas as partes com o problema (o nome errado, o apelido, a grafia)"],"parts":[números das partes da amostra com problema]}
Tudo o que você apontar no roteiro será reescrito em seguida: preencha "find" e "parts" para cada problema.`;

const FIX_SYSTEM = `Você é o GESTOR (Opus) e agora CORRIGE o roteiro (narração em primeira pessoa). Recebe os problemas que você apontou, a ficha e as partes onde eles podem estar. Reescreva TODA parte que tenha um dos problemas, ou outro erro claro de nome, fato ou português.
Regras: mude o mínimo necessário; mantenha primeira pessoa, tom e tamanho (no máximo 30% a mais); não invente acontecimento. A palavra procurada pode estar certa numa parte (ex.: "tanque" como função na luta): nesse caso não mexa nela. Se não der para saber o nome certo, use um papel simples ("um dos comparsas").
Responda SOMENTE JSON: {"fixes":[{"n":número da parte,"text":"texto corrigido completo"}]}`;
const FIX_BATCH = 40;
const FIX_MAX = 160;
const wordsIn = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/** Partes atingidas pelos problemas: as que o gestor citou e todas as que têm uma das expressões dele (palavra inteira). */
export function affectedParts(texts: string[], find: string[], parts: number[]): number[] {
  const res = find
    .filter((w) => w.trim().length >= 3)
    .map((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu'));
  const picked = new Set(parts.filter((n) => Number.isInteger(n) && n >= 1 && n <= texts.length).map((n) => n - 1));
  texts.forEach((t, i) => res.some((r) => r.test(t)) && picked.add(i));
  return [...picked].sort((a, b) => a - b).slice(0, FIX_MAX);
}

/** Corrige no projeto o que o gestor apontou: apontar sem consertar deixava o erro ir para o vídeo. */
async function fixScript(projectId: string, issues: string[], find: string[], parts: number[], ctx: JobCtx): Promise<string> {
  const p = readProject(projectId);
  if (!p) return '';
  const todo = affectedParts(p.shots.map((s) => s.text), find, parts);
  if (!todo.length) return 'Gestor: não achei as partes dos problemas apontados; confira no editor';
  const cast = readCast(projectId).map((c) => `${c.name}${c.aliases?.length ? ` (também: ${c.aliases.join(', ')})` : ''}: ${c.look}`).join('\n').slice(0, 4000);
  const fixed = new Map<string, { old: string; text: string }>();
  for (let i = 0; i < todo.length; i += FIX_BATCH) {
    const rows = todo.slice(i, i + FIX_BATCH);
    ctx.progress(0.99, `Gestor (Opus): corrigindo o que apontou (${i + rows.length}/${todo.length} partes)`);
    const raw = await jobLLM(ctx).complete({
      system: FIX_SYSTEM,
      prompt: `Obra: ${p.title}\nFicha:\n${cast}\n\nPROBLEMAS APONTADOS:\n${issues.join('\n')}\n\nPARTES:\n${rows.map((k) => `[${k + 1}] ${p.shots[k].text}`).join('\n')}`,
      maxTokens: 6000,
      temperature: 0.1,
      tier: 'manager',
      signal: ctx.signal,
    });
    const v = extractJson(raw) as { fixes?: { n?: unknown; text?: unknown }[] };
    for (const f of Array.isArray(v.fixes) ? v.fixes : []) {
      const k = Number(f?.n) - 1;
      const text = typeof f?.text === 'string' ? cleanSpeechText(f.text.trim()) : '';
      if (!rows.includes(k) || !text) continue;
      const old = p.shots[k].text;
      if (text !== old && wordsIn(text) <= Math.ceil(wordsIn(old) * 1.3) + 3) fixed.set(p.shots[k].id, { old, text });
    }
  }
  if (fixed.size)
    updateProject(projectId, (cur) => {
      for (const s of cur.shots) {
        const f = fixed.get(s.id);
        if (!f || s.text !== f.old) continue;
        s.text = f.text;
        s.duration = Math.max(0.5, wordsIn(f.text) / SPEECH_WPS);
        const page = cur.pageScript?.[s.pageId];
        if (page) cur.pageScript![s.pageId] = page.replace(f.old, () => f.text);
      }
    });
  return `Gestor (Opus) corrigiu ${fixed.size} parte(s) do que apontou (${todo.length} conferidas)`;
}

/** Encurta um trecho para a amostra deixando a marca "…" (sem ela o gestor concluía que as falas estavam sendo cortadas no meio). */
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);

function evenly<T>(a: T[], n: number): T[] {
  if (a.length <= n) return a;
  return Array.from({ length: n }, (_, i) => a[Math.floor((i * a.length) / n)]);
}

export async function reviewStage(projectId: string, stage: StageName, ctx: JobCtx): Promise<string> {
  if (process.env.MANGA_REVIEW === '0') return 'Revisão do gestor desligada';
  const p = readProject(projectId);
  if (!p) return '';
  let items: string[] = [];
  if (stage === 'leitura') {
    const notes = readNotes(projectId);
    const rows = p.pages.map((pg, i) => ({ pg, i, n: notes[pg.id] })).filter((r) => r.n && !r.n.empty && (r.n.events || r.n.dialogue));
    items = evenly(rows, MAX_ITEMS).map((r) => `[${r.pg.chapter}, pág. ${r.i + 1}] acontece: ${clip(r.n!.events, 220)} | falas: ${clip(r.n!.dialogue.replace(/\n/g, ' / '), 220)} | quadros: ${r.n!.panels.length}`);
  } else {
    const pageNo = new Map(p.pages.map((pg, i) => [pg.id, { pg, i }]));
    const rows = p.shots.map((s, n) => ({ ...pageNo.get(s.pageId)!, n: n + 1, t: s.text })).filter((r) => r.t && r.pg);
    // pares de trechos vizinhos, para o Opus julgar a continuidade
    const picks = evenly(rows, MAX_ITEMS / 2);
    // a abertura vai sempre: é onde um erro pesa mais
    items = [...new Set([rows[0], rows[1], ...picks])].filter(Boolean).flatMap((r) => {
      const next = rows[rows.indexOf(r) + 1];
      return [`[parte ${r.n}, ${r.pg.chapter}, pág. ${r.i + 1}] ${clip(r.t, 260)}`, ...(next ? [`   ↳ continua [parte ${next.n}] ${clip(next.t, 260)}`] : [])];
    });
  }
  if (!items.length) return `Gestor: sem material de ${LABEL[stage]} para revisar`;
  ctx.progress(0.99, `Gestor (Opus): revisando ${LABEL[stage]} (${items.length} trechos de amostra)`);
  const raw = await jobLLM(ctx).complete({
    system: SYSTEM,
    prompt: `Obra: ${p.title} · ${p.pages.length} páginas · etapa: ${LABEL[stage]}\n\nAMOSTRA (${items.length} trechos espalhados pelo projeto):\n${items.join('\n')}`.slice(0, 30000),
    maxTokens: 1200,
    temperature: 0.1,
    tier: 'manager',
    signal: ctx.signal,
  });
  const v = extractJson(raw) as { ok?: unknown; summary?: unknown; issues?: unknown; lesson?: unknown; find?: unknown; parts?: unknown };
  const ok = v.ok !== false;
  const issues = (Array.isArray(v.issues) ? v.issues : []).map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean).slice(0, 5);
  noteReview(`stage-${stage}`, `Revisão final: ${LABEL[stage]}`, 'opus', ok, issues, String(v.lesson ?? '').replace(/\s+/g, ' ').trim().slice(0, 200));
  if (stage === 'roteiro' && issues.length) {
    const find = (Array.isArray(v.find) ? v.find : []).map(String).slice(0, 20);
    const parts = (Array.isArray(v.parts) ? v.parts : []).map(Number);
    ctx.log(await fixScript(projectId, issues, find, parts, ctx));
  }
  return `Gestor (Opus) revisou ${LABEL[stage]} no fim da etapa: ${ok ? 'aprovado' : 'com ressalvas'} — ${String(v.summary ?? '').slice(0, 220)}${issues.length ? ` (${issues.join('; ')})` : ''}`;
}
