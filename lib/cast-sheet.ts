// Ficha central de personagens: os nomes que a leitura das páginas usa e que o roteiro herda.
// Problemas medidos nos projetos (dez/2026): ficha com centenas de "nomes" que eram descrições ("Figura Chifre"), o mesmo
// personagem em várias entradas (Zichen / Lin Zichen / Chen Zichen), até 7 marcados como protagonista, nome revelado no
// capítulo 45 que nunca voltava para os capítulos 1-44, e o nome do exemplo do prompt ("Seo Joo-heon", de Tomb Raider King)
// aparecendo em obras sem esse personagem. Aqui ficam:
//  - cleanCast: limpeza sem IA (só nomes próprios, apelidos juntos, um protagonista só);
//  - consolidateCast: UMA passada só-texto sobre a obra inteira que monta o elenco e um mapa "rótulo → nome" aplicado
//    às notas de todas as páginas (inclusive as anteriores à revelação do nome);
//  - nameReport: validação de nomes antes do roteiro (só avisa, não reescreve texto);
//  - portraitSheet: retratos pequenos dos principais, enviados junto de cada lote da leitura para reconhecer pela imagem
//    (ideia do "character bank" do Accessible-Manga-Reader: lá subiu o acerto de falante de 15-62% para 70%).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boldFontArg } from './font';
import { imageFromFile, type LLMImage, type LLMProvider } from '@clipper/ai-providers';
import { extractJson } from '@clipper/editing-planner';
import { runFfmpeg } from './ffmpeg';
import { obraTexto } from './obra';
import { mapScene } from './scene-notes';
import { castShort, isProperName, readCast, readNotes, shortName, writeCast, writeNotes, type CharacterEntry, type PageNote } from './page-notes';
import { readSeries, seriesKey } from './series';
import { canRead } from './work-link';
import { listProjects, projectDir, studioDir } from './store';
import type { JobCtx } from './jobs';
import type { StudioProject } from './types';

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const keyOf = (s: string) => plain(s).replace(/[^a-z0-9]/g, '');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const wordRe = (w: string, flags = 'gu') => new RegExp(`(?<![\\p{L}\\p{N}'’-])${esc(w)}(?![\\p{L}\\p{N}'’-])`, flags);

/** Nomes que já vazaram de exemplos de prompt para obras erradas (obra onde o nome é real → não conta). */
const LEAKED: { names: string[]; realIn: RegExp }[] = [{ names: ['Seo Joo-heon', 'Joo-heon', 'Jooheon'], realIn: /tomb\s*raider/i }];
export function leakedNames(p: Pick<StudioProject, 'title' | 'series' | 'context'>): string[] {
  const work = `${p.series ?? ''} ${p.title}`;
  return LEAKED.filter((l) => !l.realIn.test(work) && !l.names.some((n) => (p.context ?? '').includes(n))).flatMap((l) => l.names);
}

/** Rótulo de descrição com hífen ("Figura-do-cabelo-claro", "Voz-oculta"), não nome ("Joo-heon", "Chan-seok"). */
const HYPHEN_DESC = /^\p{Lu}\p{Ll}+(?:-\p{Ll}+){2,}$|^\p{Lu}\p{Ll}+-(?:d[oae]s?|com|da|de)-|^(?:Voz|Figura|Falante|Cabe[cç]a|Corpo|Criatura|Silhueta|Sombra|Moça|Rosto|Olhar|Homem|Mulher)-/u;
/** Palavra comum que, sozinha, é descrição ou papel ("Encapuzado", "Cão", "Prisioneiras"), não nome. */
const COMMON_WORD = /^(encapuzad|sorridente|c[aã]es?$|orcs?$|plateia|multid|idos[oa]|loir[oa]|barbud|moletom|prisioneir|careca|moren[oa]|ruiv[oa]|gord[oa]|magr[oa]|velh[oa]|jovem|guerreir|mag[oa]s?$|bruxa|anci[aã]|sacerdot|soldad|cavaleir|espectador|morador|alun[oa]|colega|professor[a]?$|chefe|l[ií]der$|guarda|serv[oa]|criad[oa]|monstr|dem[oô]ni|elf[oa]|an[aã]o|goblin|lob[oa]|tigre|drag[aã]o|fera|besta|rat[oa]$|gat[oa]$|p[aá]ssaro|esqueleto|zumbi|fantasma$|esp[ií]rito|sistema|voz|m[aã]e$|pai$|irm[aã]|ti[oa]$|av[oó]$|filh[oa]|beb[eê]|crian|menin|garot|mo[cç][oa]|senhor|dama$|rei$|rainha$|pr[ií]ncipe$|princesa$|duque|condes?a?$|bar[aã]o|lorde?$|mestre$|capit[aã]o$|general$|comandante$|oficial$|m[eé]dic[oa]$|don[oa]$|bra[cç]o|m[aã]os?$|rosto|olhos?$|vil[aã]o|her[oó]i|inimig|assassin|bandid|ladr[aã]o|mercador|vendedor|cliente|atendente|recepcionista|caçador|ca[cç]adora|policial|detetive|enfermeir|cientista|diretor|secret[aá]ri|empregad|motorista|segurança|lutador|espadachim|arqueir|lanceir|escudeir|ferreir|cozinheir|estudante|veterano|novato|rival|aliad|desconhecid|misterios|mascarad|ferid|caíd|morto|morta|sombr|silhueta|figura|vulto|corpo|cabe[cç]a|nobre|assistente|interlocutor|herdeir|gatinh|filhot|valent|examinador|cobrador|s[eê]nior|grupo|alunos|colegas|guardas|homens|mulheres|pessoas|capa$|manto|casaco|jaqueta|terno|armadura|m[aá]scara|chap[eé]u|capuz|cachecol|uniforme|gorro|tanque$|kendo|quimera|ave$|aves$|[aá]guia|cobra|serpente|lagart|urso|robô|rob[oô]s?$|papagaio|criatur|bich)/i;
/** Título antes do nome ("Professor Martin", "CEO Kwon", "Coronel Yanggi"): o nome é o que vem depois. */
export const TITLE_WORD = /^(professor[a]?|ceo|mestre|rei|rainha|capit[aã]o|sr\.?|sra\.?|srta\.?|senhor[a]?|dona?|dame|sir|lady|lorde?|pr[ií]ncipe|princesa|coronel|general|comandante|l[ií]der|irm[aã]o?|baronesa|bar[aã]o|duque(?:sa)?|conde(?:ssa)?|oficial|doutor[a]?|dr\.?|dra\.?|tio|tia|av[oó]|chefe|diretor[a]?|presidente|imperador|imperatriz|santa?|s[aã]o|anci[aã]o?|elder|tenente|sargento|cabo|agente|detetive|padre|madre)$/i;
export const isRealName = (n: string) => {
  const w = n.trim().split(/\s+/);
  if (!isProperName(n) || HYPHEN_DESC.test(n) || w.length > 4 || /\d/.test(n)) return false;
  // descrição com palavra minúscula ("Elfo sorridente", "Pai de Sophisas", "Dono do cão") não é nome
  if (w.some((x) => !/^[\p{Lu}]/u.test(x))) return false;
  // uma palavra só, comum ("Encapuzado", "Prisioneiras"); ou só título/palavra comum ("Oficial Loira", "Capitão Orc")
  if (w.length === 1 && COMMON_WORD.test(w[0])) return false;
  if (w.length >= 2 && w.every((x) => COMMON_WORD.test(x) || TITLE_WORD.test(x))) return false;
  // papel + qualificador ("Colega Mãos Juntas", "Lobo Gigante", "Elfo Ajoelhado"); título + nome ("Mestre Balza") vale
  if (w.length >= 2 && COMMON_WORD.test(w[0]) && !TITLE_WORD.test(w[0])) return false;
  return true;
};
/** Palavra de papel ou coisa pela terminação ("Pesquisador", "Repórter", "Entrevistado"), com nomes de gente que terminam igual de fora. */
const ROLE_END = /^(?:rep[oó]rter(?:es)?|\p{L}{3,}(?:dor|dora|dores|doras|tor|tora|tores|sor|sora|sores|ista|istas|[aá]rio|[aá]ria|eir[oa]s?|rapeuta|sitad[oa]s?|vistad[oa]s?|inhas?|inhos?))$/iu;
const NOT_ROLE = /^(salvador|heitor|victor|vitor|hector|nestor|castor|ribeir[oa]|oliveira|ferreira|pereira|moreira|teixeira|m[aá]rio|carlinhos|ronaldinho|martinha|batista)$/i;
/**
 * O rótulo é um PAPEL ou descrição ("Diretor", "Líder da equipe", "Mandrágora"), e não um nome próprio? `text` = o que a própria página
 * descreve: palavra que aparece lá em minúscula é palavra comum.
 */
