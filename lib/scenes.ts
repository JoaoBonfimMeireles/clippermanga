// CENAS COMPLETAS: antes de narrar, as notas das páginas são juntadas em cenas com começo, meio e fim (uma luta inteira, da
// provocação ao desfecho), mesmo quando a cena atravessa capítulos. O redator recebe a cena inteira, a que veio antes e a que
// vem depois, e sabe em que página cada revelação aparece (para não contar antes da hora).
// Só texto: nenhuma imagem é reenviada. Janelas grandes (vários capítulos comuns de uma vez); a última cena de uma janela é
// reaberta na seguinte. O resultado fica em <projeto>/.progress/cenas.json, por janela: rodar de novo só refaz o que mudou.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { LLMProvider } from '@clipper/ai-providers';
import { extractJson } from '@clipper/editing-planner';
import type { JobCtx } from './jobs';
import { pageText, type PageNote } from './page-notes';
import { kindsText, SCENE_KINDS, sceneKinds, type SceneKind } from './scene-notes';
import { writeJsonAtomic } from './json-file';
import { projectDir } from './store';
import type { StudioProject } from './types';

export interface Scene {
  /** Páginas do projeto (1 = primeira), inclusive. */
  from: number;
  to: number;
  kinds: SceneKind[];
  /** Flashback ou sonho, quando a cena não é no presente. */
  time?: string;
  /** Quem, onde, por quê e o que acontece, em ordem. */
  what: string;
  outcome?: string;
  unsure?: string;
  /** Viradas: página em que cada uma aparece para o leitor. */
  reveals: { page: number; what: string }[];
}

const VERSION = 'cenas-v1';
/** Texto de páginas por chamada (~12 mil tokens): 1 capítulo longo de webtoon ou vários curtos. */
export const WINDOW_CHARS = 40_000;
const PAGE_CHARS = 900;

const SYSTEM = `Você é o roteirista-chefe de um canal de resumos de mangá/manhwa. ANTES de alguém narrar, você lê as anotações das páginas em ordem e entende a história em CENAS COMPLETAS. Outra pessoa escreve a narração a partir do seu entendimento.
- Uma cena é um acontecimento com começo, meio e fim no mesmo conflito, lugar e tempo: a luta inteira (provocação, golpes, desfecho) é UMA cena; a conversa inteira também. Troca de lugar, de tempo ou de conflito abre outra. Em geral uma cena tem de 3 a 20 páginas.
- MUDANÇA DE CAPÍTULO NÃO FECHA CENA: se a mesma luta ou conversa continua no capítulo seguinte, é a mesma cena.
- As cenas cobrem TODAS as páginas recebidas, em ordem, sem buraco e sem sobreposição.
- As anotações foram feitas poucas páginas por vez e podem errar quem é quem ou se contradizer. Use a sequência inteira para entender quem atacou, quem foi atingido e no que deu; o que uma página deixou incerto pode ser confirmado numa página seguinte. O que nem a sequência resolve vai em "unsure": nunca invente nem escolha um lado por palpite.
- Caído, sangrando ou desacordado não é morto: só diga que alguém morreu se alguma página confirma.
- Use só o que está nas anotações. Nomes iguais aos das anotações. Violência com as palavras certas (levou um tiro, perdeu a mão, morreu), só a que as anotações mostram.
Para cada cena:
- "from"/"to": primeira e última página;
- "kinds": 1 a 3 desta lista, o principal primeiro: ${SCENE_KINDS.join(', ')};
- "time": "flashback" ou "sonho", se for; presente = "";
- "what": até 70 palavras: quem está, onde, o que cada um quer e o que acontece, em ordem de causa e consequência. Em luta: quem ataca quem, com quê, e como o jogo vira;
- "outcome": até 25 palavras: como a cena termina (quem venceu, se feriu, fugiu, morreu, decidiu) e o que isso muda para o protagonista. Ainda sem desfecho = "";
- "unsure": até 25 palavras, o que continua sem resposta; nada = "";
- "reveals": só as viradas de verdade (morte, traição, identidade, poder novo, vencedor), cada uma com a página em que o leitor descobre: [{"page":12,"what":"até 12 palavras"}]. Sem virada = [].
Responda SOMENTE JSON: {"scenes":[{"from":1,"to":9,"kinds":["luta"],"time":"","what":"...","outcome":"...","unsure":"","reveals":[]}]}`;

const text = (v: unknown, max: number) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : `${s.slice(0, s.lastIndexOf(' ', max))}…`;
};

