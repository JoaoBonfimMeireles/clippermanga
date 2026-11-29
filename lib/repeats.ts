// Regra fixa: nenhuma fala se repete no vídeo. Compara FRASE por frase a narração inteira (a frase pode estar dividida
// entre partes) e tira a segunda ocorrência, igual ou quase igual. Pura (sem disco): ver scripts/selftest.ts.
import type { Shot, ShotView, StudioProject } from './types';

/** Frase curta demais ("O quê?", "E aí?") pode voltar sem soar repetida. */
const MIN_WORDS = 4;
/** "Quase igual": a partir deste tamanho e desta fração de palavras em comum, na mesma ordem. */
const NEAR_WORDS = 7;
const NEAR_RATIO = 0.85;
/** Trecho de tantas palavras seguidas já dito (mesmo com outra pontuação ou frases juntadas/separadas). */
const RUN = 6;

const norm = (w: string) => w.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

/** Maior sequência comum de palavras (na ordem, com falhas). */
function common(a: string[], b: string[]): number {
  const row = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j];
      row[j] = x === b[j - 1] ? diag + 1 : Math.max(up, row[j - 1]);
      diag = up;
    }
  }
  return row[b.length];
}

export function sameSentence(a: string[], b: string[]): boolean {
  const short = Math.min(a.length, b.length);
  if (short < MIN_WORDS) return false;
  if (a.length === b.length && a.every((w, i) => w === b[i])) return true;
  if (short < NEAR_WORDS || short / Math.max(a.length, b.length) < NEAR_RATIO) return false;
  return (2 * common(a, b)) / (a.length + b.length) >= NEAR_RATIO;
}

interface Word { shot: number; at: number; n: string }

export interface Repeat { id: string; text: string }

/**
 * Textos sem as frases repetidas. `later`: ids que perdem a disputa (ganchos, página que a IA não editou): são lidos
 * por último, então quem sai é a cópia deles, mesmo que venha antes no vídeo.
 */
export function findRepeats(items: { id: string; text: string }[], later: ReadonlySet<string> = new Set()): { texts: Map<string, string>; removed: Repeat[] } {
  const raw = items.map((x) => x.text.split(/\s+/).filter(Boolean));
  const drop = items.map(() => new Set<number>());
  const order = [...items.keys()].sort((a, b) => Number(later.has(items[a].id)) - Number(later.has(items[b].id)) || a - b);
  const seen: string[][] = [];
  const removed: Repeat[] = [];
  const runs = new Set<string>();
  const told: string[] = [];
  /** Quase todas as palavras da frase estão em trechos já ditos. */
  const retold = (key: string[]) => {
    if (key.length < RUN) return false;
    const hit = new Set<number>();
    for (let i = 0; i + RUN <= key.length; i++) if (runs.has(key.slice(i, i + RUN).join(' '))) for (let k = i; k < i + RUN; k++) hit.add(k);
    return hit.size / key.length >= NEAR_RATIO;
  };
  let cur: Word[] = [];
  const close = () => {
    if (!cur.length) return;
    const key = cur.map((w) => w.n).filter(Boolean);
    if (seen.some((s) => sameSentence(s, key)) || retold(key)) {
      for (const w of cur) drop[w.shot].add(w.at);
      removed.push({ id: items[cur[0].shot].id, text: cur.map((w) => raw[w.shot][w.at]).join(' ') });
    } else {
      seen.push(key);
      for (const w of key) {
        told.push(w);
        if (told.length >= RUN) runs.add(told.slice(-RUN).join(' '));
      }
    }
    cur = [];
  };
  let last = -1;
  for (const i of order) {
    // a frase só continua na parte seguinte da mesma sequência
    if (last >= 0 && (i < last || later.has(items[i].id) !== later.has(items[last].id))) close();
    last = i;
    raw[i].forEach((word, at) => {
      cur.push({ shot: i, at, n: norm(word) });
      if (/[.!?…]["'”’)]*$/.test(word)) close();
    });
  }
  close();
  const texts = new Map<string, string>();
  items.forEach((x, i) => {
    if (!drop[i].size) return;
    const t = raw[i].filter((_, at) => !drop[i].has(at)).join(' ');
    texts.set(x.id, t ? t[0].toUpperCase() + t.slice(1) : '');
  });
  return { texts, removed };
}

/** `text` sem as frases que já estão em `told` (abertura x começo da história). */
export function withoutTold(text: string, told: string[]): string {
  const items = [...told.map((t, i) => ({ id: `told-${i}`, text: t })), { id: 'new', text }];
  return findRepeats(items, new Set(['new'])).texts.get('new') ?? text;
}

const viewKey = (v: ShotView) => `${v.pageId}|${[v.focus.x0, v.focus.y0, v.focus.x1, v.focus.y1].map((n) => n.toFixed(2)).join(',')}`;
const view = (s: Shot): ShotView => ({ pageId: s.pageId, focus: s.focus, fit: s.fit, rotate: s.rotate, stretch: s.stretch, zoom: s.zoom, motion: s.motion, bgBand: s.bgBand, ...(s.scroll ? { scroll: s.scroll } : {}) });

/**
 * Tira as falas repetidas da linha do tempo do projeto (altera `p`). Parte que fica sem fala sai; a imagem dela, se for
 * outra, passa a aparecer durante a fala vizinha. Ganchos nunca ganham da história.
 */
export function removeRepeats(p: Pick<StudioProject, 'shots' | 'part'>, later: Iterable<string> = []): Repeat[] {
  const lose = new Set([...later, ...p.shots.filter((s) => s.hook).map((s) => s.id)]);
  const { texts, removed } = findRepeats(p.shots, lose);
  if (removed.length) replaceTexts(p, texts);
  return removed;
}

/** Troca as falas de `texts` (altera `p`). Texto vazio tira a parte; a imagem dela passa para a vizinha. */
export function replaceTexts(p: Pick<StudioProject, 'shots' | 'part'>, texts: ReadonlyMap<string, string>): void {
  const out: Shot[] = [];
  let lead: ShotView[] = [];
  for (const s of p.shots) {
    const text = texts.get(s.id);
    if (text !== undefined) {
      s.duration = Math.max(1, Math.round(s.duration * (text.length / Math.max(1, s.text.length)) * 10) / 10);
      s.text = text;
      s.audioCuts = undefined;
      // o gancho guardado em `part` recriaria a fala antiga
      if (s.hook && p.part) p.part[s.hook] = text;
      if (!text) {
        const views = [view(s), ...(s.extra ?? [])];
        const prev = out[out.length - 1];
        if (!prev) lead.push(...views);
        else {
          const have = new Set([prev, ...(prev.extra ?? [])].map(viewKey));
          const add = views.filter((v) => !have.has(viewKey(v)));
          if (add.length) prev.extra = [...(prev.extra ?? []), ...add];
        }
        continue;
      }
    }
    if (lead.length) {
      const have = new Set([s, ...(s.extra ?? [])].map(viewKey));
      const add = lead.filter((v) => !have.has(viewKey(v)));
      if (add.length) s.extra = [...add, ...(s.extra ?? [])];
      lead = [];
    }
    out.push(s);
  }
  p.shots = out;
}