export function isRoleLabel(label: string, text: string): boolean {
  const w = label.trim().split(/\s+/);
  if (!w[0]) return false;
  const common = (x: string) => !NOT_ROLE.test(x) && (COMMON_WORD.test(x) || TITLE_WORD.test(x) || ROLE_END.test(x) || new RegExp(`(?<![\\p{L}-])${esc(x.toLowerCase())}(?![\\p{L}-])`, 'u').test(text));
  // palavra maiúscula depois da primeira tem de ser comum também: "Diretor Kwon" traz um nome
  return common(w[0]) && w.slice(1).every((x) => /^[^\p{Lu}]/u.test(x) || common(x));
}
/** "Diretor Kwon" → "diretor"; sem título na frente, "figurante". */
export const roleOf = (label: string) => {
  const w = label.trim().split(/\s+/);
  return w.length > 1 && TITLE_WORD.test(w[0]) ? w[0].toLowerCase() : 'figurante';
};
const PROTA_LOOK = /protagonista|narrador/i;
const NOT_PROTA = /n[aã]o\s+(?:[ée]\s+)?(?:o\s+)?protagonista/i;

/** Mesmo personagem? Mesma grafia sem hífen/espaço, ou nome curto = último nome do completo ("Zichen" ⊂ "Lin Zichen"). */
export function sameName(a: string, b: string): boolean {
  if (keyOf(a) === keyOf(b)) return true;
  const wa = plain(a).split(/\s+/), wb = plain(b).split(/\s+/);
  // erro de leitura numa letra do mesmo nome ("Berge Deias"/"Berge Deyas", "Kaede Jespine"/"Kaede Zespine")
  if (wa.length === wb.length && wa.length >= 2) {
    const diff = wa.map((w, i) => [w, wb[i]] as const).filter(([x, y]) => keyOf(x) !== keyOf(y));
    // letra a mais ou a menos no FIM não é erro de leitura: é outro nome (os irmãos "Dong-suk" e "Dong-su")
    const [x, y] = diff.length === 1 ? [keyOf(diff[0][0]), keyOf(diff[0][1])] : ['', ''];
    if (diff.length === 1 && x.startsWith(y) === false && y.startsWith(x) === false && Math.min(diff[0][0].length, diff[0][1].length) >= 4 && lev(keyOf(diff[0][0]), keyOf(diff[0][1])) <= (diff[0][0].length >= 7 ? 2 : 1)) return true;
  }
  const [s, l] = wa.length < wb.length ? [wa, wb] : [wb, wa];
  // "Chu Xin" = "Li Chuxin" (sobrenome a mais na frente, nome com ou sem espaço)
  if (l.length >= 2 && keyOf(s.join('')) === keyOf(l.slice(1).join('')) && keyOf(s.join('')).length >= 4) return true;
  if (s.length !== 1 || l.length < 2 || s[0].length < 3) return false;
  return keyOf(s[0]) === keyOf(l.at(-1)!) || keyOf(s[0]) === keyOf(l.slice(1).join(''));
}

function lev(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}