/** Resposta da IA → cenas em ordem que cobrem de `first` a `last` sem buraco nem sobreposição. */
export function cleanScenes(raw: unknown, first: number, last: number): Scene[] {
  const list = (Array.isArray(raw) ? raw : [])
    .map((r) => ({ r: (r ?? {}) as Record<string, unknown>, from: Math.round(Number((r as { from?: unknown })?.from)), to: Math.round(Number((r as { to?: unknown })?.to)) }))
    .filter((x) => Number.isFinite(x.from) && Number.isFinite(x.to) && x.to >= first && x.from <= last && String(x.r.what ?? '').trim())
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const out: Scene[] = [];
  for (const [i, x] of list.entries()) {
    const from = out.length ? out.at(-1)!.to + 1 : first;
    // a cena vai até a véspera da próxima: buraco entre duas fica com a de antes
    const to = i === list.length - 1 ? last : Math.min(last, Math.max(x.to, list[i + 1].from - 1));
    if (to < from) continue;
    const { r } = x;
    const outcome = text(r.outcome, 260), unsure = text(r.unsure, 240), time = text(r.time, 20);
    out.push({
      from, to,
      kinds: sceneKinds(r.kinds),
      ...(/flashback|sonho/i.test(time) ? { time: time.toLowerCase() } : {}),
      what: text(r.what, 650),
      ...(outcome ? { outcome } : {}),
      ...(unsure ? { unsure } : {}),
      reveals: (Array.isArray(r.reveals) ? r.reveals : [])
        .map((v) => ({ page: Math.round(Number(v?.page)), what: text(v?.what, 140) }))
        .filter((v) => v.what && v.page >= from && v.page <= to),
    });
  }
  if (out.length) out.at(-1)!.to = last;
  return out;
}

/** Quantas partes do lote manter para ele terminar junto com uma cena (nunca menos da metade). `next` = página da parte seguinte. */
export function sceneCut(nos: number[], next: number, scenes: Scene[]): number {
  const starts = new Set(scenes.map((s) => s.from));
  const opens = (k: number) => {
    const no = k < nos.length ? nos[k] : next;
    return no !== nos[k - 1] && starts.has(no);
  };
  for (let k = nos.length; k >= Math.max(2, Math.ceil(nos.length / 2)); k--) if (opens(k)) return k;
  return nos.length;
}

/** O que o redator recebe sobre as cenas das páginas `from`..`to`: a de antes, as de agora, a de depois e o que ainda não pode contar. */
export function sceneBrief(scenes: Scene[], from: number, to: number, asMe: (t: string) => string = (t) => t): string {
  const now = scenes.filter((s) => s.to >= from && s.from <= to);
  if (!now.length) return '';
  const before = scenes.filter((s) => s.to < from).at(-1);
  const after = scenes.find((s) => s.from > to);
  const tag = (s: Scene) => `[${kindsText(s.kinds) || 'cena'}${s.time ? `, ${s.time.toUpperCase()}` : ''}]`;
  const lines = [`CENAS INTEIRAS (entenda antes de escrever; você narra agora só as páginas ${from} a ${to}):`];
  if (before) lines.push(`- ANTES, já contada ${tag(before)}: ${asMe(before.outcome || before.what)}`);
  for (const s of now) {
    const open = s.to > to;
    lines.push(`- AGORA, páginas ${s.from} a ${s.to} ${tag(s)}: ${asMe(s.what)}`);
    if (s.outcome) lines.push(`  ${open ? `Desfecho, só depois da página ${to} (serve para você entender; NÃO conte nem insinue)` : 'Desfecho'}: ${asMe(s.outcome)}`);
    if (s.unsure) lines.push(`  INCERTO (não afirme; conte só o que se vê): ${asMe(s.unsure)}`);
    for (const r of s.reveals) if (r.page > to) lines.push(`  NÃO CONTE AINDA (só aparece na página ${r.page}): ${asMe(r.what)}`);
      else if (r.page > from) lines.push(`  Virada da página ${r.page} (não conte nas partes de páginas anteriores): ${asMe(r.what)}`);
  }
  if (after) lines.push(`- DEPOIS ${tag(after)} (só para emendar bem; não conte): ${asMe(text(after.what, 160))}`);
  return `${lines.join('\n')}\n`;
}

interface Saved { v: string; windows: Record<string, unknown[]> }
const fileOf = (id: string) => path.join(projectDir(id), '.progress', 'cenas.json');
function load(id: string): Saved {
  try {
    const s = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')) as Saved;
    if (s.v === VERSION && s.windows) return s;
  } catch {
    /* primeira vez */
  }
  return { v: VERSION, windows: {} };
}

