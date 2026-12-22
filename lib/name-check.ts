/**
 * Conferência de nomes DEPOIS do mapa da obra e antes da primeira frase do roteiro:
 *  - looseNames: acha, por código, quem ainda está como descrição solta e as contradições ("Nari:" fala, mas a lista de
 *    personagens da página diz "menina de cabelo castanho"). Só aponta: contradição pode ser legítima, nunca vira troca sozinha;
 *  - recheckByImage: os casos que o texto não resolve voltam à imagem, ao lado dos retratos, com teto de chamadas;
 *  - checkNames: junta tudo e escreve o placar no log.
 * Trabalha em CÓPIAS das notas (page-notes.json não muda); as respostas da imagem ficam em .progress/nomes-imagem.json.
 * MANGA_NOMES_IMG = teto de chamadas com imagem (padrão 4; 0 desliga).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LLMImage, LLMProvider } from '@clipper/ai-providers';
import { extractJson } from '@clipper/editing-planner';
import { applyRule, keyOf, portraitLegend, portraitSheet, wordRe } from './cast-sheet';
import type { JobCtx } from './jobs';
import { writeJsonAtomic } from './json-file';
import { castShort, pageParts, type CharacterEntry, type PageNote } from './page-notes';
import { resolveSpeakers } from './speaker-pass';
import { mapNote, type StoryMap } from './story-map';
import { projectDir } from './store';
import type { StudioProject } from './types';

type Notes = Record<string, PageNote>;
type Pages = Pick<StudioProject, 'pages'>;
const PAGES_PER_CALL = 5;
/** Até quantas páginas antes ou depois alguém da ficha conta como "por perto". */
const NEAR = 8;
const fold = (s: string) => keyOf(s.replace(/^(o|a|os|as|um|uma)\s+/i, ''));
/** Uma pessoa ou criatura descrita pela aparência (plural e papel puro, como "guarda", ficam de fora: são figurantes). */
const DESCRIBED = /^(?:[oa]\s+)?(homem|mulher|menin[oa]|garot[oa]|rapaz|mo[cç][oa]|jovem|pessoa|figura|silhueta|crian[cç]a|mascarad[oa]|criatura|criaturinha|bichinho|ave|avezinha)(\s|-|$)/i;

export interface LooseName {
  page: number;
  pageId: string;
  label: string;
  /** Nome que fala ou aparece nos quadros desta página sem estar na lista de personagens dela. */
  clash?: string;
  /** Prioridade para a conferência pela imagem. */
  score: number;
}

export function looseNames(p: Pages, notes: Notes, cast: CharacterEntry[], map: StoryMap): LooseName[] {
  const short = cast.map((c) => castShort(c));
  const castKeys = new Set(cast.flatMap((c) => [c.name, castShort(c), ...(c.aliases ?? [])]).map(fold));
  // papel fixo do mapa ("o diretor") não é solto; o papel de quem já teve o nome revelado é
  const role = (label: string, no: number) => map.entities.some((e) => fold(e.name) === fold(label) && !(e.renamed && no >= e.renamed.de));
  const on = p.pages.map((pg) => new Set((notes[pg.id]?.characters ?? []).map(fold)));
  const out: LooseName[] = [];
  p.pages.forEach((pg, i) => {
    const n = notes[pg.id];
    if (!n || n.empty) return;
    const speakers = new Set(n.dialogue.split('\n').map((l) => fold(l.slice(0, Math.max(0, l.indexOf(':'))).replace(/\s*\(.*?\)/g, ''))));
    const clash = short.find((s) => !on[i].has(fold(s)) && (speakers.has(fold(s)) || n.panels.some((q) => wordRe(s).test(q.what))));
    // alguém da ficha nas páginas vizinhas e ausente nesta: é quem a descrição pode ser
    const near = short.some((s) => !on[i].has(fold(s)) && Array.from({ length: 2 * NEAR + 1 }, (_, k) => i - NEAR + k).some((k) => on[k]?.has(fold(s))));
    for (const label of n.characters) {
      if (castKeys.has(fold(label)) || role(label, i + 1) || !DESCRIBED.test(label)) continue;
      if (!clash && !near) continue;
      out.push({ page: i + 1, pageId: pg.id, label, ...(clash ? { clash } : {}), score: (clash ? 3 : 0) + (near ? 1 : 0) + (speakers.has(fold(label)) ? 2 : 0) });
    }
  });
  return out;
}

