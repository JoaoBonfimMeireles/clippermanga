import { obraTexto } from './obra';
import { cleanProjectCast, consolidateCast, isRealName, portraitLegend, portraitSheet, sameName, TITLE_WORD, isRoleLabel, roleOf } from './cast-sheet';
// "Ver uma vez, escrever muitas": a IA de visão olha cada página UMA vez e devolve uma descrição compacta em texto
// (acontecimentos, falas traduzidas e resumidas, personagens e os quadros com a caixa de cada um, tipo, impacto e giro).
// Fica em disco (<projeto>/page-notes.json, com cache por página): resumo do capítulo, roteiro, edição e memória da
// série trabalham só com esse texto. Se a IA cair no Claude, ele não recebe imagem nenhuma nessas etapas.
// As imagens vão reduzidas (lado maior 768 px, em cor (a cor do cabelo/roupa é a melhor pista de quem é quem; o custo em tokens é o mesmo), JPEG: ~40% menos tokens que 1024 px, com o
// texto dos balões ainda legível); tiras altas de webtoon são fatiadas nas sarjetas. Páginas sem conteúdo (em branco,
// logo e créditos do fim do capítulo) são puladas antes, sem gastar IA. As caixas voltam em frações da imagem enviada e são convertidas para frações da página original.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boldFontArg } from './font';
import { randomUUID } from 'node:crypto';
import { claudeLimits, imageFromFile, type LLMImage, type LLMProvider } from '@clipper/ai-providers';
import { CLAUDE_STOP_5H, claudeAccountFree } from './claude-accounts';
import { extractJson } from '@clipper/editing-planner';
import { runFfmpeg } from './ffmpeg';
import { isClaude } from './ai-meter';
import { getAiMode } from './ai-mode';
import { isAntigravityVisionPrimary, isModelUnavailableError } from './llm';
import { cleanRect } from './camera';
import { lockedSet } from './lock';
import { findDuplicatePages, stripDuplicatePages } from './page-dedupe';
import { projectDir, updateProject } from './store';
import { readSeries } from './series';
import { linkedProjects } from './work-link';
import { skillsPrompt } from './skills';
import { mapScene, mergeScenes, parseScene, SCENE_RULES, sceneText, type SceneNote } from './scene-notes';
import { resolveSpeakers } from './speaker-pass';
import { framingPrompt } from './learning';
import type { JobCtx } from './jobs';
import type { Rect, StudioPage, StudioProject } from './types';

/** Muda quando o prompt/formato das notas muda: as notas antigas são refeitas. */
export const NOTES_VERSION = 'notes-v1';

export type PanelKind = 'action' | 'reaction' | 'dialogue' | 'scene';
export interface PanelNote {
  /** Caixa justa do conteúdo do quadro (frações da página original). */
  box: Rect;
  /** Caixa menor só do essencial (rosto, golpe), quando ele ocupa só parte de um quadro grande. */
  focus?: Rect;
  what: string;
  kind: PanelKind;
  impact: number;
  rotate: 0 | 90 | -90;
}
export interface PageNote {
  v: string;
  /** Arquivo da página quando a nota foi feita (trocou a imagem → refaz). */
  file: string;
  events: string;
  /** Tipo de cena, quem faz o quê com quem, resultado e dúvidas (só nas leituras a partir de 22/12/2026). */
  scene?: SceneNote;
  dialogue: string;
  characters: string[];
  panels: PanelNote[];
  /** Página sem conteúdo (em branco ou quase lisa), pulada sem IA. */
  empty?: boolean;
  /** Travas que a leitura não passou nem na segunda tentativa (vale conferir a página). */
  doubts?: string[];
  /** Nomes já revisados (descrições genéricas trocadas pelos nomes da ficha). */
  namesFixed?: boolean;
}

const NOTES_SYSTEM = `Você lê páginas de mangá/manhwa/webtoon para um canal brasileiro de resumos narrados. Você só DESCREVE; outra etapa escreve a narração e monta o vídeo usando apenas o que você escrever (ela não vê as imagens). Seja fiel e compacto.

NOMES: use sempre o NOME CURTO do personagem, só o nome próprio sem sobrenome (ex.: na ficha "Sobrenome Fulano" → "Fulano"; veja a ficha de personagens no pedido) em vez de "um homem", "uma mulher", "o rapaz". Reconheça pela aparência descrita na ficha. Para o protagonista, "o protagonista" também vale. Só use descrição genérica se o personagem for realmente desconhecido. Quem já está na ficha, quando a aparência confirma, NUNCA vira "rapaz de cabelo claro", "mulher loira", "alguém" ou "fala não identificada": compare a aparência com a ficha e use o nome. Os personagens marcados como "deste capítulo" são os mais prováveis.

PROTAGONISTA: a roupa dele muda de uma fase para outra e ele aparece de costas, de longe, caído ou só em parte. Compare com os quadros e páginas vizinhas: mesma roupa e mesma ação em sequência = é ele, escreva "o protagonista" (ou o nome), nunca "um garoto" ou "um homem". Quem os outros chamam de "moço"/"senhor" olhando para ele também é ele.

BALÃO: não tem prioridade na imagem (o app apaga ou corta); a caixa do quadro é a da arte e pode cortar balão. Dele só interessa o sentido da fala.
QUEM FALA: quem a ponta do balão indica; caixa retangular = narração; não deu para saber = "Ele" ou "Ela". Não dê a fala a quem está de boca fechada, de costas ou fora do quadro sem motivo. Numa conversa, as falas costumam alternar entre os dois lados: confira se faz sentido quem responde a quem. Uma relíquia/criatura que fala não é o seu dono. Use o "contexto anterior" do pedido para saber quem estava na cena.

FIDELIDADE: descreva só o que está desenhado. Não invente golpe, batida, explosão ou ferimento que não aparece; contato próximo de rostos é beijo/abraço, não ataque. Se a cena for ambígua, diga que é ambígua em vez de adivinhar.

Para cada PÁGINA (pode vir em várias imagens, fatias de cima para baixo da mesma tira):
- "events": o que acontece, em ordem, em 1 a 2 frases curtas (quem faz o quê, viradas, revelações, golpes, emoção). Não repita o que já está nos quadros: dê o sentido da página.
- "dialogue": as falas e narrações que importam para a trama, TRADUZIDAS para português do Brasil em estilo telegráfico e curto ("Fulano: ..."; "Narração: ..."), mantendo informação, tom e revelações. Pule cumprimentos, hesitações ("Ugh...", "O-o quê?!"), repetições, onomatopeias, créditos e avisos. UMA fala por linha, separadas por \\n (nunca ";" ou "|"), sempre "Nome: texto". Vazio se não houver.
- "characters": nomes (ou descrição curta, se não tiver nome) de quem aparece.
- "panels": os quadros com conteúdo, na ordem de leitura. Cada um:
  "img": número da imagem em que ele está;
  "box": [x0,y0,x1,y1] em frações 0..1 DESSA imagem (x da esquerda, y do topo). A caixa é O QUADRO INTEIRO, de borda a borda: toda a largura e toda a altura do quadro desenhado, com personagem INTEIRO (da cabeça aos pés quando aparece assim), arma e criatura inteiras. Essa caixa vira o recorte do vídeo: caixa pequena = imagem ampliada e sem a cena. NUNCA devolva um pedaço (rosto, mão, faixa) de dentro de um quadro maior e NUNCA corte cabeça, corpo ou arma ao meio. Tire só sarjetas, margens, marca d'água e créditos. WEBTOON SEM MOLDURAS (desenho contínuo, sem bordas de quadro): NÃO invente quadros nem corte a página em pedaços; as bordas da caixa só podem ficar em faixa lisa (fundo uniforme/sarjeta), nunca no meio de personagem, cabelo ou cenário (um balão atravessando a faixa não conta: pode passar a borda por cima dele). Na dúvida, devolva UM quadro com a página inteira (ou o trecho entre duas faixas lisas) em vez de cortar o desenho. A caixa é a da CENA desenhada: balão ou caixa de texto que passa da borda do desenho é CORTADO, nunca aumente a caixa por causa dele; nunca devolva um quadro que seja só balão/caixa de texto (o texto dele vai em "dialogue"). Só divida um quadro quando a altura passa de 1,9 vezes a largura: em trechos que cobrem toda a largura, cada um com uma sub-cena completa;
  "focus": opcional e RARO, só em quadros de impacto 8+ [x0,y0,x1,y1] só do essencial (rosto, reação) quando ele ocupa bem menos da metade do quadro; o focus mostra o rosto/personagem INTEIRO e nunca corta cabeça, corpo ou arma;
  "what": o que o quadro mostra em até 10 palavras (quem, ação/expressão);
  "kind": "action" (luta, golpe, corrida, explosão, poder), "reaction" (rosto, surpresa, emoção), "dialogue" (conversa) ou "scene" (lugar ou personagem novo);
  "impact": 1 a 10, o quanto o momento importa para a história (9-10 clímax/virada/revelação/golpe decisivo/morte/primeira aparição importante; 6-8 ação forte, emoção marcante, informação da trama; 3-5 transição, contexto; 1-2 enchimento). Seja criterioso: nem tudo é 8+;
  "rotate": 90 ou -90 se o quadro foi desenhado de lado (90 = o que está à ESQUERDA vai para cima; -90 = o que está à DIREITA vai para cima), senão 0.
- Desenhos colados ou sobrepostos que mostram o MESMO momento (golpe e quem apanha, quem fala e quem ouve) são UM quadro, com uma caixa só.
- Pule transições, logos, créditos, avisos e páginas sem história (devolva "panels": []).
- PROPAGANDA DA SCAN (regra rígida, vale para o INÍCIO e o RODAPÉ de cada capítulo e para qualquer ponto da tira): "SUPPORT US", "REZO SCANS", "Produce by Rezo Team", rezoscan.org, "Reminder", "read at mgeko", Discord, Ko-fi, Patreon, links e nomes de site/grupo, mascote da scan, "junte-se/recrutamos", créditos de tradução/edição, capas e títulos de divulgação, anúncios de OUTRAS obras, marca d'água (ex.: bilibili) NUNCA são quadros de história, mesmo quando dividem a mesma tira com um quadro real, mesmo com personagem desenhado ou balão ("Okay!") perto deles. Liste só o quadro de história de verdade; se a tira inteira for isso, "panels": []. Não descreva a propaganda em "what"; em "events" escreva só "página de divulgação da scan, sem história".
- NÃO liste quadros de enchimento (impacto 1-2: objeto solto, fundo, repetição sem ação nova). No MÁXIMO 8 quadros por página: junte os parecidos e fique com os que mais importam.
- JSON compacto: sem espaços extras, números com no máximo 2 casas decimais.

FICHA: em "newCharacters", liste quem teve o NOME revelado nestas páginas (fala, apresentação, legenda) e ainda não está na ficha, com a aparência para reconhecer depois (cabelo, roupa, traço marcante; até 15 palavras). Se alguém da ficha ganhou informação nova (cargo, apelido), pode repetir com a aparência atualizada. Vazio se nada novo.

Responda SOMENTE JSON:
{"pages":[{"page":1,"events":"...","dialogue":"...","characters":["..."],"panels":[{"img":1,"box":[0.05,0.02,0.95,0.31],"what":"...","kind":"action","impact":7,"rotate":0}]}],"newCharacters":[{"name":"...","look":"..."}]}`;

/**
 * Regras extras da leitura por lotes (Claude/Haiku), contra os erros vistos no Earthen: protagonista com rótulo de papel
 * ("Cunhado", "Moça"), nome inventado, mesma pessoa com dois nomes, fala dada a quem não falou. MANGA_NOTES_V1=1 volta ao prompt antigo.
 */
const NOTES_V2 = `

REGRAS EXTRAS (valem sobre as anteriores):
- FAMÍLIA E SOBRENOME: o nome de família vem primeiro (Coreia/China). Quando personagens dividem o sobrenome (irmãos, pai e filho), a ficha traz o 2º nome como nome curto (ex.: "Fulano" para Sobrenome Fulano, "Beltrano" para Sobrenome Beltrano): use sempre o nome antes do parêntese e nunca só o sobrenome repetido. O protagonista, em falas dele, é "eu"; quando a página se refere a ele, use o nome curto dele.
- NOME SÓ COM BASE: use um nome apenas se estiver na ficha ou se aparecer dito/escrito na própria página (apresentação, legenda, alguém chamando a pessoa). Nunca invente nem adivinhe nome.
- SEM NOME: se for figurante sem importância para a história (passante, capanga, cliente, guarda, aluno), escreva só o papel curto ("figurante", "guarda", "cliente"). Se parecer alguém importante, descreva em poucas palavras ("mulher de cabelo prateado") e repita SEMPRE a mesma descrição nas páginas seguintes; a mesma pessoa não pode ter dois rótulos.
- FALANTE QUE NÃO DÁ PARA IDENTIFICAR: nunca escreva "Alguém", "Voz" solta nem "fala não identificada". Use "Ele" ou "Ela" (pelo que o desenho mostra, ou pelo tom e pelo contexto da conversa); se for uma voz fora do quadro e não der para saber o gênero, "Voz de homem" ou "Voz de mulher". Se for da mesma pessoa de uma fala anterior da página, use o mesmo rótulo dela.
- PAPEL E RELAÇÃO NÃO SÃO NOME: "cunhado", "moça", "irmã", "mestre" só valem como rótulo de figurante. Se o balão diz "sou seu cunhado", a relação é de quem fala: olhe a imagem para saber quem é (um personagem da ficha ou não) antes de usar o papel como falante. Nunca troque o protagonista nem alguém da ficha por papel ou relação.
- QUEM FALA, ANTES DAS FALAS: em cada página, preencha "falantes" (lista, antes de "dialogue"): para cada balão, "N. quem — pista", onde a pista diz para quem a ponta do balão aponta (até 8 palavras). Só depois escreva "dialogue" com os mesmos falantes. Ex.: "falantes":["1. Fulano — ponta aponta para o homem de azul","2. figurante — ponta sai do canto direito"].
- RABICHO VENCE A PROXIMIDADE: o balão perto de alguém pode ser de quem está no quadro de CIMA ou de BAIXO; siga a ponta, não a distância.
- ENTRE FATIAS: a mesma página pode vir em várias imagens (fatias de cima para baixo). Ponta que sai pela borda de baixo de uma fatia aponta para quem está no topo da fatia seguinte (e vice-versa).
- BALÕES EMENDADOS (encostados ou ligados) são de UMA pessoa só: a que a única ponta indica. Balão comum sem ponta continua o falante do balão anterior; caixa retangular ou colorida é narração; balão-nuvem ou trilha de bolinhas é pensamento.`;
const notesV2 = () => (process.env.MANGA_NOTES_V1 ? '' : NOTES_V2);