/** Quantas páginas citam cada nome (para escolher o protagonista e ordenar a ficha). */
function pageCounts(notes: Record<string, PageNote>): Map<string, number> {
  const out = new Map<string, number>();
  for (const n of Object.values(notes)) {
    if (n.empty) continue;
    const seen = new Set<string>();
    for (const c of n.characters) seen.add(keyOf(c));
    for (const l of n.dialogue.split('\n')) {
      const i = l.indexOf(':');
      if (i > 0 && i < 40) seen.add(keyOf(l.slice(0, i)));
    }
    for (const k of seen) out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}
const usage = (c: CharacterEntry, counts: Map<string, number>) =>
  Math.max(...[c.name, shortName(c.name), ...(c.aliases ?? [])].map((x) => counts.get(keyOf(x)) ?? 0));

/**
 * Limpeza sem IA: tira descrições que viraram "nome", junta grafias/apelidos do mesmo personagem e deixa UM protagonista
 * (o mais citado entre os marcados). Devolve a ficha nova e o que mudou.
 */
export function cleanCast(cast: CharacterEntry[], notes: Record<string, PageNote>, leaked: string[] = []): { cast: CharacterEntry[]; removed: string[]; merged: string[]; protagonist?: string } {
  const counts = pageCounts(notes);
  const leakKeys = new Set(leaked.map(keyOf));
  const removed: string[] = [];
  const merged: string[] = [];
  const out: CharacterEntry[] = [];
  // nomes completos primeiro: o curto se junta a eles
  const sorted = [...cast].sort((a, b) => b.name.split(/\s+/).length - a.name.split(/\s+/).length);
  for (const c of sorted) {
    const name = String(c?.name ?? '').trim();
    if (!name || !isRealName(name) || leakKeys.has(keyOf(name))) {
      removed.push(name);
      continue;
    }
    const twins = out.filter((o) => [o.name, ...(o.aliases ?? [])].some((x) => sameName(x, name)));
    // nome curto ambíguo: serve a dois completos, ou também é o sobrenome de outro ("Lin" com "Sra. Lin" e "Lin Yuan"):
    // fica como entrada própria, sem juntar
    // nome dado primeiro ("Hillen" = "Hillen Cargill"): junta só se um único nome completo começa com ele
    const starts = name.split(/\s+/).length === 1 ? out.filter((o) => o.name.split(/\s+/).length >= 2 && keyOf(o.name.split(/\s+/)[0]) === keyOf(name)) : [];
    if (!twins.length && starts.length === 1) twins.push(starts[0]);
    if (twins.length > 1 || (starts.length > 1 && !twins.length)) {
      out.push({ ...c, name, look: String(c.look ?? '').slice(0, 160) });
      continue;
    }
    const twin = twins[0];
    if (twin) {
      twin.aliases = [...new Set([...(twin.aliases ?? []), name, ...(c.aliases ?? [])])].filter((x) => x !== twin.name);
      if ((c.look ?? '').length > (twin.look ?? '').length && !/apar[eê]ncia ainda n[aã]o vista/i.test(c.look)) twin.look = c.look;
      if (c.protagonist) twin.protagonist = true;
      if (c.short && !twin.short) twin.short = c.short;
      if (c.identities?.length) twin.identities = c.identities;
      if (PROTA_LOOK.test(c.look ?? '') && !NOT_PROTA.test(c.look ?? '') && !PROTA_LOOK.test(twin.look ?? '')) twin.look = `${twin.look} (protagonista)`;
      merged.push(`${name} → ${twin.name}`);
      continue;
    }
    out.push({ ...c, name, look: String(c.look ?? '').slice(0, 160), aliases: c.aliases?.filter((a) => a !== name) });
  }
  // um protagonista só: o marcado explicitamente, senão o mais citado entre os que a aparência chama de protagonista
  const marked = out.filter((c) => c.protagonist);
  const byLook = out.filter((c) => PROTA_LOOK.test(c.look ?? '') && !NOT_PROTA.test(c.look ?? ''));
  const pool = marked.length ? marked : byLook;
  const prota = [...pool].sort((a, b) => usage(b, counts) - usage(a, counts))[0];
  for (const c of out) {
    c.protagonist = c === prota ? true : undefined;
    if (c !== prota && PROTA_LOOK.test(c.look ?? '')) c.look = c.look.replace(/\b(?:o\s+)?protagonista\b[,;:]?\s*/gi, '').replace(/\bnarrador\b[,;:]?\s*/gi, '').trim();
    if (!c.aliases?.length) delete c.aliases;
  }
  // protagonista primeiro, depois quem mais aparece
  out.sort((a, b) => Number(!!b.protagonist) - Number(!!a.protagonist) || usage(b, counts) - usage(a, counts));
  return { cast: out, removed, merged, protagonist: prota?.name };
}

/** Limpa a ficha do projeto em disco (guarda a anterior em .progress). Devolve um resumo para o log, ou '' se nada mudou. */
export function cleanProjectCast(p: StudioProject): string {
  const cast = readCast(p.id);
  if (!cast.length) return '';
  const res = cleanCast(cast, readNotes(p.id), leakedNames(p));
  if (JSON.stringify(res.cast) === JSON.stringify(cast)) return '';
  const bak = path.join(projectDir(p.id), '.progress', 'characters.antes-da-limpeza.json');
  if (!fs.existsSync(bak)) {
    fs.mkdirSync(path.dirname(bak), { recursive: true });
    fs.writeFileSync(bak, JSON.stringify(cast, null, 1));
  }
  writeCast(p.id, res.cast);
  return `Ficha limpa: ${cast.length} → ${res.cast.length} (${res.removed.length} descrições/nomes errados fora, ${res.merged.length} grafias juntadas)${res.protagonist ? `; protagonista: ${res.protagonist}` : ''}`;
}

// ---------------- passada da obra inteira (só texto) ----------------

const ELENCO_SYSTEM = `Você organiza o ELENCO de uma obra de mangá/manhwa/webtoon a partir das anotações feitas página a página por outra IA. Essa IA lia poucas páginas por vez e, quando não sabia o nome de alguém, usava um rótulo ("Protagonista", "homem de cabelo espetado", "Voz-oculta", "Garoto", "Ele"). Você vê a obra INTEIRA de uma vez: um nome revelado na página 400 vale para o mesmo personagem nas páginas 1-399.

Devolva:
- "protagonist": o protagonista (quem a história acompanha; na narração ele é "eu"). Só UM. "name" = nome completo, "short" = como chamar (nome próprio sem sobrenome), "aliases" = outras grafias, apelidos e rótulos usados para ele. Se ele muda de corpo/identidade (regressão, reencarnação, possessão), liste em "identities" cada nome com a página em que passa a valer.
- "characters": o elenco com nome próprio (sem o protagonista), dos mais importantes para os menos: "name" (completo), "short" (o nome próprio pelo qual a obra o chama, nunca o sobrenome sozinho: "Sobrenome Fulano" → "Fulano"; nome próprio de 1-2 letras fica com o nome inteiro), "aliases", "look" (aparência para reconhecer, até 15 palavras). Junte grafias diferentes da mesma pessoa (Chan-seok = Chanseok). Parentes com nomes parecidos ("Dong-suk" e o irmão "Dong-su") são pessoas DIFERENTES: cada um é um personagem, nunca apelido do outro. Descrição não é nome: "Figura Chifre", "Garoto de agasalho" nunca entram aqui.
- "map": rótulos das anotações que são, com certeza razoável, um personagem com nome: {"label":"rótulo exato","name":"short do personagem","de":página,"ate":página}. "de"/"ate" limitam as páginas (omita se vale para a obra toda). Só com evidência: o rótulo aparece nas mesmas páginas/conversas que o nome, a aparência bate com a ficha, alguém chama a pessoa pelo nome, ela se apresenta, ou é o protagonista falando de si. Rótulos genéricos usados para pessoas diferentes ("Ele", "Ela", "figurante", "Voz de homem", "Guarda") só com "de"/"ate" curtos, numa conversa em que claramente é a mesma pessoa. Na dúvida, não mapeie.
- "wrong": nomes usados nas anotações que não pertencem a esta obra (vieram de outra) ou foram inventados: {"name":"nome errado","to":"short certo ou \\"\\" se não der para saber","de":página,"ate":página}.
Responda SOMENTE JSON:
{"protagonist":{"name":"...","short":"...","aliases":["..."],"identities":[{"name":"...","from":1}]},"characters":[{"name":"...","short":"...","aliases":["..."],"look":"..."}],"map":[{"label":"...","name":"...","de":1,"ate":40}],"wrong":[{"name":"...","to":"..."}]}`;

interface Elenco {
  protagonist?: { name?: string; short?: string; aliases?: string[]; identities?: { name?: string; from?: number }[] };
  characters?: { name?: string; short?: string; aliases?: string[]; look?: string }[];
  map?: { label?: string; name?: string; de?: number; ate?: number }[];
  wrong?: { name?: string; to?: string; de?: number; ate?: number }[];
}
export interface NameRule {
  from: string;
  to: string;
  de?: number;
  ate?: number;
}

const GENERIC_LABEL = /^(ele|ela|eles|elas|eu|voz|alguém|figurante|narra|legenda|sistema|todos|grupo|multid|fora do|n[aã]o ident)/i;

/** Tabela compacta dos rótulos usados nas notas: falas, páginas, exemplos e quem aparece junto. */
function labelTable(p: StudioProject, notes: Record<string, PageNote>, maxChars: number): { text: string; intros: string } {
  type L = { lines: number; pages: number[]; samples: string[]; near: Map<string, number> };
  const labels = new Map<string, L>();
  const intros: string[] = [];
  const get = (l: string) => {
    let o = labels.get(l);
    if (!o) labels.set(l, (o = { lines: 0, pages: [], samples: [], near: new Map() }));
    return o;
  };
  p.pages.forEach((pg, idx) => {
    const n = notes[pg.id];
    if (!n || n.empty) return;
    const pn = idx + 1;
    const here = new Set<string>();
    for (const line of n.dialogue.split('\n')) {
      const i = line.indexOf(':');
      if (i < 1 || i > 40) continue;
      const who = line.slice(0, i).trim();
      const said = line.slice(i + 1).trim();
      if (/^narra|^legenda/i.test(who)) continue;
      const o = get(who);
      o.lines++;
      if (o.samples.length < 2 && said.length > 12) o.samples.push(`p${pn}: ${said.slice(0, 90)}`);
      here.add(who);
      if (/meu nome|me chamo|\beu sou\b|\bsou (?:o|a) \p{Lu}/iu.test(said) && intros.length < 40) intros.push(`p${pn} ${who}: ${said.slice(0, 120)}`);
    }
    for (const c of n.characters) here.add(c.trim());
    for (const l of here) {
      const o = get(l);
      if (o.pages.at(-1) !== pn) o.pages.push(pn);
      for (const m of here) if (m !== l) o.near.set(m, (o.near.get(m) ?? 0) + 1);
    }
  });
  const rows = [...labels]
    .filter(([, o]) => o.pages.length >= 2 || o.lines >= 2)
    .sort((a, b) => b[1].pages.length - a[1].pages.length)
    .map(([l, o]) => {
      const near = [...o.near].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k).join(', ');
      return `${l} | ${o.lines} falas, ${o.pages.length} págs (${o.pages[0]}–${o.pages.at(-1)}) | junto de: ${near || '-'}${o.samples.length ? ` | ${o.samples.join(' / ')}` : ''}`;
    });
  let text = '';
  for (const r of rows) {
    if (text.length + r.length > maxChars) break;
    text += r + '\n';
  }
  return { text, intros: intros.join('\n') };
}

