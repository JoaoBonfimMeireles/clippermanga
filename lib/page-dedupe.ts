// Detecção visual de páginas e blocos de capítulos duplicados (mesmo quando fatiados/emendados em alturas diferentes).
// Usa faixas horizontais de 32px (normalizadas para largura 800px) com dHash de 16 bits + brilho médio por faixa,
// ignorando sarjetas lisas e banners curtos de topo/rodapé da scan nas extremidades do capítulo.
import fs from 'node:fs';
import path from 'node:path';
import type SharpType from 'sharp';
import type { StudioPage, StudioProject } from './types';

const sharp = process
  .getBuiltinModule('node:module')
  .createRequire(
    path.join(
      process.env.VIDEOS_DIR ? path.resolve(process.env.VIDEOS_DIR) : path.resolve(process.cwd(), '../videos'),
      'node_modules',
      'x.js',
    ),
  )('sharp') as typeof SharpType;

const POP16 = new Uint8Array(65536);
for (let i = 1; i < 65536; i++) POP16[i] = POP16[i >> 1] + (i & 1);

interface PageBandData {
  rows: number;
  hashes: number[];
  means: number[];
  active: number[];
}

type BandCache = Record<string, PageBandData>;

async function computePageBands(absFile: string, pg: StudioPage): Promise<PageBandData | null> {
  try {
    const scale = 800 / (pg.width || 800);
    const normH = Math.round(pg.height * scale);
    const rows = Math.max(4, Math.round(normH / 32));
    const { data } = await sharp(absFile).greyscale().resize(17, rows, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
    const hashes: number[] = new Array(rows);
    const means: number[] = new Array(rows);
    const active: number[] = new Array(rows);
    for (let y = 0; y < rows; y++) {
      let min = 255, max = 0, sum = 0, h = 0;
      const off = y * 17;
      for (let x = 0; x < 17; x++) {
        const v = data[off + x];
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
        if (x < 16 && v > data[off + x + 1]) h |= 1 << x;
      }
      hashes[y] = h;
      means[y] = Math.round(sum / 17);
      active[y] = max - min >= 22 ? 1 : 0;
    }
    return { rows, hashes, means, active };
  } catch {
    return null;
  }
}

export interface DuplicatePageMatch {
  /** Índice (0-based) da página duplicada (mais recente). */
  dupIndex: number;
  /** ID da página duplicada. */
  dupPageId: string;
  /** Índice (0-based) da página original (anterior). */
  origIndex: number;
  /** ID da página original. */
  origPageId: string;
  /** Quantidade de faixas ativas de arte em comum (~32px cada). */
  activeRows: number;
  /** Fração das faixas ativas da página duplicada cobertas pela original. */
  coverage: number;
}

/**
 * Encontra páginas cuja arte principal já apareceu em página anterior do projeto
 * (capítulo baixado duas vezes, capítulo emendado dentro do anterior, ou recap visual).
 */
export async function findDuplicatePages(dir: string, pages: StudioPage[]): Promise<DuplicatePageMatch[]> {
  if (pages.length < 2) return [];
  const cacheFile = path.join(dir, '.progress', 'page-bands.json');
  let cache: BandCache = {};
  try {
    if (fs.existsSync(cacheFile)) cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as BandCache;
  } catch {
    cache = {};
  }

  let dirty = false;
  const bands: (PageBandData | null)[] = new Array(pages.length).fill(null);
  const CONC = 12;
  for (let i = 0; i < pages.length; i += CONC) {
    const slice = pages.slice(i, i + CONC);
    const got = await Promise.all(
      slice.map(async (pg) => {
        const key = `${pg.id}:${pg.file}`;
        if (cache[key]) return cache[key];
        const b = await computePageBands(path.join(dir, pg.file), pg);
        if (b) {
          cache[key] = b;
          dirty = true;
        }
        return b;
      }),
    );
    for (let k = 0; k < got.length; k++) bands[i + k] = got[k];
  }
  if (dirty) {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(cache));
    } catch {
      /* cache opcional */
    }
  }

  // Marca primeira e última página de cada capítulo para ignorar banners fixos da scan no topo/rodapé
  const isFirstOfCh = pages.map((pg, i) => i === 0 || pages[i - 1].chapter !== pg.chapter);
  const isLastOfCh = pages.map((pg, i) => i === pages.length - 1 || pages[i + 1].chapter !== pg.chapter);

  const storyRange = (idx: number, rows: number): [number, number] => {
    const y0 = isFirstOfCh[idx] && rows > 24 ? Math.floor(rows * 0.16) : 0;
    const y1 = isLastOfCh[idx] && rows > 24 ? Math.ceil(rows * 0.82) : rows;
    return [y0, Math.max(y0 + 1, y1)];
  };

  const totalActiveIn = (idx: number): number => {
    const B = bands[idx];
    if (!B) return 0;
    const [y0, y1] = storyRange(idx, B.rows);
    let c = 0;
    for (let y = y0; y < y1; y++) if (B.active[y]) c++;
    return c;
  };

  const activeTotals = pages.map((_, idx) => totalActiveIn(idx));

  // Índice de sementes de 2 faixas ativas (y, y+2)
  const seedMap = new Map<number, { p: number; y: number }[]>();
  for (let i = 0; i < bands.length; i++) {
    const B = bands[i];
    if (!B) continue;
    const [y0, y1] = storyRange(i, B.rows);
    for (let y = y0; y + 2 < y1; y++) {
      if (!B.active[y] || !B.active[y + 2]) continue;
      const k1 = B.hashes[y] & 0b1101101101101101;
      const k2 = B.hashes[y + 2] & 0b1101101101101101;
      const key = k1 * 65536 + k2;
      let arr = seedMap.get(key);
      if (!arr) {
        arr = [];
        seedMap.set(key, arr);
      }
      arr.push({ p: i, y });
    }
  }

  const tested = new Set<string>();
  // Melhor match anterior para cada página j: j -> { i, act }
  const rawMatch = new Map<number, { orig: number; act: number }>();

  const verify = (i: number, j: number, delta: number) => {
    if (pages[i].chapter === pages[j].chapter && j - i <= 2) return;
    const pk = `${i}:${j}:${Math.round(delta / 2)}`;
    if (tested.has(pk)) return;
    tested.add(pk);

    const A = bands[i]!, B = bands[j]!;
    const [a0, a1] = storyRange(i, A.rows);
    const [b0, b1] = storyRange(j, B.rows);
    let bestAct = 0;
    for (let d = delta - 1; d <= delta + 1; d++) {
      let act = 0;
      const yMin = Math.max(a0, b0 - d);
      const yMax = Math.min(a1, b1 - d);
      for (let yA = yMin; yA < yMax; yA++) {
        const yB = yA + d;
        const hd = POP16[A.hashes[yA] ^ B.hashes[yB]];
        const md = Math.abs(A.means[yA] - B.means[yB]);
        if (hd <= 3 && md <= 28) {
          if (A.active[yA] || B.active[yB]) act++;
          if (act > bestAct) bestAct = act;
        } else {
          act = 0;
        }
      }
    }
    if (bestAct >= 12) {
      const prev = rawMatch.get(j);
      if (!prev || bestAct > prev.act) rawMatch.set(j, { orig: i, act: bestAct });
    }
  };

  for (const arr of seedMap.values()) {
    if (arr.length < 2 || arr.length > 80) continue;
    for (let a = 0; a < arr.length; a++) {
      for (let b = a + 1; b < arr.length; b++) {
        const x = arr[a], y = arr[b];
        if (x.p === y.p) continue;
        const i = Math.min(x.p, y.p), j = Math.max(x.p, y.p);
        const delta = x.p < y.p ? y.y - x.y : x.y - y.y;
        verify(i, j, delta);
      }
    }
  }

  // Filtra:
  // - Página isolada: exige >= 18 faixas ativas (~576px+) E cobertura >= 0.45 da arte útil da página
  // - Sequência/bloco duplicado (2+ vizinhas em janela de ±3 batendo na mesma região original ±5): aceita >= 12 faixas (~384px+)
  const confirmed = new Map<number, DuplicatePageMatch>();
  for (const [j, m] of rawMatch) {
    const tot = Math.max(1, activeTotals[j]);
    const cov = m.act / tot;
    let neighborSupport = 0;
    for (let dj = -3; dj <= 3; dj++) {
      if (dj === 0) continue;
      const nm = rawMatch.get(j + dj);
      if (nm && Math.abs((nm.orig - m.orig) - dj) <= 4) neighborSupport++;
    }
    if ((m.act >= 18 && cov >= 0.45) || (neighborSupport >= 2 && m.act >= 12)) {
      confirmed.set(j, {
        dupIndex: j,
        dupPageId: pages[j].id,
        origIndex: m.orig,
        origPageId: pages[m.orig].id,
        activeRows: m.act,
        coverage: Math.round(cov * 100) / 100,
      });
    }
  }

  // Preenche eventuais lacunas de 1 página dentro de um bloco contínuo duplicado (ex.: página curta de transição entre j-1 e j+1)
  for (let j = 1; j + 1 < pages.length; j++) {
    if (confirmed.has(j)) continue;
    const prev = confirmed.get(j - 1), next = confirmed.get(j + 1);
    if (prev && next && next.origIndex - prev.origIndex === 2 && pages[j].chapter === pages[j - 1].chapter) {
      const origIdx = prev.origIndex + 1;
      confirmed.set(j, {
        dupIndex: j,
        dupPageId: pages[j].id,
        origIndex: origIdx,
        origPageId: pages[origIdx].id,
        activeRows: rawMatch.get(j)?.act ?? 0,
        coverage: 1,
      });
    }
  }

  return [...confirmed.values()].sort((a, b) => a.dupIndex - b.dupIndex);
}