// ---- leitura híbrida: Sonnet nas primeiras páginas, guia de personagens, Haiku no resto ----
/** MANGA_READ_SONNET_PAGES: quantas páginas iniciais da obra o Sonnet lê (padrão 75; 0 = Sonnet em tudo). */
const sonnetPages = (level?: string) => {
  if (level === 'sonnet') return Infinity; // projeto fixado no Sonnet: nada de Haiku no resto
  const n = Number(process.env.MANGA_READ_SONNET_PAGES ?? 75);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : Infinity;
};
const GUIDE_USE = `COMO USAR OS GUIAS: reconheça pelo que NÃO muda (cabelo, rosto, olhos, porte, marcas), porque a roupa muda de uma cena para outra. De costas ou de longe, só dê o nome se o guia e a sequência da cena confirmarem. Se não bater com nenhum guia, descreva em poucas palavras ou use "figurante": nunca force um nome. O guia não é cena: não escreva nada dele em "events" ou "dialogue".
`;

// ---- ficha de personagens (nome + aparência), cresce durante a leitura e vai em cada pedido ----
export interface CharacterEntry {
  name: string;
  look: string;
  /** Outras grafias e apelidos do mesmo personagem (viram o nome curto nas notas). */
  aliases?: string[];
  /** Nome curto escolhido pela passada da obra inteira ("Fugui" de "Wang Fugui"); vale mais que a regra automática. */
  short?: string;
  /** O protagonista (só um na ficha). */
  protagonist?: boolean;
  /** Troca de corpo/identidade do protagonista (regressão, reencarnação): nome e página em que passa a valer. */
  identities?: { name: string; from: number }[];
  /** Guia de reconhecimento (frente, costas, roupas, marcas fixas), escrito pelo Sonnet depois das primeiras páginas, para o Haiku. */
  guide?: string;
}
const castFile = (projectId: string) => path.join(projectDir(projectId), 'characters.json');
export function readCast(projectId: string): CharacterEntry[] {
  try {
    const v = JSON.parse(fs.readFileSync(castFile(projectId), 'utf8'));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
export function writeCast(projectId: string, cast: CharacterEntry[]) {
  fs.writeFileSync(castFile(projectId), JSON.stringify(cast, null, 1));
}
/** Nome que só descreve (papel/aparência), não um nome próprio: não vale como "personagem conhecido" de outra parte. */
const ROLE_WORD = /^(figura|criatura|personagem|guerreiros?|drag[aã]o|lutador|capanga|sombra|espadachim|sobretudo|corpo|crian[cç]a|rapaz|homem|mulher|noiv[ao]|cabelo|terno|mo[cç]a|fada|p[aá]ssaro|velho|ferido|presidente|chefe|observador|constela[cç][aã]o|monarca|lorde|entidade)\b/i;
/**
 * Uma parte nova da mesma série (ex.: capítulos 16-22 depois dos 1-15) começava com a ficha de personagens VAZIA e a leitura das
 * páginas chamava todo mundo de "homem de roupa branca"/"Noivo"/"Moça". Agora a ficha herda, das outras partes da série:
 *  - os nomes próprios já descobertos (com a aparência);
 *  - os personagens da memória da série (nome + papel), mesmo sem aparência (a leitura dá o nome quando a fala/legenda confirma).
 * O que a parte já tem na própria ficha vale mais. Devolve quantos entraram.
 */
export function inheritCast(p: StudioProject): number {
  const own = readCast(p.id);
  const has = (n: string) => own.some((x) => x.name.toLowerCase() === n.toLowerCase() || shortName(x.name).toLowerCase() === shortName(n).toLowerCase());
  const seriesMem = readSeries(p);
  const bibleText = (seriesMem?.stages ?? []).map((st) => st.bible).join('\n') + '\n' + (seriesMem?.bible ?? '');
  let added = 0;
  const sibs = linkedProjects(p);
  for (const o of sibs) {
    // ficha que já passou pela conferência da obra inteira (.progress/elenco.json) é confiável: herda sem exigir a memória
    const checked = fs.existsSync(path.join(projectDir(o.id), '.progress', 'elenco.json'));
    for (const c of readCast(o.id)) {
      const name = String(c?.name ?? '').trim();
      if (!name || GENERIC_NAME.test(name) || ROLE_WORD.test(name) || has(name)) continue;
      // só nomes que a memória da série confirma (evita lixo de leitura, como nome de outra obra)
      if (checked ? !isRealName(name) : bibleText && !bibleText.toLowerCase().includes(castShort(c).toLowerCase())) continue;
      own.push({ name, look: String(c.look ?? '').slice(0, 140), ...(c.short ? { short: c.short } : {}), ...(c.aliases?.length ? { aliases: c.aliases } : {}), ...(checked && c.protagonist && !own.some((x) => x.protagonist) ? { protagonist: true } : {}) });
      added++;
    }
  }
  // personagens da memória da série: "- Nome: papel" (aparência desconhecida, o papel ajuda a ligar "o Noivo" a quem se casa com quem)
  for (const m of bibleText.matchAll(/^- ([A-ZÀ-Ú][\wÀ-ú'-]+(?: [A-ZÀ-Ú][\wÀ-ú'-]+)?)(?: \([^)]*\))?: (.{10,})$/gm)) {
    const name = m[1].trim();
    if (ROLE_WORD.test(name) || GENERIC_NAME.test(name) || has(name) || !/^[A-ZÀ-Ú]/.test(name)) continue;
    // só pessoas: a memória também lista termos/lugares; pessoa tem hífen no nome ou aparece na seção de personagens
    const pos = bibleText.indexOf(m[0]);
    const sec = bibleText.lastIndexOf('PERSONAGENS', pos);
    const sec2 = bibleText.lastIndexOf('TERMOS', pos);
    if (sec < 0 || sec2 > sec) continue;
    own.push({ name, look: `(aparência ainda não vista) ${m[2].slice(0, 110)}` });
    added++;
  }
  if (added) writeCast(p.id, own);
  return added;
}
const GENERIC_NAME = /^(um|uma|o|a|os|as)\s|homem|mulher|rapaz|garota|menino|menina|desconhecid|protagonista|narra/i;
/** Nome de verdade, não descrição ("Figura Capa Longa", "Personagem de cabelo preso"). */
export const isProperName = (name: string) => /^\p{Lu}/u.test(name) && !GENERIC_NAME.test(name) && !ROLE_WORD.test(name) && !/^(garot[oa]|jovem|senhor[a]?|soldado|pessoa|figura|personagem|criatura)/i.test(name) && !/\s(de|do|da|com)\s+(cabelo|capa|manto|terno|roupa|m[aá]scara|armadura|capuz|[oó]culos|camisa|silhueta)/i.test(name);
/** Junta os personagens novos na ficha (mesmo nome: atualiza a aparência). Devolve quantos entraram. */
function mergeCast(cast: CharacterEntry[], add: unknown): number {
  let n = 0;
  for (const c of Array.isArray(add) ? add : []) {
    const name = String(c?.name ?? '').trim().slice(0, 40);
    const look = String(c?.look ?? '').trim().slice(0, 140);
    if (!name || !isRealName(name)) continue;
    const old = cast.find((x) => x.name.toLowerCase() === name.toLowerCase()) ?? cast.find((x) => [x.name, ...(x.aliases ?? [])].some((a) => sameName(a, name)));
    if (old) {
      // com guia do Sonnet, uma leitura posterior do Haiku não troca a aparência
      if (look && !old.guide) old.look = look;
    } else {
      cast.push({ name, look });
      n++;
    }
  }
  return n;
}
/**
 * Nome curto (só o nome próprio, sem sobrenome): "Seo Joo-heon" → "Joo-heon" (coreano/chinês: sobrenome curto vem
 * antes); "John Smith" → "John".
 */
export function shortName(full: string): string {
  const t = full.trim().split(/\s+/);
  // "Pai de Oscar" é um rótulo inteiro, não nome + sobrenome
  if (t.length < 2 || t.some((w) => /^(de|da|do|das|dos)$/i.test(w))) return full.trim();
  // título na frente ("Professor Martin", "CEO Kwon", "Coronel Yanggi"): o nome é o que vem depois, não o título
  if (TITLE_WORD.test(t[0])) return shortName(t.slice(1).join(' '));
  // sobrenome coreano/chinês vem antes: curto (Seo, Kim, Li) ou um dos conhecidos de 4+ letras (Wang Fugui, Jiang Luofu, Park Jisoo)
  const familyFirst = (t[0].replace(/-/g, '').length <= 3 && !WEST_SHORT_GIVEN.has(t[0].toLowerCase())) || (t.length === 2 && CJK_SURNAME.has(t[0].toLowerCase()));
  if (!familyFirst) return t[0];
  const given = t.slice(1).join(' ');
  // nome de 1-2 letras ("Zu An" → "An", "Zhou Yi" → "Yi") some na narração falada ("o An" soa "ã"): fica o nome inteiro
  return given.replace(/[^\p{L}]/gu, '').length <= 2 ? full.trim() : given;
}
/** Sobrenomes coreanos/chineses romanizados de 4+ letras (os de até 3 letras já contam como sobrenome pelo tamanho). */
const CJK_SURNAME = new Set(
  (
    'park choi kang jung jeong hwang kwon baek shin yoon jang seong hong moon yang song ryoo namgung jeon cheon chae kwak heo ' +
    'wang chen zhang jiang huang zhou zhao tang liang zheng xiang feng shen deng qian meng peng dong kong fang xiong zhong shang cheng ' +
    'ouyang situ sima zhuge xiao jian qiao duan xiao yuan ning gong rong murong shangguan dugu'
  ).split(' '),
);
/** Prenomes ocidentais de até 3 letras ("Leo Plov" → "Leo", não "Plov"). */
const WEST_SHORT_GIVEN = new Set('leo max ian kai ben tom sam eli ray roy ada amy eva ivy zoe mia ana joe jay dan rex gus ned ted ali ash lia noa liz'.split(' '));
/** Nome curto de um personagem: o escolhido pela passada da obra inteira, se for válido; senão a regra automática. */
export function castShort(c: CharacterEntry): string {
  const s = (c.short ?? '').trim();
  const words = c.name.trim().toLowerCase().split(/\s+/);
  const ok = !!s && s.replace(/[^\p{L}]/gu, '').length >= 3 && (s.toLowerCase() === c.name.trim().toLowerCase() || s.toLowerCase().split(/\s+/).every((w) => words.includes(w)));
  return ok ? s : shortName(c.name);
}
/**
 * Nome curto de cada personagem da ficha. Nome com 2+ palavras que terminaria igual ao de OUTRO personagem (Zhou Yi, Zhou Yun e
 * Zhou Huang → todos "Zhou") fica com o nome completo: senão irmão e irmã viram a mesma pessoa no texto.
 */
let shortCache: { cast: CharacterEntry[]; n: number; last: string; map: Map<string, string> } | null = null;
function shortMap(cast: CharacterEntry[]): Map<string, string> {
  const last = cast.at(-1)?.name ?? "";
  if (shortCache && shortCache.cast === cast && shortCache.n === cast.length && shortCache.last === last) return shortCache.map;
  const by = new Map<string, string[]>();
  for (const c of cast) {
    const t = c.name.trim().split(/\s+/);
    if (t.length < 2) continue;
    const k = castShort(c).toLowerCase();
    by.set(k, [...(by.get(k) ?? []), c.name]);
  }
  const map = new Map<string, string>();
  for (const c of cast) {
    const sh = castShort(c);
    const clash = (by.get(sh.toLowerCase())?.length ?? 0) > 1 && sh !== c.name.trim();
    // nome de família primeiro (Coreia/China): com sobrenome repetido usa o 2º nome (Zhou Yi → Yi); se ele também repetir, o nome completo
    const given = c.name.trim().split(/\s+/).slice(1).join(' ');
    const givenClash = clash && cast.filter((o) => o !== c && o.name.trim().split(/\s+/).length >= 2 && o.name.trim().split(/\s+/).slice(1).join(' ').toLowerCase() === given.toLowerCase()).length > 0;
    map.set(c.name, clash ? (givenClash ? c.name.trim() : given) : sh);
  }
  shortCache = { cast, n: cast.length, last, map };
  return map;
}
const shortIn = (cast: CharacterEntry[], name: string) => shortMap(cast).get(name) ?? shortName(name);
/** Ficha no pedido; `recent` = nomes que já apareceram neste capítulo (vão primeiro, marcados). */
const castText = (cast: CharacterEntry[], recent: Set<string> = new Set(), withGuide = false) => {
  if (!cast.length) return 'Ficha de personagens: vazia por enquanto.\n';
  const line = (c: CharacterEntry) =>
    `- ${shortIn(cast, c.name)} (${c.name}${c.aliases?.length ? `; também chamado: ${c.aliases.slice(0, 4).join(', ')}` : ''})${c.protagonist ? ' [PROTAGONISTA: em falas dele é "eu"]' : ''}: ${c.look}${c.identities?.length ? ` [identidades: ${c.identities.map((x) => `${x.name} a partir da página ${x.from}`).join('; ')}]` : ''}`;
  const full = (c: CharacterEntry) => line(c) + (withGuide && c.guide ? `\n    GUIA: ${c.guide}` : '');
  const hot = cast.filter((c) => recent.has(shortIn(cast, c.name)) || recent.has(c.name) || (c.aliases ?? []).some((a) => recent.has(a)));
  // as descrições que viraram "nome" enchem a ficha: sem elas, os primeiros (protagonista e elenco principal) e os mais novos
  const named = cast.filter((c) => !hot.includes(c) && isRealName(c.name)).sort((a, b) => Number(!!b.protagonist) - Number(!!a.protagonist));
  const room = Math.max(40, 100 - hot.length);
  const rest = named.length <= room ? named : [...named.slice(0, 25), ...named.slice(-(room - 25))];
  return `Ficha de personagens (use o NOME CURTO, antes do parêntese; nome completo e aparência só para reconhecer):\n${hot.length ? `Deste capítulo:\n${hot.map(full).join('\n')}\nOutros:\n` : ''}${rest.map(full).join('\n')}\n${withGuide && cast.some((c) => c.guide) ? GUIDE_USE : ''}`;
};
/** Ficha para quem escreve a narração: elenco principal e quem aparece nas páginas do trecho. */
export const castFor = (projectId: string, names: Iterable<string>) => castText(readCast(projectId), new Set(names));
/** Falas: uma por linha, mesmo que a IA mande lista, ";" ou "|". */
function normDialogue(d: unknown): string {
  let s = Array.isArray(d) ? d.map(String).join('\n') : String(d ?? '');
  s = s.trim();
  if (!s.includes('\n')) s = s.split(/\s*(?:;|\s\|\s|\s\/\s)\s*(?=[^:;|]{1,40}:)/).join('\n');
  if (!s.includes('\n')) s = s.split(/(?<=[.!?…~])\s+(?=[A-ZÀ-Ú][^:.!?\n]{0,35}:\s)/).join('\n');
  return s.split('\n').map((l) => l.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean).join('\n');
}
/** Nome completo → nome curto em todos os campos da nota. Devolve true se mudou algo. */
function shortenNote(n: PageNote, cast: CharacterEntry[]): boolean {
  const before = JSON.stringify(n);
  n.events = shortenNames(n.events, cast);
  n.dialogue = shortenNames(n.dialogue, cast);
  n.characters = [...new Set(n.characters.map((c) => shortenNames(c, cast)))];
  for (const q of n.panels) q.what = shortenNames(q.what, cast);
  mapScene(n, (t) => shortenNames(t, cast));
  if (!process.env.MANGA_NOTES_V1) nameHints(n, cast);
  protagonistLabel(n, cast);
  return JSON.stringify(n) !== before;
}
/**
 * "Protagonista" como dono da fala ou na lista de personagens vira o nome curto dele (o Sonnet listava o nome e escrevia
 * "Protagonista:" nas falas). Só com um protagonista na ficha e sem troca de identidade; no texto corrido "o protagonista" fica.
 */
