// MAPA DA OBRA: antes de escrever a primeira frase, a IA olha TODOS os capítulos importados (já em texto) e responde: quem é
// cada pessoa e criatura, com que nome chamar em cada trecho, o que já se sabe em cada página e o que ainda é segredo.
// Era a falta disto que fazia a mesma ave virar "Fênix" no meio do vídeo e o narrador contar a si mesmo como "a criatura branca".
// Só texto, em janelas que carregam o mapa anterior; cada ligação "rótulo = personagem" precisa de página de prova, e o código
// joga fora a que não confere. Fica em <projeto>/.progress/mapa.json e serve também para as etapas que mexem no texto depois
// (polir, costura de partes apagadas, encurtar).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { LLMProvider } from '@clipper/ai-providers';
import { extractJson } from '@clipper/editing-planner';
import { applyRule, swapLabel } from './cast-sheet';
import type { JobCtx } from './jobs';
import { writeJsonAtomic } from './json-file';
import type { CharacterEntry, PageNote } from './page-notes';
import { sceneBrief, type Scene } from './scenes';
import { projectDir } from './store';
import type { StudioProject } from './types';

export interface MapEntity {
  /** Nome ou papel simples ("a ave"), sempre o mesmo na narração. */
  name: string;
  /** O protagonista (na narração, "eu"). */
  me?: boolean;
  /** Quem é, do jeito que se sabe na primeira aparição (sem adiantar nada). */
  who: string;
  /** Rótulos das notas que são esta mesma pessoa/criatura, com a página que prova. */
  labels: { label: string; de: number; ate: number; ev: number }[];
  /** Identidade revelada depois: a partir da página `de`, chama-se `as`. */
  renamed?: { de: number; as: string };
  /** O que só se descobre depois, com a página. */
  later: { page: number; what: string }[];
}
export interface StoryMap {
  entities: MapEntity[];
  /** O fio da história: acontecimentos que mudam algo, em ordem. */
  facts: { page: number; what: string }[];
}

const VERSION = 'mapa-v1';
const WINDOW = 60_000;
export const EMPTY_MAP: StoryMap = { entities: [], facts: [] };

const SYSTEM = `Você é o roteirista-chefe de um canal de resumos de mangá/manhwa. Antes de alguém narrar, você estuda a obra INTEIRA e monta o MAPA: quem é cada pessoa e criatura e qual é o fio da história. Quem narra vê poucas páginas por vez e confia no seu mapa.
Você recebe as cenas em ordem e os rótulos que a leitura usou (rótulo | páginas | o que aparece). A leitura via poucas páginas por vez: a mesma criatura pode ter vários rótulos, e um rótulo pode estar errado. Quando vier "MAPA ATÉ AQUI", atualize-o: devolva o mapa completo, já corrigido pelo que você leu agora.

NUNCA DEDUZA. Só ligue um rótulo a alguém com prova nas anotações: a mesma criatura continua na página seguinte, alguém diz quem é, a transformação é mostrada, a cena só tem aquela possibilidade. Parecer, ter o mesmo poder ou a mesma cor NÃO é prova. Sem prova, são dois.
- "entities": o protagonista primeiro ("me":true) e quem importa ou aparece em mais de uma página, até 60. Figurante de uma página só não entra.
  "name": o nome próprio que as anotações usam; sem nome, um papel simples e curto ("a ave", "o diretor"), nunca roupa ou cor de cabelo. UM nome só, do começo ao fim.
  "who": quem é e a relação com o protagonista, até 20 palavras, SÓ com o que se sabe quando aparece pela primeira vez.
  "labels": os outros rótulos que são esta mesma pessoa ou criatura: {"label":"rótulo exato","de":página,"ate":página,"ev":página que prova}. Depois que um nome é dito, a mesma pessoa costuma voltar como descrição ("menina de cabelo castanho", "garoto-ave") nas cenas seguintes: compare com a FICHA e com quem está na cena e ligue todas. Parente com o mesmo sobrenome é OUTRA pessoa. Se um rótulo serve a dois seres ("a ave" pequena e "a ave" gigante), ligue só as páginas de cada um. O protagonista transformado, criança, de costas ou chamado de "aquilo" também é ele: procure esses rótulos com atenção.
  "renamed": só se a HISTÓRIA esconde quem é e revela depois: {"de":página da revelação,"as":"nome novo"}. Sem isso, omita.
  "later": o que só se descobre depois (morte, traição, origem, poder): [{"page":n,"what":"até 12 palavras"}], até 5.
- "facts": o fio da história em até 60 itens, em ordem: {"page":n,"what":"causa e consequência, até 18 palavras"}. Só o que muda algo.
Use só as anotações; a sinopse serve para grafia de nomes, não para completar o que falta.
Responda SOMENTE JSON: {"entities":[{"name":"...","me":true,"who":"...","labels":[{"label":"...","de":1,"ate":9,"ev":4}],"later":[{"page":30,"what":"..."}]}],"facts":[{"page":1,"what":"..."}]}`;

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^(o|a|os|as|um|uma)\s+/, '').trim();
const str = (v: unknown, max: number) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : `${s.slice(0, Math.max(1, s.lastIndexOf(' ', max)))}…`;
};
const int = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);
const GENERIC = /^(ele|ela|eles|elas|voz.*|algu[eé]m|figurantes?|narra.*|legenda|sistema|todos|homem|mulher|monstros?|criaturas?|guarda|cientista|pesquisador|ca[cç]ador)$/i;
/** Rótulo genérico serve a várias pessoas: só vale num trecho curto. */
const GENERIC_SPAN = 12;
/** Papel que é o nome de OUTRO do mapa ("a ave" pequena x "a ave" gigante): só vale com páginas ditas e trecho limitado. */
const SHARED_SPAN = 60;