/** Tamanho das falas sem o dono: a passada de falantes roda depois do elenco e não pode fazê-lo rodar de novo (cada rodada pode mudar nomes certos). */
const saidLen = (d: string) => d.split('\n').reduce((n, l) => n + l.slice(l.indexOf(':') + 1).trim().length, 0);
/** Assinatura das notas (muda quando alguma página é lida de novo): a passada só roda quando há leitura nova. */
export const notesSig = (notes: Record<string, PageNote>) =>
  crypto.createHash('sha1').update(Object.entries(notes).filter(([, n]) => !n.empty).map(([k, n]) => `${k}:${n.file}:${saidLen(n.dialogue)}`).sort().join('|')).digest('hex').slice(0, 16);
const elencoFile = (id: string) => path.join(projectDir(id), '.progress', 'elenco.json');

/**
 * Troca no texto corrido. Descrição que vira NOME leva o artigo junto ("A criatura branca ataca" → "Fulano ataca"; "da ave" → "de
 * Fulana"), senão saía "a Fulano".
 */
export function swapLabel(t: string, from: string, to: string, flags = 'gu'): string {
  if (isRealName(from) || !isRealName(to)) return t.replace(wordRe(from, flags), to);
  const prep: Record<string, string> = { d: 'de ', n: 'em ', pel: 'por ', à: 'a ', ao: 'a ', num: 'em ' };
  const re = new RegExp(`(?<![\\p{L}\\p{N}'’-])(?:(?:(d|n|pel)[oa]s?|(num|ao|à)s?a?|[oa]s?|uma?)\\s+)?${esc(from)}(?![\\p{L}\\p{N}'’-])`, flags.includes('i') ? flags : `${flags}i`);
  return t.replace(re, (_m, a?: string, b?: string) => {
    const k = (a ?? b ?? '').toLowerCase();
    const pre = k ? prep[k] ?? '' : '';
    return (pre && (a ?? b)![0] !== k[0] ? pre[0].toUpperCase() + pre.slice(1) : pre) + to;
  });
}

/** Troca rótulo → nome numa nota (falante no início da linha, lista de personagens e texto corrido). Devolve se mudou. */
export function applyRule(n: PageNote, from: string, to: string): boolean {
  if (!from || !to || from === to) return false;
  const before = JSON.stringify(n);
  const fromK = keyOf(from);
  n.dialogue = n.dialogue
    .split('\n')
    .map((l) => {
      const i = l.indexOf(':');
      return i > 0 && i < 91 && keyOf(l.slice(0, i).replace(/\s*\(.*?\)\s*/g, '')) === fromK ? `${to}:${l.slice(i + 1)}` : l;
    })
    .join('\n');
  n.characters = [...new Set(n.characters.map((c) => (keyOf(c.replace(/\s*\(.*?\)\s*/g, '')) === fromK ? to : c)))];
  // no texto corrido, só rótulos que não são palavra comum (evita trocar todo "ele" da página)
  if (!GENERIC_LABEL.test(from) && from.length >= 4) {
    const fix = (t: string) => swapLabel(t, from, to, /^protagonista$/i.test(from) ? 'giu' : 'gu');
    n.events = fix(n.events);
    for (const q of n.panels) q.what = fix(q.what);
    mapScene(n, fix);
    // dentro da FALA só nome próprio é trocado por nome: "um caçador quimera" dito por alguém não é apelido de ninguém
    if (isRealName(from)) n.dialogue = n.dialogue.replace(wordRe(from), to);
  }
  return JSON.stringify(n) !== before;
}

/**
 * Descrição e nome na MESMA página são duas pessoas: "homem de cabelo longo" não pode ser Fulano se Fulano está ali ao lado dele
 * (o vilão de peruca virou o protagonista e "ele" atacava a menina que protegia). Basta uma página para recusar a regra inteira:
 * sem nome é um erro menor que nome trocado, e o mapa da obra ainda tenta de novo com página de prova.
 */
export function splitRules(p: Pick<StudioProject, 'pages'>, notes: Record<string, PageNote>, rules: NameRule[]): { ok: NameRule[]; refused: (NameRule & { page: number })[] } {
  const ok: NameRule[] = [], refused: (NameRule & { page: number })[] = [];
  for (const r of rules) {
    const at = isRealName(r.from) || /^(?:o\s+)?protagonista$/i.test(r.from) ? -1 : p.pages.findIndex((pg, i) => {
      if ((r.de && i + 1 < r.de) || (r.ate && i + 1 > r.ate)) return false;
      const who = (notes[pg.id]?.characters ?? []).map(keyOf);
      return who.includes(keyOf(r.from)) && who.includes(keyOf(r.to));
    });
    if (at < 0) ok.push(r);
    else refused.push({ ...r, page: at + 1 });
  }
  return { ok, refused };
}

/** Aplica as regras rótulo → nome em todas as notas (de/ate = posição da página no projeto, 1..). */
export function applyRules(p: StudioProject, notes: Record<string, PageNote>, rules: NameRule[]): number {
  let changed = 0;
  p.pages.forEach((pg, idx) => {
    const n = notes[pg.id];
    if (!n || n.empty) return;
    let hit = false;
    for (const r of rules) {
      if ((r.de && idx + 1 < r.de) || (r.ate && idx + 1 > r.ate)) continue;
      if (applyRule(n, r.from, r.to)) hit = true;
    }
    if (hit) changed++;
  });
  return changed;
}

/**
 * Nome que não é desta obra (vazado de exemplo) e que a passada não soube a quem pertence: não pode chegar ao roteiro.
 * Vira "Ele" (falante e texto); sai da lista de personagens. A desambiguação de falantes depois tenta achar quem era.
 */
export function neutralizeNames(p: StudioProject, notes: Record<string, PageNote>, names: { name: string; de?: number; ate?: number }[]): number {
  const list = names.filter((x) => x.name && x.name.length >= 3).sort((a, b) => b.name.length - a.name.length);
  if (!list.length) return 0;
  let changed = 0;
  p.pages.forEach((pg, idx) => {
    const n = notes[pg.id];
    if (!n || n.empty) return;
    const before = JSON.stringify(n);
    for (const x of list) {
      if ((x.de && idx + 1 < x.de) || (x.ate && idx + 1 > x.ate)) continue;
      const k = keyOf(x.name);
      n.dialogue = n.dialogue
        .split('\n')
        .map((l) => {
          const i = l.indexOf(':');
          return i > 0 && i < 41 && keyOf(l.slice(0, i).replace(/\s*\(.*?\)\s*/g, '')) === k ? `Ele:${l.slice(i + 1)}` : l;
        })
        .join('\n');
      n.characters = n.characters.filter((c) => keyOf(c.replace(/\s*\(.*?\)\s*/g, '')) !== k);
      const start = new RegExp(`(^|[.!?…]\\s+|\\n)${esc(x.name)}(?![\\p{L}\\p{N}'’-])`, 'gu');
      const fix = (t: string) => t.replace(start, '$1Ele').replace(wordRe(x.name), 'ele');
      n.events = fix(n.events);
      n.dialogue = fix(n.dialogue);
      for (const q of n.panels) q.what = fix(q.what);
      mapScene(n, fix);
    }
    if (JSON.stringify(n) !== before) changed++;
  });
  return changed;
}

