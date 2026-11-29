// Acha as bordas de cima e de baixo do quadro (tecla A no editor de recorte), só lendo os pixels, sem IA.
// "Papel" é a cor das linhas lisas da página (branco, creme, preto...). Linha de quadro é a que quase não tem papel
// na maior parte da largura; balão solto na calha ocupa pouco e fica de fora.
import type { Rect } from './types';

const TOL = 10; // diferença máxima por canal para um pixel ainda ser papel

/** Faixas verticais (fração da altura) ocupadas por quadros. `px` = RGBA da página reduzida. */
export function panelBands(px: ArrayLike<number>, w: number, h: number, papersOut?: number[][]): { y0: number; y1: number }[] {
  const papers: { c: number[]; n: number }[] = [];
  const near = (c: number[], r: number, g: number, b: number) => Math.abs(c[0] - r) <= TOL && Math.abs(c[1] - g) <= TOL && Math.abs(c[2] - b) <= TOL;
  const e = Math.round(w * 0.02), iw = w - 2 * e; // as beiradas ficam fora: há páginas com um risco na lateral
  /** Cor média dos trechos (colunas), ou null se não forem lisos e iguais. */
  const flat = (y: number, spans: [number, number][]) => {
    const s = [0, 0, 0], s2 = [0, 0, 0];
    let n = 0;
    for (const [a, b] of spans) for (let x = a; x < b; x++, n++) for (let k = 0; k < 3; k++) { const v = px[(y * w + x) * 4 + k]; s[k] += v; s2[k] += v * v; }
    const m = s.map((v) => v / n);
    return m.some((v, k) => s2[k] / n - v * v > 16) ? null : m;
  };
  const side = Math.round(w * 0.08);
  for (let y = 0; y < h; y++) {
    let m = flat(y, [[e, w - e]]);
    if (!m) {
      // página cheia de balões quase não tem linha lisa: vale também a margem branca ou preta dos dois lados
      m = flat(y, [[e, e + side], [w - e - side, w - e]]);
      if (m && !(m.every((v) => v > 235) || m.every((v) => v < 20))) m = null;
    }
    if (!m) continue;
    const c = m;
    const hit = papers.find((p) => near(p.c, c[0], c[1], c[2]));
    if (hit) hit.n++;
    else papers.push({ c, n: 1 });
  }
  // cor lisa que aparece em poucas linhas é traço do desenho (linha da moldura), não papel
  const colors = papers.filter((p) => p.n >= Math.max(4, w * 0.03)).map((p) => p.c);
  if (!colors.length) return [];
  papersOut?.push(...colors);
  // quadro = trecho comprido sem papel numa mesma linha; balão (claro) costuma partir ou encurtar esse trecho
  const art: boolean[] = [];
  for (let y = 0; y < h; y++) {
    let n = 0, first = -1, last = -1;
    for (let x = e; x < w - e; x++) {
      const i = (y * w + x) * 4;
      if (colors.some((c) => near(c, px[i], px[i + 1], px[i + 2]))) continue;
      n++;
      if (first < 0) first = x;
      last = x;
    }
    // vale a linha com desenho de uma ponta à outra (quadro cheio ou com margem; céu claro no meio não conta contra)
    art.push(n >= iw * 0.3 && last - first >= iw * 0.62);
  }
  const maxGap = Math.round(w * 0.015), minH = Math.round(w * 0.12);
  const runs: [number, number][] = [];
  for (let y = 0; y < h; y++) {
    if (!art[y]) continue;
    const last = runs[runs.length - 1];
    if (last && y - last[1] <= maxGap) last[1] = y + 1;
    else runs.push([y, y + 1]);
  }
  return runs.filter(([a, b]) => b - a >= minH).map(([a, b]) => ({ y0: a / h, y1: b / h }));
}

/**
 * Recorte na largura toda, colado nas bordas do quadro: o que a seleção atual mais cobre; com a página inteira
 * selecionada, o que está embaixo do mouse (ou o mais perto dele). Null se não achar quadro.
 */
