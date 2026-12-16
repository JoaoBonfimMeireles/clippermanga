// Remove cenas duplicadas na linha do tempo (consecutivas ou em ping-pong A -> B -> A na mesma página)
// e encurta a narração quando uma mesma cena era usada em mais de 2 partes seguidas.
import { cleanRect } from './camera';
import { SCENE_MAX_SEC, sceneMaxWords } from './page-weight';
import type { PageNote } from './page-notes';
import type { Rect, Shot, ShotView } from './types';

const MAX_SCENE_WORDS = sceneMaxWords(SCENE_MAX_SEC);

const canMergeInto = (run: Shot[], next: Shot): boolean => {
  if (!next.text.trim()) return true;
  const dur = run.reduce((acc, s) => acc + s.duration, 0) + next.duration;
  const words = run.reduce((acc, s) => acc + countWords(s.text), 0) + countWords(next.text);
  return dur <= SCENE_MAX_SEC && words <= MAX_SCENE_WORDS;
};

const WPS = 2.5;

const countWords = (t: string): number => (t.trim() ? t.trim().split(/\s+/).length : 0);

const spanOverlap = (a0: number, a1: number, b0: number, b1: number): number => {
  const inter = Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  const minSpan = Math.max(0.001, Math.min(a1 - a0, b1 - b0));
  return inter / minSpan;
};

const verticalOverlap = (a: Rect, b: Rect): number => spanOverlap(a.y0, a.y1, b.y0, b.y1);
const horizontalOverlap = (a: Rect, b: Rect): number => spanOverlap(a.x0, a.x1, b.x0, b.x1);

const containment2D = (a: Rect, b: Rect): number => {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const areaA = Math.max(0.0001, (a.x1 - a.x0) * (a.y1 - a.y0));
  const areaB = Math.max(0.0001, (b.x1 - b.x0) * (b.y1 - b.y0));
  return (ix * iy) / Math.min(areaA, areaB);
};

const viewKey = (v: ShotView): string =>
  `${v.pageId}|${[v.focus.x0, v.focus.y0, v.focus.x1, v.focus.y1].map((n) => n.toFixed(2)).join(',')}`;

const viewOf = (s: Shot): ShotView => ({
  pageId: s.pageId,
  focus: s.focus,
  fit: s.fit,
  rotate: s.rotate,
  stretch: s.stretch,
  zoom: s.zoom,
  motion: s.motion,
  bgBand: s.bgBand,
  ...(s.scroll ? { scroll: s.scroll } : {}),
});

/** Verdadeiro quando duas partes da mesma página mostram o mesmo quadro/recorte visual. */
export function sameScene(a: Shot, b: Shot): boolean {
  if (a.pageId !== b.pageId) return false;
  if (a.hook || b.hook) return false;
  const vOv = verticalOverlap(a.focus, b.focus);
  // Janelas seguidas de um mesmo scroll contínuo (sobreposição pequena < 35%) são movimentos distintos
  if (a.scroll && a.scroll === b.scroll && vOv < 0.35) return false;
  const hOv = horizontalOverlap(a.focus, b.focus);
  const c2d = containment2D(a.focus, b.focus);
  return c2d >= 0.65 || (vOv >= 0.72 && hOv >= 0.6);
}

