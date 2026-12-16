/**
 * Painel de nomes do editor: para a parte que está na tela, mostra quais nomes (ou descrições de figurante) a fala usa,
 * 5 sugestões da ficha de personagens e as DÚVIDAS (falante que a IA não soube dizer: de costas, voz de fora, confiança baixa).
 * A IA nunca chuta nome: o que ela não sabe vem para cá. O dono escolhe; a escolha vale para o capítulo ou só para a parte.
 *
 * Trocar o nome:
 *  - o editor troca o texto das partes (ele é o dono do estado); aqui o servidor guarda a escolha nas notas das páginas e na ficha
 *    (apelido → próximos capítulos já saem certos) e anota as partes para o ajuste de fluidez antes do render (smoothNames).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LLMProvider } from '@clipper/ai-providers';
import { applyRule, keyOf, portraitBank, sameName, wordRe } from './cast-sheet';
import { castShort, isProperName, readCast, readNotes, writeCast, writeNotes, type CharacterEntry } from './page-notes';
import { projectDir, readProject, updateProject } from './store';
import type { JobCtx } from './jobs';
import type { StudioProject } from './types';

const NARRATION = /^(narra|legenda|sistema|caixa|texto|placa|letreiro|som|sfx|onomatop|pensamento do narrador|t[ií]tulo|aviso|notifica|janela|mensagem)/i;
const VAGUE_LABEL = /^(ele|ela|voz|alguem|alguém|desconhecid|n[aã]o ident|fora d|silhueta|vulto)/i;

const fileOf = (id: string) => path.join(projectDir(id), '.progress', 'nomes-dono.json');
interface OwnerFile {
  /** partes com troca de nome ainda sem o ajuste de fluidez: id da parte → trocas */
  smooth: Record<string, { from: string; to: string; doubt?: string; subject?: boolean }[]>;
  picks: { from: string; to: string; scope: 'chapter' | 'part'; at: string }[];
}
const readOwner = (id: string): OwnerFile => {
  try {
    const v = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')) as OwnerFile;
    return { smooth: v.smooth ?? {}, picks: v.picks ?? [] };
  } catch {
    return { smooth: {}, picks: [] };
  }
};
const writeOwner = (id: string, o: OwnerFile) => {
  fs.mkdirSync(path.dirname(fileOf(id)), { recursive: true });
  fs.writeFileSync(fileOf(id), JSON.stringify(o, null, 1));
};


/** Termo genérico para alguém ("um homem de terno", "o rapaz de capuz", "a garota"): artigo + papel + detalhe de roupa/aparência. */
const GENERIC_NOUN = 'homem|homens|mulher|mulheres|rapaz|rapazes|garoto|garota|garotos|garotas|menino|menina|meninos|meninas|moça|moças|moço|jovem|jovens|senhor|senhora|velho|velha|idoso|idosa|criança|crianças|soldado|soldados|guarda|guardas|figura|pessoa|pessoas|sujeito|cara|estranho|estranha|desconhecido|desconhecida|cavaleiro|cavaleiros|capanga|capangas|cliente|clientes|aluno|aluna|estudante|empregado|empregada|garçom|garçonete|vendedor|vendedora|mercenário|mercenários|aventureiro|aventureira|aventureiros|monstro|criatura';
const GENERIC_RE = new RegExp(`(?<![\\p{L}\\p{N}'’-])(?:(?:um|uma|o|a|os|as|uns|umas|esse|essa|aquele|aquela|outro|outra)\\s+)?(?:${GENERIC_NOUN})(?:\\s+(?:de|com|em|sem|do|da)\\s+(?!(?:novo|nova|repente|volta|frente|pé|fato|que|quem)\\b)\\p{L}+(?:\\s+(?:de\\s+)?(?!(?:que|e|para|pra|no|na|ao|à|se|me|te)\\b)\\p{L}{3,})?)?(?![\\p{L}\\p{N}'’-])`, 'giu');