type Pages = Pick<StudioProject, 'pages'>;
type Notes = Record<string, PageNote>;
const rawText = (n: PageNote | undefined) => (n && !n.empty ? fold([n.events, n.dialogue, n.characters.join(' | '), n.scene?.who ?? '', n.scene?.result ?? '', ...n.panels.map((q) => q.what)].join(' | ')) : '');

/** Resposta da IA → mapa que confere com as notas; o que não tem prova sai (e volta em `dropped`, para o log). */
export function cleanMap(raw: unknown, p: Pages, notes: Notes, cast: CharacterEntry[] = []): { map: StoryMap; dropped: string[] } {
  const r = (raw ?? {}) as { entities?: unknown; facts?: unknown };
  const last = p.pages.length;
  const text = p.pages.map((pg) => rawText(notes[pg.id]));
  const has = (label: string, de: number, ate: number) => text.slice(de - 1, ate).some((t) => t.includes(fold(label)));
  const dropped: string[] = [];
  const known = new Set(cast.flatMap((c) => [c.name, c.short ?? '', ...(c.aliases ?? [])]).filter(Boolean).map(fold));
  const realName = (n: string) => known.has(fold(n)) || !/^\p{Lu}/u.test(n) || has(n, 1, last);
  const entities: MapEntity[] = [];
  const list = (Array.isArray(r.entities) ? r.entities : []) as Record<string, unknown>[];
  const names = new Set(list.map((e) => fold(String(e?.name ?? ''))).filter(Boolean));
  for (const e of list) {
    const name = str(e?.name, 40);
    if (!name || entities.some((x) => fold(x.name) === fold(name))) continue;
    if (!realName(name)) {
      dropped.push(`${name} (nome que nenhuma página usa)`);
      continue;
    }
    const labels: MapEntity['labels'] = [];
    for (const l of (Array.isArray(e.labels) ? e.labels : []) as Record<string, unknown>[]) {
      const label = str(l?.label, 60);
      if (!label || fold(label) === fold(name)) continue;
      const de = Math.max(1, int(l.de) || 1), ate = Math.min(last, int(l.ate) || last), ev = int(l.ev);
      const shared = /^\p{Ll}/u.test(label) && !known.has(fold(label)) && int(l.de) > 0 && int(l.ate) > 0 && ate - de <= SHARED_SPAN;
      const why = names.has(fold(label)) && !shared ? 'é outro personagem do mapa'
        : ev < 1 || ev > last ? 'sem página de prova'
        : de > ate || !has(label, de, ate) ? 'não aparece nessas páginas'
        : GENERIC.test(fold(label)) && ate - de > GENERIC_SPAN ? 'rótulo genérico em trecho longo'
        : '';
      if (why) dropped.push(`"${label}" = ${name} (${why})`);
      else labels.push({ label, de, ate, ev });
    }
    const ren = e.renamed as Record<string, unknown> | undefined;
    const as = str(ren?.as, 40), at = int(ren?.de);
    const renamed = as && at > 1 && at <= last && fold(as) !== fold(name) && realName(as) ? { de: at, as } : undefined;
    entities.push({
      name, who: str(e.who, 180), labels,
      ...(e.me === true && !entities.some((x) => x.me) ? { me: true } : {}),
      ...(renamed ? { renamed } : {}),
      later: ((Array.isArray(e.later) ? e.later : []) as Record<string, unknown>[]).map((x) => ({ page: int(x?.page), what: str(x?.what, 120) })).filter((x) => x.what && x.page >= 1 && x.page <= last).sort((a, b) => a.page - b.page).slice(0, 5),
    });
  }
  const facts = ((Array.isArray(r.facts) ? r.facts : []) as Record<string, unknown>[]).map((x) => ({ page: int(x?.page), what: str(x?.what, 170) })).filter((x) => x.what && x.page >= 1 && x.page <= last).sort((a, b) => a.page - b.page).slice(0, 80);
  return { map: { entities, facts }, dropped };
}