const SYSTEM = `Você confere QUEM É uma pessoa ou criatura em páginas de mangá/manhwa. A leitura deixou uma descrição no lugar do nome. Recebe a lista fechada de personagens (letra | nome | aparência), as páginas em imagem (com o selo PAG n) e as descrições numeradas a conferir. Pode vir por último uma folha de retratos com nomes.
Para cada número, ache na página a figura descrita e compare cabelo, rosto, porte, idade e traço fixo com a lista e os retratos. Roupa muda e não é prova; mesma cor de cabelo sozinha também não. Use "z" se for outra pessoa, se não estiver na lista ou se não der para ver. Errar um nome é pior que deixar sem nome.
Confiança de 1 a 5: 5 = o traço fixo bate e se vê bem; 4 = muito provável; 3 ou menos = palpite.
Responda SOMENTE JSON: {"r":[[número,"letra",confiança],...]} com uma linha para cada número.`;

interface Verdict { letter: string; conf: number }
/** Resposta da IA → item → nome. Só confiança 4-5, letra da lista e nome que ainda não está na página (ninguém aparece duas vezes). */
export function pickNames(raw: unknown, items: LooseName[], names: string[], notes: Notes): Map<LooseName, string> {
  const out = new Map<LooseName, string>();
  const rows = (raw as { r?: unknown })?.r;
  const taken = new Set<string>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!Array.isArray(row)) continue;
    const it = items[Number(String(row[0]).replace(/\D/g, '')) - 1];
    const v: Verdict = { letter: String(row[1] ?? '').trim().toLowerCase(), conf: Number(row[2]) || 0 };
    const name = v.letter.length === 1 ? names[v.letter.charCodeAt(0) - 97] : undefined;
    if (!it || !name || v.letter === 'z' || v.conf < 4 || out.has(it)) continue;
    const slot = `${it.pageId}|${fold(name)}`;
    if (taken.has(slot) || notes[it.pageId]?.characters.some((c) => fold(c) === fold(name))) continue;
    taken.add(slot);
    out.set(it, name);
  }
  return out;
}

const keyFor = (p: Pages, x: LooseName) => `${x.pageId}|${p.pages[x.page - 1]?.file ?? ''}|${x.label}`;

/** Confere pela imagem os casos mais suspeitos e troca nas cópias. Devolve quantos ganharam nome. */
export async function recheckByImage(p: StudioProject, notes: Notes, cast: CharacterEntry[], map: StoryMap, loose: LooseName[], llm: LLMProvider, ctx: JobCtx): Promise<number> {
  const env = Number(process.env.MANGA_NOMES_IMG ?? 4);
  const max = Number.isFinite(env) && env >= 0 ? Math.floor(env) : 4;
  const file = path.join(projectDir(p.id), '.progress', 'nomes-imagem.json');
  let saved: Record<string, string> = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>;
  } catch {
    /* primeira vez */
  }
  let named = 0;
  const use = (x: LooseName, name: string) => {
    // nome que a história só revela depois: nesta página vale o papel do mapa
    const e = map.entities.find((m) => m.renamed && fold(m.renamed.as) === fold(name) && x.page < m.renamed.de);
    if (notes[x.pageId] && applyRule(notes[x.pageId], x.label, e ? e.name : name)) named++;
  };
  const ask: LooseName[] = [];
  for (const x of loose) {
    const old = saved[keyFor(p, x)];
    if (old === undefined) ask.push(x);
    else if (old && !notes[x.pageId].characters.some((c) => fold(c) === fold(old))) use(x, old);
  }
  if (!max || !llm.supportsImages || !ask.length) return named;
  // páginas mais suspeitas primeiro, até o teto; dentro da chamada, em ordem de leitura
  const byPage = new Map<string, LooseName[]>();
  for (const x of [...ask].sort((a, b) => b.score - a.score || a.page - b.page)) byPage.set(x.pageId, [...(byPage.get(x.pageId) ?? []), x]);
  const groups = [...byPage.values()].slice(0, max * PAGES_PER_CALL).sort((a, b) => a[0].page - b[0].page);
  if (byPage.size > groups.length) ctx.log(`Nomes pela imagem: ${byPage.size} página(s) com dúvida, conferindo as ${groups.length} mais suspeitas (teto de ${max} chamada(s))`);
  const list = cast.slice(0, 25);
  const names = list.map((c) => castShort(c));
  const table = list.map((c, i) => `${String.fromCharCode(97 + i)} | ${names[i]} | ${(c.look ?? '').slice(0, 140)}`).join('\n');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-nomes-'));
  try {
    const refs = await portraitSheet(p, notes, cast, tmp);
    for (let at = 0; at < groups.length; at += PAGES_PER_CALL) {
      if (ctx.signal?.aborted) throw new Error('Cancelado');
      const part = groups.slice(at, at + PAGES_PER_CALL);
      const items = part.flat();
      try {
        const images: LLMImage[] = [];
        for (const g of part) for (const im of await pageParts(p, p.pages[g[0].page - 1], g[0].page, tmp, true, true)) images.push(im.image);
        const lines = items.map((x, i) => `${i + 1}. página ${x.page}: "${x.label}" — ${notes[x.pageId].events.slice(0, 220)}`).join('\n');
        const raw = await llm.complete({
          system: SYSTEM,
          prompt: `Personagens:\n${table}\nz | outra pessoa / não dá para saber\n\nConferir:\n${lines}${refs ? portraitLegend(images.length + 1, refs.names) : ''}`,
          images: refs ? [...images, refs.image] : images,
          maxTokens: 200 + items.length * 20,
          temperature: 0,
          signal: ctx.signal,
        });
        const out = extractJson(raw);
        if (!Array.isArray((out as { r?: unknown })?.r)) throw new Error('resposta sem "r"');
        const got = pickNames(out, items, names, notes);
        for (const x of items) {
          saved[keyFor(p, x)] = got.get(x) ?? '';
          if (got.has(x)) use(x, got.get(x)!);
        }
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        ctx.log(`Nomes pela imagem: um grupo não saiu (${(e as Error).message.slice(0, 120)}); fica como estava`);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, saved);
  }
  return named;
}

