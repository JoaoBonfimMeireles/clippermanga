// O que a leitura diz sobre a CENA de uma página: tipo (luta, morte, flashback...), quem faz o quê com quem, no que deu e o
// que não dá para afirmar. Fica dentro da nota da página (PageNote.scene, opcional): notas antigas não têm e seguem valendo.
// Sem fs e sem IA aqui: só tipos e texto, para os testes locais.

export const SCENE_KINDS = ['luta', 'explosao', 'poder', 'guerra', 'morte', 'perigo', 'revelacao', 'conversa', 'emocao', 'humor', 'calma', 'viagem'] as const;
export type SceneKind = (typeof SCENE_KINDS)[number];
export type SceneTime = 'flashback' | 'sonho';

export interface SceneNote {
  /** Do mais importante para o menos (até 3). */
  kinds: SceneKind[];
  /** Fora do presente da história; ausente = presente. */
  time?: SceneTime;
  /** "Fulano corta o braço de Beltrano; Beltrano cai". */
  who?: string;
  /** No que deu, só se a página mostra: quem venceu, se feriu, fugiu ou morreu. */
  result?: string;
  /** O que a imagem não deixa afirmar (vai para o redator como dúvida, nunca como fato). */
  unsure?: string;
}

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const ALIAS: Record<string, SceneKind> = {
  batalha: 'luta', combate: 'luta', briga: 'luta', golpe: 'luta', acao: 'luta', explosoes: 'explosao', destruicao: 'explosao',
  poderes: 'poder', magia: 'poder', habilidade: 'poder', exercito: 'guerra', assassinato: 'morte', morto: 'morte', mortos: 'morte',
  tensao: 'perigo', ameaca: 'perigo', fuga: 'perigo', virada: 'revelacao', dialogo: 'conversa', tristeza: 'emocao', drama: 'emocao',
  comedia: 'humor', cotidiano: 'calma', descanso: 'calma', exploracao: 'viagem', treino: 'poder',
};
/** Tipo de cena dito pela IA → um dos nossos; o que não reconhecer sai. */
export function sceneKinds(raw: unknown): SceneKind[] {
  const list = (Array.isArray(raw) ? raw : String(raw ?? '').split(/[,;/|]/)).map((x) => fold(String(x)));
  const out = list.map((k) => (SCENE_KINDS as readonly string[]).includes(k) ? (k as SceneKind) : ALIAS[k]).filter((k): k is SceneKind => !!k);
  return [...new Set(out)].slice(0, 3);
}

const NOTHING = /^(-+|nada|nenhum[a]?|n\/?a|null|undefined|sem resultado|sem d[uú]vidas?|n[aã]o h[aá].{0,20})?\.?$/i;
const field = (v: unknown, max: number): string | undefined => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (NOTHING.test(s)) return undefined;
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max * 0.6)).replace(/[,;:\s]+$/, '')}…`;
};

/** Campo "scene" da resposta da leitura; undefined se veio vazio ou em formato desconhecido. */
export function parseScene(raw: unknown): SceneNote | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const kinds = sceneKinds(r.kinds ?? r.kind);
  const t = fold(String(r.time ?? ''));
  const time: SceneTime | undefined = /flashback|passado|lembranca|memoria/.test(t) ? 'flashback' : /sonho|visao|ilusao/.test(t) ? 'sonho' : undefined;
  const who = field(r.who, 220), result = field(r.result, 160), unsure = field(r.unsure, 160);
  if (!kinds.length && !who && !result && !unsure) return undefined;
  return { kinds, ...(time ? { time } : {}), ...(who ? { who } : {}), ...(result ? { result } : {}), ...(unsure ? { unsure } : {}) };
}

/** Troca de nomes também dentro da cena (mesma correção feita em "events"). */
export function mapScene(n: { scene?: SceneNote }, f: (t: string) => string): void {
  if (!n.scene) return;
  for (const k of ['who', 'result', 'unsure'] as const) if (n.scene[k]) n.scene[k] = f(n.scene[k]!);
}

/** Junta as cenas dos trechos de uma página alta. */
export function mergeScenes(list: (SceneNote | undefined)[]): SceneNote | undefined {
  const have = list.filter((s): s is SceneNote => !!s);
  if (have.length < 2) return have[0];
  const join = (k: 'who' | 'result' | 'unsure') => [...new Set(have.map((s) => s[k]).filter(Boolean))].join('; ') || undefined;
  // só é flashback/sonho se a página inteira for: trecho misto fica descrito nos acontecimentos
  const time = have.every((s) => s.time === have[0].time) ? have[0].time : undefined;
  return parseScene({ kinds: have.flatMap((s) => s.kinds), time, who: join('who'), result: join('result'), unsure: join('unsure') });
}

const LABEL: Record<SceneKind, string> = {
  luta: 'luta', explosao: 'explosão', poder: 'uso de poder', guerra: 'guerra', morte: 'morte', perigo: 'perigo', revelacao: 'revelação',
  conversa: 'conversa', emocao: 'emoção', humor: 'humor', calma: 'calma', viagem: 'viagem/exploração',
};
export const kindsText = (kinds: SceneKind[]) => kinds.map((k) => LABEL[k]).join(' + ');

/** Cena da página em uma linha, para os prompts de texto (vazio nas notas antigas). */
export function sceneText(s: SceneNote | undefined): string {
  if (!s) return '';
  return [
    `cena: ${kindsText(s.kinds) || 'não definida'}${s.time ? ` (${s.time === 'sonho' ? 'SONHO/VISÃO' : 'FLASHBACK'})` : ''}`,
    s.who && `quem faz o quê: ${s.who}`,
    s.result && `resultado: ${s.result}`,
    s.unsure && `INCERTO (não afirme): ${s.unsure}`,
  ].filter(Boolean).join(' | ');
}

/** Regra do Leitor para o campo "scene". */
export const SCENE_RULES = `

