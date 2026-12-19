'use client';
// Área de foco sobre a página: arraste no vazio para desenhar, arraste dentro para mover,
// e puxe as bordas/cantos (alças) para ajustar cada lado com precisão. Tecla A: encaixa no quadro (largura toda); Z: justo no desenho.
// Teclado numérico (padrão): 1/2 cresce/diminui a base; 4/5 cresce/diminui o topo. Teclas trocáveis em /comandos.
import { useEffect, useRef, useState } from 'react';
import { codeOf, commandOf, keyOf, type CommandId } from '@/lib/hotkeys';
import { panelBands, pickPanel, trimSides } from '@/lib/panel-detect';
import type { Rect } from '@/lib/types';

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const MIN = 0.02; // tamanho mínimo do foco (fração da página)

/** Lados que uma alça move: n = topo, s = base, w = esquerda, e = direita. */
type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const CURSOR: Record<Edge, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' };

type Drag = { mode: 'draw' | 'move' | Edge; sx: number; sy: number; start: Rect; mark?: number };

/** Novo retângulo ao mover/puxar alça (compartilhado entre o recorte e os recortes marcados). */
function reshape(d: Drag, x: number, y: number): Rect {
  const s = d.start;
  if (d.mode === 'draw') return { x0: Math.min(d.sx, x), y0: Math.min(d.sy, y), x1: Math.max(d.sx, x), y1: Math.max(d.sy, y) };
  if (d.mode === 'move') {
    const dx = Math.min(1 - s.x1, Math.max(-s.x0, x - d.sx));
    const dy = Math.min(1 - s.y1, Math.max(-s.y0, y - d.sy));
    return { x0: s.x0 + dx, y0: s.y0 + dy, x1: s.x1 + dx, y1: s.y1 + dy };
  }
  // alça: move só os lados dela, sem deixar o retângulo virar do avesso
  const r = { ...s };
  if (d.mode.includes('n')) r.y0 = Math.min(y, s.y1 - MIN);
  if (d.mode.includes('s')) r.y1 = Math.max(y, s.y0 + MIN);
  if (d.mode.includes('w')) r.x0 = Math.min(x, s.x1 - MIN);
  if (d.mode.includes('e')) r.x1 = Math.max(x, s.x0 + MIN);
  return r;
}

const HANDLES: { edge: Edge; style: React.CSSProperties; cls: string }[] = [
  { edge: 'n', style: { left: '50%', top: 0 }, cls: 'h-2 w-8' },
  { edge: 's', style: { left: '50%', top: '100%' }, cls: 'h-2 w-8' },
  { edge: 'w', style: { left: 0, top: '50%' }, cls: 'h-8 w-2' },
  { edge: 'e', style: { left: '100%', top: '50%' }, cls: 'h-8 w-2' },
  { edge: 'nw', style: { left: 0, top: 0 }, cls: 'size-3' },
  { edge: 'ne', style: { left: '100%', top: 0 }, cls: 'size-3' },
  { edge: 'sw', style: { left: 0, top: '100%' }, cls: 'size-3' },
  { edge: 'se', style: { left: '100%', top: '100%' }, cls: 'size-3' },
];

// teclado numérico: quanto cada toque mexe no recorte, em centímetros na tela. Vale para todos os editores deste navegador.
const STEP_KEY = 'crop-step-cm';
const stepCm = () => {
  try {
    const v = Number(localStorage.getItem(STEP_KEY));
    return v > 0 ? Math.min(10, v) : 0.5;
  } catch {
    return 0.5;
  }
};
/** Comandos de crescer/diminuir: qual borda e para que lado (as teclas são as da tela Comandos). */
const NUDGE: Partial<Record<CommandId, ['x0' | 'x1' | 'y0' | 'y1', 1 | -1]>> = { bottomGrow: ['y1', 1], bottomShrink: ['y1', -1], topGrow: ['y0', -1], topShrink: ['y0', 1], leftShrink: ['x0', 1], rightShrink: ['x1', -1] };
/** A página está à vista de verdade: alguma parte dela aparece na tela e dentro dos painéis com rolagem que a cortam. */
function shownOnScreen(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  let top = r.top, bottom = r.bottom, left = r.left, right = r.right;
  for (let a = el.parentElement; a; a = a.parentElement) {
    const s = getComputedStyle(a);
    if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
      const ar = a.getBoundingClientRect();
      top = Math.max(top, ar.top);
      bottom = Math.min(bottom, ar.bottom);
      left = Math.max(left, ar.left);
      right = Math.min(right, ar.right);
    }
  }
  top = Math.max(top, 0);
  left = Math.max(left, 0);
  bottom = Math.min(bottom, window.innerHeight);
  right = Math.min(right, window.innerWidth);
  return bottom > top && right > left;
}