function protagonistLabel(n: PageNote, cast: CharacterEntry[]): void {
  const mains = cast.filter((c) => c.protagonist);
  if (mains.length !== 1 || mains[0].identities?.length) return;
  const name = shortIn(cast, mains[0].name);
  if (!isProperName(name)) return;
  n.dialogue = n.dialogue
    .split('\n')
    .map((l) => l.replace(/^(\s*)(?:o\s+)?protagonista\s*:/i, (_m, sp: string) => `${sp}${name}:`))
    .join('\n');
  n.characters = [...new Set(n.characters.map((c) => (/^(?:o\s+)?protagonista$/i.test(c.trim()) ? name : c)))];
}
/**
 * Nome completo escrito junto ("Zuan", "Zu-An" de "Zu An") → nome curto. O pedaço descartado sozinho ("Zu") NÃO vale: é sobrenome, e a
 * família divide (o "An" de "An Bokdeok" transformava o filho "An Gijeong" em "Bokdeok Gijeong", o vilão com o nome do avô morto).
 */
export function aliasMap(cast: CharacterEntry[]): Map<string, string> {
  const owners = new Map<string, Set<string>>();
  const add = (w: string, who: string) => {
    const k = w.toLowerCase();
    if (!owners.has(k)) owners.set(k, new Set());
    owners.get(k)!.add(who);
  };
  const out = new Map<string, string>();
  for (const c of cast) {
    const short = shortIn(cast, c.name);
    const t = c.name.trim().split(/\s+/);
    if (short === c.name.trim() || t.length < 2) continue;
    add(t.join(''), short);
    add(t.join('-'), short);
  }
  for (const w of cast.flatMap((c) => c.name.trim().split(/\s+/))) add(w, '\0'); // palavra que aparece em mais de um nome é ambígua
  const count = new Map<string, number>();
  // só nomes com 2+ palavras contam: uma entrada solta "Zu" na ficha é o próprio apelido, não outra pessoa
  for (const c of cast) {
    const t = c.name.trim().split(/\s+/);
    if (t.length >= 2) for (const w of new Set(t.map((x) => x.toLowerCase()))) count.set(w, (count.get(w) ?? 0) + 1);
  }
  for (const [k, who] of owners) {
    const real = [...who].filter((x) => x !== '\0');
    if (real.length === 1 && (count.get(k) ?? 0) <= 1 && real[0].toLowerCase() !== k) out.set(k, real[0]);
  }
  return out;
}
const INTRO_RE = /(?:meu nome (?:é|,)\s*|me chamo\s+|eu sou\s+(?:o\s+|a\s+)?|\bsou\s+(?:o\s+|a\s+)?)([A-ZÀ-Ú][\p{L}'’-]+(?:\s[A-ZÀ-Ú][\p{L}'’-]+)?)/u;
/**
 * Duas correções seguras, sem IA:
 *  1) nome completo escrito junto ("Zuan" → "An" quando a ficha tem "Zu An"), só se é de um personagem só;
 *  2) falante que NÃO está na ficha e se apresenta na própria fala ("meu nome é Wei Suo") ganha o nome que disse.
 * Nada de ligar "cunhado"/"moça" a ninguém por código: relação e papel ficam como a IA leu.
 */