/** Como chamar na página `no`. */
export const callName = (e: MapEntity, no: number) => (e.renamed && no >= e.renamed.de ? e.renamed.as : e.name);

/**
 * Depois que o nome é revelado, o papel antigo ("a ave") também vira o nome ("Fulana"). Para na primeira página de outro ser que
 * divide o papel ("a ave azul", ou um rótulo igual em outro personagem): dali em diante o papel é ambíguo e fica como está.
 */
export function settleNames(map: StoryMap, p: Pages, notes: Notes): StoryMap {
  const text = p.pages.map((pg) => rawText(notes[pg.id]));
  return {
    ...map,
    entities: map.entities.map((e) => {
      if (!e.renamed || /^\p{Lu}/u.test(e.name)) return e;
      const role = fold(e.name);
      let end = p.pages.length;
      for (const o of map.entities) {
        if (o === e) continue;
        for (const l of o.labels) if (fold(l.label) === role && l.ate >= e.renamed.de) end = Math.min(end, l.de - 1);
        if (!fold(o.name).startsWith(`${role} `)) continue;
        const at = text.findIndex((t, i) => i + 1 >= e.renamed!.de && t.includes(fold(o.name)));
        if (at >= 0) end = Math.min(end, at);
      }
      return end < e.renamed.de ? e : { ...e, labels: [...e.labels, { label: e.name, de: e.renamed.de, ate: end, ev: e.renamed.de }] };
    }),
  };
}

/** Cópia da nota com cada rótulo trocado pelo nome do mapa (não grava nada). `me` = nome curto do protagonista na ficha. */
export function mapNote(n: PageNote, map: StoryMap, no: number, me?: string): PageNote {
  const hits = map.entities.flatMap((e) => e.labels.filter((l) => no >= l.de && no <= l.ate).map((l) => ({ from: l.label, to: e.me && me ? me : callName(e, no) })));
  if (!hits.length) return n;
  const c = structuredClone(n);
  // rótulo mais comprido primeiro: "Ave branca" antes de "Ave"
  for (const h of hits.sort((a, b) => b.from.length - a.from.length)) applyRule(c, h.from, h.to);
  return c;
}

/** Mesma troca num texto solto (cenas), só com rótulos que valem em todo o trecho e não são palavra comum. */
export function mapText(t: string, map: StoryMap, from: number, to: number, me?: string): string {
  const hits = map.entities.flatMap((e) => e.labels.filter((l) => (fold(l.label) === fold(e.name) ? l.de <= from && l.ate >= to : l.ate >= from && l.de <= to) && !GENERIC.test(fold(l.label)) && l.label.length >= 4).map((l) => ({ from: l.label, to: e.me && me ? me : callName(e, from) })));
  return hits.sort((a, b) => b.from.length - a.from.length).reduce((s, h) => swapLabel(s, h.from, h.to, 'giu'), t);
}

/** Quem aparece nas páginas `from`..`to`, o que já se sabe e o que ainda não pode ser contado. */
export function mapBrief(map: StoryMap, p: Pages, notes: Notes, from: number, to: number, asMe: (t: string) => string = (t) => t): string {
  if (!map.entities.length) return '';
  const here = p.pages.slice(from - 1, to).map((pg) => rawText(notes[pg.id])).join(' | ');
  const on = map.entities.filter((e) => e.me || here.includes(fold(callName(e, from))) || here.includes(fold(e.name)) || e.labels.some((l) => l.ate >= from && l.de <= to));
  const lines = ['QUEM É QUEM NESTAS PÁGINAS (conferido na obra inteira; chame cada um só por este nome):'];
  for (const e of on.slice(0, 16)) {
    const past = e.later.filter((x) => x.page < from).slice(-3).map((x) => x.what);
    const now = e.later.filter((x) => x.page >= from && x.page <= to);
    const next = e.later.find((x) => x.page > to);
    const secret = e.renamed && e.renamed.de > to ? ` Quem é de verdade só se revela na página ${e.renamed.de}: NÃO CONTE.` : e.renamed && e.renamed.de >= from ? ` Na página ${e.renamed.de} se revela que é ${e.renamed.as}: ligue os dois nomes numa frase.` : '';
    lines.push(`- ${e.me ? 'EU, o narrador' : callName(e, from)}: ${asMe(e.who)}${past.length ? ` Já se sabe: ${asMe(past.join('; '))}.` : ''}${now.map((x) => ` Página ${x.page}: ${asMe(x.what)}.`).join('')}${next ? ` NÃO CONTE AINDA (página ${next.page}): ${asMe(next.what)}.` : ''}${secret}`);
  }
  const past = map.facts.filter((f) => f.page < from).slice(-10);
  if (past.length) lines.push(`O QUE JÁ ACONTECEU (para ligar causa e consequência; não reconte): ${past.map((f) => asMe(f.what)).join(' → ')}`);
  return `${lines.join('\n')}\n`;
}