export function CropStep() {
  const [v, setV] = useState('0.5');
  const [keys, setKeys] = useState('');
  useEffect(() => setV(String(stepCm())), []);
  // sem dependências: acompanha a troca de teclas feita na mesma tela
  useEffect(() => {
    setKeys(`Teclas ${keyOf('bottomGrow')} cresce e ${keyOf('bottomShrink')} diminui a base · ${keyOf('topGrow')} cresce e ${keyOf('topShrink')} diminui o topo · ${keyOf('leftShrink')} diminui a esquerda · ${keyOf('rightShrink')} diminui a direita`);
  });
  return (
    <label className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
      {keys} · passo
      <input type="number" min={0.05} max={10} step={0.1} className="w-20 rounded border bg-background px-1 py-0.5 text-foreground" value={v} onChange={(e) => { setV(e.target.value); if (Number(e.target.value) > 0) try { localStorage.setItem(STEP_KEY, e.target.value); } catch { /* sem storage */ } }} onBlur={() => setV(String(stepCm()))} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      cm (vale para todos os editores)
    </label>
  );
}

export function FocusEditor({ src, width, height, focus, onChange, zoom = 1, marks = [], onMark, onMarkChange, scroll, onCommit }: { /** recorte terminado (soltou o mouse ou teclas A/Z): o novo, o de antes e se veio de tecla */ onCommit?: (r: Rect, before: Rect, byKey?: boolean) => void; /** efeito scroll ligado: mostra a janela da tela dentro do recorte, com a direção e o tamanho */ scroll?: { dir: 'down' | 'up'; zoom: number; aspect: number; onDir: () => void; onZoom: (z: number) => void }; src: string; width: number; height: number; focus: Rect; onChange: (r: Rect) => void; /** aproximação da página (1 = cabe na tela) */ zoom?: number; /** recortes marcados (vermelho) nesta página */ marks?: Rect[]; /** botão direito: arrastar no vazio marca um recorte para usar em outra parte */ onMark?: (r: Rect) => void; /** botão direito: mover/puxar alças de um recorte marcado */ onMarkChange?: (i: number, r: Rect) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [mdrag, setMdrag] = useState<(Drag & { cur: Rect }) | null>(null); // botão direito
  // sem o menu do navegador (voltar/recarregar) em cima da página: o botão direito é da marcação
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const stop = (e: Event) => e.preventDefault();
    el.addEventListener('contextmenu', stop, true);
    return () => el.removeEventListener('contextmenu', stop, true);
  }, []);
  useEffect(() => {
    if (!mdrag) return;
    const stop = (e: Event) => e.preventDefault();
    window.addEventListener('contextmenu', stop, true);
    return () => window.removeEventListener('contextmenu', stop, true);
  }, [!!mdrag]);
  // tecla A: encosta o recorte nas bordas do quadro (largura toda)
  const mouseY = useRef<number | null>(null);
  const hover = useRef(false); // mouse sobre a página
  // aviso curto sobre a página quando A/Z não conseguem encaixar (antes falhavam em silêncio)
  const [note, setNote] = useState('');
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const say = (m: string) => {
    setNote(m);
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(''), 3500);
  };
  const snap = useRef<(tight: boolean) => void>(() => {});
  snap.current = (tight) => {
    const img = box.current?.querySelector('img');
    if (!img?.complete || !img.naturalWidth) return say('A imagem da página ainda não carregou');
    const w = Math.min(400, img.naturalWidth);
    const h = Math.max(1, Math.round((w * img.naturalHeight) / img.naturalWidth));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return say('O navegador não deixou ler a imagem');
    let px: Uint8ClampedArray;
    try {
      g.drawImage(img, 0, 0, w, h);
      px = g.getImageData(0, 0, w, h).data;
    } catch (e) {
      return say(`Não consegui ler os pixels da imagem (${(e as Error).name})`);
    }
    const papers: number[][] = [];
    const band = pickPanel(panelBands(px, w, h, papers), focus, mouseY.current);
    if (!band) return say('Não achei o quadro nesta página (sem faixa de fundo lisa para separar)');
    const r = tight ? trimSides(px, w, h, band, papers) : band;
    const same = (['x0', 'y0', 'x1', 'y1'] as const).every((k) => Math.abs(r[k] - focus[k]) < 0.002);
    if (same) return say('O recorte já está encaixado');
    onChange(r);
    onCommit?.(r, focus, true);
  };
  const nudge = useRef<(side: 'x0' | 'x1' | 'y0' | 'y1', dir: 1 | -1) => void>(() => {});
  nudge.current = (side, dir) => {
    const bx = box.current?.getBoundingClientRect();
    const size = side[0] === 'x' ? bx?.width : bx?.height;
    if (!size) return;
    const d = (dir * stepCm() * (96 / 2.54)) / size;
    // x0/y0 são a borda de cima/esquerda (não passa da de baixo/direita); x1/y1 o contrário
    const r = { ...focus, [side]: side === 'x0' || side === 'y0' ? clamp(Math.min(focus[side] + d, focus[side === 'x0' ? 'x1' : 'y1'] - MIN)) : clamp(Math.max(focus[side] + d, focus[side === 'x1' ? 'x0' : 'y0'] + MIN)) };
    if (r[side] === focus[side]) return;
    onChange(r);
    onCommit?.(r, focus);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const cmd = commandOf(e);
      const pad = cmd && NUDGE[cmd]; // segurar a tecla repete
      const isSnap = cmd === 'snapWide' || cmd === 'snapTight';
      if ((!pad && (!isSnap || e.repeat)) || e.ctrlKey || e.metaKey || (e.altKey && codeOf(e) !== 'Alt')) return;
      const t = e.target as HTMLElement;
      if (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
      // só o editor que está à vista responde (não o que ficou atrás de uma janela)
      const el = box.current;
      if (!el) return;
      // com o mouse sobre a página ela com certeza está à vista; senão basta ela aparecer na tela (o mouse pode estar
      // no vídeo, ao apertar espaço, e o teste do ponto central falhava quando a página estava parcialmente rolada)
      if (!hover.current && !shownOnScreen(el)) return;
      e.preventDefault();
      if (pad) nudge.current(...pad);
      else snap.current(cmd === 'snapTight');
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const pos = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const down = (e: React.PointerEvent) => {
    const { x, y } = pos(e);
    if (e.button === 2) {
      e.preventDefault();
      if (!onMark) return;
      (e.target as Element).setPointerCapture(e.pointerId);
      let mi = -1;
      for (let k = marks.length - 1; k >= 0 && mi < 0; k--) if (x > marks[k].x0 && x < marks[k].x1 && y > marks[k].y0 && y < marks[k].y1) mi = k;
      if (mi >= 0) setMdrag({ mode: 'move', sx: x, sy: y, start: marks[mi], mark: mi, cur: marks[mi] });
      else setMdrag({ mode: 'draw', sx: x, sy: y, start: { x0: x, y0: y, x1: x, y1: y }, cur: { x0: x, y0: y, x1: x, y1: y } });
      return;
    }
    if (e.button !== 0) return;
    // foco na página inteira não dá para mover: aí arrastar sempre desenha um novo
    const whole = (focus.x1 - focus.x0) * (focus.y1 - focus.y0) > 0.9;
    const inside = !whole && x > focus.x0 && x < focus.x1 && y > focus.y0 && y < focus.y1;
    (e.target as Element).setPointerCapture(e.pointerId);
    setDrag({ mode: inside ? 'move' : 'draw', sx: x, sy: y, start: focus });
    if (!inside) onChange({ x0: x, y0: y, x1: x, y1: y });
  };
  const startEdge = (edge: Edge, mark?: number) => (e: React.PointerEvent) => {
    if (e.button !== (mark === undefined ? 0 : 2)) return;
    e.stopPropagation();
    e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    const { x, y } = pos(e);
    if (mark === undefined) setDrag({ mode: edge, sx: x, sy: y, start: focus });
    else setMdrag({ mode: edge, sx: x, sy: y, start: marks[mark], mark, cur: marks[mark] });
  };
  const move = (e: React.PointerEvent) => {
    const { x, y } = pos(e);
    mouseY.current = y;
    hover.current = true;
    if (mdrag) {
      const cur = reshape(mdrag, x, y);
      setMdrag({ ...mdrag, cur });
      if (mdrag.mark !== undefined) onMarkChange?.(mdrag.mark, cur);
      return;
    }
    if (drag) onChange(reshape(drag, x, y));
  };
  const up = (e: React.PointerEvent) => {
    if (mdrag) {
      const r = mdrag.cur;
      if (mdrag.mark === undefined && r.x1 - r.x0 >= 0.03 && r.y1 - r.y0 >= 0.03) onMark?.(r);
      setMdrag(null);
      return;
    }
    if (drag?.mode === 'draw') {
      const { x, y } = pos(e);
      const r = reshape(drag, x, y);
      // retângulo minúsculo (clique sem arrastar) volta para a página inteira
      const done = r.x1 - r.x0 < 0.03 || r.y1 - r.y0 < 0.03 ? { x0: 0, y0: 0, x1: 1, y1: 1 } : r;
      onChange(done);
      onCommit?.(done, drag.start);
    } else if (drag) {
      move(e);
      const { x, y } = pos(e);
      onCommit?.(reshape(drag, x, y), drag.start);
    }
    setDrag(null);
  };
  const frame = (r: Rect): React.CSSProperties => ({ left: `${r.x0 * 100}%`, top: `${r.y0 * 100}%`, width: `${(r.x1 - r.x0) * 100}%`, height: `${(r.y1 - r.y0) * 100}%` });
  // janela = o pedaço que aparece na tela de cada vez; começa no topo (descendo) ou na base (subindo) do recorte
  let win: Rect | null = null;
  if (scroll) {
    const ww = (focus.x1 - focus.x0) / scroll.zoom, wh = (ww * width) / scroll.aspect / height;
    const x0 = (focus.x0 + focus.x1 - ww) / 2, y0 = scroll.dir === 'down' ? focus.y0 : focus.y1 - wh;
    win = { x0, x1: x0 + ww, y0, y1: y0 + wh };
  }
  const resize = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (!scroll || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const b = box.current!.getBoundingClientRect();
    const y = (e.clientY - b.top) / b.height;
    const wh = Math.max(MIN, scroll.dir === 'down' ? y - focus.y0 : focus.y1 - y);
    const z = ((focus.x1 - focus.x0) * width) / (scroll.aspect * wh * height);
    scroll.onZoom(Math.round(Math.min(2, Math.max(0.3, z)) * 100) / 100);
  };
  return (
    <div ref={box} className="relative mx-auto cursor-crosshair touch-none select-none" style={{ aspectRatio: `${width} / ${height}`, width: `calc(min(100%, calc(70vh * ${(width / height).toFixed(4)})) * ${zoom})`, flexShrink: 0 }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => { mouseY.current = null; hover.current = false; }} onContextMenu={(e) => e.preventDefault()} data-testid="focus-editor">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={src} src={src} alt="" draggable={false} className="pointer-events-none size-full rounded object-contain" />
      {note && <div className="pointer-events-none absolute inset-x-1 top-1 z-20 rounded bg-black/85 px-2 py-1 text-[11px] text-amber-300">{note}</div>}
      <div className="pointer-events-none absolute inset-0 overflow-hidden rounded">
        <div className="absolute border-2 border-primary bg-primary/10" style={{ ...frame(focus), boxShadow: '0 0 0 9999px rgb(0 0 0 / 0.45)' }} />
      </div>
      {/* recortes marcados para usar em outra parte (vermelho; botão direito) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden rounded">
        {marks.map((m, k) => (
          <div key={k} className="absolute border-2 border-red-500 bg-red-500/15" style={frame(m)} />
        ))}
        {mdrag && mdrag.mark === undefined && <div className="absolute border-2 border-red-500 bg-red-500/15" style={frame(mdrag.cur)} />}
      </div>
      {/* alças das bordas (fora do recorte escuro, para dar para pegar mesmo na beira da página) */}
      <div className="pointer-events-none absolute" style={frame(focus)}>
        {HANDLES.map((h) => (
          <div key={h.edge} title="Puxe para ajustar a borda" onPointerDown={startEdge(h.edge)} className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 rounded-sm border border-black/50 bg-white shadow ${h.cls}`} style={{ ...h.style, cursor: CURSOR[h.edge] }} />
        ))}
      </div>
      {scroll && win && (
        <div className="pointer-events-none absolute z-10 border-2 border-dashed border-cyan-300 bg-cyan-300/10" style={frame(win)} data-testid="scroll-window">
          <button type="button" title="Clique para inverter a direção do scroll" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} onClick={scroll.onDir} className="pointer-events-auto absolute left-1/2 top-1/2 flex size-10 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-black/60 bg-cyan-300 text-2xl font-bold text-black shadow">
            {scroll.dir === 'down' ? '↓' : '↑'}
          </button>
          <div
            title="Puxe para mudar quanto da imagem aparece na tela"
            onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
            onPointerMove={resize}
            onPointerUp={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute left-1/2 h-3 w-12 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize rounded-sm border border-black/60 bg-cyan-300 shadow"
            style={{ top: scroll.dir === 'down' ? '100%' : '0%' }}
          />
        </div>
      )}
      {marks.map((m, k) => (
        <div key={k} className="pointer-events-none absolute" style={frame(m)}>
          {HANDLES.map((h) => (
            <div key={h.edge} title="Botão direito: puxe para ajustar a borda" onPointerDown={startEdge(h.edge, k)} className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 rounded-sm border border-black/50 bg-red-500 shadow ${h.cls}`} style={{ ...h.style, cursor: CURSOR[h.edge] }} />
          ))}
        </div>
      ))}
    </div>
  );
}