/**
 * Cópia da nota para o pedido do roteiro (não grava nada): o protagonista vira "eu (Nome)" no texto da cena e como falante.
 * As notas são em 3ª pessoa e o roteiro em 1ª; sem isso o redator escorregava para "o Xiang recuou" ou trocava quem fez o quê.
 * Vale a identidade em vigor na página (troca de corpo/regressão). Falas de outros que chamam o protagonista pelo nome ficam.
 */
export function firstPersonNote(n: PageNote, cast: CharacterEntry[], page: number): PageNote {
  const pr = cast.find((c) => c.protagonist);
  if (!pr) return n;
  const ids = (pr.identities ?? []).filter((x) => x.name && x.from <= page).sort((a, b) => a.from - b.from);
  const cur = ids.at(-1)?.name;
  const now = cur && keyOf(cur) !== keyOf(pr.name) ? shortName(cur) : castShort(pr);
  const names = [...new Set([pr.name, castShort(pr), ...(pr.aliases ?? []), ...(pr.identities ?? []).flatMap((x) => [x.name, shortName(x.name)])])]
    .filter((x) => x && x.length >= 3 && isRealName(x))
    .sort((a, b) => b.length - a.length);
  if (!names.length) return n;
  const alt = names.map(esc).join('|');
  const me = `eu (${now})`;
  const inText = (t: string) =>
    t
      .replace(new RegExp(`(^|[.!?…]\\s+)(?:[OoAa]\\s+)?(?:${alt})(?![\\p{L}\\p{N}'’-])`, 'gu'), `$1Eu (${now})`)
      .replace(new RegExp(`(?<![\\p{L}\\p{N}'’(-])(?:[oa]\\s+)?(?:${alt})(?![\\p{L}\\p{N}'’)-])`, 'gu'), me);
  const isMe = (label: string) => names.some((x) => keyOf(x) === keyOf(label.replace(/\s*\(.*?\)\s*/g, '')));
  const scene = n.scene && { scene: { ...n.scene } };
  if (scene) mapScene(scene, inText);
  return {
    ...n,
    ...scene,
    events: inText(n.events),
    dialogue: n.dialogue
      .split('\n')
      .map((l) => {
        const k = l.indexOf(':');
        return k > 0 && k < 41 && isMe(l.slice(0, k)) ? `Eu (${now})${l.slice(0, k).match(/\s*\(.*?\)\s*$/)?.[0] ?? ''}:${l.slice(k + 1)}` : l;
      })
      .join('\n'),
    characters: n.characters.map((c) => (isMe(c) ? me : c)),
    panels: n.panels.map((q) => ({ ...q, what: inText(q.what) })),
  };
}

const str = (v: unknown, max = 60) => String(v ?? '').trim().slice(0, max);
const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : undefined);

/**
 * Passada só-texto na obra inteira, depois da leitura e antes do roteiro: monta o elenco central e corrige as notas de
 * TODAS as páginas com o mapa rótulo → nome. Roda de novo só quando há páginas lidas novas. Falha não trava o job.
 */
/**
 * Nome que só a SINOPSE conhece: está no resumo da obra, mas ninguém o diz nem escreve em página nenhuma. Não entra na ficha nem nas
 * notas (a IA dava o nome da mandrágora de estimação da sinopse a uma mandrágora qualquer). Protagonista fica: ele narra.
 */
export function onlyInSynopsis(context: string, notes: Record<string, PageNote>, cast: CharacterEntry[]): string[] {
  if (!context.trim()) return [];
  const list = Object.values(notes).filter((n) => !n.empty);
  const said = plain(list.map((n) => n.dialogue.replace(/^[^:\n]{1,40}:/gm, ' ')).join('\n'));
  const prose = list.map((n) => `${n.events}\n${n.panels.map((q) => q.what).join('\n')}`).join('\n');
  const inText = (hay: string, name: string) => wordRe(plain(name)).test(hay);
  return cast
    .filter((c) => !c.protagonist && isRealName(c.name))
    .filter((c) => {
      const names = [c.name, castShort(c), ...(c.aliases ?? [])].filter((x) => x.length >= 3);
      if (!names.some((x) => inText(plain(context), x)) || names.some((x) => inText(said, x))) return false;
      return !wordRe(castShort(c).toLowerCase()).test(prose); // palavra comum ("centopeia") não é nome
    })
    .map((c) => c.name);
}