/** Placar curto para o log: o que ainda está sem nome certo antes de escrever. */
export function nameScore(p: Pages, notes: Notes, loose: LooseName[]): string {
  let lines = 0, vague = 0;
  for (const pg of p.pages)
    for (const l of notes[pg.id]?.dialogue.split('\n') ?? []) {
      const k = l.indexOf(':');
      if (k < 1 || k > 90) continue;
      lines++;
      if (/^(ele|ela|eles|elas|voz)\b/i.test(l.trim())) vague++;
    }
  const clash = loose.filter((x) => x.clash);
  const show = clash.slice(0, 8).map((x) => `p${x.page} "${x.label}" x ${x.clash}`).join('; ');
  return `Placar de nomes: ${loose.length} descrição(ões) que podem ser alguém da ficha · ${clash.length} contradição(ões)${show ? ` (${show})` : ''} · ${vague} de ${lines} fala(s) sem dono`;
}

/** Notas (cópias) prontas para o redator: nomes do mapa, falantes de novo onde o mapa ajudou e os casos duvidosos vistos na imagem. */
export async function checkNames(p: StudioProject, raw: Notes, cast: CharacterEntry[], map: StoryMap, me: string | undefined, llm: LLMProvider, ctx: JobCtx): Promise<Notes> {
  const notes: Notes = {};
  const helped = new Set<string>();
  p.pages.forEach((pg, i) => {
    const n = raw[pg.id];
    if (!n) return;
    const m = mapNote(n, map, i + 1, me);
    notes[pg.id] = m === n ? structuredClone(n) : m;
    if (m !== n && JSON.stringify(m) !== JSON.stringify(n)) helped.add(pg.id);
  });
  if (!map.entities.length) return notes;
  try {
    const seen = await recheckByImage(p, notes, cast, map, looseNames(p, notes, cast, map), llm, ctx);
    if (seen) ctx.log(`Nomes pela imagem: ${seen} descrição(ões) ganharam nome`);
    await resolveSpeakers(p, llm, ctx, { notes, only: helped });
  } catch (e) {
    if (ctx.signal?.aborted) throw e;
    ctx.log(`Conferência de nomes parou (${(e as Error).message.slice(0, 140)}); o roteiro segue com o que já foi conferido`);
  }
  ctx.log(nameScore(p, notes, looseNames(p, notes, cast, map)));
  return notes;
}