function nameHints(n: PageNote, cast: CharacterEntry[]) {
  if (!cast.length) return;
  const known = new Set(cast.flatMap((c) => [c.name.toLowerCase(), shortIn(cast, c.name).toLowerCase()]));
  const swap = (from: string, to: string) => {
    const re = new RegExp(`(?<![\\p{L}'’-])${esc(from)}(?![\\p{L}'’-])`, 'giu');
    n.events = n.events.replace(re, to);
    n.dialogue = n.dialogue.replace(re, to);
    n.characters = [...new Set(n.characters.map((c) => c.replace(re, to)))];
    for (const q of n.panels) q.what = q.what.replace(re, to);
    mapScene(n, (t) => t.replace(re, to));
  };
  for (const [alias, to] of aliasMap(cast)) swap(alias, to);
  for (const line of n.dialogue.split('\n')) {
    const i = line.indexOf(':');
    if (i < 1 || i > 40) continue;
    const label = line.slice(0, i).trim();
    if (/^(narra|sistema|legenda|fora do|fala)/i.test(label) || known.has(label.toLowerCase()) || /\(/.test(label)) continue;
    const m = INTRO_RE.exec(line.slice(i + 1));
    const name = m?.[1].trim();
    if (!name || !isProperName(name) || /^(mestre|senhor|irm[ãa]o|irm[ãa]|chefe|rei|rainha|pr[ií]ncipe|princesa)/i.test(name) || name.toLowerCase() === label.toLowerCase()) continue;
    swap(label, name);
  }
}
/** Troca nomes completos da ficha pelo nome curto num texto. */
function shortenNames(s: string, cast: CharacterEntry[]): string {
  for (const c of cast) {
    const sh = shortIn(cast, c.name);
    if (sh !== c.name) s = s.replace(new RegExp(esc(c.name), 'gi'), sh);
  }
  return s;
}

/** Uso do plano do Claude (janela de 5 h), para mostrar no progresso e travar antes de esgotar. */
function claudeUsageTag(): string {
  const l = claudeLimits();
  if (!l || l.fiveHour == null || Date.now() - l.at > 15 * 60_000) return '';
  const reset = l.fiveHourResetsAt ? `, renova ${new Date(l.fiveHourResetsAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : '';
  return ` · Claude 5h: ${Math.round(l.fiveHour * 100)}%${reset}`;
}

// Dimensões otimizadas para visão de IA com economia máxima de tokens sem perda de legibilidade
const MAX_SIDE = 512; // lado maior otimizado (alinhado a tiles 256x256 do Gemini)
const SLICE_W = 480; // largura de fatias de tira alta
const SLICE_H = 512; // altura máxima de fatias
/** Leitura no Sonnet: tira com o dobro da largura (400 px). Com 200-270 px o desenho de uma luta virava borrão e só o texto era legível. */
const FINE_W = 400;
const FINE_H = 1000;
const TALL = 2.6; // fatiamento só em tiras bem altas (>2.6x largura), preservando páginas intactas sem cortes no meio

/** Propaganda/créditos da scan: nunca vira recorte (rodapé e início de capítulo). */
export const PROMO_RE = /patreon|ko-?fi|discord|support us|apoie|\bscans?\b|scanlat|divulga[cç]|an[uú]ncio|publicidade|recrut(ando|amento) (d[ea] )?(scan|equipe|tradutores|editores|staff)|cr[eé]ditos|marca d.[aá]gua|watermark|bilibili|tela de suporte|logo d|banner|capa de (divulga|t[ií]tulo)|outras obras|outros t[ií]tulos/i;
/** A página É divulgação quando o resumo já começa por ela; citada no fim ("a última fatia é divulgação da scan") é só rodapé. */
export const isPromoPage = (events: string) => PROMO_RE.test(events.split(/(?<=[.!?])\s+/)[0]);
/** Descarta quadros de propaganda; se a página inteira foi lida como divulgação, nenhum quadro fica. */
export function stripPromo<T extends { events: string; panels: PanelNote[] }>(n: T): T {
  const page = isPromoPage(n.events);
  const panels = page ? [] : n.panels.filter((q) => !PROMO_RE.test(q.what));
  return panels.length === n.panels.length ? n : { ...n, panels };
}

const notesFile = (projectId: string) => path.join(projectDir(projectId), 'page-notes.json');

export function readNotes(projectId: string): Record<string, PageNote> {
  try {
    const all = JSON.parse(fs.readFileSync(notesFile(projectId), 'utf8')) as Record<string, PageNote>;
    return Object.fromEntries(Object.entries(all).filter(([, n]) => n?.v === NOTES_VERSION).map(([k, n]) => [k, stripPromo(n)]));
  } catch {
    return {};
  }
}

export function writeNotes(projectId: string, notes: Record<string, PageNote>) {
  const f = notesFile(projectId);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(notes));
  try {
    fs.renameSync(tmp, f);
  } catch {
    fs.writeFileSync(f, fs.readFileSync(tmp));
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Quanto da página tem "tinta" (0..1): reduzida a 64x96 em cinza, a fração de pontos longe da cor do fundo.
 * Medido no Tomb Raider King: logo + créditos do fim do capítulo ficam em 8–12%; páginas com quadro de história, 15%+.
 */
async function inkRatio(img: string): Promise<number> {
  const SW = 64, SH = 96;
  const raw = path.join(os.tmpdir(), `manga-blank-${randomUUID().slice(0, 8)}.gray`);
  try {
    await runFfmpeg(['-i', img, '-vf', `scale=${SW}:${SH},format=gray`, '-f', 'rawvideo', '-frames:v', '1', raw]);
    const px = fs.readFileSync(raw);
    if (px.length < SW * SH) return 1;
    // cor do fundo = a mais comum
    const hist = new Array(256).fill(0);
    for (let i = 0; i < SW * SH; i++) hist[px[i]]++;
    const bg = hist.indexOf(Math.max(...hist));
    let ink = 0;
    for (let i = 0; i < SW * SH; i++) if (Math.abs(px[i] - bg) > 40) ink++;
    return ink / (SW * SH);
  } catch {
    return 1; // na dúvida, não pula (vai para a IA)
  } finally {
    fs.rmSync(raw, { force: true });
  }
}

/**
 * "Impressão digital" da página (dHash 16x16 = 256 bits): cada bit diz se o pixel é mais claro que o vizinho da direita.
 * Páginas quase iguais (créditos, avisos, propaganda repetidos em todo capítulo) ficam a poucos bits de distância.
 */
async function pageHash(img: string): Promise<string | null> {
  const W = 17, H = 16;
  const raw = path.join(os.tmpdir(), `manga-hash-${randomUUID().slice(0, 8)}.gray`);
  try {
    await runFfmpeg(['-i', img, '-vf', `scale=${W}:${H},format=gray`, '-f', 'rawvideo', '-frames:v', '1', raw]);
    const px = fs.readFileSync(raw);
    if (px.length < W * H) return null;
    const bits = Buffer.alloc(32);
    for (let y = 0; y < H; y++) for (let x = 0; x < 16; x++) if (px[y * W + x] > px[y * W + x + 1]) bits[(y * 16 + x) >> 3] |= 1 << (x & 7);
    return bits.toString('hex');
  } catch {
    return null;
  } finally {
    fs.rmSync(raw, { force: true });
  }
}
const POP = Array.from({ length: 256 }, (_, i) => i.toString(2).replace(/0/g, '').length);
function hamming(a: Buffer, b: Buffer): number {
  let d = 0;
  for (let i = 0; i < 32; i++) d += POP[a[i] ^ b[i]];
  return d;
}

/** Linhas "calmas" (sarjeta, fundo liso) da página, para fatiar tiras altas sem cortar quadro no meio. */
async function sliceRows(img: string, pg: StudioPage, maxRatio = 2.5): Promise<[number, number][]> {
  const sliceH = pg.width * maxRatio;
  const n = Math.ceil(pg.height / sliceH);
  if (n <= 1) return [[0, pg.height]];
  const SW = 120;
  const SH = Math.max(n * 8, Math.round((pg.height / pg.width) * SW));
  const raw = path.join(os.tmpdir(), `manga-rows-${randomUUID().slice(0, 8)}.gray`);
  let dev: (y: number) => number = () => 0;
  try {
    await runFfmpeg(['-i', img, '-vf', `scale=${SW}:${SH},format=gray`, '-f', 'rawvideo', '-frames:v', '1', raw]);
    const px = fs.readFileSync(raw);
    if (px.length >= SW * SH)
      dev = (y) => {
        let m = 0;
        for (let x = 0; x < SW; x++) m += px[y * SW + x];
        m /= SW;
        let v = 0;
        for (let x = 0; x < SW; x++) v += (px[y * SW + x] - m) ** 2;
        return Math.sqrt(v / SW);
      };
  } catch {
    /* sem ffmpeg/leitura: corta nas posições ideais */
  } finally {
    fs.rmSync(raw, { force: true });
  }
  const cuts = [0];
  for (let k = 1; k < n; k++) {
    const ideal = Math.round((k * SH) / n);
    // Busca ampla de até 42% da fatia em busca de uma sarjeta/espaço vazio real (sem desenho/cabeça/espada)
    const span = Math.round((SH / n) * 0.42);
    let best = ideal, bestScore = Infinity;
    for (let y = Math.max(cuts[k - 1] + 6, ideal - span); y <= Math.min(SH - 6, ideal + span); y++) {
      const d = dev(y);
      // d < 3 significa fundo quase 100% puro (sarjeta limpa em branco ou preto)
      // Damos prioridade enorme para sarjeta limpa vs cortar desenho
      const penalty = (Math.abs(y - ideal) / span) * 1.5;
      const score = d + penalty;
      if (score < bestScore) {
        best = y;
        bestScore = score;
      }
    }
    cuts.push(best);
  }
  cuts.push(SH);
  return cuts.slice(1).map((c, k) => [Math.round((cuts[k] / SH) * pg.height), Math.round((c / SH) * pg.height)]);
}

interface Part {
  page: number; // índice da página no lote (1..)
  y0: number; // faixa da página original (px)
  y1: number;
  /** Tamanho da imagem enviada (px), para converter caixas que voltem em px. */
  w: number;
  h: number;
  image: LLMImage;
}

/** Imagens reduzidas de uma página: uma só, ou fatias de cima para baixo se for uma tira alta. */
export async function pageParts(p: StudioProject, pg: StudioPage, n: number, tmp: string, stamp = false, fine = false): Promise<Part[]> {
  const file = path.join(projectDir(p.id), pg.file);
  const rows: [number, number][] = pg.height / pg.width > TALL ? await sliceRows(file, pg) : [[0, pg.height]];
  const out: Part[] = [];
  for (const [k, [y0, y1]] of rows.entries()) {
    const h = y1 - y0;
    const tall = rows.length > 1;
    const s = fine ? Math.min(1, FINE_W / pg.width, FINE_H / h) : Math.min(1, tall ? Math.min(SLICE_W / pg.width, SLICE_H / h) : MAX_SIDE / Math.max(pg.width, h));
    const w2 = Math.max(16, Math.round((pg.width * s) / 2) * 2), h2 = Math.max(16, Math.round((h * s) / 2) * 2);
    const f = path.join(tmp, `${pg.id}_${k}.jpg`);
    // selo "PAG n" no canto (não desloca as coordenadas): cada imagem diz de que página é, contra fala puxada da vizinha
    const font = boldFontArg();
    const seal = stamp ? `,drawbox=x=0:y=0:w=84:h=22:color=black@0.85:t=fill,drawtext=${font}text='PAG ${n}':fontcolor=white:fontsize=16:x=6:y=3` : '';
    await runFfmpeg(['-y', '-i', file, '-vf', `crop=${pg.width}:${h}:0:${y0},scale=${w2}:${h2}${seal}`, '-q:v', '5', '-frames:v', '1', f]);
    out.push({ page: n, y0, y1, w: w2, h: h2, image: imageFromFile(f) });
  }
  return out;
}

const GUIDE_SYSTEM = `Você prepara o guia de reconhecimento dos personagens de um manhwa para um leitor mais fraco, que verá as páginas seguintes e não pode errar quem é quem. Você recebe a ficha, o que já foi lido e imagens de páginas (cada uma com a lista de quem aparece nela, que pode ter erro: confira no desenho).
Para cada personagem da lista pedida, escreva em "guide" (até 70 palavras, português), SOMENTE o que está visível nas imagens:
- o que NÃO muda: cor e corte do cabelo, olhos, rosto, idade aparente, porte, cicatriz/acessório fixo;
- de costas ou de longe: o que entrega quem é;
- roupas já vistas (avise que podem mudar);
- com quem costuma aparecer e com quem pode ser confundido, e como diferenciar.
Não invente; o que você não viu (ex.: nunca apareceu de costas), não descreva. Sem spoiler do enredo.
Responda SÓ JSON: {"characters":[{"name":"...","guide":"..."}]}`;

/** Depois do trecho do Sonnet: uma chamada escreve o guia detalhado dos personagens que mais aparecem, com as imagens deles. */
async function buildCastGuide(p: StudioProject, notes: Record<string, PageNote>, cast: CharacterEntry[], llm: LLMProvider, tmp: string, ctx: JobCtx): Promise<void> {
  if (cast.some((c) => c.guide)) return;
  const read = p.pages.slice(0, sonnetPages(ctx.aiLevel)).flatMap((pg) => (notes[pg.id] && !notes[pg.id].empty ? [{ pg, n: notes[pg.id] }] : []));
  const namesOf = (c: CharacterEntry) => new Set([c.name, shortIn(cast, c.name), ...(c.aliases ?? [])].map((x) => x.toLowerCase()));
  const main = cast
    .map((c) => {
      const names = namesOf(c);
      return { c, pages: read.filter((r) => r.n.characters.some((x) => names.has(x.toLowerCase()))) };
    })
    .filter((x) => x.pages.length >= 2)
    .sort((a, b) => Number(!!b.c.protagonist) - Number(!!a.c.protagonist) || b.pages.length - a.pages.length)
    .slice(0, 12);
  if (!main.length) return;
  // imagens: para cada personagem, as páginas em que ele está com menos gente, espalhadas no trecho (até 16 no total)
  const picked: { pg: StudioPage; n: PageNote }[] = [];
  for (let round = 0; round < 3 && picked.length < 16; round++)
    for (const m of main) {
      const next = [...m.pages].sort((a, b) => a.n.characters.length - b.n.characters.length).find((r) => !picked.includes(r));
      if (next && picked.length < 16) picked.push(next);
    }
  try {
    const images: LLMImage[] = [];
    const legend: string[] = [];
    for (const [k, r] of picked.entries()) {
      const parts = await pageParts(p, r.pg, k + 1, tmp);
      images.push(parts[0].image);
      legend.push(`Imagem ${k + 1}: aparecem ${r.n.characters.join(', ')}. ${r.n.events.slice(0, 160)}`);
    }
    const raw = await llm.complete({
      system: GUIDE_SYSTEM,
      prompt: `${castText(cast, new Set(main.map((m) => m.c.name)))}\nEscreva o guia de: ${main.map((m) => shortIn(cast, m.c.name)).join(', ')}\n\n${legend.join('\n')}`,
      images,
      ...({ readModel: 'sonnet' } as object),
      maxTokens: 4000,
      temperature: 0.1,
      signal: ctx.signal,
    });
    const out = extractJson(raw) as { characters?: { name?: unknown; guide?: unknown }[] };
    let n = 0;
    for (const g of out.characters ?? []) {
      const who = String(g.name ?? '').trim().toLowerCase();
      const m = main.find((x) => namesOf(x.c).has(who));
      const text = String(g.guide ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
      if (m && text) {
        m.c.guide = text;
        n++;
      }
    }
    writeCast(p.id, cast);
    ctx.log(`Guia de personagens para o Haiku: ${n} (Sonnet, ${images.length} imagens)`);
  } catch (e) {
    if (ctx.signal?.aborted) throw e;
    ctx.log(`Guia de personagens não saiu (${(e as Error).message.slice(0, 140)}); o Haiku segue só com a ficha`);
  }
}

// ---- mosaico (Antigravity) ----
const CELL_W = 400;
const HEADER_H = 26;
const FOOTER_H = 22;
const GAP_H = 18;
/** Tira mais alta que isto (altura/largura) vira trechos: espremida numa célula só, o texto ficava ilegível. */
const UNIT_MAX_RATIO = 5.5;
/** Soma das alturas das células por lote (mosaico de até ~3500 px de lado): lote de tiras altas leva menos páginas. */
const MOSAIC_MAX_HEIGHT = 30_000;

/** Um trecho de página = uma célula "PAGINA K" do mosaico (a maioria das páginas é um trecho só). */
export interface MosaicUnit {
  pg: StudioPage;
  y0: number;
  y1: number;
}
const cellHeight = (u: MosaicUnit) => {
  const h = Math.max(40, Math.round(((u.y1 - u.y0) / u.pg.width) * CELL_W));
  return h - (h % 2);
};
async function mosaicUnits(p: StudioProject, pg: StudioPage): Promise<MosaicUnit[]> {
  if (pg.height / pg.width <= UNIT_MAX_RATIO) return [{ pg, y0: 0, y1: pg.height }];
  const rows = await sliceRows(path.join(projectDir(p.id), pg.file), pg, UNIT_MAX_RATIO);
  return rows.map(([y0, y1]) => ({ pg, y0, y1 }));
}
/** Junta páginas em lotes por quantidade E por altura total; os trechos de uma página ficam no mesmo lote. */
function packUnits(pages: MosaicUnit[][], maxUnits: number): MosaicUnit[][] {
  const out: MosaicUnit[][] = [];
  let cur: MosaicUnit[] = [];
  let height = 0;
  for (const units of pages) {
    const h = units.reduce((a, u) => a + cellHeight(u) + HEADER_H + FOOTER_H + GAP_H, 0);
    if (cur.length && (cur.length + units.length > maxUnits || height + h > MOSAIC_MAX_HEIGHT)) {
      out.push(cur);
      cur = [];
      height = 0;
    }
    cur.push(...units);
    height += h;
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * Monta UM ÚNICO mosaico JPEG quadrado/compacto com todas as páginas do lote (padrão: 14 trechos por chamada no Antigravity CLI).
 * Cada página recebe uma tarja preta "PAGINA K" no topo e tracinhos discretos em 25%, 50% e 75% da altura útil para guiar y0..y1.
 * Embaixo vai a tarja "FIM DA PAGINA K", um espaço e uma faixa cinza: sem essa separação a IA jogava falas na página
 * vizinha (teste de 01/12: cerca de 20 páginas trocadas em 168 sem ela, 4 com ela).
 * Com 28 páginas por lote a leitura inventava cenas e perdia falas (comparativo de 01/12): o padrão caiu para 14.
 */
async function buildBatchMosaic(p: StudioProject, batch: MosaicUnit[], tmp: string): Promise<{ image: LLMImage; parts: Part[] }> {
  const cells: { file: string; totalH: number; part: Part }[] = [];
  const batchId = randomUUID().slice(0, 8);
  const fontArg = boldFontArg();

  for (let i = 0; i < batch.length; i++) {
    const u = batch[i];
    const pg = u.pg;
    const src = path.join(projectDir(p.id), pg.file);
    const h = cellHeight(u);
    const boxH = h + HEADER_H + 6;
    const totalH = boxH + FOOTER_H + GAP_H;
    const cellFile = path.join(tmp, `mc_${batchId}_${i + 1}.jpg`);
    const vf = [
      `crop=${pg.width}:${u.y1 - u.y0}:0:${u.y0}`,
      `scale=${CELL_W}:${h}`,
      `drawbox=x=0:y=${Math.round(h * 0.25)}:w=10:h=2:color=black:t=fill`,
      `drawbox=x=0:y=${Math.round(h * 0.5)}:w=16:h=3:color=black:t=fill`,
      `drawbox=x=0:y=${Math.round(h * 0.75)}:w=10:h=2:color=black:t=fill`,
      `pad=${CELL_W}:${boxH}:0:${HEADER_H}:color=white`,
      `drawbox=x=0:y=0:w=${CELL_W}:h=${HEADER_H}:color=black:t=fill`,
      `drawtext=${fontArg}text='PAGINA ${i + 1}':fontcolor=white:fontsize=16:x=10:y=5`,
      `drawbox=x=0:y=0:w=${CELL_W}:h=${boxH}:color=black:t=2`,
      `pad=${CELL_W}:${totalH}:0:0:color=white`,
      `drawbox=x=0:y=${boxH}:w=${CELL_W}:h=${FOOTER_H}:color=black:t=fill`,
      `drawtext=${fontArg}text='FIM DA PAGINA ${i + 1}':fontcolor=white:fontsize=13:x=(w-text_w)/2:y=${boxH + 4}`,
      `drawbox=x=0:y=${boxH + FOOTER_H + 5}:w=${CELL_W}:h=8:color=gray:t=fill`,
    ].join(',');
    await runFfmpeg(['-y', '-i', src, '-vf', vf, '-q:v', '6', '-frames:v', '1', cellFile]);
    cells.push({
      file: cellFile,
      totalH,
      // image vazio por página (quem vai no pedido é só o mosaico único)
      part: { page: i + 1, y0: u.y0, y1: u.y1, w: CELL_W, h, image: { mimeType: 'image/jpeg', base64: '' } },
    });
  }

  // Escolhe o número de colunas para deixar o mosaico próximo de um quadrado (~3200-3600 px)
  const avgH = cells.reduce((a, c) => a + c.totalH, 0) / Math.max(1, cells.length);
  const cols = Math.max(1, Math.min(batch.length, Math.round(Math.sqrt((batch.length * avgH) / CELL_W))));
  const perCol = Math.ceil(cells.length / cols);
  const colSlices: { list: typeof cells; colH: number }[] = [];
  let maxColH = 0;
  for (let c = 0; c < cols; c++) {
    const list = cells.slice(c * perCol, (c + 1) * perCol);
    if (!list.length) break;
    const colH = list.reduce((a, x) => a + x.totalH, 0);
    if (colH > maxColH) maxColH = colH;
    colSlices.push({ list, colH });
  }

  const colFiles: string[] = [];
  for (let c = 0; c < colSlices.length; c++) {
    const { list, colH } = colSlices[c];
    const colFile = path.join(tmp, `mcol_${batchId}_${c}.jpg`);
    if (list.length === 1) {
      const padVf = colH < maxColH ? `pad=${CELL_W}:${maxColH}:0:0:color=white` : 'null';
      await runFfmpeg(['-y', '-i', list[0].file, '-vf', padVf, '-q:v', '6', '-frames:v', '1', colFile]);
    } else {
      const inputs = list.flatMap((x) => ['-i', x.file]);
      const vstack = `${list.map((_, idx) => `[${idx}:v]`).join('')}vstack=inputs=${list.length}${colH < maxColH ? `,pad=${CELL_W}:${maxColH}:0:0:color=white` : ''}`;
      await runFfmpeg(['-y', ...inputs, '-filter_complex', vstack, '-q:v', '6', '-frames:v', '1', colFile]);
    }
    colFiles.push(colFile);
  }

  const outFile = path.join(tmp, `mosaic_${batchId}.jpg`);
  if (colFiles.length === 1) {
    fs.copyFileSync(colFiles[0], outFile);
  } else {
    const inputs = colFiles.flatMap((f) => ['-i', f]);
    const hstack = `${colFiles.map((_, idx) => `[${idx}:v]`).join('')}hstack=inputs=${colFiles.length}`;
    await runFfmpeg(['-y', ...inputs, '-filter_complex', hstack, '-q:v', '6', '-frames:v', '1', outFile]);
  }

  const image = imageFromFile(outFile);
  for (const c of cells) fs.rmSync(c.file, { force: true });
  for (const f of colFiles) fs.rmSync(f, { force: true });
  fs.rmSync(outFile, { force: true });
  return { image, parts: cells.map((c) => c.part) };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

/** Caixa [x0,y0,x1,y1] da IA (frações da imagem enviada; às vezes vem em px ou 0..100) → frações da página. */
function toPageRect(raw: unknown, part: Part, pg: StudioPage): Rect | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  let [x0, y0, x1, y1] = raw.map(num);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  if (Math.max(x0, x1, y0, y1) > 1.5) {
    // px da imagem enviada (acima de 100) ou porcentagem
    const big = Math.max(x0, x1, y0, y1) > 100;
    const sx = big ? part.w : 100, sy = big ? part.h : 100;
    [x0, x1, y0, y1] = [x0 / sx, x1 / sx, y0 / sy, y1 / sy];
  }
  const fy = (y: number) => (part.y0 + Math.min(1, Math.max(0, y)) * (part.y1 - part.y0)) / pg.height;
  const r = cleanRect({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: fy(Math.min(y0, y1)), y1: fy(Math.max(y0, y1)) });
  if ((r.x1 - r.x0) * pg.width < 60 || (r.y1 - r.y0) * pg.height < 60) return null;
  return r;
}

const KINDS: PanelKind[] = ['action', 'reaction', 'dialogue', 'scene'];

/** parts = todas as imagens do pedido; pageNo = número da página no lote. */
/** Corta no fim de uma frase (ou de uma fala) em vez de no meio dela. */
export function clipText(s: string, max: number, sep: RegExp): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  let at = -1;
  for (const m of cut.matchAll(sep)) at = m.index! + m[0].length;
  return at > max * 0.5 ? cut.slice(0, at).trim() : cut.trimEnd().replace(/[,;:\s]+$/, '') + '…';
}
function parsePage(raw: any, parts: Part[], pageNo: number, pg: StudioPage): PageNote {
  const mine = parts.filter((x) => x.page === pageNo);
  const panels: PanelNote[] = [];
  for (const q of Array.isArray(raw?.panels) ? raw.panels : []) {
    // "img" é o número da imagem no pedido inteiro; sem ele (ou de outra página), usa a primeira imagem desta página
    const byImg = parts[Number(q?.img) - 1];
    const part = byImg?.page === pageNo ? byImg : mine[0];
    const box = toPageRect(q?.box, part, pg);
    if (!box) continue;
    const focus = toPageRect(q?.focus, part, pg) ?? undefined;
    const rot = Number(q?.rotate);
    panels.push({
      box,
      focus: focus && (focus.x1 - focus.x0) * (focus.y1 - focus.y0) < (box.x1 - box.x0) * (box.y1 - box.y0) * 0.6 ? focus : undefined,
      what: String(q?.what ?? '').trim().slice(0, 160),
      kind: KINDS.find((k) => k === q?.kind) ?? 'scene',
      impact: Math.round(Math.min(10, Math.max(1, Number(q?.impact) || 5))),
      rotate: rot === 90 || rot === -90 ? rot : 0,
    });
  }
  // no máximo 8 quadros: fica com os de maior impacto
  if (panels.length > 8) panels.splice(0, panels.length, ...[...panels].sort((a, b) => b.impact - a.impact).slice(0, 8));
  // fatias: ordem de leitura = de cima para baixo
  panels.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
  const scene = parseScene(raw?.scene);
  return stripPromo({
    v: NOTES_VERSION,
    file: pg.file,
    events: clipText(String(raw?.events ?? '').trim(), 600, /[.!?…](?=\s|$)/g),
    ...(scene ? { scene } : {}),
    dialogue: clipText(normDialogue(raw?.dialogue), 900, /\n/g),
    characters: (Array.isArray(raw?.characters) ? raw.characters : []).map((c: unknown) => String(c).trim()).filter(Boolean).slice(0, 8),
    panels,
  });
}

// ---- travas da leitura em mosaico ----
// O que a IA devaneava com lotes grandes: cena inventada, falas sumidas, fala na página vizinha, recortes em fatias
// iguais (sinal de que não olhou o desenho) e abertura de capítulo dada como propaganda.
const MOSAIC_RULES = `
REGRAS RÍGIDAS DESTE MOSAICO (cada página é conferida):
1. TRANSCREVA PRIMEIRO: em cada página, o campo "textos" é a lista, na ordem de leitura, do texto ORIGINAL (sem traduzir) de TODOS os balões e caixas de texto desenhados dentro dela. Só depois escreva "events" e "dialogue", usando apenas o que está em "textos" e no desenho dessa página. Sem texto na página: "textos": [].
2. Toda fala de "textos" que não seja onomatopeia, saudação ou propaganda aparece traduzida em "dialogue". Não resuma várias falas numa só.
3. Não deduza a história: nunca descreva ação, lugar ou personagem que não esteja desenhado nessa página, mesmo que pareça a continuação lógica da anterior.
4. Nome da ficha só quando a aparência (cabelo, sexo, roupa) ou o texto confirmam. Sexo ou aparência não batem: descreva ("homem de robe amarelo"). Nome errado é pior que descrição.
5. O dono da fala é quem o rabicho do balão aponta; ameaça e resposta costumam ser de pessoas diferentes. Na dúvida sobre quem fala, "Ele: texto" ou "Ela: texto" (nunca "Alguém"); siga também as REGRAS EXTRAS do sistema.
6. "box" segue as bordas dos desenhos. NUNCA divida a página em fatias iguais; sem divisão clara, devolva um quadro só.
7. Página com desenho de história nunca é "divulgação", mesmo que tenha título, créditos ou marca da scan junto.
Formato de cada item de "pages": {"page":1,"textos":["..."],"events":"...","scene":{...},"falantes":["1. Nome — ponta aponta para ..."],"dialogue":"...","characters":["..."],"panels":[...]}`;

/**
 * Travas da leitura SEM mosaico (Claude: Haiku/Sonnet), as mesmas do mosaico: transcrever o texto original antes de resumir,
 * cada imagem só com o que está nela, conferência automática e releitura só do que falhou. MANGA_READ_GUARD=0 desliga.
 */
const PLAIN_RULES = `
REGRAS RÍGIDAS DESTA LEITURA (cada página é conferida por um programa):
1. TRANSCREVA PRIMEIRO: em cada página, "textos" é a lista, na ordem de leitura, do texto ORIGINAL (sem traduzir) de TODOS os balões e caixas de texto desenhados nas imagens DESSA página. Só depois escreva "events" e "dialogue", usando APENAS o que está em "textos" e no desenho dessa página. Sem texto na página: "textos": [].
2. Toda fala de "textos" que não seja onomatopeia, saudação ou propaganda aparece traduzida em "dialogue". Não resuma várias falas numa só e NÃO escreva fala nenhuma que não esteja em "textos".
3. Cada imagem pertence a UMA página: nunca ponha numa página fala, quadro ou evento de outra imagem, nem a continuação lógica da anterior ou da seguinte. Texto cortado no fim da imagem fica como está; não complete.
4. Nome da ficha só quando a aparência (cabelo, sexo, roupa) ou o texto confirmam. Aparência não bate: descreva ("homem de robe amarelo"). Nome errado é pior que descrição.
5. O dono da fala é quem o rabicho do balão aponta. Na dúvida, "Ele: texto" ou "Ela: texto" (nunca "Alguém").
6. "box" segue as bordas dos desenhos. NUNCA divida a página em fatias iguais; sem divisão clara, devolva um quadro só.
7. Página com desenho de história nunca é "divulgação", mesmo com título, créditos ou marca da scan junto.
8. Releia o que escreveu: frases completas, em português natural e com sentido, sem repetir fala ou frase.
Formato de cada item de "pages": {"page":1,"textos":["..."],"events":"...","scene":{...},"falantes":["1. Nome — ponta aponta para ..."],"dialogue":"...","characters":["..."],"panels":[...]}`;

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Recortes de largura total e alturas iguais cobrindo a página: grade automática, não quadros desenhados. */
function isEvenGrid(panels: PanelNote[], y0: number, y1: number): boolean {
  if (panels.length < 2) return false;
  const h = panels.map((q) => (q.box.y1 - q.box.y0) / (y1 - y0));
  const sorted = [...panels].sort((a, b) => a.box.y0 - b.box.y0);
  return (
    panels.every((q) => q.box.x0 <= 0.06 && q.box.x1 >= 0.94) &&
    Math.max(...h) - Math.min(...h) < 0.05 &&
    (sorted[0].box.y0 - y0) / (y1 - y0) <= 0.04 &&
    (y1 - sorted[sorted.length - 1].box.y1) / (y1 - y0) <= 0.06
  );
}
/**
 * Travas de texto (só código, sem gastar IA): resumo ou fala repetida, fala sem traduzir, letras de outro alfabeto,
 * palavra em laço e resumo vazio. Não julgam fluidez nem sentido além disso.
 */
export function textDoubts(n: PageNote): string[] {
  if (isPromoPage(n.events)) return [];
  const out: string[] = [];
  const lines = n.dialogue.split('\n').map((l) => l.replace(/^[^:]*:/, '').trim()).filter(Boolean);
  const long = lines.map(plain).filter((t) => t.length >= 25);
  if (new Set(long).size < long.length) out.push('fala repetida na mesma página');
  const sentences = n.events.split(/[.!?…]+/).map(plain).filter((t) => t.length >= 25);
  if (new Set(sentences).size < sentences.length) out.push('frase repetida no resumo');
  if (/(?<!\p{L})(\p{L}+)(?:[^\p{L}]+\1(?!\p{L})){3,}/iu.test(n.events)) out.push('palavra repetida em laço');
  if (plain(n.events).length < 12) out.push('sem resumo');
  if (lines.some((l) => (l.match(/\b(the|you|and|is|are|what|this|that|with|have|don't|i'm)\b/gi)?.length ?? 0) >= 3)) out.push('fala sem traduzir');
  if (/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\uFFFD]/u.test(`${n.events} ${n.dialogue}`)) out.push('letras estranhas no texto');
  return out;
}
/** Confere a resposta de um lote: para cada trecho, os motivos de desconfiança (lista vazia = passou). */
export function checkMosaic(units: MosaicUnit[], raws: any[], notes: (PageNote | null)[]): string[][] {
  const doubts: string[][] = units.map(() => []);
  const seen = new Map<string, number>();
  const mute = notes.filter((n) => n && !n.dialogue).length;
  units.forEach((u, k) => {
    const n = notes[k];
    if (!n) return void doubts[k].push('sem resposta');
    const texts: string[] = (Array.isArray(raws[k]?.textos) ? raws[k].textos : []).map((t: unknown) => plain(String(t))).filter(Boolean);
    const promo = isPromoPage(n.events);
    doubts[k].push(...textDoubts(n));
    if (!Array.isArray(raws[k]?.textos)) doubts[k].push('sem transcrição');
    // resumo que terminou no meio da frase (resposta cortada pelo limite de saída)
    const rawEvents = String(raws[k]?.events ?? '').trim();
    if (!promo && rawEvents.length > 40 && !/[.!?…)"”'’~*]$/.test(rawEvents)) doubts[k].push('resumo cortado');
    if (!promo && !n.dialogue && texts.some((t) => t.split(' ').length >= 4)) doubts[k].push('texto transcrito sem fala');
    if (promo && (u.y1 - u.y0) / u.pg.width >= 2.5) doubts[k].push('página alta dada como divulgação');
    if (isEvenGrid(n.panels, u.y0 / u.pg.height, u.y1 / u.pg.height)) doubts[k].push('recortes em fatias iguais');
    if (units.length >= 4 && mute > units.length / 2 && !n.dialogue) doubts[k].push('lote quase sem falas');
    if (!promo)
      for (const t of texts) {
        if (t.length < 30) continue;
        const other = seen.get(t);
        if (other !== undefined && other !== k) {
          for (const i of [k, other]) if (!doubts[i].includes('mesma fala em duas páginas')) doubts[i].push('mesma fala em duas páginas');
        } else seen.set(t, k);
      }
  });
  return doubts;
}
/** Resumo de qualidade no fim da leitura: números para ver se a obra saiu ruim e páginas sorteadas para conferir na imagem. */
function qualityReport(p: StudioProject, pages: StudioPage[], notes: Record<string, PageNote>, ctx: JobCtx) {
  const list = pages.map((pg) => ({ no: p.pages.indexOf(pg) + 1, n: notes[pg.id] })).filter((x) => x.n && !x.n.empty);
  if (!list.length) return;
  let lines = 0;
  let generic = 0;
  let grid = 0;
  const mute: number[] = [];
  const doubtful: number[] = [];
  for (const { no, n } of list) {
    const ls = n.dialogue.split('\n').filter((l) => l.includes(':'));
    if (!ls.length) mute.push(no);
    for (const l of ls) {
      const who = l.slice(0, l.indexOf(':')).trim();
      if (/^(narra|sistema|legenda|fora do|fala)/i.test(who)) continue;
      lines++;
      if (!isProperName(who) || /^(ele|ela|figurante|voz)/i.test(who)) generic++;
    }
    if (isEvenGrid(n.panels, 0, 1)) grid++;
    if (n.doubts?.length) doubtful.push(no);
  }
  const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
  const sample = [...list].sort(() => Math.random() - 0.5).slice(0, 15).map((x) => x.no).sort((a, b) => a - b);
  ctx.log(
    `Relatório da leitura: ${list.length} páginas · ${(list.reduce((s, x) => s + x.n.dialogue.split('\n').filter((l) => l.includes(':')).length, 0) / list.length).toFixed(2)} falas/página · ` +
      `${mute.length} sem fala (${pct(mute.length, list.length)}%) · falantes sem nome próprio ${pct(generic, lines)}% · ${grid} com recortes em grade · ${doubtful.length} com dúvida` +
      `${doubtful.length ? ` (páginas ${doubtful.slice(0, 20).join(', ')}${doubtful.length > 20 ? '…' : ''})` : ''}. Conferir na imagem: páginas ${sample.join(', ')}`,
  );
}
/** Troca um rótulo (palavra inteira) por outro em todos os campos da nota. */
function renameInNote(n: PageNote, from: string, to: string) {
  const re = new RegExp(`(?<![\\p{L}'’-])${esc(from)}(?![\\p{L}'’-])`, 'gu');
  n.events = n.events.replace(re, to);
  n.dialogue = n.dialogue.replace(re, to);
  n.characters = [...new Set(n.characters.map((c) => c.replace(re, to)))];
  for (const q of n.panels) q.what = q.what.replace(re, to);
  mapScene(n, (t) => t.replace(re, to));
}
/**
 * Nome sem base: um nome próprio NOVO (fora da ficha, em poucas páginas) que não aparece no texto original da página é
 * invenção do modelo (ex.: balão sem rabicho ganhando "Chou"/"Wang"). Vira o título que tinha na frente ou "figurante". PAPEL não é
 * nome ("Diretor", "Líder da equipe", "Filhote"): fica, porque sem ele o roteiro não sabe quem é quem. Devolve os trocados.
 */
export function guardNames(n: PageNote, textos: unknown, cast: CharacterEntry[], recent: Set<string>, usedPages: (label: string) => number): string[] {
  const hay = new Set(plain((Array.isArray(textos) ? textos : []).join(' ')).split(' ').filter(Boolean));
  const known = new Set([...cast.flatMap((c) => c.name.split(/\s+/)), ...recent].flatMap((x) => plain(x).split(' ')).filter(Boolean));
  const swapped: string[] = [];
  const prose = [n.events, ...n.panels.map((q) => q.what), n.dialogue.replace(/^[^:\n]{1,40}:/gm, '')].join('\n');
  const labels = new Set(
    n.dialogue.split('\n').filter((l) => l.includes(':')).map((l) => l.slice(0, l.indexOf(':')).trim()),
  );
  for (const label of labels) {
    if (!label || label.length > 40 || /\(/.test(label) || !isProperName(label) || /^(narra|sistema|legenda|fora do|fala|voz|ele$|ela$|figurante)/i.test(label)) continue;
    const toks = plain(label).split(' ').filter((t) => t.length >= 2);
    if (!toks.length || toks.some((t) => known.has(t) || (t.length >= 3 && hay.has(t)))) continue;
    if (isRoleLabel(label, prose)) continue;
    if (usedPages(label) >= 3) continue; // recorrente: nome ou papel que a leitura já usa em outras páginas
    renameInNote(n, label, roleOf(label));
    swapped.push(label);
  }
  return swapped;
}
/** Junta as notas dos trechos de uma página alta. */
function mergeNotes(list: PageNote[]): PageNote {
  if (list.length === 1) return list[0];
  const story = list.filter((n) => !isPromoPage(n.events));
  const use = story.length ? story : list.slice(0, 1);
  let panels = use.flatMap((n) => n.panels);
  if (panels.length > 8) panels = [...panels].sort((a, b) => b.impact - a.impact).slice(0, 8);
  panels.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
  const doubts = [...new Set(use.flatMap((n) => n.doubts ?? []))];
  const scene = mergeScenes(use.map((n) => n.scene));
  return {
    ...use[0],
    events: use.map((n) => n.events).filter(Boolean).join(' ').slice(0, 900),
    dialogue: use.map((n) => n.dialogue).filter(Boolean).join('\n').slice(0, 1800),
    characters: [...new Set(use.flatMap((n) => n.characters))].slice(0, 8),
    panels,
    ...(scene ? { scene } : {}),
    ...(doubts.length ? { doubts } : {}),
  };
}

/**
 * Garante a nota de cada página (só faz as que faltam). Várias páginas por chamada (mais quando a IA atual é o
 * Claude, para diluir o prompt fixo). Devolve as notas de todas as páginas pedidas que ficaram prontas.
 */
export async function ensurePageNotes(p: StudioProject, pages: StudioPage[], llm: LLMProvider, ctx: JobCtx): Promise<Record<string, PageNote>> {
  // Blindagem contra capítulos/páginas duplicadas (mesmo se fatiadas em alturas diferentes ou já lidas antes)
  const dups = await findDuplicatePages(projectDir(p.id), p.pages);
  if (dups.length) {
    let removedCount = 0;
    let relabeled = 0;
    const dupIds = new Set<string>();
    updateProject(p.id, (cur) => {
      const res = stripDuplicatePages(cur, dups, lockedSet(cur));
      removedCount = res.removedPages.length;
      relabeled = res.relabeledPages;
      res.removedPages.forEach((pg) => dupIds.add(pg.id));
    });
    if (removedCount) {
      p.pages = p.pages.filter((pg) => !dupIds.has(pg.id));
      p.shots = p.shots.filter((s) => !dupIds.has(s.pageId));
      pages = pages.filter((pg) => !dupIds.has(pg.id));
      ctx.log(`Blindagem visual: ${removedCount} página(s) duplicada(s) removidas${relabeled ? ` (${relabeled} reatribuídas ao capítulo correto)` : ''}`);
    }
  }
  const inherited = inheritCast(p);
  if (inherited) ctx.log(`Ficha de personagens: +${inherited} herdado(s) das outras partes da série e da memória dela`);
  const cleaned = cleanProjectCast(p);
  if (cleaned) ctx.log(cleaned);
  const notes = readNotes(p.id);
  const todo = pages.filter((pg) => notes[pg.id]?.file !== pg.file);
  const have = pages.length - todo.length;
  if (!todo.length) {
    ctx.log(`Leitura das páginas: ${pages.length} já lidas antes (sem gastar IA)`);
    await fixNamesInNotes(p, llm, ctx);
    await consolidateCast(p, llm, ctx);
    await resolveSpeakers(p, llm, ctx);
    return Object.assign(notes, readNotes(p.id));
  }
  // páginas sem conteúdo (em branco, quase lisas): marcadas como vazias sem gastar IA
  let blank = 0;
  for (let k = 0; k < todo.length; k += 6) {
    if (ctx.signal?.aborted) throw new Error('Cancelado');
    const chunk = todo.slice(k, k + 6);
    const res = await Promise.all(chunk.map((pg) => inkRatio(path.join(projectDir(p.id), pg.file))));
    chunk.forEach((pg, j) => {
      // quase em branco em qualquer lugar; ou pouca tinta nas 3 últimas páginas do capítulo (logo e créditos)
      const ofCh = p.pages.filter((x) => x.chapter === pg.chapter);
      const nearEnd = ofCh.length - ofCh.indexOf(pg) <= 3;
      // formato fora do padrão do capítulo: em webtoon (páginas em pé, bem altas), uma página quase quadrada ou deitada
      // (ex.: 800x600) é aviso/créditos da scan, não história
      const asp = ofCh.map((x) => x.height / x.width).sort((a, b) => a - b);
      const medAsp = asp[asp.length >> 1] ?? 0;
      const oddShape = ofCh.length >= 3 && medAsp > 2 && pg.height / pg.width < 1.3;
      if (!(res[j] < 0.03 || (nearEnd && res[j] < 0.12) || oddShape)) return;
      notes[pg.id] = { v: NOTES_VERSION, file: pg.file, events: '', dialogue: '', characters: [], panels: [], empty: true };
      blank++;
    });
    if (todo.length > 30) ctx.progress((k / todo.length) * 0.05, `Procurando páginas em branco (${Math.min(k + 6, todo.length)}/${todo.length})`);
  }
  if (blank) {
    writeNotes(p.id, notes);
    ctx.log(`${blank} página(s) sem história (em branco, logo ou créditos do fim do capítulo) puladas sem gastar IA`);
    todo.splice(0, todo.length, ...todo.filter((pg) => !notes[pg.id]?.empty || notes[pg.id]?.file !== pg.file));
    if (!todo.length) return notes;
  }
  // páginas REPETIDAS em 3+ capítulos (créditos, avisos, propaganda): puladas sem IA (comparação de imagem)
  {
    const hFile = path.join(projectDir(p.id), 'page-hashes.json');
    let hashes: Record<string, string> = {};
    try {
      hashes = JSON.parse(fs.readFileSync(hFile, 'utf8'));
    } catch {
      /* primeira vez */
    }
    const key = (pg: StudioPage) => `${pg.id}:${pg.file}`;
    const missing = p.pages.filter((pg) => !hashes[key(pg)]);
    for (let k = 0; k < missing.length; k += 8) {
      if (ctx.signal?.aborted) throw new Error('Cancelado');
      const chunk = missing.slice(k, k + 8);
      const hs = await Promise.all(chunk.map((pg) => pageHash(path.join(projectDir(p.id), pg.file))));
      chunk.forEach((pg, j) => hs[j] && (hashes[key(pg)] = hs[j]!));
      if (missing.length > 30) ctx.progress(0.05, `Procurando páginas repetidas (${Math.min(k + 8, missing.length)}/${missing.length})`);
    }
    if (missing.length) fs.writeFileSync(hFile, JSON.stringify(hashes));
    const all = p.pages.map((pg) => ({ pg, h: hashes[key(pg)] ? Buffer.from(hashes[key(pg)], 'hex') : null }));
    let repeated = 0;
    for (const pg of todo) {
      const me = all.find((x) => x.pg === pg)?.h;
      if (!me) continue;
      const chs = new Set<string>();
      for (const o of all) if (o.h && hamming(me, o.h) <= 12) chs.add(o.pg.chapter);
      // regra fixa: página igual a uma de capítulo ANTERIOR é repetição (ex.: capítulo baixado duas vezes)
      const myIdx = p.pages.indexOf(pg);
      const copyOfEarlier = all.some((o, j) => j < myIdx && o.h && o.pg.chapter !== pg.chapter && hamming(me, o.h) <= 12);
      if (copyOfEarlier) {
        notes[pg.id] = { v: NOTES_VERSION, file: pg.file, events: '', dialogue: '', characters: [], panels: [], empty: true };
        repeated++;
        continue;
      }
      // 3+ capítulos (créditos, avisos, propaganda)
      const nChapters = new Set(p.pages.map((x) => x.chapter)).size;
      if (chs.size < Math.max(2, Math.min(3, nChapters))) continue;
      notes[pg.id] = { v: NOTES_VERSION, file: pg.file, events: '', dialogue: '', characters: [], panels: [], empty: true };
      repeated++;
    }
    if (repeated) {
      writeNotes(p.id, notes);
      ctx.log(`${repeated} página(s) repetida(s) em vários capítulos (créditos, avisos, propaganda) puladas sem gastar IA`);
      todo.splice(0, todo.length, ...todo.filter((pg) => !notes[pg.id]?.empty));
      if (!todo.length) return notes;
    }
  }
  if (!llm.supportsImages) throw new Error(`O provedor ${llm.name} não aceita imagens; a leitura das páginas precisa ver as imagens`);
  // antes de ler: revisa os nomes das notas antigas (só texto) — assim a ficha já começa preenchida
  await fixNamesInNotes(p, llm, ctx);
  Object.assign(notes, readNotes(p.id));
  // teste de consumo: MANGA_NOTES_LIMIT=50 no .env lê só as próximas N páginas desta vez
  const limit = Number(process.env.MANGA_NOTES_LIMIT) || 0;
  if (limit > 0 && todo.length > limit) {
    todo.splice(limit);
    ctx.log(`Teste: lendo só ${limit} página(s) desta vez (MANGA_NOTES_LIMIT)`);
  }
  ctx.log(`Lendo ${todo.length} página(s) com a IA de visão${have ? ` (${have} já lidas antes)` : ''}: cada página é vista uma vez só${claudeUsageTag()}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-notes-'));
  let failed = 0;
  let consecutiveErrors = 0;
  let fatalError: Error | null = null;
  // No Antigravity CLI (Hydrogen), usamos 1 único mosaico por lote de até 14 trechos: 1 chamada de view_file em vez de 12+,
  // derrubando o consumo de ~193k tokens/8 págs para ~19k tokens/28 págs (~96% de economia de cota!).
  const useMosaic = !ctx.aiLevel && getAiMode() !== 'claude-only' && (isAntigravityVisionPrimary() || /antigravity/i.test(llm.name));
  const mosaicMaxPages = Math.max(4, Math.min(36, Number(process.env.MANGA_MOSAIC_PAGES) || 14));
  const [maxPages, maxImgs] = useMosaic ? [mosaicMaxPages, mosaicMaxPages] : [8, 12];
  const cast = readCast(p.id);
  const sliceCount = (pg: StudioPage) => (pg.height / pg.width > TALL ? Math.ceil(pg.height / (pg.width * 2.5)) : 1);
  let batches: StudioPage[][] = [];
  let cur: StudioPage[] = [];
  let imgs = 0;
  for (const pg of todo) {
    const n = sliceCount(pg);
    const crosses = !useMosaic && cur.length && p.pages.indexOf(cur[0]) < sonnetPages(ctx.aiLevel) && p.pages.indexOf(pg) >= sonnetPages(ctx.aiLevel);
    if (cur.length && (crosses || cur.length >= maxPages || imgs + n > maxImgs)) {
      batches.push(cur);
      cur = [];
      imgs = 0;
    }
    cur.push(pg);
    imgs += n;
  }
  if (cur.length) batches.push(cur);
  const unitsOf = new Map<StudioPage, MosaicUnit[]>();
  if (useMosaic) {
    for (const pg of todo) unitsOf.set(pg, await mosaicUnits(p, pg));
    batches = packUnits(todo.map((pg) => unitsOf.get(pg)!), mosaicMaxPages).map((b) => [...new Set(b.map((u) => u.pg))]);
  }
  const CONCURRENCY = useMosaic ? Math.max(1, Math.min(4, Number(process.env.AGY_CONCURRENCY) || 1)) : Math.max(1, Math.min(ctx.aiLevel ? 4 : 99, Number(process.env.NOTES_CONCURRENCY) || 4)); // 4 e não 8: com 8 claude.exe juntos faltava memória e eles caíam
  ctx.log(`Leitura em paralelo: ${batches.length} lote(s)${useMosaic ? ` em mosaico único de até ${maxPages} trechos` : ''}, ${CONCURRENCY} ao mesmo tempo`);
  let next = 0;
  let done = 0;
  // trava do plano: só pausa pelo limite de 5 h do Claude quando a leitura realmente está indo para o Claude (nunca quando está lendo no Google/Antigravity)
  const waitClaudeWindow = async () => {
    for (;;) {
      const usingClaudeForVision = getAiMode() === 'claude-only' || (!isAntigravityVisionPrimary() && /claude|anthropic/i.test(llm.name));
      const l = claudeLimits();
      if (!usingClaudeForVision || !l || l.fiveHour == null || l.fiveHour < CLAUDE_STOP_5H()) return;
      if (claudeAccountFree()) return; // a outra conta ainda tem limite: segue nela em vez de pausar
      const until = Math.max(Date.now() + 60_000, l.fiveHourResetsAt ?? Date.now() + 10 * 60_000);
      ctx.progress(done / todo.length, `Pausado: Claude em ${Math.round(l.fiveHour * 100)}% do limite de 5 h; volta às ${new Date(until).toLocaleTimeString('pt-BR')}`);
      await new Promise<void>((ok, fail) => {
        const t = setTimeout(ok, Math.min(until - Date.now(), 10 * 60_000));
        ctx.signal?.addEventListener('abort', () => (clearTimeout(t), fail(new Error('Cancelado'))), { once: true });
      });
      if (Date.now() >= until) return; // janela renovou: a próxima chamada traz o número novo
    }
  };
  // contexto de continuidade (texto barato): capítulo = pasta da página
  const chapterOf = (pg: StudioPage) => path.dirname(pg.file);
  const earlier = (pg: StudioPage) => {
    const i = p.pages.indexOf(pg);
    return p.pages.slice(Math.max(0, i - 40), i).filter((x) => chapterOf(x) === chapterOf(pg));
  };
  const chapterNames = (pg: StudioPage) => new Set(earlier(pg).flatMap((x) => notes[x.id]?.characters ?? []));
  const prevContext = (pg: StudioPage) => {
    const prev = earlier(pg).reverse().find((x) => notes[x.id] && !notes[x.id].empty);
    const n = prev && notes[prev.id];
    if (!n) return '';
    const lastLines = n.dialogue.split('\n').slice(-4).join(' / ');
    return `Contexto anterior (página antes destas): ${n.events}${lastLines ? ` Últimas falas: ${lastLines}` : ''}\n`;
  };
  // uma chamada de mosaico: devolve a nota de cada trecho (null = a IA não devolveu)
  const askMosaic = async (units: MosaicUnit[]) => {
    const built = await buildBatchMosaic(p, units, tmp);
    const refs = await portraitSheet(p, notes, cast, tmp);
    const legend = `UM ÚNICO MOSAICO contendo ${units.length} página(s) numeradas no topo de PAGINA 1 até PAGINA ${units.length} (organizadas em colunas de cima para baixo, da esquerda para a direita).\nIMPORTANTE: devolva TODAS as ${units.length} entradas em "pages" ("page": 1 até ${units.length}). Em cada página, liste CADA quadro real de história separadamente em "panels" (todos têm "img": 1) com "box": [x0,y0,x1,y1] em frações 0..1 APENAS da área interna da própria página (descontando a tarja preta PAGINA N; os tracinhos na borda esquerda de cada página marcam 25%, 50% e 75% da altura útil dela). NUNCA resuma uma página com vários quadros num único box [0,0,1,1].\nCada página termina na tarja preta "FIM DA PAGINA N", seguida de um espaço com uma faixa cinza. Só pertence à página N o que está ENTRE a tarja "PAGINA N" e a tarja "FIM DA PAGINA N": um balão logo abaixo de uma tarja de início é da página dessa tarja, nunca da anterior.${MOSAIC_RULES}`;
    const raw = await llm.complete({
      system: NOTES_SYSTEM + SCENE_RULES + notesV2() + skillsPrompt('leitor') + framingPrompt(),
      prompt: `${p.context ? `Obra (só para reconhecer nomes e termos; ela conta fatos de outros capítulos, descreva apenas o que está nas imagens): ${obraTexto(p, 8000)}\n` : ''}${castText(cast, chapterNames(units[0].pg))}${prevContext(units[0].pg)}${legend}${refs ? portraitLegend(2, refs.names) : ''}`,
      images: refs ? [built.image, refs.image] : [built.image],
      tier: 'small',
      maxTokens: 700 + units.length * 900,
      temperature: 0.1,
      signal: ctx.signal,
    });
    const out = extractJson(raw) as { pages?: any[]; newCharacters?: unknown };
    if (!Array.isArray(out.pages)) throw new Error('resposta sem "pages"');
    const raws = units.map((_, k) => out.pages!.find((x) => Number(x?.page) === k + 1) ?? null);
    const read = units.map((u, k) => (raws[k] ? parsePage(raws[k], [{ ...built.parts[k], page: 1 }], 1, u.pg) : null));
    return { raws, read, doubts: checkMosaic(units, raws, read), newCharacters: out.newCharacters };
  };
  const addCast = (list: unknown) => {
    const added = mergeCast(cast, list);
    if (!added) return;
    writeCast(p.id, cast);
    ctx.log(`Ficha de personagens: +${added} (${cast.slice(-added).map((c) => c.name).join(', ')}); ${cast.length} no total`);
  };
  const fail = (e: unknown, batch: StudioPage[]) => {
    if (ctx.signal?.aborted) throw e;
    const msg = (e as Error).message;
    if (isModelUnavailableError(e) || /não está logado|not logged in|auth/i.test(msg)) {
      fatalError = new Error(`Leitura interrompida (API do Google indisponível / modelo ou login): ${msg.slice(0, 180)}`);
      ctx.log(fatalError.message);
      return;
    }
    failed += batch.length;
    consecutiveErrors++;
    ctx.log(`Leitura das páginas ${batch.map((x) => p.pages.indexOf(x) + 1).join(', ')} falhou: ${msg.slice(0, 200)}`);
    if (consecutiveErrors >= 3) {
      fatalError = new Error(`Leitura interrompida após ${consecutiveErrors} lotes falhando seguidos (não vou pular páginas): ${msg.slice(0, 160)}`);
      ctx.log(fatalError.message);
    }
  };
  const readMosaic = async (batch: StudioPage[]) => {
    const units = batch.flatMap((pg) => unitsOf.get(pg)!);
    let first: Awaited<ReturnType<typeof askMosaic>> | null = null;
    try {
      first = await askMosaic(units);
    } catch (e) {
      if (ctx.signal?.aborted || isModelUnavailableError(e)) return fail(e, batch);
      // Lote grande (ex.: 14 páginas densas) às vezes estoura ou vem sem JSON: divide em sub-mosaicos menores de até 4 trechos
      if (units.length > 4) {
        ctx.log(`Mosaico de ${units.length} trechos falhou (${(e as Error).message.slice(0, 80)}); redividindo em blocos de 4…`);
        try {
          const raws: any[] = [];
          const read: (PageNote | null)[] = [];
          const doubts: string[][] = [];
          const newChars: any[] = [];
          for (let s = 0; s < units.length; s += 4) {
            const part = await askMosaic(units.slice(s, s + 4));
            raws.push(...part.raws);
            read.push(...part.read);
            doubts.push(...part.doubts);
            if (Array.isArray(part.newCharacters)) newChars.push(...part.newCharacters);
          }
          first = { raws, read, doubts, newCharacters: newChars };
        } catch (e2) {
          return fail(e2, batch);
        }
      } else {
        try {
          first = await askMosaic(units);
        } catch (e2) {
          return fail(e2, batch);
        }
      }
    }
    if (!first || fatalError) return;
    consecutiveErrors = 0;
    addCast(first.newCharacters);
    const read = first.read;
    const doubts = first.doubts;
    const raws = first.raws.slice();
    // o que não passou nas travas é lido de novo UMA vez, em grupos de até 4 (célula maior, menos o que confundir)
    const bad = units.map((_, k) => k).filter((k) => doubts[k].length);
    if (bad.length) ctx.log(`Travas: relendo ${bad.length} de ${units.length} trecho(s) (${[...new Set(bad.flatMap((k) => doubts[k]))].join('; ')})`);
    for (let i = 0; i < bad.length; i += 4) {
      const idx = bad.slice(i, i + 4);
      try {
        const again = await askMosaic(idx.map((k) => units[k]));
        addCast(again.newCharacters);
        idx.forEach((k, j) => {
          // fica a segunda leitura, a não ser que ela tenha saído mais suspeita que a primeira
          if (!again.read[j] || (read[k] && again.doubts[j].length > doubts[k].length)) return;
          read[k] = again.read[j];
          raws[k] = again.raws[j];
          doubts[k] = again.doubts[j];
        });
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        ctx.log(`Releitura falhou (${(e as Error).message.slice(0, 120)}); mantida a primeira leitura`);
      }
    }
    for (const pg of batch) {
      const ks = units.map((_, k) => k).filter((k) => units[k].pg === pg);
      if (ks.some((k) => !read[k])) {
        failed++;
        continue;
      }
      for (const k of ks) {
        const n = read[k]!;
        // recortes em fatias iguais que sobraram depois da releitura: um quadro só (o trecho inteiro) em vez de grade falsa
        if (doubts[k].includes('recortes em fatias iguais') && n.panels.length > 1) {
          const u = units[k];
          n.panels = [{ box: { x0: 0, x1: 1, y0: u.y0 / u.pg.height, y1: u.y1 / u.pg.height }, what: n.panels[0].what, kind: 'scene', impact: Math.max(...n.panels.map((q) => q.impact)), rotate: 0 }];
          doubts[k] = doubts[k].filter((d) => d !== 'recortes em fatias iguais');
          ctx.log(`Página ${p.pages.indexOf(pg) + 1}: grade falsa trocada por um quadro só`);
        }
        const bad = guardNames(n, raws[k]?.textos, cast, chapterNames(pg), (label) => Object.values(notes).filter((o) => o.dialogue.includes(`${label}:`) || o.characters.includes(label)).length);
        if (bad.length) ctx.log(`Página ${p.pages.indexOf(pg) + 1}: nome sem base retirado (${bad.join(', ')})`);
      }
      notes[pg.id] = mergeNotes(ks.map((k) => (doubts[k].length ? { ...read[k]!, doubts: doubts[k] } : read[k]!)));
      shortenNote(notes[pg.id], cast);
      if (notes[pg.id].doubts) ctx.log(`Conferir página ${p.pages.indexOf(pg) + 1}: ${notes[pg.id].doubts!.join('; ')}`);
    }
    writeNotes(p.id, notes);
  };
  const progressed = (n: number) => {
    done += n;
    ctx.progress(done / todo.length, `Lendo páginas (${done}/${todo.length})${claudeUsageTag()}`);
  };

  const readBatch = async (batch: StudioPage[]) => {
      if (fatalError) return;
      await waitClaudeWindow();
      if (useMosaic) {
        await readMosaic(batch);
        return progressed(batch.length);
      }
      // Claude (Haiku/Sonnet), sem mosaico: as mesmas travas do mosaico — transcrever antes, conferir, reler só o que falhou.
      // MANGA_READ_GUARD=0 volta ao jeito antigo. MANGA_READ_FIRST / MANGA_READ_REDO = haiku|sonnet: modelo da 1ª leitura e da releitura
      // (padrão: o mesmo modelo nas duas, Sonnet nas primeiras páginas e Haiku no resto; escolha do dono em 16/12).
      const guard = process.env.MANGA_READ_GUARD !== '0';
      const stampOn = guard && process.env.MANGA_READ_STAMP !== '0';
      const tierOf = (v?: string): 'small' | undefined => (v === 'haiku' ? 'small' : undefined);
      const early = p.pages.indexOf(batch[0]) < sonnetPages(ctx.aiLevel);
      const firstTier = tierOf(process.env.MANGA_READ_FIRST ?? (early ? 'sonnet' : 'haiku'));
      // o que as travas reprovam é relido pelo modelo do próprio trecho: depois das primeiras páginas, o Sonnet não entra
      const redoTier = tierOf(process.env.MANGA_READ_REDO ?? (early ? 'sonnet' : 'haiku'));
      type Plain = { got: any[]; parts: Part[] };
      const askPlain = async (list: StudioPage[], tier: 'small' | undefined, attempts: number, final: boolean, why: string[] = []): Promise<Plain | null> => {
        const parts: Part[] = [];
        for (const [k, pg] of list.entries()) parts.push(...(await pageParts(p, pg, k + 1, tmp, stampOn, tier !== 'small')));
        const refs = await portraitSheet(p, notes, cast, tmp);
        const batchImages = refs ? [...parts.map((x) => x.image), refs.image] : parts.map((x) => x.image);
        const legend = (stampOn ? 'Cada imagem traz um selo preto "PAG n" no canto superior esquerdo: só pertence à página n o que está DENTRO da imagem com esse selo; não ponha nela nada das outras.\n' : '') + `${list.length} página(s), ${parts.length} imagem(ns):\n` + parts
          .map((x, k) => {
            const total = parts.filter((y) => y.page === x.page);
            return `Imagem ${k + 1} = página ${x.page}${total.length > 1 ? ` (fatia ${total.indexOf(x) + 1} de ${total.length}, de cima para baixo)` : ''}`;
          })
          .join('\n') + (why.length ? `\nA leitura anterior destas páginas foi reprovada por: ${why.join('; ')}. Leia de novo com atenção e não repita esses erros.` : '');
        for (let attempt = 1; attempt <= attempts; attempt++) {
          if (fatalError) return null;
          try {
            const raw = await llm.complete({
              system: NOTES_SYSTEM + SCENE_RULES + notesV2() + skillsPrompt('leitor') + framingPrompt() + (guard ? PLAIN_RULES : ''),
              prompt: `${p.context ? `Obra (só para reconhecer nomes e termos; ela conta fatos de outros capítulos, descreva apenas o que está nas imagens): ${obraTexto(p, 8000)}\n` : ''}${castText(cast, chapterNames(list[0]), tier === 'small')}${prevContext(list[0])}${legend}${refs ? portraitLegend(parts.length + 1, refs.names) : ''}`,
              images: batchImages,
              tier,
              ...(tier ? {} : { readModel: 'sonnet' }),
              maxTokens: (700 + list.length * (guard ? 1250 : process.env.MANGA_NOTES_V1 ? 700 : 950)) * attempt,
              temperature: guard ? 0.1 : 0.2,
              signal: ctx.signal,
            });
            const out = extractJson(raw) as { pages?: any[]; newCharacters?: unknown };
            if (!Array.isArray(out.pages)) throw new Error('resposta sem "pages"');
            if (final) consecutiveErrors = 0;
            const added = mergeCast(cast, out.newCharacters);
            if (added) {
              writeCast(p.id, cast);
              ctx.log(`Ficha de personagens: +${added} (${cast.slice(-added).map((c) => c.name).join(', ')}); ${cast.length} no total`);
            }
            return { got: out.pages, parts };
          } catch (e) {
            if (ctx.signal?.aborted) throw e;
            const msg = (e as Error).message;
            if (isModelUnavailableError(e) || /não está logado|not logged in|auth/i.test(msg)) {
              fatalError = new Error(`Leitura interrompida (API do Google indisponível / modelo ou login): ${msg.slice(0, 180)}`);
              ctx.log(fatalError.message);
              return null;
            }
            if (attempt === attempts) {
              if (!final) {
                ctx.log(`Releitura falhou (${msg.slice(0, 120)}); mantida a primeira leitura`);
                return null;
              }
              failed += list.length;
              consecutiveErrors++;
              ctx.log(`Leitura das páginas ${list.map((x) => p.pages.indexOf(x) + 1).join(', ')} falhou: ${msg.slice(0, 200)}`);
              if (consecutiveErrors >= 3) {
                fatalError = new Error(`Leitura interrompida após ${consecutiveErrors} lotes falhando seguidos (não vou pular páginas): ${msg.slice(0, 160)}`);
                ctx.log(fatalError.message);
              }
            }
          }
        }
        return null;
      };
      type Got = { raw: any; note: PageNote | null };
      const toNotes = (list: StudioPage[], r: Plain): Got[] =>
        list.map((pg, k) => {
          const raw = r.got.find((x) => Number(x?.page) === k + 1) ?? (r.got.length === list.length ? r.got[k] : null);
          if (!raw) return { raw: null, note: null };
          const n = parsePage(raw, r.parts, k + 1, pg);
          shortenNote(n, cast);
          return { raw, note: n };
        });
      // conferência: travas do mosaico + fala igual à de página vizinha + nome sem base (devolve os motivos de dúvida por página)
      const dlines = (n?: PageNote | null) => (n?.dialogue ?? '').split('\n').map((l) => plain(l.replace(/^[^:]*:/, ''))).filter((t) => t.length >= 14);
      const judge = (list: StudioPage[], res: Got[]): string[][] => {
        const doubts = checkMosaic(list.map((pg) => ({ pg, y0: 0, y1: pg.height })), res.map((r) => r.raw), res.map((r) => r.note));
        res.forEach((r, k) => {
          if (!r.note) return;
          const mine = dlines(r.note);
          if (mine.length) {
            const nb = new Set<string>();
            for (let j = k - 2; j <= k + 2; j++) if (j !== k && res[j]?.note) for (const t of dlines(res[j].note)) nb.add(t);
            if (k < 2) for (const x of earlier(list[0]).slice(-2)) for (const t of dlines(notes[x.id])) nb.add(t);
            if (mine.some((t) => nb.has(t))) doubts[k].push('fala igual à da página vizinha');
          }
          const sum = plain(r.note.events);
          const around = [res[k - 1]?.note, res[k + 1]?.note, k === 0 ? notes[earlier(list[0]).at(-1)?.id ?? ''] : null];
          if (sum.length >= 60 && !isPromoPage(r.note.events) && around.some((o) => o && plain(o.events) === sum)) doubts[k].push('resumo igual ao da página vizinha');
          const swapped = guardNames(r.note, r.raw?.textos, cast, chapterNames(list[k]), (label) => Object.values(notes).filter((o) => o.dialogue.includes(`${label}:`) || o.characters.includes(label)).length);
          if (swapped.length) ctx.log(`Página ${p.pages.indexOf(list[k]) + 1}: nome sem base retirado (${swapped.join(', ')})`);
        });
        return doubts;
      };
      const first = await askPlain(batch, firstTier, 2, true);
      if (first) {
        const res = toNotes(batch, first);
        const doubts = guard ? judge(batch, res) : batch.map(() => [] as string[]);
        const bad = guard ? res.map((_, k) => k).filter((k) => res[k].note && doubts[k].length && !doubts[k].every((d) => d === 'lote quase sem falas')) : [];
        if (bad.length) ctx.log(`Travas: relendo ${bad.length} de ${batch.length} página(s) (${[...new Set(bad.flatMap((k) => doubts[k]))].join('; ')})`);
        for (let i = 0; i < bad.length; i += 4) {
          const idx = bad.slice(i, i + 4);
          const grp = idx.map((k) => batch[k]);
          const again = await askPlain(grp, redoTier, 1, false, [...new Set(idx.flatMap((k) => doubts[k]))]);
          if (!again) continue;
          const res2 = toNotes(grp, again);
          const d2 = judge(grp, res2);
          idx.forEach((k, j) => {
            // fica a releitura, a não ser que tenha saído mais suspeita que a primeira
            if (!res2[j].note || d2[j].length > doubts[k].length) return;
            res[k] = res2[j];
            doubts[k] = d2[j];
          });
        }
        batch.forEach((pg, k) => {
          const n = res[k].note;
          if (!n) return void failed++;
          notes[pg.id] = doubts[k].length ? { ...n, doubts: doubts[k] } : n;
          if (doubts[k].length) ctx.log(`Conferir página ${p.pages.indexOf(pg) + 1}: ${doubts[k].join('; ')}`);
        });
        writeNotes(p.id, notes);
      }
      progressed(batch.length);
  };
  try {
    // ficha ainda pequena: o começo (até o fim do 1º capítulo lido, no máx. 3 lotes) vai em sequência, para os lotes
    // paralelos já saírem com os nomes e os retratos do elenco principal em vez de uma ficha vazia
    if (CONCURRENCY > 1 && cast.filter((c) => isRealName(c.name)).length < 5) {
      const firstCh = todo[0]?.chapter;
      while (next < batches.length && next < 3 && batches[next].some((pg) => pg.chapter === firstCh)) {
        if (ctx.signal?.aborted) throw new Error('Cancelado');
        if (fatalError) break;
        await readBatch(batches[next++]);
      }
    }
    // espera TODOS os lotes antes de limpar a pasta: um erro cedo apagava a pasta em uso (ENOTEMPTY) e escondia a causa
    const late = (b: StudioPage[]) => !useMosaic && p.pages.indexOf(b[0]) >= sonnetPages(ctx.aiLevel);
    const left = batches.slice(next); // o aquecimento acima já leu os primeiros
    for (const phase of [left.filter((b) => !late(b)), left.filter(late)]) {
      if (!phase.length || fatalError) continue;
      if (late(phase[0]) && !process.env.MANGA_READ_FIRST && process.env.MANGA_READ_GUIDE !== '0') await buildCastGuide(p, notes, cast, llm, tmp, ctx);
      let at = 0;
      const ends = await Promise.allSettled(
        Array.from({ length: Math.min(CONCURRENCY, phase.length) }, async () => {
          while (at < phase.length) {
            if (ctx.signal?.aborted) throw new Error('Cancelado');
            if (fatalError) return;
            await readBatch(phase[at++]);
          }
        }),
      );
      const bad = ends.find((e) => e.status === 'rejected');
      if (bad) throw (bad as PromiseRejectedResult).reason;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  if (fatalError) throw fatalError;
  if (failed > 0) {
    throw new Error(`Leitura interrompida: ${failed} página(s) falharam e não serão puladas. O progresso salvo foi mantido; rode novamente para completar.`);
  }
  ctx.log(`Leitura terminada${claudeUsageTag()}`);
  qualityReport(p, todo, notes, ctx);
  // depois de ler: revisa os nomes das páginas novas (as primeiras saíram com a ficha ainda pequena)
  await fixNamesInNotes(p, llm, ctx);
  // elenco da obra inteira (só texto): nome revelado mais adiante corrige também as páginas de antes
  await consolidateCast(p, llm, ctx);
  // quem fala nas falas que ficaram sem nome ("Ele", "Figurante"...), só texto, modelo pequeno
  await resolveSpeakers(p, llm, ctx);
  // modo teste: para aqui (não segue para o roteiro, que também gastaria IA)
  if (limit > 0) throw new Error(`Teste concluído: ${todo.length} página(s) lidas${claudeUsageTag()}`);
  return Object.assign(notes, readNotes(p.id));
}

const NAMES_SYSTEM = `Você revisa descrições em texto de páginas de mangá (já lidas por outra IA) para trocar referências GENÉRICAS a personagens ("um homem", "a mulher de terno", "o rapaz loiro") pelo NOME CURTO certo: só o nome próprio, sem sobrenome (ex.: "Sobrenome Fulano" → "Fulano"), como aparece antes do parêntese na ficha. Em "newCharacters", o "name" é o nome COMPLETO.
Use a ficha de personagens e as próprias falas (quem é chamado pelo nome, quem se apresenta, contexto das páginas vizinhas). Só troque quando tiver segurança razoável; na dúvida, não troque. "o protagonista" pode ficar como está, mas se o nome dele for conhecido, prefira o nome.
Responda SOMENTE JSON:
{"newCharacters":[{"name":"...","look":"aparência/papel em até 15 palavras"}],"fixes":[{"page":12,"from":"trecho genérico exato como aparece no texto","to":"Nome"}]}
"from" precisa ser o trecho EXATO do texto da página (ex.: "Um homem de terno", "o homem"). Não repita trocas iguais na mesma página.`;

const GENERIC_TEXT = /\b(um|uma|o|a)\s+(homem|mulher|rapaz|garota|garoto|menino|menina|jovem|velho|idosa?|figura|sujeito|guerreir[oa]|soldado|criatura)\b/i;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Troca "um homem"/"uma mulher" pelos nomes nas notas já lidas, SÓ pelo texto (sem reenviar imagens).
 * Capítulo por capítulo, em ordem, para a ficha crescer com a história. Notas revisadas ficam marcadas.
 */
export async function fixNamesInNotes(p: StudioProject, llm: LLMProvider, ctx: JobCtx): Promise<void> {
  const notes = readNotes(p.id);
  const cast = readCast(p.id);
  // nomes completos já escritos → nome curto (sem IA)
  let shortened = 0;
  for (const n of Object.values(notes)) if (!n.empty && shortenNote(n, cast)) shortened++;
  if (shortened) {
    writeNotes(p.id, notes);
    ctx.log(`Nomes encurtados (só o nome próprio) em ${shortened} página(s)`);
  }
  // revisão de nomes por IA (só texto): desligada, não trocava nada (0 trocas nos testes) e gastava token. MANGA_NAMES_AI=1 religa.
  if (!process.env.MANGA_NAMES_AI) return;
  const chapters = [...new Set(p.pages.map((x) => x.chapter))];
  const pending = chapters.filter((ch) => p.pages.some((pg) => pg.chapter === ch && notes[pg.id] && !notes[pg.id].empty && !notes[pg.id].namesFixed));
  if (!pending.length) return;
  ctx.log(`Revisando nomes (só texto, sem imagens) em ${pending.length} capítulo(s)`);
  let fixed = 0;
  for (const [ci, ch] of pending.entries()) {
    if (ctx.signal?.aborted) throw new Error('Cancelado');
    const pages = p.pages.filter((pg) => pg.chapter === ch && notes[pg.id] && !notes[pg.id].empty);
    const todo = pages.filter((pg) => !notes[pg.id].namesFixed);
    const textOf = (n: PageNote) => [n.events, n.dialogue, n.characters.join(', '), ...n.panels.map((q) => q.what)].join(' ');
    // capítulo sem nada genérico e sem nomes novos prováveis: só marca (não gasta IA)
    const needs = todo.some((pg) => GENERIC_TEXT.test(textOf(notes[pg.id])));
    if (needs) {
      const body = pages
        .map((pg) => {
          const n = notes[pg.id];
          return `[página ${p.pages.indexOf(pg) + 1}] acontece: ${n.events} | falas: ${n.dialogue || '-'} | personagens: ${n.characters.join(', ')} | quadros: ${n.panels.map((q) => q.what).join('; ')}`;
        })
        .join('\n');
      try {
        const raw = await llm.complete({
          system: NAMES_SYSTEM,
          tier: 'small', // só texto: no Claude vai para o Haiku (gasta bem menos do plano)
          prompt: `${p.context ? `Obra: ${obraTexto(p, 8000)}\n` : ''}${castText(cast)}\n${ch}:\n${body}`,
          maxTokens: 2500,
          temperature: 0.1,
          signal: ctx.signal,
        });
        const out = extractJson(raw) as { newCharacters?: unknown; fixes?: any[] };
        if (mergeCast(cast, out.newCharacters)) writeCast(p.id, cast);
        for (const f of Array.isArray(out.fixes) ? out.fixes : []) {
          const pg = p.pages[Number(f?.page) - 1];
          const from = String(f?.from ?? '').trim();
          const to = String(f?.to ?? '').trim();
          const n = pg && notes[pg.id];
          if (!n || !from || !to || from.length < 3 || from.toLowerCase() === to.toLowerCase()) continue;
          const re = new RegExp(esc(from), 'gi');
          const before = textOf(n);
          n.events = n.events.replace(re, to);
          n.dialogue = n.dialogue.replace(re, to);
          n.characters = [...new Set(n.characters.map((c) => c.replace(re, to)))];
          for (const q of n.panels) q.what = q.what.replace(re, to);
          mapScene(n, (t) => t.replace(re, to));
          shortenNote(n, cast);
          if (textOf(n) !== before) fixed++;
        }
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        ctx.log(`Nomes de ${ch}: falhou (${(e as Error).message.slice(0, 160)}); fica para a próxima`);
        continue;
      }
    }
    for (const pg of todo) notes[pg.id].namesFixed = true;
    writeNotes(p.id, notes);
    ctx.progress((ci + 1) / pending.length, `Revisando nomes (${ci + 1}/${pending.length} capítulos, ${fixed} trocas, ficha: ${cast.length})${claudeUsageTag()}`);
  }
  ctx.log(`Nomes revisados: ${fixed} trocas; ficha com ${cast.length} personagem(ns)`);
}

const area = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
const inter = (a: Rect, b: Rect) => area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });

/** Quadros da nota que aparecem num recorte (40%+ do quadro dentro do foco). */
export const panelsIn = (note: PageNote, focus: Rect) => note.panels.filter((q) => inter(q.box, focus) >= area(q.box) * 0.4);

/** Texto compacto da página para os prompts (sem imagem). Nota antiga, sem `scene`, sai como sempre saiu. */
export function pageText(note: PageNote): string {
  return [
    note.events && `acontece: ${note.events}`,
    sceneText(note.scene),
    note.dialogue && `falas: ${note.dialogue}`,
    note.characters.length ? `personagens: ${note.characters.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
}