const TITLED_RE = /(?<![\p{L}\p{N}'’-])(?:Coronel|Capit[aã]o|Tenente|Sargento|General|Major|Cabo|Professor[a]?|Doutor[a]?|Mestre|Senhor[a]?|Sr\.?|Sra\.?|Rei|Rainha|Pr[ií]ncipe|Princesa|Lorde?|Lady|Chefe|Diretor[a]?|Presidente|Detetive|Agente)\s+\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’-]+)?/gu;

export interface NameMention {
  /** como aparece no texto da parte */
  label: string;
  kind: 'ficha' | 'descricao';
}
export interface NameDoubt {
  /** quem fala (rótulo vago) */
  label: string;
  /** a fala, para o dono reconhecer */
  text: string;
  candidates: string[];
}
export interface CastCard {
  name: string;
  role: string;
  look: string;
  protagonist: boolean;
  portrait?: string;
}
export interface NameReview {
  mentions: NameMention[];
  doubts: NameDoubt[];
  /** nomes da ficha por relevância para esta parte (o painel mostra 5, menos o nome atual) */
  pool: string[];
  /** quem a leitura viu nesta página mas a fala não cita pelo nome (o que a IA chamou de "soldado", "homem"...) */
  appears: { label: string; generic: boolean }[];
  cast: CastCard[];
  chapter: string;
  page: number;
}

const namesOf = (c: CharacterEntry) => [...new Set([castShort(c), c.name, ...(c.aliases ?? [])].map((n) => n.trim()).filter((n) => n.length >= 2))];

function roleOf(c: CharacterEntry): string {
  if (c.protagonist) return 'Protagonista';
  const look = (c.look ?? '').toLowerCase();
  if (/vil[aã]o|inimig|antagonista|rival/.test(look)) return 'Vilão / rival';
  if (/amig|companheir|aliad|irm[aã]o|irm[aã]\b|esposa|noiva|noivo|filh/.test(look)) return 'Aliado / família';
  return 'Personagem';
}

export function nameReview(p: StudioProject, shotId: string): NameReview | null {
  const shot = p.shots.find((s) => s.id === shotId);
  if (!shot) return null;
  const pageIdx = p.pages.findIndex((pg) => pg.id === shot.pageId);
  if (pageIdx < 0) return null;
  const pg = p.pages[pageIdx];
  const notes = readNotes(p.id);
  const cast = readCast(p.id).filter((c) => c.name && (c.protagonist || isProperName(c.name)));
  const note = notes[pg.id];
  const text = shot.text ?? '';

  const isCast = (l: string) => cast.find((c) => namesOf(c).some((n) => keyOf(n) === keyOf(l) || sameName(n, l)));

  // 1) nomes da ficha que aparecem no texto da parte
  const mentions: NameMention[] = [];
  const seen = new Set<string>();
  for (const c of cast) {
    for (const n of namesOf(c)) {
      if (n.length < 3 || seen.has(keyOf(n))) continue;
      if (wordRe(n, 'u').test(text)) {
        seen.add(keyOf(n));
        mentions.push({ label: n, kind: 'ficha' });
      }
    }
  }
  // 2) descrições/figurantes da página (rótulos fora da ficha) que a fala usa
  const labels = new Set<string>();
  for (let d = -1; d <= 1; d++) {
    const n = notes[p.pages[pageIdx + d]?.id ?? ''];
    if (!n || n.empty) continue;
    n.characters.forEach((c) => labels.add(c.replace(/\s*\(.*?\)\s*/g, '').trim()));
    for (const l of n.dialogue.split('\n')) {
      const k = l.indexOf(':');
      if (k > 0 && k < 41) labels.add(l.slice(0, k).replace(/\s*\(.*?\)\s*/g, '').trim());
    }
  }
  for (const l of labels) {
    if (l.length < 4 || NARRATION.test(l) || isCast(l) || seen.has(keyOf(l)) || VAGUE_LABEL.test(l)) continue;
    if (wordRe(l, 'iu').test(text)) {
      seen.add(keyOf(l));
      mentions.push({ label: l, kind: 'descricao' });
    }
  }

  // 3) termos genéricos no próprio texto ("um homem de terno"), mesmo sem rótulo nas notas
  for (const m of text.matchAll(GENERIC_RE)) {
    const label = m[0].trim();
    if (seen.has(keyOf(label))) continue;
    seen.add(keyOf(label));
    mentions.push({ label, kind: 'descricao' });
  }

  // nome com título que a própria fala usa e a ficha escreve diferente ("Coronel Yanggi" x "Jo Ang-gi")
  for (const m of text.matchAll(TITLED_RE)) {
    const label = m[0].trim();
    if (seen.has(keyOf(label))) continue;
    seen.add(keyOf(label));
    mentions.push({ label, kind: 'ficha' });
  }
  for (let k = mentions.length - 1; k >= 0; k--) {
    const l = mentions[k].label.toLowerCase();
    if (mentions.some((o, m) => m !== k && o.label.length > l.length && o.label.toLowerCase().includes(l))) mentions.splice(k, 1);
  }
  // nomes que as partes vizinhas usam (na grafia delas): quem acabou de aparecer no texto é o candidato mais provável
  const si = p.shots.findIndex((s) => s.id === shotId);
  const nearTexts: string[] = [];
  for (let d = 1; d <= 6; d++) for (const j of [si + d, si - d]) if (p.shots[j]?.text) nearTexts.push(p.shots[j].text);
  const fromText: string[] = [];
  for (const t of nearTexts) {
    for (const m of t.matchAll(TITLED_RE)) fromText.push(m[0].trim());
    for (const c of cast) if (namesOf(c).some((n) => n.length >= 3 && wordRe(n, 'u').test(t))) fromText.push(castShort(c));
  }
  // sugestões: quem está nesta página e nas vizinhas primeiro, depois o protagonista e o resto
  const near = [-2, -1, 0, 1, 2].flatMap((d) => notes[p.pages[pageIdx + d]?.id ?? '']?.characters ?? []);
  const nearCast = [...new Set(near.map((c) => isCast(c)).filter((c): c is CharacterEntry => !!c))];
  const ordered = [...nearCast, ...cast.filter((c) => c.protagonist), ...cast];
  const pool = [...new Set([...fromText, ...ordered.map((c) => castShort(c))])];

  // dúvidas: falas desta página sem falante certo + o que o passo de falantes deixou em aberto
  const doubts: NameDoubt[] = [];
  let unsure: { page: number; label: string; text: string; candidates: string[] }[] = [];
  try {
    unsure = (JSON.parse(fs.readFileSync(path.join(projectDir(p.id), '.progress', 'falantes.json'), 'utf8')).unsure ?? []) as typeof unsure;
  } catch {
    /* sem passo de falantes ainda */
  }
  for (const l of (note?.dialogue ?? '').split('\n')) {
    const k = l.indexOf(':');
    if (k <= 0 || k > 40) continue;
    const label = l.slice(0, k).replace(/\s*\(.*?\)\s*/g, '').trim();
    if (NARRATION.test(label) || !VAGUE_LABEL.test(label)) continue;
    const said = l.slice(k + 1).trim();
    if (said.replace(/[^\p{L}]/gu, '').length < 4) continue;
    const u = unsure.find((x) => x.page === pageIdx + 1 && x.text.slice(0, 40) === said.slice(0, 40));
    doubts.push({ label, text: said.slice(0, 160), candidates: [...new Set([...(u?.candidates ?? []), ...pool])].slice(0, 5) });
  }
  // protagonista que a leitura deixou só como "o protagonista" (costas, longe): se a ficha tem nome, vale confirmar
  const proto = cast.find((c) => c.protagonist);
  if (proto && /\bprotagonista\b/i.test(text) && !mentions.some((m) => m.label.toLowerCase() === 'protagonista')) {
    mentions.push({ label: 'protagonista', kind: 'descricao' });
  }

  const inText = (l: string) => wordRe(l, 'iu').test(text);
  const appears = (note?.characters ?? [])
    .map((c) => c.replace(/\s*\(.*?\)\s*/g, '').trim())
    .filter((c, i, a) => c && a.findIndex((x) => keyOf(x) === keyOf(c)) === i && !NARRATION.test(c) && !inText(c))
    .map((label) => ({ label, generic: !isCast(label) }))
    .slice(0, 8);

  const bank = new Map(portraitBank(p).map((b) => [b.key, b.key] as const));
  const card = (c: CharacterEntry): CastCard => {
    const key = [...namesOf(c)].map(keyOf).find((k) => bank.has(k));
    return { name: castShort(c), role: roleOf(c), look: (c.look ?? '').slice(0, 160), protagonist: !!c.protagonist, ...(key ? { portrait: key } : {}) };
  };
  const main = [...cast.filter((c) => c.protagonist), ...nearCast.filter((c) => !c.protagonist), ...cast.filter((c) => !c.protagonist && !nearCast.includes(c))].slice(0, 80);
  return { mentions, doubts, pool, appears, cast: main.map(card), chapter: pg.chapter, page: pageIdx + 1 };
}

export interface NamePick {
  from: string;
  to: string;
  scope: 'chapter' | 'part';
  shotId: string;
  /** partes cujo texto o editor trocou (ele quem troca; aqui só se registra) */
  shotIds: string[];
  /** quando a resposta é a uma dúvida de falante: a fala (para achar a linha nas notas) */
  doubtText?: string;
  /** o trecho não está no texto (sujeito oculto: "De punho fechado, me chamando de idiota"): o nome entra no ajuste do render */
  subject?: boolean;
}

/** Guarda a escolha do dono: notas das páginas, ficha (apelido/nome novo) e lista de partes para suavizar no render. */
export function applyNamePick(id: string, pick: NamePick): { pages: number; cast: 'apelido' | 'novo' | 'igual' } {
  const from = pick.from.trim(), to = pick.to.trim();
  const p = readProject(id);
  if (!p || !from || !to || keyOf(from) === keyOf(to)) return { pages: 0, cast: 'igual' };
  const shot = p.shots.find((s) => s.id === pick.shotId);
  const pg = p.pages.find((x) => x.id === shot?.pageId);
  const notes = readNotes(id);
  let pages = 0;
  const scope = pick.subject ? 'part' : pick.scope;
  const inScope = (pageId: string) => (scope === 'chapter' ? p.pages.find((x) => x.id === pageId)?.chapter === pg?.chapter : pageId === pg?.id);
  for (const page of p.pages) {
    const n = notes[page.id];
    if (!n || n.empty || !inScope(page.id)) continue;
    if (VAGUE_LABEL.test(from) && pick.doubtText) {
      // dúvida de falante: troca só a linha dessa fala (o rótulo "Ele" existe em várias)
      const dl = n.dialogue.split('\n');
      const i = dl.findIndex((l) => {
        const k = l.indexOf(':');
        return k > 0 && k < 41 && keyOf(l.slice(0, k).replace(/\s*\(.*?\)\s*/g, '')) === keyOf(from) && l.slice(k + 1).trim().startsWith(pick.doubtText!.slice(0, 40));
      });
      if (i >= 0) {
        dl[i] = `${to}:${dl[i].slice(dl[i].indexOf(':') + 1)}`;
        n.dialogue = dl.join('\n');
        if (!n.characters.some((c) => keyOf(c) === keyOf(to))) n.characters.push(to);
        pages++;
      }
    } else if (applyRule(n, from, to)) pages++;
  }
  if (pages) writeNotes(id, notes);

  // ficha: o nome escolhido vira apelido-destino; nome que a ficha não tem entra como personagem novo
  const cast = readCast(id);
  const target = cast.find((c) => namesOf(c).some((n) => keyOf(n) === keyOf(to) || sameName(n, to)));
  let castDone: 'apelido' | 'novo' | 'igual' = 'igual';
  if (target) {
    if (!pick.subject && !VAGUE_LABEL.test(from) && !namesOf(target).some((n) => keyOf(n) === keyOf(from))) {
      target.aliases = [...(target.aliases ?? []), from];
      castDone = 'apelido';
    }
  } else if (!pick.subject) {
    cast.push({ name: to, look: VAGUE_LABEL.test(from) ? '' : from });
    castDone = 'novo';
  }
  if (castDone !== 'igual') writeCast(id, cast);

  const o = readOwner(id);
  for (const sid of pick.shotIds) o.smooth[sid] = [...(o.smooth[sid] ?? []).filter((x) => keyOf(x.from) !== keyOf(from) || x.doubt !== pick.doubtText), { from, to, ...(pick.doubtText ? { doubt: pick.doubtText.slice(0, 120) } : {}), ...(pick.subject ? { subject: true } : {}) }];
  o.picks.push({ from, to, scope: pick.scope, at: new Date().toISOString() });
  writeOwner(id, o);
  return { pages, cast: castDone };
}

/** Há troca de nome do dono esperando o ajuste de fluidez? */
export const hasPendingNames = (id: string) => Object.keys(readOwner(id).smooth).length > 0;

const SMOOTH_SYSTEM = `Você ajusta narração de vídeo de mangá em português do Brasil depois que o dono trocou um nome.
Recebe o texto de uma parte já com o NOME NOVO no lugar do antigo. Mude o MÍNIMO para a frase ficar natural com o nome: artigo ("a mulher" → sem artigo), gênero, concordância, repetição do nome. Não mude fatos, ordem, tom nem tamanho (no máximo +20%). Se já está fluido, devolva igual.
Responda SOMENTE JSON: {"r":[{"id":"...","text":"..."}]} com uma entrada para cada parte pedida.`;

/** Antes do render: as partes com nome trocado pelo dono ganham o ajuste de fluidez (poucas chamadas, só nessas partes). */
export async function smoothNames(projectId: string, llm: LLMProvider, ctx: Pick<JobCtx, 'log' | 'signal'>): Promise<number> {
  const o = readOwner(projectId);
  const p = readProject(projectId);
  if (!p || !Object.keys(o.smooth).length) return 0;
  const todo = p.shots.filter((s) => o.smooth[s.id] && s.text.trim());
  const changed = new Map<string, string>();
  for (let i = 0; i < todo.length; i += 12) {
    const chunk = todo.slice(i, i + 12);
    const prompt = chunk.map((s) => `[${s.id}] trocas: ${o.smooth[s.id].map((x) => (x.subject ? `o personagem desta parte ("${x.from}", que o texto não cita ou cita como sujeito oculto) é ${x.to}: use o nome onde o texto fala dele ou de quem age, sem inventar fatos` : x.doubt ? `quem fala "${x.doubt}" é ${x.to} (era "${x.from}"; use o nome onde o texto atribui essa fala, senão deixe igual)` : `"${x.from}" → "${x.to}"`)).join('; ')}\n${s.text}`).join('\n\n');
    try {
      const raw = await llm.complete({ system: SMOOTH_SYSTEM, prompt, maxTokens: 400 + chunk.reduce((a, s) => a + s.text.length / 2, 0), temperature: 0, tier: 'small', signal: ctx.signal });
      const m = raw.match(/\{[\s\S]*\}/);
      const out = (m ? JSON.parse(m[0]) : {}) as { r?: { id?: string; text?: string }[] };
      for (const r of out.r ?? []) {
        const s = chunk.find((x) => x.id === r.id);
        const t = (r.text ?? '').trim();
        // só aceita se o nome novo continua no texto e o tamanho não passou de +20%
        if (s && t && o.smooth[s.id].every((x) => x.doubt || wordRe(x.to, 'u').test(t)) && t.length <= s.text.length * 1.2 + 8 + o.smooth[s.id].reduce((a, x) => a + (x.subject ? x.to.length + 6 : 0), 0) && t !== s.text) changed.set(s.id, t);
      }
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      ctx.log(`Ajuste de nomes: um lote não saiu (${(e as Error).message.slice(0, 100)}); o texto fica com a troca direta`);
    }
  }
  if (changed.size) updateProject(projectId, (cur) => cur.shots.forEach((s) => changed.has(s.id) && (s.text = changed.get(s.id)!)));
  writeOwner(projectId, { ...o, smooth: {} });
  ctx.log(`Nomes do dono: ${todo.length} parte(s) conferidas, ${changed.size} ajustada(s) para ficar fluido`);
  return changed.size;
}