export function pickPanel(bands: { y0: number; y1: number }[], focus: Rect, mouseY: number | null): Rect | null {
  if (!bands.length) return null;
  const whole = focus.y1 - focus.y0 > 0.9;
  const at = whole ? (mouseY ?? 0.5) : (focus.y0 + focus.y1) / 2;
  const dist = (b: { y0: number; y1: number }) => Math.max(0, b.y0 - at, at - b.y1);
  const over = (b: { y0: number; y1: number }) => (whole ? 0 : Math.max(0, Math.min(b.y1, focus.y1) - Math.max(b.y0, focus.y0)));
  const best = [...bands].sort((a, b) => over(b) - over(a) || dist(a) - dist(b))[0];
  return { x0: 0, x1: 1, y0: best.y0, y1: best.y1 };
}

/**
 * Tecla Z: além do topo e da base, cola o recorte nas laterais onde há desenho. Coluna com desenho é a que, dentro da faixa
 * do quadro, tem pixels que não são papel; riscos soltos e finos na margem ficam de fora. Sem desenho claro, fica a largura toda.
 */
export function trimSides(px: ArrayLike<number>, w: number, h: number, r: Rect, papers: number[][]): Rect {
  const a = Math.max(0, Math.floor(r.y0 * h)), b = Math.min(h, Math.ceil(r.y1 * h));
  const isPaper = (i: number) => papers.some((c) => Math.abs(c[0] - px[i]) <= TOL && Math.abs(c[1] - px[i + 1]) <= TOL && Math.abs(c[2] - px[i + 2]) <= TOL);
  const runs: [number, number][] = [];
  for (let x = 0; x < w; x++) {
    let n = 0;
    for (let y = a; y < b; y++) if (!isPaper((y * w + x) * 4)) n++;
    if (n < (b - a) * 0.04) continue;
    const last = runs[runs.length - 1];
    if (last && x - last[1] <= Math.round(w * 0.015)) last[1] = x + 1;
    else runs.push([x, x + 1]);
  }
  const wide = runs.filter(([s, e]) => e - s >= w * 0.04);
  return wide.length ? { ...r, x0: wide[0][0] / w, x1: wide[wide.length - 1][1] / w } : r;
}

/**
 * A lógica da tecla Z aplicada a um recorte que a IA já escolheu: topo e base nas bordas do(s) quadro(s) que ele cobre
 * (uma cena geral continua com todos eles) e laterais no desenho. Null quando não há quadro claro ou quando o encaixe
 * mudaria a escolha demais (perde mais de 1/4 dela ou fica 1,8x maior): aí vale o recorte original.
 */
export function autoFrame(px: ArrayLike<number>, w: number, h: number, bands: { y0: number; y1: number }[], papers: number[][], f: Rect): Rect | null {
  const over = (b: { y0: number; y1: number }) => Math.max(0, Math.min(b.y1, f.y1) - Math.max(b.y0, f.y0));
  const hit = bands.filter((b) => over(b) >= (b.y1 - b.y0) * 0.5 || over(b) >= (f.y1 - f.y0) * 0.5);
  if (!hit.length) return null;
  const r = trimSides(px, w, h, { x0: 0, x1: 1, y0: Math.min(...hit.map((b) => b.y0)), y1: Math.max(...hit.map((b) => b.y1)) }, papers);
  const area = (a: Rect) => (a.x1 - a.x0) * (a.y1 - a.y0);
  const kept = Math.max(0, Math.min(r.x1, f.x1) - Math.max(r.x0, f.x0)) * over(r);
  if (kept < area(f) * 0.75 || area(r) > area(f) * 1.8) return null;
  const moved = Math.max(Math.abs(r.x0 - f.x0), Math.abs(r.x1 - f.x1), Math.abs(r.y0 - f.y0), Math.abs(r.y1 - f.y1));
  return moved > 0.005 ? r : null;
}
