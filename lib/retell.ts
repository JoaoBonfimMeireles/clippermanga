// Trava de recontagem: uma fala que repete, com outras palavras, o conteúdo de uma fala anterior do vídeo
// (tanto distante quanto recap de gancho na virada de um capítulo para o seguinte).
// Regra fixa do projeto: conteúdo que apareceu uma vez não aparece de novo (ver lib/repeats.ts para a cópia exata).
import { replaceTexts, type Repeat } from './repeats';
import type { StudioProject } from './types';

const STOP = new Set(
  'para com uma que nao não por mais mas como isso aquele aquela esse essa dele dela ele ela eles elas quando depois antes onde aqui ali muito bem foi era eram tinha estava pra quer ainda sobre entre pelo pela uns outros outras logo entao então ate até mesmo mesma tudo todos todas'.split(
    ' ',
  ),
);

/** Janela: quantas falas seguidas formam um bloco comparado. */
const WIN = 6;
/** Distância mínima (em falas) entre o bloco antigo e o novo: recontagem perto é tratada na virada de capítulo. */
const GAP = 12;
/** Fala: só corta se pelo menos esta fração das suas palavras já estava no bloco antigo. */
const SHOT_RATIO = 0.72;
const SHOT_MIN_WORDS = 7;

const norm = (w: string) =>
  w
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');

// Sinônimos triviais de recap (ex.: espada <-> lâmina) normalizados para a mesma raiz
const stem = (w: string): string => {
  if (w === 'lamina' || w === 'laminas') return 'espada';
  if (w === 'espadas') return 'espada';
  return w;
};

const words = (t: string) =>
  new Set(
    t
      .split(/\s+/)
      .map((x) => stem(norm(x)))
      .filter((w) => w.length > 3 && !STOP.has(w)),
  );

export interface Retold {
  id: string;
  text: string;
  of: string;
}

/** Falas (na ordem do vídeo) que recontam uma fala distante já dita. Não altera nada. */
export function findRetold(items: { id: string; text: string }[]): Retold[] {
  const sets = items.map((x) => words(x.text || ''));
  const out: Retold[] = [];
  const cut = new Set<number>();
  for (let i = 0; i < items.length; i++) {
    const own = sets[i];
    if (own.size < SHOT_MIN_WORDS || cut.has(i)) continue;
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

/** Remove falas que recontam um bloco distante já narrado (preservando ganchos e capítulos trancados). */
export function removeRetold(
  p: Pick<StudioProject, 'shots' | 'part'>,
  locked: ReadonlySet<string> = new Set(),
): Retold[] {
  const found = findRetold(p.shots);
  const byId = new Map(p.shots.map((s) => [s.id, s]));
  const drop = found.filter((r) => {
    const s = byId.get(r.id);
    return s && !s.hook && !locked.has(s.pageId);
  });
  if (drop.length) {
    replaceTexts(
      p,
      new Map(drop.map((r) => [r.id, ''])),
    );
  }
  return drop;
}

/**
 * Na virada de um capítulo para o próximo, muitos mangás/webtoons repetem no 1º quadro a última cena/golpe do capítulo
 * anterior. Remove frases de abertura do novo capítulo cujo conteúdo já acabou de ser dito nas últimas falas do anterior.
 */
export function removeBoundaryRecaps(
  p: Pick<StudioProject, 'shots' | 'pages' | 'part'>,
  locked: ReadonlySet<string> = new Set(),
): Repeat[] {
  const chOf = new Map(p.pages.map((pg) => [pg.id, pg.chapter]));
  const updates = new Map<string, string>();
  const removed: Repeat[] = [];

  for (let i = 1; i < p.shots.length; i++) {
    const prevCh = chOf.get(p.shots[i - 1].pageId);
    const curCh = chOf.get(p.shots[i].pageId);
    if (!prevCh || !curCh || prevCh === curCh) continue;

    // Coleta vocabulário das últimas 4 falas do capítulo que terminou
    const tailWords = new Set<string>();
    for (let k = Math.max(0, i - 4); k < i; k++) {
      words(p.shots[k].text || '').forEach((w) => tailWords.add(w));
    }
    if (tailWords.size < 4) continue;

    // Verifica as primeiras 3 falas do capítulo novo
    for (let k = i; k < Math.min(p.shots.length, i + 3); k++) {
      const s = p.shots[k];
      if (chOf.get(s.pageId) !== curCh || s.hook || locked.has(s.pageId) || !s.text.trim()) continue;
      const sents = s.text.match(/[^.!?…]+[.!?…]*["”’)]*\s*/g)?.map((x) => x.trim()).filter(Boolean) ?? [];
      if (!sents.length) continue;
      const kept: string[] = [];
      let droppedAny = false;
      for (const sent of sents) {
        const sw = words(sent);
        let shared = 0;
        sw.forEach((w) => tailWords.has(w) && shared++);
        if (sw.size >= 4 && shared >= 4 && shared / sw.size >= 0.55) {
          removed.push({ id: s.id, text: sent });
          droppedAny = true;
        } else {
          kept.push(sent);
        }
      }
      if (droppedAny) {
        updates.set(s.id, kept.join(' ').trim());
      }
    }
  }

  if (updates.size) replaceTexts(p, updates);
  return removed;
}