/**
 * Remove páginas duplicadas e suas partes da linha do tempo do projeto (em memória).
 * Se um capítulo inteiro era cópia do final do capítulo anterior (ex.: Cap 1 continha Cap 1 + Cap 2, e Cap 2 repetia tudo),
 * reatribui o nome do capítulo duplicado às páginas originais correspondentes para manter a numeração de capítulos contínua.
 */
export function stripDuplicatePages(
  p: Pick<StudioProject, 'pages' | 'shots' | 'pageScript'>,
  dups: DuplicatePageMatch[],
  locked: ReadonlySet<string> = new Set(),
): { removedPages: StudioPage[]; removedShots: number; relabeledPages: number } {
  const activeDups = dups.filter((d) => !locked.has(d.dupPageId));
  if (!activeDups.length) return { removedPages: [], removedShots: 0, relabeledPages: 0 };

  const dupByIdx = new Map(activeDups.map((d) => [d.dupIndex, d]));
  const dupIds = new Set(activeDups.map((d) => d.dupPageId));

  // Verifica se algum capítulo inteiro (ou >= 85% das páginas dele) é duplicata do final do capítulo anterior:
  // nesse caso, reatribui o rótulo desse capítulo para as páginas originais correspondentes, preservando "Capítulo N" na história!
  let relabeledPages = 0;
  const byCh = new Map<string, number[]>();
  p.pages.forEach((pg, idx) => {
    const list = byCh.get(pg.chapter) ?? [];
    list.push(idx);
    byCh.set(pg.chapter, list);
  });
  for (const [ch, idxs] of byCh) {
    if (!ch || idxs.length < 3) continue;
    const matched = idxs.filter((idx) => dupByIdx.has(idx));
    if (matched.length / idxs.length >= 0.85) {
      for (const idx of matched) {
        const origIdx = dupByIdx.get(idx)!.origIndex;
        const origPg = p.pages[origIdx];
        if (origPg && origPg.chapter !== ch && !dupIds.has(origPg.id)) {
          // Só reatribui se o capítulo original tinha páginas próprias antes desse bloco
          const origChPages = byCh.get(origPg.chapter) ?? [];
          if (origChPages.length > matched.length) {
            origPg.chapter = ch;
            relabeledPages++;
          }
        }
      }
    }
  }

  const removedPages = p.pages.filter((pg) => dupIds.has(pg.id));
  p.pages = p.pages.filter((pg) => !dupIds.has(pg.id));

  const beforeShots = p.shots.length;
  p.shots = p.shots.filter((s) => !dupIds.has(s.pageId));
  for (const s of p.shots) {
    if (s.extra?.length) {
      const kept = s.extra.filter((v) => !dupIds.has(v.pageId));
      s.extra = kept.length ? kept : undefined;
    }
  }
  if (p.pageScript) {
    for (const id of dupIds) delete p.pageScript[id];
  }

  return { removedPages, removedShots: beforeShots - p.shots.length, relabeledPages };
}