export interface ScenePage { no: number; line: string }

/** Páginas com história, em texto, para a chamada das cenas. `from` = primeira página que interessa. */
export function scenePages(p: Pick<StudioProject, 'pages'>, notes: Record<string, PageNote>, ids: ReadonlySet<string>): ScenePage[] {
  return p.pages.flatMap((pg, i) => {
    const n = notes[pg.id];
    if (!ids.has(pg.id) || !n || n.empty) return [];
    const t = pageText(n).replace(/\n/g, ' / ');
    return t ? [{ no: i + 1, line: `p${i + 1} [${pg.chapter}] ${text(t, PAGE_CHARS)}` }] : [];
  });
}

/** Quantas páginas, a partir de `at`, cabem numa chamada (pelo menos uma). */
export function windowEnd(pages: ScenePage[], at: number, max = WINDOW_CHARS): number {
  let end = at, size = 0;
  while (end < pages.length && (end === at || size + pages[end].line.length <= max)) size += pages[end++].line.length + 1;
  return end;
}

/**
 * Entende as páginas em cenas completas. Nunca derruba o roteiro: janela que falhar fica sem cena (o redator segue só com as
 * páginas, como antes).
 */
export async function buildScenes(p: StudioProject, notes: Record<string, PageNote>, ids: ReadonlySet<string>, extra: string, llm: LLMProvider, ctx: JobCtx): Promise<Scene[]> {
  const pages = scenePages(p, notes, ids);
  if (!pages.length) return [];
  const saved = load(p.id);
  fs.mkdirSync(path.dirname(fileOf(p.id)), { recursive: true });
  const used: Record<string, unknown[]> = {};
  const scenes: Scene[] = [];
  let calls = 0;
  for (let at = 0; at < pages.length; ) {
    if (ctx.signal?.aborted) throw new Error('Cancelado');
    const end = windowEnd(pages, at);
    const list = pages.slice(at, end);
    const body = list.map((x) => x.line).join('\n');
    const key = crypto.createHash('sha1').update(body).digest('hex').slice(0, 16);
    const first = list[0].no, last = list.at(-1)!.no;
    ctx.progress(at / pages.length, `Entendendo as cenas (página ${first} a ${last} de ${pages.at(-1)!.no})`);
    let got = cleanScenes(saved.windows[key], first, last);
    if (!got.length) {
      try {
        calls++;
        const prev = scenes.slice(-2).map((s) => `- páginas ${s.from} a ${s.to}: ${s.outcome || s.what}`).join('\n');
        const raw = await llm.complete({
          system: SYSTEM,
          prompt: `${extra}${prev ? `CENAS ANTERIORES (já fechadas):\n${prev}\n` : ''}${end < pages.length ? 'A história continua depois destas páginas: a última cena pode ficar sem desfecho.\n' : ''}ANOTAÇÕES DAS PÁGINAS ${first} a ${last}:\n${body}`,
          maxTokens: 8000,
          temperature: 0.2, // sem tier: é o entendimento da história, vai no Sonnet
          signal: ctx.signal,
        });
        const answer = (extractJson(raw) as { scenes?: unknown[] }).scenes ?? [];
        got = cleanScenes(answer, first, last);
        if (!got.length) throw new Error('resposta sem cenas');
        saved.windows[key] = answer;
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        ctx.log(`Cenas das páginas ${first} a ${last} não saíram (${(e as Error).message.slice(0, 140)}); esse trecho segue só com as notas das páginas`);
        at = end;
        continue;
      }
    }
    used[key] = saved.windows[key];
    writeJsonAtomic(fileOf(p.id), { v: VERSION, windows: { ...saved.windows, ...used } });
    // a última cena pode continuar na próxima janela: reabre dela (a não ser que ela seja a janela inteira)
    const tail = got.at(-1)!;
    if (end < pages.length && got.length > 1) {
      scenes.push(...got.slice(0, -1));
      at = pages.findIndex((x) => x.no >= tail.from);
    } else {
      scenes.push(...got);
      at = end;
    }
  }
  if (scenes.length) {
    writeJsonAtomic(fileOf(p.id), { v: VERSION, windows: used }); // sai o que não vale mais
    const chOf = (no: number) => p.pages[no - 1]?.chapter;
    const cross = scenes.filter((s) => chOf(s.from) !== chOf(s.to)).length;
    ctx.log(`Cenas entendidas antes de narrar: ${scenes.length} (${cross} atravessam capítulos)${calls ? ` · ${calls} chamada(s) só de texto` : ' · reaproveitadas, sem gastar IA'}`);
  }
  return scenes;
}