CENA ("scene", em TODA página com história; é por ela que a narração entende o que acontece). Preencha DEPOIS de olhar todas as imagens da página, comparando com o contexto anterior:
- "kinds": 1 a 3 tipos, o principal primeiro, só desta lista: ${SCENE_KINDS.join(', ')}. "luta" = golpes entre personagens ou criaturas; "explosao" = estouro, desabamento, destruição; "poder" = alguém ativa ou mostra habilidade, magia ou sistema; "guerra" = exércitos, muitos contra muitos; "morte" = alguém morre, aparece morto ou é dado como morto; "perigo" = ameaça, perseguição, tensão antes do golpe; "revelacao" = informação que muda a história.
- "time": "flashback" (passado, lembrança: bordas ou fundo diferentes, personagem mais novo, legenda de tempo) ou "sonho" (sonho, visão, ilusão); presente = "".
- "who": quem faz o quê COM QUEM, em ordem de causa e efeito, até 30 palavras. Em luta diga sempre quem ataca, com o quê (arma, poder), quem é atingido e quem defende ("Fulano lança a chama em Beltrano; Beltrano bloqueia com o escudo"). Risco de luz e fumaça sem mostrar o alvo: diga só quem lançou.
- "result": no que deu, SOMENTE se esta página mostra: quem venceu, quem caiu, se feriu, fugiu ou morreu. Ainda em andamento = "".
- "unsure": o que a imagem não deixa afirmar ("não dá para ver se Beltrano morreu ou desmaiou", "não aparece quem lançou o raio"). Caído, sangrando ou de olhos fechados NÃO é morto: só é morte se o desenho ou o texto confirmam (corpo desfeito, alguém diz que morreu, velório). Golpe sem alvo visível, vulto e silhueta também são incertos. Tudo claro = "". NUNCA DEDUZA: causa, autor, identidade ou intenção que a página não mostra vai aqui, não em "events" nem em "who".
- CRIATURA SEM NOME É SEM NOME: animal ou monstro que a página não nomeia leva um papel simples ("a ave", "o verme"), sempre o mesmo do começo ao fim. Nome de criatura que está na ficha, foi citado como poder ou só é parecido no desenho NÃO passa para outra: só use se um balão ou legenda chamar ESTA criatura assim.
- Ferimento e morte: diga o fato com as palavras certas (quem, por quem, com quê, quão grave: "perde a mão direita", "leva um tiro no peito"), só o que o desenho mostra.
Em cada item de "pages", "scene" vem logo depois de "events": "scene":{"kinds":["luta","poder"],"time":"","who":"...","result":"...","unsure":""}`;
