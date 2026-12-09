// Trava de recontagem: uma fala que repete, com outras palavras, o conteúdo de uma fala bem anterior do vídeo.
// Regra fixa do projeto: conteúdo que apareceu uma vez não aparece de novo (ver lib/repeats.ts para a cópia exata).
// Pura (sem disco).

const STOP = new Set('para com uma que nao não por mais mas como isso aquele aquela esse essa dele dela ele ela eles elas quando depois antes onde aqui ali muito bem foi era eram tinha estava pra quer ainda sobre entre pelo pela uns outros outras'.split(' '));

/** Janela: quantas falas seguidas formam um bloco comparado. */
const WIN = 6;
/** Distância mínima (em falas) entre o bloco antigo e o novo: recontagem perto não é tratada aqui. */
const GAP = 12;
/** Palavras em comum (sem stopwords) para considerar o bloco recontado. */
const MIN_SHARED = 8;
/** Fração das palavras do bloco menor que precisa estar no maior. */
const RATIO = 0.5;
/** Fala: só corta se pelo menos esta fração das suas palavras já estava no bloco antigo. */
const SHOT_RATIO = 0.7;
const SHOT_MIN_WORDS = 6;

const norm = (w: string) => w.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const words = (t: string) => new Set(t.split(/\s+/).map(norm).filter((w) => w.length > 3 && !STOP.has(w)));

export interface Retold { id: string; text: string; of: string }

/** Falas (na ordem do vídeo) que recontam uma fala distante já dita. Não altera nada. */
export function findRetold(items: { id: string; text: string }[]): Retold[] {
  const sets = items.map((x) => words(x.text || ''));
  const out: Retold[] = [];
  const cut = new Set<number>();
  for (let i = 0; i < items.length; i++) {
    const own = sets[i];
    if (own.size < SHOT_MIN_WORDS || cut.has(i)) continue;
    // janela antiga: as falas j até j+WIN-1, todas pelo menos GAP antes de i
    for (let j = 0; j + WIN - 1 < i - GAP; j++) {
      const old = new Set<string>();
      for (let k = j; k < j + WIN; k++) if (!cut.has(k)) sets[k].forEach((w) => old.add(w));
      let shared = 0;
      own.forEach((w) => old.has(w) && shared++);
      if (shared < SHOT_MIN_WORDS || shared / own.size < SHOT_RATIO) continue;
      out.push({ id: items[i].id, text: items[i].text, of: items[j].id });
      cut.add(i);
      break;
    }
  }
  return out;
}
