'use client';
// Revisão do que o modelo local mudou: mostra, em cada recorte, a caixa da IA (vermelha) e a do modelo (verde), e deixa o dono
// aprovar, voltar ao corte da IA ou desenhar o corte certo. Cada decisão entra no registro de correções do editor (a IA aprende com ela).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Rect } from '@/lib/types';

interface Item {
  shotId: string;
  part: number;
  text: string;
  page: { id: string; file: string; width: number; height: number };
  ai: Rect;
  model: Rect;
  current: Rect;
  status: 'modelo' | 'ia' | 'seu';
  verdict?: 'ok' | 'voltei' | 'ajustei';
}
type Filter = 'pendentes' | 'todos' | 'modelo' | 'ia' | 'seu' | 'ok';
const FILTERS: [Filter, string][] = [['pendentes', 'Sem revisar'], ['todos', 'Todos'], ['modelo', 'Como o modelo deixou'], ['ia', 'Voltei ao da IA'], ['seu', 'Cortes meus'], ['ok', 'Aprovados']];
const PAGE_SIZE = 20;
const SHOW_W = 560;
const SHOW_MAX_H = 760;

const area = (r: Rect) => (r.x1 - r.x0) * (r.y1 - r.y0);
const pct = (v: number) => `${Math.round(Math.abs(v) * 100)}%`;

/** Em português claro: o que o modelo fez com a caixa da IA. */
function whatChanged(ai: Rect, model: Rect, pageH: number, pageW: number): string {
  const a = area(ai), m = area(model);
  const parts: string[] = [];
  const grow = m / a - 1;
  if (Math.abs(grow) >= 0.05) parts.push(`${pct(grow)} ${grow > 0 ? 'maior' : 'menor'}`);
  const dy = ((model.y0 + model.y1) / 2 - (ai.y0 + ai.y1) / 2) * pageH;
  if (Math.abs(dy) >= 40) parts.push(`${Math.round(Math.abs(dy))} px mais ${dy > 0 ? 'abaixo' : 'acima'}`);
  const dx = ((model.x0 + model.x1) / 2 - (ai.x0 + ai.x1) / 2) * pageW;
  if (Math.abs(dx) >= 40) parts.push(`${Math.round(Math.abs(dx))} px mais à ${dx > 0 ? 'direita' : 'esquerda'}`);
  return parts.length ? `O modelo deixou o corte ${parts.join(', ')} que o da IA.` : 'O modelo mexeu pouco neste corte.';
}

function Box({ r, color, label, dashed, top, h, W, imgH }: { r: Rect; color: string; label: string; dashed?: boolean; top: number; h: number; W: number; imgH: number }) {
  return (
    <div style={{ position: 'absolute', left: r.x0 * W, top: (r.y0 - top) * imgH, width: (r.x1 - r.x0) * W, height: (r.y1 - r.y0) * imgH, border: `2px ${dashed ? 'dashed' : 'solid'} ${color}`, boxSizing: 'border-box', pointerEvents: 'none' }}>
      <span style={{ position: 'absolute', left: 0, top: -1, background: color, color: '#000', fontSize: 10, padding: '0 4px', transform: 'translateY(-100%)', whiteSpace: 'nowrap' }}>{label}</span>
      <span hidden>{h}</span>
    </div>
  );
}

