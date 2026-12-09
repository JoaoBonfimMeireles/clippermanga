// Enquadramento vertical dos shorts (só servidor: lê as notas de página, page-notes.json). Para cada parte horizontal
// que cai numa tira alta de webtoon, expande o recorte DENTRO do quadro (painel) onde ele está até a proporção de tela
// em pé. Partes longas (> 4,8 s) ganham um quadro extra do painel de baixo, na mesma página. O resultado vai para
// ShortInfo.frames (lib/shorts.ts), então o MP4 e a prévia do modal ficam iguais. lib/vertical.ts segue puro (client-safe).
import { readNotes } from './page-notes';
import { cropPx } from './camera';
import type { Rect, Shot, ShotView, StudioPage, StudioProject } from './types';

/** w/h do quadro expandido (tela em pé); o alvo fica no meio da faixa 0,56–0,78. */
const TARGET_RATIO = 0.67;
/** Só expande quadro mais largo que isso (já encaixado em pé, não mexe). */
const WIDE_RATIO = 0.78;
/** Parte mais longa que isso ganha um quadro extra (o de baixo). */
export const LONG_PART_S = 4.8;

const area = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
const inter = (a: Rect, b: Rect) => area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
const hasPoint = (r: Rect, x: number, y: number) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
const hOverlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));

/** Expande o recorte na vertical dentro do seu quadro (nunca atravessa a sarjeta) até TARGET_RATIO; null se não precisa. */
function tallFrame(f: Rect, box: Rect, pg: StudioPage): Rect | null {
  const wPx = (f.x1 - f.x0) * pg.width;
  const hPx = (f.y1 - f.y0) * pg.height;
  if (hPx <= 0 || wPx / hPx <= WIDE_RATIO) return null;
  const pTop = box.y0 * pg.height;
  const pBot = box.y1 * pg.height;
  const need = Math.min(wPx / TARGET_RATIO, pBot - pTop);
  if (need <= hPx) return null;
  const cy = ((f.y0 + f.y1) / 2) * pg.height;
  let top = cy - need / 2;
  let bottom = cy + need / 2;
  if (top < pTop) {
    bottom += pTop - top;
    top = pTop;
  }
  if (bottom > pBot) {
    top -= bottom - pBot;
    bottom = pBot;
  }
  top = Math.max(pTop, top);
  bottom = Math.min(pBot, bottom);
  return { x0: f.x0, x1: f.x1, y0: top / pg.height, y1: bottom / pg.height };
}

export interface VerticalFraming {
  /** Recorte expandido por parte (id da parte → Rect). Só as partes que mudaram. */
  frames: Record<string, Rect>;
  /** Quadro extra mostrado DURANTE a fala de partes longas (id da parte → imagens extras). */
  extra: Record<string, ShotView[]>;
}

/**
 * items: cada parte do short, com a duração da fala (s) e as outras partes do mesmo short (para não usar o quadro de outra).
 * Sem notas de página (o vídeo ainda não foi analisado) ou parte que não é de tira alta: não muda nada.
 */
export function computeVerticalFrames(p: StudioProject, items: { shot: Shot; secs: number; others: Shot[] }[]): VerticalFraming {
  const notes = readNotes(p.id);
  const pages = new Map(p.pages.map((pg) => [pg.id, pg]));
  const out: VerticalFraming = { frames: {}, extra: {} };
  for (const { shot: s, secs, others } of items) {
    const pg = pages.get(s.pageId);
    const panels = notes[s.pageId]?.panels;
    if (!pg || !panels?.length || s.scroll || pg.height / pg.width < 1.8) continue;
    const c = cropPx(s.focus, pg.width, pg.height);
    if (c.w / c.h <= 0.85) continue; // só o recorte horizontal/quadrado
    const cx = (s.focus.x0 + s.focus.x1) / 2;
    const cy = (s.focus.y0 + s.focus.y1) / 2;
    const cur = panels.find((q) => hasPoint(q.box, cx, cy));
    if (!cur) continue;
    const frame = tallFrame(s.focus, cur.box, pg);
    if (frame) out.frames[s.id] = frame;
    // parte longa: o quadro logo abaixo (ordem de leitura, mesma faixa horizontal) entra como imagem extra
    if (secs > LONG_PART_S && !s.extra?.length) {
      const below = panels
        .filter((q) => q !== cur && q.kind !== 'dialogue' && q.box.y0 >= cur.box.y1 - 0.01 && q.box.y1 - q.box.y0 >= 0.08 && hOverlap(q.box, cur.box) >= 0.5 * Math.min(q.box.x1 - q.box.x0, cur.box.x1 - cur.box.x0))
        .sort((a, b) => a.box.y0 - b.box.y0)[0];
      const clash = below && others.some((o) => o.pageId === s.pageId && inter(o.focus, below.box) > area(below.box) * 0.5);
      if (below && !clash) out.extra[s.id] = [{ pageId: s.pageId, focus: below.box, fit: 'contain', motion: 'zoom-in' }];
    }
  }
  return out;
}