/** Encurta texto mantendo frases inteiras até o limite de palavras (fallback determinístico). */
export function shortenTextFallback(text: string, maxWords: number): string {
  const sentences = text.match(/[^.!?…]+[.!?…]*["”’)]*\s*/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  if (sentences.length <= 1) return text.trim();
  const kept: string[] = [];
  let total = 0;
  for (const s of sentences) {
    const w = countWords(s);
    if (kept.length === 0 || total + w <= maxWords) {
      kept.push(s);
      total += w;
    } else {
      break;
    }
  }
  return kept.join(' ').trim();
}

export interface DedupeScenesOptions {
  /** Páginas protegidas (capítulos prontos) que não devem ser alteradas. */
  locked?: ReadonlySet<string>;
  /** Notas de quadros por página: usadas para realocar recortes em ping-pong (A -> B -> A) para quadros livres. */
  notes?: Record<string, Pick<PageNote, 'panels'>>;
  /** Reescrita opcional via IA para cenas que tinham >2 partes; se ausente ou falhar, usa `shortenTextFallback`. */
  shorten?: (text: string, partCount: number, maxWords: number) => Promise<string | null | undefined>;
}

export interface DedupeScenesResult {
  shots: Shot[];
  mergedRuns: number;
  removedShots: number;
  condensedRuns: number;
  reallocatedPanels: number;
}

function readableBox(box: Rect): Rect {
  const h = box.y1 - box.y0;
  if (h >= 0.18) return cleanRect(box);
  const pad = (0.18 - h) / 2;
  return cleanRect({ x0: box.x0, x1: box.x1, y0: box.y0 - pad, y1: box.y1 + pad });
}

/**
 * Funde partes consecutivas que mostram a mesma cena, corrige ping-pongs (A -> B -> A) na mesma página
 * realocando para um quadro livre (ou fundindo quando não há outro quadro) e encurta narrações de >2 partes.
 */
export async function dedupeScenes(shots: Shot[], opts: DedupeScenesOptions = {}): Promise<DedupeScenesResult> {
  let mergedRuns = 0;
  let removedShots = 0;
  let condensedRuns = 0;
  let reallocatedPanels = 0;

  // Rastreia quantas partes originais cada shot já acumulou
  const partWeight = new Map<string, number>();
  for (const s of shots) partWeight.set(s.id, 1);

  const mergeGroup = async (run: Shot[]): Promise<Shot> => {
    const totalParts = run.reduce((acc, s) => acc + (partWeight.get(s.id) ?? 1), 0);
    const first = { ...run[0] };
    partWeight.set(first.id, totalParts);

    // Se uma parte não tem scroll e outra tinha sobre o mesmo quadro, prefere o recorte estático mais amplo
    const nonScroll = run.find((s) => !s.scroll);
    if (first.scroll && nonScroll) {
      first.scroll = undefined;
      first.focus = nonScroll.focus;
      first.fit = nonScroll.fit;
      first.motion = nonScroll.motion === 'pan' ? 'zoom-in' : nonScroll.motion;
    }

    const seenViews = new Set([viewKey(first), ...(first.extra ?? []).map(viewKey)]);
    const extra: ShotView[] = [...(first.extra ?? [])];
    for (const s of run.slice(1)) {
      for (const v of s.extra ?? []) {
        const k = viewKey(v);
        if (!seenViews.has(k)) {
          seenViews.add(k);
          extra.push(v);
        }
      }
      const kv = viewKey(s);
      if (!seenViews.has(kv) && !sameScene(first, s)) {
        seenViews.add(kv);
        extra.push(viewOf(s));
      }
    }
    first.extra = extra.length ? extra : undefined;

    const combinedText = run.map((s) => s.text.trim()).filter(Boolean).join(' ').trim();
    const sumDur = Math.round(run.reduce((acc, s) => acc + s.duration, 0) * 10) / 10;

    // a fala nunca é encurtada: quem decide a duração é a IA do roteiro
    first.text = combinedText;
    first.duration = sumDur;

    first.audioCuts = undefined;
    return first;
  };

  const mergeConsecutivePass = async (input: Shot[]): Promise<Shot[]> => {
    const out: Shot[] = [];
    let i = 0;
    while (i < input.length) {
      let j = i + 1;
      if (!opts.locked?.has(input[i].pageId)) {
        while (j < input.length && !opts.locked?.has(input[j].pageId) && sameScene(input[i], input[j]) && canMergeInto(input.slice(i, j), input[j])) j++;
      }
      const run = input.slice(i, j);
      i = j;
      if (run.length === 1) {
        out.push(run[0]);
        continue;
      }
      mergedRuns++;
      removedShots += run.length - 1;
      out.push(await mergeGroup(run));
    }
    return out;
  };

  // Passo 1: funde cenas consecutivas iguais/sobrepostas
  let cur = await mergeConsecutivePass(shots);

  // Passo 2: resolve ping-pong (A -> B -> A) dentro da mesma página
  const fixedPages: Shot[] = [];
  let pIdx = 0;
  while (pIdx < cur.length) {
    let pEnd = pIdx + 1;
    while (pEnd < cur.length && cur[pEnd].pageId === cur[pIdx].pageId) pEnd++;
    const pageRun = cur.slice(pIdx, pEnd).map((s) => ({ ...s }));
    pIdx = pEnd;

    const pageId = pageRun[0].pageId;
    if (pageRun.length >= 3 && !opts.locked?.has(pageId)) {
      const panels = (opts.notes?.[pageId]?.panels ?? []).filter((q) => q.box.y1 - q.box.y0 >= 0.06 && (q.impact ?? 5) >= 2);
      const isFreePanel = (box: Rect) =>
        pageRun.every((s) => verticalOverlap(s.focus, box) < 0.55 && containment2D(s.focus, box) < 0.5);

      let changed = true;
      while (changed && pageRun.length >= 3) {
        changed = false;
        outer: for (let a = 0; a < pageRun.length; a++) {
          for (let c = a + 2; c < pageRun.length; c++) {
            if (!sameScene(pageRun[a], pageRun[c])) continue;

            // Tenta realocar `a` (se for a 1ª fala da página e houver quadro livre no topo)
            if (a === 0) {
              const nextCy = (pageRun[1].focus.y0 + pageRun[1].focus.y1) / 2;
              const topFree = panels.find((q) => isFreePanel(q.box) && (q.box.y0 + q.box.y1) / 2 < nextCy);
              if (topFree) {
                pageRun[0] = { ...pageRun[0], focus: readableBox(topFree.box), scroll: undefined, fit: 'contain', stretch: 1, zoom: 1 };
                reallocatedPanels++;
                changed = true;
                break outer;
              }
            }

            // Tenta realocar `c` para um quadro livre abaixo da parte anterior (ou qualquer quadro livre da página)
            const prevCy = (pageRun[c - 1].focus.y0 + pageRun[c - 1].focus.y1) / 2;
            const belowFree =
              panels.find((q) => isFreePanel(q.box) && (q.box.y0 + q.box.y1) / 2 > prevCy - 0.05) ??
              panels.find((q) => isFreePanel(q.box));
            if (belowFree) {
              pageRun[c] = { ...pageRun[c], focus: readableBox(belowFree.box), scroll: undefined, fit: 'contain', stretch: 1, zoom: 1 };
              reallocatedPanels++;
              changed = true;
              break outer;
            }

            // Sem quadro livre na página: funde `c` na parte anterior `c - 1` (mantendo a imagem de `c - 1`) se não passar de 15 s
            if (canMergeInto([pageRun[c - 1]], pageRun[c])) {
              const merged = await mergeGroup([pageRun[c - 1], pageRun[c]]);
              mergedRuns++;
              removedShots++;
              pageRun.splice(c - 1, 2, merged);
              changed = true;
              break outer;
            }
          }
        }
      }
    }
    fixedPages.push(...pageRun);
  }

  // Passo 3: garante que nenhuma cena reapareça depois de cruzar para outra página (ex.: p446 -> p447 -> p446 mesmo quadro)
  for (let j = 2; j < fixedPages.length; j++) {
    const sj = fixedPages[j];
    if (sj.hook || opts.locked?.has(sj.pageId)) continue;
    const prevSame = fixedPages.slice(0, j - 1).find((si) => !si.hook && sameScene(si, sj));
    if (!prevSame) continue;

    // Se está espremida entre duas partes da mesma página vizinha (ex.: p447 -> p446 -> p447), tenta quadro livre dessa página vizinha
    const left = fixedPages[j - 1], right = fixedPages[j + 1];
    const candidatePageIds = [
      ...(left && right && left.pageId === right.pageId ? [left.pageId] : []),
      sj.pageId,
      ...(left ? [left.pageId] : []),
    ];
    let placed = false;
    for (const pid of [...new Set(candidatePageIds)]) {
      if (opts.locked?.has(pid)) continue;
      const usedOnPid = fixedPages.filter((s, k) => k !== j && s.pageId === pid);
      const panels = (opts.notes?.[pid]?.panels ?? []).filter((q) => q.box.y1 - q.box.y0 >= 0.06 && (q.impact ?? 5) >= 2);
      const free = panels.find((q) => usedOnPid.every((u) => verticalOverlap(u.focus, q.box) < 0.55 && containment2D(u.focus, q.box) < 0.5));
      if (free) {
        fixedPages[j] = { ...sj, pageId: pid, focus: readableBox(free.box), scroll: undefined, fit: 'contain', stretch: 1, zoom: 1 };
        reallocatedPanels++;
        placed = true;
        break;
      }
    }
    if (!placed && left && !left.hook && !opts.locked?.has(left.pageId) && canMergeInto([left], sj)) {
      const merged = await mergeGroup([left, sj]);
      mergedRuns++;
      removedShots++;
      fixedPages.splice(j - 1, 2, merged);
      j--;
    }
  }

  // Passo 4: garante que nenhuma fusão/realocação deixou vizinhas iguais
  cur = await mergeConsecutivePass(fixedPages);

  return { shots: cur, mergedRuns, removedShots, condensedRuns, reallocatedPanels };
}