function Card({ id, it, act }: { id: string; it: Item; act: (it: Item, action: 'ai' | 'model' | 'ok' | 'set', focus?: Rect) => Promise<void> }) {
  const [more, setMore] = useState(0); // quanto mostrar além dos cortes (cada clique = +1 margem)
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<Rect | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const { page } = it;
  const boxes = [it.ai, it.model, it.current];
  const margin = Math.max(0.03, 160 / page.height) * (1 + more * 1.5);
  const top = Math.max(0, Math.min(...boxes.map((b) => b.y0)) - margin);
  const bottom = Math.min(1, Math.max(...boxes.map((b) => b.y1)) + margin);
  const fullH = page.height * (SHOW_W / page.width);
  const W = SHOW_W * Math.min(1, SHOW_MAX_H / ((bottom - top) * fullH));
  const imgH = page.height * (W / page.width);
  const winH = (bottom - top) * imgH;
  const toPage = (e: React.PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / W)), y: Math.min(1, Math.max(0, top + (e.clientY - b.top) / imgH)) };
  };
  const run = async (a: 'ai' | 'model' | 'ok' | 'set', f?: Rect) => {
    setBusy(true);
    try {
      await act(it, a, f);
      setDrawing(false);
      setDraft(null);
    } finally {
      setBusy(false);
    }
  };
  const chip =
    it.status === 'ia' ? <span className="rounded border border-red-500 px-1.5 text-xs text-red-300">Você voltou ao corte da IA</span>
    : it.status === 'seu' ? <span className="rounded border border-sky-500 px-1.5 text-xs text-sky-300">Corte feito por você</span>
    : <span className="rounded border border-green-500 px-1.5 text-xs text-green-300">Como o modelo deixou</span>;
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <strong>Parte {it.part}</strong>
        {chip}
        {it.verdict === 'ok' && <span className="text-xs text-green-400">✔ aprovado</span>}
        {it.verdict === 'voltei' && <span className="text-xs text-red-300">↩ voltei ao da IA</span>}
        {it.verdict === 'ajustei' && <span className="text-xs text-sky-300">✏ ajustei</span>}
        <a className="ml-auto text-xs text-muted-foreground underline" href={`/p/${id}/editor`} title="Abrir o editor (procure pela parte)">abrir no editor</a>
      </div>
      <div className="flex flex-wrap gap-4">
        <div
          style={{ position: 'relative', width: W, height: winH, overflow: 'hidden', background: '#111', cursor: drawing ? 'crosshair' : 'default', touchAction: drawing ? 'none' : 'auto' }}
          onPointerDown={(e) => {
            if (!drawing) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = toPage(e);
            setDraft(null);
          }}
          onPointerMove={(e) => {
            if (!drawing || !start.current) return;
            const p = toPage(e), s = start.current;
            setDraft({ x0: Math.min(s.x, p.x), y0: Math.min(s.y, p.y), x1: Math.max(s.x, p.x), y1: Math.max(s.y, p.y) });
          }}
          onPointerUp={() => (start.current = null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/file?project=${id}&f=${encodeURIComponent(page.file)}`} alt="" loading="lazy" draggable={false} style={{ position: 'absolute', left: 0, top: -top * imgH, width: W, height: imgH, maxWidth: 'none', userSelect: 'none' }} />
          <Box r={it.ai} color="#f87171" label="IA" dashed top={top} h={0} W={W} imgH={imgH} />
          <Box r={it.model} color="#4ade80" label="Modelo" top={top} h={0} W={W} imgH={imgH} />
          {it.status === 'seu' && <Box r={it.current} color="#38bdf8" label="Seu corte" top={top} h={0} W={W} imgH={imgH} />}
          {draft && <Box r={draft} color="#facc15" label="Novo corte" top={top} h={0} W={W} imgH={imgH} />}
        </div>
        <div className="min-w-[240px] flex-1 space-y-2 text-sm">
          <p className="text-muted-foreground">“{it.text}”</p>
          <p>{whatChanged(it.ai, it.model, page.height, page.width)}</p>
          <p className="text-xs text-muted-foreground"><span className="text-red-300">▭ vermelho tracejado</span> = a IA · <span className="text-green-300">▭ verde</span> = o modelo{it.status === 'seu' && <> · <span className="text-sky-300">▭ azul</span> = seu corte</>}</p>
          {drawing ? (
            <div className="space-y-2">
              <p className="text-xs text-amber-300">Arraste sobre a imagem para desenhar o corte certo (amarelo). Pode refazer quantas vezes quiser.</p>
              <div className="flex flex-wrap gap-2">
                <button className="btn-primary" disabled={busy || !draft} onClick={() => draft && run('set', draft)}>Salvar este corte</button>
                <button className="btn" disabled={busy} onClick={() => { setDrawing(false); setDraft(null); }}>Cancelar</button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button className="btn" disabled={busy} onClick={() => run('ok')} title="Marca como revisado; o corte fica como está">👍 Ficou bom</button>
              <button className="btn" disabled={busy || it.status === 'ia'} onClick={() => run('ai')} title="Volta ao corte que a IA tinha proposto, antes do modelo">↩ Não gostei: voltar ao da IA</button>
              <button className="btn" disabled={busy} onClick={() => setDrawing(true)} title="Você desenha o corte certo; ele vale no projeto e a IA aprende com ele">✏ Não é assim: eu ajusto</button>
              {it.status !== 'modelo' && <button className="btn" disabled={busy} onClick={() => run('model')} title="Volta ao corte que o modelo tinha feito">↪ Usar o do modelo de novo</button>}
              <button className="btn" disabled={busy} onClick={() => setMore((m) => m + 1)} title="Mostra mais da página em volta">＋ ver mais em volta</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function RevisaoIA({ id }: { id: string }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState<Filter>('pendentes');
  const [order, setOrder] = useState<'mudou' | 'partes'>('mudou');
  const [shown, setShown] = useState(PAGE_SIZE);

  const load = useCallback(async () => {
    const r = await fetch(`/api/projects/${id}/modelo-revisao`, { cache: 'no-store' });
    if (!r.ok) return setErr(await r.text());
    setItems((await r.json()) as Item[]);
  }, [id]);
  useEffect(() => void load(), [load]);

  const act = useCallback(
    async (it: Item, action: 'ai' | 'model' | 'ok' | 'set', focus?: Rect) => {
      const r = await fetch(`/api/projects/${id}/modelo-revisao`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ shotId: it.shotId, action, focus }) });
      if (!r.ok) return void alert(await r.text());
      const { verdict } = (await r.json()) as { verdict: Item['verdict'] };
      setItems((cur) =>
        (cur ?? []).map((x) => {
          if (x.shotId !== it.shotId) return x;
          if (action === 'ai') return { ...x, verdict, status: 'ia', current: x.ai };
          if (action === 'model') return { ...x, verdict, status: 'modelo', current: x.model };
          if (action === 'set' && focus) return { ...x, verdict, status: 'seu', current: focus };
          return { ...x, verdict };
        }),
      );
    },
    [id],
  );

  const stats = useMemo(() => {
    const l = items ?? [];
    return { total: l.length, ok: l.filter((x) => x.verdict === 'ok').length, voltei: l.filter((x) => x.status === 'ia').length, seu: l.filter((x) => x.status === 'seu').length, pend: l.filter((x) => !x.verdict && x.status === 'modelo').length };
  }, [items]);
  const list = useMemo(() => {
    const l = (items ?? []).filter((x) => (filter === 'todos' ? true : filter === 'pendentes' ? !x.verdict && x.status === 'modelo' : filter === 'ok' ? x.verdict === 'ok' : x.status === filter));
    return order === 'partes' ? [...l].sort((a, b) => a.part - b.part) : l;
  }, [items, filter, order]);

  return (
    <main className="mx-auto max-w-5xl space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <a className="btn" href={`/p/${id}/editor`}>← Editor</a>
        <h1 className="text-xl font-semibold">O que o modelo local mudou nos cortes</h1>
      </div>
      <p className="text-sm text-muted-foreground">
        Em cada corte, a caixa <span className="text-red-300">vermelha</span> é o que a IA propôs e a <span className="text-green-300">verde</span> é o que o computador (modelo local) deixou no projeto.
        Se não gostou, volte ao da IA ou desenhe o corte certo: o que você fizer aqui vale no projeto e entra nas suas correções, que a IA usa para aprender.
        Nada é apagado: dá para voltar atrás em qualquer corte.
      </p>
      {err && <p className="text-sm text-red-400">{err}</p>}
      {!items && !err && <p className="text-sm text-muted-foreground">Carregando…</p>}
      {items && (
        <>
          <p className="text-sm">
            <strong>{stats.total}</strong> cortes mexidos pelo modelo · <strong>{stats.pend}</strong> sem revisar · <span className="text-green-400">{stats.ok} aprovados</span> · <span className="text-red-300">{stats.voltei} voltaram ao da IA</span> · <span className="text-sky-300">{stats.seu} cortes seus</span>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map(([k, label]) => (
              <button key={k} className={`btn text-xs ${filter === k ? 'bg-muted' : ''}`} onClick={() => { setFilter(k); setShown(PAGE_SIZE); }}>{label}</button>
            ))}
            <select className="ml-auto rounded border bg-background px-2 py-1 text-xs" value={order} onChange={(e) => setOrder(e.target.value as 'mudou' | 'partes')}>
              <option value="mudou">Os que mais mudaram primeiro</option>
              <option value="partes">Na ordem das partes</option>
            </select>
          </div>
          {!list.length && <p className="text-sm text-muted-foreground">Nada neste filtro.</p>}
          <div className="space-y-3">{list.slice(0, shown).map((it) => <Card key={it.shotId} id={id} it={it} act={act} />)}</div>
          {list.length > shown && <button className="btn" onClick={() => setShown((n) => n + PAGE_SIZE)}>Mostrar mais ({list.length - shown} restantes)</button>}
        </>
      )}
    </main>
  );
}