export async function consolidateCast(p: StudioProject, llm: LLMProvider, ctx: JobCtx): Promise<void> {
  if (process.env.MANGA_ELENCO === '0') return;
  const notes = readNotes(p.id);
  const read = Object.values(notes).filter((n) => !n.empty).length;
  if (read < 8) return;
  const sig = notesSig(notes);
  let prev: { sig?: string } = {};
  try {
    prev = JSON.parse(fs.readFileSync(elencoFile(p.id), 'utf8'));
  } catch {
    /* primeira vez */
  }
  if (prev.sig === sig) return;
  const clean = cleanProjectCast(p);
  if (clean) ctx.log(clean);
  const cast = readCast(p.id);
  const leaked = leakedNames(p);
  const room = Math.max(20_000, Math.min(70_000, (llm.maxPromptChars ?? 90_000) - 20_000));
  const { text, intros } = labelTable(p, notes, room);
  const series = readSeries(p);
  const bible = [...(series?.stages ?? []).map((s) => s.bible), series?.bible ?? ''].join('\n').match(/PROTAGONISTA[\s\S]*?(?=\n\s*(?:TERMOS|TOM|HIST))/)?.[0]?.slice(0, 3000) ?? '';
  const castLines = cast.map((c) => `- ${c.name}${c.protagonist ? ' [PROTAGONISTA]' : ''}${c.aliases?.length ? ` (também: ${c.aliases.join(', ')})` : ''}: ${c.look}`).join('\n');
  const prompt =
    `${p.context ? `Obra: ${obraTexto(p, 4000)}\n` : ''}${bible ? `Memória da série:\n${bible}\n` : ''}` +
    `Ficha atual (pode ter erros):\n${castLines || '(vazia)'}\n` +
    `${leaked.length ? `ATENÇÃO: ${leaked.join(', ')} NÃO é desta obra (vazou de um exemplo); se aparecer nas anotações, diga em "wrong" quem é de verdade.\n` : ''}` +
    `${intros ? `Apresentações encontradas:\n${intros}\n` : ''}` +
    `Páginas lidas: ${p.pages.length}. Rótulos usados nas anotações (rótulo | falas, páginas | quem aparece junto | exemplos):\n${text}`;
  ctx.log(`Elenco da obra inteira: conferindo ${text.split('\n').length - 1} rótulo(s) de ${read} página(s) numa passada só de texto`);
  let out: Elenco;
  try {
    const raw = await llm.complete({ system: ELENCO_SYSTEM, prompt, maxTokens: 6000, temperature: 0.1, tier: process.env.MANGA_ELENCO_TIER === 'small' ? 'small' : undefined, signal: ctx.signal });
    out = extractJson(raw) as Elenco;
  } catch (e) {
    if (ctx.signal?.aborted) throw e;
    ctx.log(`Elenco da obra inteira não saiu (${(e as Error).message.slice(0, 140)}); fica para a próxima`);
    return;
  }
  // ficha nova: o que a passada devolveu + o que já existia e ela não citou (sem perder ninguém)
  const fresh: CharacterEntry[] = [];
  const pr = out.protagonist;
  if (str(pr?.name)) {
    fresh.push({
      name: str(pr!.name),
      look: cast.find((c) => sameName(c.name, str(pr!.name)))?.look ?? '',
      aliases: [...new Set([str(pr!.short), ...(pr!.aliases ?? []).map((a) => str(a))].filter((a) => a && a !== str(pr!.name)))],
      short: str(pr!.short) || undefined,
      protagonist: true,
      identities: (pr!.identities ?? []).map((x) => ({ name: str(x?.name), from: num(x?.from) ?? 1 })).filter((x) => x.name),
    });
  }
  for (const c of out.characters ?? []) {
    const name = str(c?.name);
    if (!name || !isRealName(name)) continue;
    const old = cast.find((o) => sameName(o.name, name) || (o.aliases ?? []).some((a) => sameName(a, name)));
    fresh.push({ name, short: str(c?.short) || undefined, look: str(c?.look, 160) || old?.look || '', aliases: [...new Set([str(c?.short), ...(c?.aliases ?? []).map((a) => str(a))].filter((a) => a && a !== name))] });
  }
  const wrongKeys = new Set((out.wrong ?? []).map((w) => keyOf(str(w?.name))).concat(leaked.map(keyOf)));
  for (const c of cast) if (!wrongKeys.has(keyOf(c.name)) && !fresh.some((f) => [f.name, ...(f.aliases ?? [])].some((x) => sameName(x, c.name)))) fresh.push({ ...c, protagonist: undefined });
  const all = fresh.length ? cleanCast(fresh, notes, leaked).cast : cast;
  const unproven = onlyInSynopsis(p.context ?? '', notes, all);
  const merged = all.filter((c) => !unproven.includes(c.name));
  if (unproven.length) ctx.log(`Elenco: ${unproven.join(', ')} só aparece(m) na sinopse; nenhuma página diz esse nome, então ficou fora`);
  // nome curto sem colisão: dois personagens com o mesmo curto ("Tols Busch" e "Tols Buno" → "Tols") ficam com o nome completo
  const shortCount = new Map<string, number>();
  for (const c of merged) shortCount.set(keyOf(castShort(c)), (shortCount.get(keyOf(castShort(c))) ?? 0) + 1);
  const safeShort = (c: CharacterEntry) => ((shortCount.get(keyOf(castShort(c))) ?? 0) > 1 ? c.name : castShort(c));
  // regras: rótulo → nome curto da ficha nova
  const shortOf = (n: string) => {
    const c = merged.find((x) => sameName(x.name, n) || (x.aliases ?? []).some((a) => keyOf(a) === keyOf(n)));
    return c ? (c.aliases?.find((a) => keyOf(a) === keyOf(n) && a.split(/\s+/).length === 1 && (shortCount.get(keyOf(a)) ?? 0) <= 1) ?? safeShort(c)) : n;
  };
  const found: NameRule[] = [];
  for (const m of out.map ?? []) {
    const from = str(m?.label, 90), to = str(m?.name);
    if (!from || !to || keyOf(from) === keyOf(to)) continue;
    found.push({ from, to: shortOf(to), de: num(m?.de), ate: num(m?.ate) });
  }
  const { ok: rules, refused } = splitRules(p, notes, found);
  if (refused.length) ctx.log(`Elenco: ${refused.length} ligação(ões) recusada(s), os dois estão na mesma página: ${refused.slice(0, 6).map((r) => `"${r.from}" = ${r.to} (p${r.page})`).join('; ')}`);
  for (const w of out.wrong ?? []) {
    const from = str(w?.name), to = str(w?.to);
    if (from && to) rules.push({ from, to: shortOf(to), de: num(w?.de), ate: num(w?.ate) });
  }
  // grafias/apelidos de quem tem nome: sempre viram o nome curto
  // Nunca o sobrenome sozinho ("Wang" de "Wang Fugui": a família toda se chama Wang). Pedaço do nome curto ("An" de "Zu An") vale
  // só como rótulo de fala (applyRule não troca no texto corrido palavra com menos de 4 letras).
  for (const c of merged) {
    const to = safeShort(c);
    const family = c.name.trim().split(/\s+/).length > 1 && keyOf(to) !== keyOf(c.name.trim().split(/\s+/)[0]) ? keyOf(c.name.trim().split(/\s+/)[0]) : '';
    for (const a of c.aliases ?? []) {
      const piece = to.split(/\s+/).some((w) => keyOf(w) === keyOf(a));
      if ((a.length >= 3 || piece) && isRealName(a) && keyOf(a) !== keyOf(to) && keyOf(a) !== family && (shortCount.get(keyOf(a)) ?? 0) <= 1) rules.push({ from: a, to });
    }
  }
  // cópia das notas antes da primeira correção (para desfazer, se preciso)
  const bak = path.join(projectDir(p.id), '.progress', 'page-notes.antes-do-elenco.json');
  if (!fs.existsSync(bak)) {
    fs.mkdirSync(path.dirname(bak), { recursive: true });
    fs.copyFileSync(path.join(projectDir(p.id), 'page-notes.json'), bak);
  }
  let changed = applyRules(p, notes, rules);
  // nome errado sem dono (e nome vazado de exemplo) não sobrevive nas notas
  const orphan = [
    ...(out.wrong ?? []).filter((w) => str(w?.name) && !str(w?.to)).map((w) => ({ name: str(w?.name), de: num(w?.de), ate: num(w?.ate) })),
    ...leaked.map((name) => ({ name })),
    ...unproven.flatMap((name) => [name, castShort(all.find((c) => c.name === name)!)]).map((name) => ({ name })),
  ];
  const gone = neutralizeNames(p, notes, orphan);
  if (gone) ctx.log(`Elenco: ${[...new Set(orphan.map((o) => o.name))].join(', ')} não é desta obra; virou "ele" em ${gone} página(s)`);
  changed += gone;
  if (changed) writeNotes(p.id, notes);
  writeCast(p.id, merged);
  fs.mkdirSync(path.dirname(elencoFile(p.id)), { recursive: true });
  fs.writeFileSync(elencoFile(p.id), JSON.stringify({ sig: notesSig(notes), at: new Date().toISOString(), protagonist: pr, rules, wrong: out.wrong ?? [] }, null, 1));
  ctx.log(`Elenco da obra inteira: protagonista ${str(pr?.name) || '?'}; ficha com ${merged.length}; ${rules.length} regra(s) de nome aplicadas em ${changed} página(s), inclusive as anteriores à revelação do nome`);
}

// ---------------- validação antes do roteiro (só avisa) ----------------