/** Nome revelado mais adiante usado antes da hora no texto da página `no`. */
export function earlyName(map: StoryMap, text: string, no: number): string {
  const t = ` ${fold(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const hit = map.entities.find((e) => e.renamed && no < e.renamed.de && t.includes(` ${fold(e.renamed.as)} `));
  return hit ? `⚠ NOME ANTES DA HORA (até a página ${hit.renamed!.de - 1} chame de "${hit.name}")` : '';
}

const ranges = (nos: number[]) => {
  const out: string[] = [];
  for (let i = 0; i < nos.length; ) {
    let j = i;
    while (j + 1 < nos.length && nos[j + 1] === nos[j] + 1) j++;
    out.push(i === j ? `${nos[i]}` : `${nos[i]}-${nos[j]}`);
    i = j + 1;
  }
  return out.length > 12 ? `${out.slice(0, 12).join(',')}… (${nos.length} páginas)` : out.join(',');
};

/** Rótulos usados nas notas das páginas `from`..`to`, com exemplos do que acontece nelas. */
export function labelLines(p: Pages, notes: Notes, from: number, to: number): string[] {
  const by = new Map<string, { label: string; nos: number[] }>();
  p.pages.slice(from - 1, to).forEach((pg, k) => {
    const n = notes[pg.id];
    if (!n || n.empty) return;
    for (const c of n.characters) {
      const e = by.get(fold(c)) ?? { label: c, nos: [] };
      if (e.nos.at(-1) !== from + k) e.nos.push(from + k);
      by.set(fold(c), e);
    }
  });
  return [...by.values()].filter((e) => e.label.trim()).map((e) => {
    // rótulo raro é o que mais engana: vai com mais exemplos
    const pick = e.nos.length <= 3 ? e.nos : [e.nos[0], e.nos.at(-1)!];
    return `${e.label} | ${ranges(e.nos)} | ${pick.map((no) => `p${no}: ${str(notes[p.pages[no - 1].id].events, 200)}`).join(' / ')}`;
  });
}

const sceneLine = (s: Scene) => `p${s.from}-${s.to}${s.time ? ` (${s.time})` : ''}: ${s.what}${s.outcome ? ` DESFECHO: ${s.outcome}` : ''}${s.unsure ? ` INCERTO: ${s.unsure}` : ''}`;

interface Saved { v: string; key: string; map: StoryMap; scenes: Scene[]; ids: string[] }
const fileOf = (id: string) => path.join(projectDir(id), '.progress', 'mapa.json');
function load(id: string): Saved | null {
  try {
    const s = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')) as Saved;
    return s.v === VERSION && s.map?.entities ? s : null;
  } catch {
    return null;
  }
}

/** Monta (ou reaproveita) o mapa. Nunca derruba o roteiro: se falhar, segue com as cenas e as notas, como antes. */
export async function buildStoryMap(p: StudioProject, notes: Notes, scenes: Scene[], cast: CharacterEntry[], extra: string, llm: LLMProvider, ctx: JobCtx): Promise<StoryMap> {
  if (!scenes.length) return EMPTY_MAP;
  const ids = p.pages.map((x) => x.id);
  const key = crypto.createHash('sha1').update(JSON.stringify([scenes, labelLines(p, notes, 1, p.pages.length)])).digest('hex').slice(0, 16);
  const saved = load(p.id);
  if (saved?.key === key) {
    ctx.log(`Mapa da obra: ${saved.map.entities.length} personagem(ns)/criatura(s), reaproveitado sem gastar IA`);
    return saved.map;
  }
  // janelas de cenas seguidas; cada uma recebe o mapa feito até ali
  const windows: Scene[][] = [];
  let size = 0;
  for (const s of scenes) {
    const cost = sceneLine(s).length + labelLines(p, notes, s.from, s.to).join('\n').length;
    if (!windows.length || size + cost > WINDOW) (windows.push([]), (size = 0));
    windows.at(-1)!.push(s);
    size += cost;
  }
  let map: StoryMap = EMPTY_MAP;
  const dropped = new Set<string>();
  let ok = 0;
  for (const [i, w] of windows.entries()) {
    if (ctx.signal?.aborted) throw new Error('Cancelado');
    const from = w[0].from, to = w.at(-1)!.to;
    ctx.progress(i / windows.length, `Montando o mapa da obra (páginas ${from} a ${to} de ${p.pages.length})`);
    const prompt = `${extra}${map.entities.length ? `MAPA ATÉ AQUI (devolva completo, atualizado):\n${JSON.stringify(map)}\n` : ''}CENAS:\n${w.map(sceneLine).join('\n')}\n\nRÓTULOS (rótulo | páginas | o que aparece):\n${labelLines(p, notes, from, to).join('\n')}`;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const raw = await llm.complete({ system: SYSTEM, prompt, maxTokens: 14_000, temperature: 0.1, signal: ctx.signal });
        const got = cleanMap(extractJson(raw), p, notes, cast);
        if (!got.map.entities.length) throw new Error('resposta sem personagens');
        got.dropped.forEach((d) => dropped.add(d));
        // o que a janela nova esqueceu continua valendo
        const lost = map.entities.filter((e) => !got.map.entities.some((g) => fold(g.name) === fold(e.name) || g.labels.some((l) => fold(l.label) === fold(e.name))));
        const firstNew = got.map.facts[0]?.page ?? from;
        map = { entities: [...got.map.entities, ...lost], facts: [...map.facts.filter((f) => f.page < firstNew), ...got.map.facts] };
        ok++;
        break;
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        if (attempt === 2) ctx.log(`Mapa da obra: páginas ${from} a ${to} não saíram (${(e as Error).message.slice(0, 140)}); esse trecho segue com as cenas`);
      }
    }
  }
  fs.mkdirSync(path.dirname(fileOf(p.id)), { recursive: true });
  // com janela faltando, a chave fica vazia: o próximo roteiro tenta de novo
  writeJsonAtomic(fileOf(p.id), { v: VERSION, key: ok === windows.length ? key : '', map, scenes, ids } satisfies Saved);
  const joined = map.entities.reduce((n, e) => n + e.labels.length, 0);
  ctx.log(`Mapa da obra: ${map.entities.length} personagem(ns)/criatura(s), ${joined} rótulo(s) ligados com página de prova, ${map.facts.length} acontecimento(s) no fio da história · ${windows.length} chamada(s) só de texto`);
  if (dropped.size) ctx.log(`Mapa da obra: ${dropped.size} ligação(ões) sem prova recusada(s): ${[...dropped].slice(0, 6).join('; ')}`);
  return map;
}

/** Números de página do momento em que o mapa foi feito → números de hoje (páginas apagadas ou inseridas depois). */
export function renumber(ids: string[], now: string[]): (n: number) => number {
  const at = new Map(now.map((id, i) => [id, i + 1]));
  return (n) => {
    for (let k = Math.min(n, ids.length); k >= 1; k--) if (at.has(ids[k - 1])) return at.get(ids[k - 1])!;
    return 1;
  };
}

/**
 * Contexto da história para quem mexe no texto DEPOIS do roteiro (polir, costurar, encurtar): quem é quem, a cena inteira e o
 * que ainda é segredo no trecho. '' quando o projeto ainda não tem mapa.
 */
export function storyContext(p: StudioProject, notes: Notes, pageIds: string[]): string {
  const s = load(p.id);
  const now = p.pages.map((x) => x.id);
  const nos = pageIds.map((id) => now.indexOf(id) + 1).filter((n) => n > 0);
  if (!s || !nos.length) return '';
  const f = renumber(s.ids, now);
  const map: StoryMap = {
    facts: s.map.facts.map((x) => ({ ...x, page: f(x.page) })),
    entities: s.map.entities.map((e) => ({
      ...e,
      labels: e.labels.map((l) => ({ ...l, de: f(l.de), ate: f(l.ate) })),
      later: e.later.map((x) => ({ ...x, page: f(x.page) })),
      ...(e.renamed ? { renamed: { ...e.renamed, de: f(e.renamed.de) } } : {}),
    })),
  };
  const scenes = s.scenes.map((x) => ({ ...x, from: f(x.from), to: f(x.to), reveals: x.reveals.map((r) => ({ ...r, page: f(r.page) })) }));
  const from = Math.min(...nos), to = Math.max(...nos);
  return mapBrief(map, p, notes, from, to) + sceneBrief(scenes, from, to);
}