/** Problemas de nome nas notas e na ficha. Não altera nada. */
export function nameReport(p: StudioProject, notes: Record<string, PageNote>, cast: CharacterEntry[]): string[] {
  const out: string[] = [];
  const protas = cast.filter((c) => c.protagonist || (PROTA_LOOK.test(c.look ?? '') && !NOT_PROTA.test(c.look ?? '')));
  if (protas.length > 1) out.push(`${protas.length} personagens marcados como protagonista na ficha: ${protas.map((c) => c.name).join(', ')}`);
  if (!protas.length && cast.length) out.push('nenhum protagonista na ficha');
  const leaked = leakedNames(p);
  const text = Object.values(notes).map((n) => `${n.events}\n${n.dialogue}\n${n.characters.join(',')}`).join('\n');
  for (const l of leaked) {
    const hits = (text.match(wordRe(l)) ?? []).length;
    if (hits) out.push(`"${l}" aparece ${hits}x nas notas, mas não é desta obra (nome de exemplo que vazou)`);
  }
  // mesma pessoa com grafias diferentes ainda soltas nas falas
  const speakers = new Map<string, number>();
  let lines = 0, generic = 0;
  for (const n of Object.values(notes))
    for (const l of n.dialogue.split('\n')) {
      const i = l.indexOf(':');
      if (i < 1 || i > 40) continue;
      const who = l.slice(0, i).trim();
      if (/^narra|^legenda/i.test(who)) continue;
      lines++;
      if (!isRealName(who)) generic++;
      speakers.set(who, (speakers.get(who) ?? 0) + 1);
    }
  const names = [...speakers.keys()].filter(isRealName);
  const pairs = new Set<string>();
  for (const a of names) for (const b of names) if (a < b && keyOf(a) === keyOf(b)) pairs.add(`${a} / ${b}`);
  if (pairs.size) out.push(`mesmo nome com grafias diferentes: ${[...pairs].slice(0, 6).join('; ')}`);
  if (lines >= 40 && generic / lines > 0.35) out.push(`${Math.round((generic / lines) * 100)}% das falas sem nome de quem fala (ex.: ${[...speakers].filter(([k]) => !isRealName(k)).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${v}x`).join(', ')})`);
  return out;
}

/** Narração em 1ª pessoa que cita o próprio protagonista pelo nome como se fosse outro ("o Xiang chegou"). */
export function protagonistIn3rdPerson(text: string, cast: CharacterEntry[]): boolean {
  const pr = cast.find((c) => c.protagonist);
  if (!pr) return false;
  const names = [castShort(pr), ...(pr.aliases ?? [])].filter((n) => n.length >= 3 && isRealName(n));
  return names.some((n) => new RegExp(`(?<![\\p{L}])(?:o|a|do|da|no|na|pelo|pela|com o|com a)\\s+${esc(n)}(?![\\p{L}])`, 'iu').test(text) && !new RegExp(`(?:eu|sou)[,\\s]+(?:o\\s+)?${esc(n)}`, 'iu').test(text));
}

// ---------------- retratos dos principais (imagem de referência para a leitura) ----------------

const PORTRAIT = 150;
const LABEL_H = 24;
const MAX_PORTRAITS = 8;

/** Melhor quadro para mostrar cada personagem: quadro que cita só ele, de rosto/reação, com foco. */
function portraitPicks(p: StudioProject, notes: Record<string, PageNote>, cast: CharacterEntry[]) {
  const main = cast.filter((c) => isRealName(c.name)).slice(0, MAX_PORTRAITS);
  const allNames = cast.flatMap((c) => [castShort(c), ...(c.aliases ?? [])]).filter((n) => n.length >= 2);
  const picks: { name: string; file: string; w: number; h: number; box: { x0: number; y0: number; x1: number; y1: number }; score: number }[] = [];
  for (const c of main) {
    const mine = [castShort(c), ...(c.aliases ?? [])].filter((n) => n.length >= 2);
    let best: (typeof picks)[number] | null = null;
    let bestScore = 0;
    for (const pg of p.pages) {
      const n = notes[pg.id];
      if (!n || n.empty) continue;
      for (const q of n.panels) {
        if (!mine.some((m) => wordRe(m, 'iu').test(q.what))) continue;
        if (allNames.some((o) => !mine.includes(o) && wordRe(o, 'iu').test(q.what))) continue; // outro personagem no quadro
        if (/\b(e|com|contra)\s+\p{Lu}/u.test(q.what) || /\b(grupo|todos|multid|eles)\b/i.test(q.what)) continue;
        // o quadro inteiro (o "focus" costuma ser só um olho ou um clarão); nem detalhe minúsculo nem página inteira
        const box = q.box;
        const w = (box.x1 - box.x0) * pg.width, h = (box.y1 - box.y0) * pg.height;
        const area = (box.x1 - box.x0) * (box.y1 - box.y0);
        if (w < 160 || h < 160 || h / w > 1.8 || w / h > 1.8 || area > 0.45) continue;
        // ele falando nessa página (quadro de conversa = rosto visível); golpe/impacto 9+ costuma ser efeito, não rosto
        const objectLike = /espada|arma\b|objeto|livro|anel|cajado|lan[cç]a|caixa|criatura|monstro|esp[ií]rito|bicho/i.test(c.look ?? '');
        if (objectLike) {
          // objeto/criatura: o balão em que ele "fala" não mostra ele; vale o quadro de ação/cena que o cita pelo nome
          const direct = wordRe(castShort(c), 'iu').test(q.what);
          const sc = (direct ? 3 : 0) + (q.kind === 'action' || q.kind === 'scene' ? 2 : 0) + (q.kind === 'dialogue' ? -2 : 0) + q.impact * 0.1;
          if (direct && sc > bestScore) {
            bestScore = sc;
            best = { name: castShort(c), file: path.join(projectDir(p.id), pg.file), w: pg.width, h: pg.height, box, score: sc };
          }
          continue;
        }
        const speaks = mine.some((m) => n.dialogue.split('\n').some((l) => l.startsWith(`${m}:`)));
        const score = (q.kind === 'dialogue' ? 3 : q.kind === 'reaction' ? 2 : 0) + (speaks ? 2 : 0) + (n.characters.length <= 2 ? 1 : 0) + (q.impact >= 9 ? -2 : 0) + (/\b(rosto|close|sorri|fala|olha|express)/i.test(q.what) ? 2 : 0) - (/\b(brilho|luz|clar[aã]o|explos|sombra|silhueta|de costas|olho)\b/i.test(q.what) ? 3 : 0);
        if (score > bestScore) {
          bestScore = score;
          best = { name: castShort(c), file: path.join(projectDir(p.id), pg.file), w: pg.width, h: pg.height, box, score };
        }
      }
    }
    if (best && bestScore >= 3) picks.push(best);
  }
  return picks;
}

/**
 * Banco de retratos da série (projetos/_series/<chave>-retratos/): o melhor retrato de cada personagem fica guardado e serve às
 * outras partes. A parte 2 em diante já manda retratos desde o primeiro lote, antes de ter páginas lidas.
 */
type Bank = Record<string, { name: string; file: string; score: number; from: string; v?: number }>;
const bankDir = (p: StudioProject) => path.join(studioDir(), '_series', `${seriesKey(p)}-retratos`);
/** Retratos guardados da série, para a tela (arquivo absoluto de cada um). */
export function portraitBank(p: StudioProject): { key: string; name: string; file: string }[] {
  const dir = bankDir(p);
  return Object.entries(readBank(p)).map(([key, v]) => ({ key, name: v.name, file: path.join(dir, path.basename(v.file)) })).filter((x) => fs.existsSync(x.file));
}
function readBank(p: StudioProject): Bank {
  try {
    const all = listProjects();
    const bank = JSON.parse(fs.readFileSync(path.join(bankDir(p), 'index.json'), 'utf8')) as Bank;
    return Object.fromEntries(Object.entries(bank).filter(([, v]) => canRead(p, v.from, all)));
  } catch {
    return {};
  }
}
function saveToBank(p: StudioProject, name: string, cell: string, score: number, force = false) {
  try {
    let bank: Bank = {};
    try {
      bank = JSON.parse(fs.readFileSync(path.join(bankDir(p), 'index.json'), 'utf8')) as Bank;
    } catch {
      /* primeiro retrato */
    }
    const k = keyOf(name);
    if (!force && bank[k] && bank[k].score > score) return;
    fs.mkdirSync(bankDir(p), { recursive: true });
    const file = `${k}.jpg`;
    fs.copyFileSync(cell, path.join(bankDir(p), file));
    bank[k] = { name, file, score, from: p.id, ...(force ? { v: 2 } : {}) };
    fs.writeFileSync(path.join(bankDir(p), 'index.json'), JSON.stringify(bank, null, 1));
  } catch {
    /* banco é só ajuda */
  }
}


const portraitTried = new Set<string>();
/** Retratos que faltam no banco da série, recortados das páginas já lidas (sem IA, sem rótulo). Uma tentativa por projeto por sessão. */
export async function ensurePortraits(p: StudioProject): Promise<number> {
  if (portraitTried.has(p.id) || process.env.MANGA_RETRATOS === '0') return 0;
  portraitTried.add(p.id);
  const notes = readNotes(p.id);
  const cast = readCast(p.id);
  const bank = readBank(p);
  const stale = (k: string) => bank[k]?.from === p.id && bank[k].v !== 2; // feitos pela primeira versão (podiam ser balão de fala)
  const picks = portraitPicks(p, notes, cast).filter((x) => !bank[keyOf(x.name)] || bank[keyOf(x.name)].score < x.score || stale(keyOf(x.name)));
  let made = 0;
  const tmp = path.join(projectDir(p.id), '.progress');
  fs.mkdirSync(tmp, { recursive: true });
  for (const [i, x] of picks.entries()) {
    const cx = Math.round(x.box.x0 * x.w), cy = Math.round(x.box.y0 * x.h);
    const cw = Math.max(16, Math.round((x.box.x1 - x.box.x0) * x.w)), ch = Math.max(16, Math.round((x.box.y1 - x.box.y0) * x.h));
    const f = path.join(tmp, `retrato_tela_${i}.jpg`);
    try {
      await runFfmpeg(['-y', '-i', x.file, '-vf', `crop=${cw}:${ch}:${cx}:${cy},scale=240:240:force_original_aspect_ratio=increase,crop=240:240`, '-q:v', '4', '-frames:v', '1', f]);
      saveToBank(p, x.name, f, x.score, true);
      made++;
    } catch {
      /* retrato é só ajuda */
    } finally {
      fs.rmSync(f, { force: true });
    }
  }
  return made;
}

const sheetCache = new Map<string, LLMImage | null>();
/**
 * Folha com retratos pequenos dos principais e o nome de cada um (~150 px por retrato, ~400 tokens a folha).
 * null se não houver retratos confiáveis ainda.
 */
export async function portraitSheet(p: StudioProject, notes: Record<string, PageNote>, cast: CharacterEntry[], tmp: string): Promise<{ image: LLMImage; names: string[] } | null> {
  if (process.env.MANGA_RETRATOS === '0') return null;
  const picks = portraitPicks(p, notes, cast);
  // quem dos principais não tem retrato nesta parte: vem do banco da série (já pronto, com o nome)
  const bank = readBank(p);
  const fromBank = cast
    .filter((c) => isRealName(c.name))
    .slice(0, MAX_PORTRAITS)
    .map((c) => bank[keyOf(castShort(c))] ?? bank[keyOf(c.name)])
    .filter((b): b is Bank[string] => !!b && !picks.some((x) => keyOf(x.name) === keyOf(b.name)) && fs.existsSync(path.join(bankDir(p), b.file)))
    .slice(0, Math.max(0, MAX_PORTRAITS - picks.length));
  if (picks.length + fromBank.length < 2) return null;
  const key = `${p.id}:${picks.map((x) => `${x.name}@${x.file}`).join('|')}|${fromBank.map((b) => b.file).join('|')}`;
  const names = [...picks.map((x) => x.name), ...fromBank.map((b) => b.name)];
  if (sheetCache.has(key)) {
    const img = sheetCache.get(key);
    return img ? { image: img, names } : null;
  }
  const fontArg = boldFontArg();
  const cells: string[] = [];
  let own = 0;
  // nome único por chamada: os lotes leem em paralelo na mesma pasta temporária e um apagava o retrato do outro (EBUSY)
  const call = crypto.randomUUID().slice(0, 8);
  try {
    for (const [i, x] of picks.entries()) {
      const cx = Math.round(x.box.x0 * x.w), cy = Math.round(x.box.y0 * x.h);
      const cw = Math.max(16, Math.round((x.box.x1 - x.box.x0) * x.w)), ch = Math.max(16, Math.round((x.box.y1 - x.box.y0) * x.h));
      const label = x.name.replace(/[':\\]/g, ' ');
      const f = path.join(tmp, `retrato_${call}_${i}.jpg`);
      const vf = [
        `crop=${cw}:${ch}:${cx}:${cy}`,
        `scale=${PORTRAIT}:${PORTRAIT}:force_original_aspect_ratio=decrease`,
        `pad=${PORTRAIT}:${PORTRAIT}:(ow-iw)/2:(oh-ih)/2:color=white`,
        `pad=${PORTRAIT}:${PORTRAIT + LABEL_H}:0:${LABEL_H}:color=black`,
        `drawtext=${fontArg}text='${label}':fontcolor=white:fontsize=15:x=(w-text_w)/2:y=4`,
      ].join(',');
      await runFfmpeg(['-y', '-i', x.file, '-vf', vf, '-q:v', '5', '-frames:v', '1', f]);
      cells.push(f);
      if (x.score >= 6) saveToBank(p, x.name, f, x.score); // só retrato forte vai para a série (rosto falando, close)
    }
    own = cells.length;
    for (const b of fromBank) cells.push(path.join(bankDir(p), b.file));
    const cols = Math.min(4, cells.length);
    const rows = Math.ceil(cells.length / cols);
    const layout = cells.map((_, i) => `${(i % cols) * PORTRAIT}_${Math.floor(i / cols) * (PORTRAIT + LABEL_H)}`).join('|');
    const out = path.join(tmp, `retratos_${call}.jpg`);
    const filter =
      cells.length === 1
        ? 'null'
        : `${cells.map((_, i) => `[${i}:v]`).join('')}xstack=inputs=${cells.length}:layout=${layout}:fill=white,pad=${cols * PORTRAIT}:${rows * (PORTRAIT + LABEL_H)}:0:0:color=white`;
    await runFfmpeg(['-y', ...cells.flatMap((c) => ['-i', c]), '-filter_complex', filter, '-q:v', '5', '-frames:v', '1', out]);
    const image = imageFromFile(out);
    sheetCache.set(key, image);
    fs.rmSync(out, { force: true });
    return { image, names };
  } catch {
    sheetCache.set(key, null);
    return null;
  } finally {
    for (const c of cells.slice(0, own)) fs.rmSync(c, { force: true });
  }
}

/** Texto que acompanha a folha de retratos no pedido. */
export const portraitLegend = (n: number, names: string[]) =>
  `\nA ÚLTIMA imagem (imagem ${n}) NÃO é página: são RETRATOS de referência (${names.join(', ')}), cada um com o nome em cima. Não descreva essa imagem nem liste quadros dela; use-a só para reconhecer quem é quem nas páginas (rosto, cabelo, traço marcante; a roupa pode mudar). O retrato mostra quem está em destaque no quadro de onde saiu.`;
