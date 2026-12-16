'use client';
// Painel de nomes ao lado do preview do editor: a fala da parte com o nome em destaque, 5 sugestões da ficha, campo livre,
// dúvidas da IA (falante que ela não soube dizer) e o elenco com retratos (tooltip grande ao passar o mouse).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NameReview } from '@/lib/name-review';
import type { Shot, StudioPage } from '@/lib/types';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const nameRe = (w: string, flags = 'gu') => new RegExp(`(?<![\\p{L}\\p{N}'’-])${esc(w)}(?![\\p{L}\\p{N}'’-])`, flags);

interface Props {
  projectId: string;
  shot: Shot;
  shots: Shot[];
  pages: StudioPage[];
  disabled?: boolean;
  /** troca o texto das partes (o editor é o dono do estado e do desfazer) */
  onReplace: (ids: string[], from: string, to: string) => void;
  /** a fala usa termo genérico para alguém (ou há dúvida de falante): o editor pinta a borda do preview de amarelo */
  onFlag?: (flag: boolean) => void;
}

export function NamesPanel({ projectId, shot, shots, pages, disabled, onReplace, onFlag }: Props) {
  const [data, setData] = useState<NameReview | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [doubt, setDoubt] = useState<string | null>(null); // texto da fala em dúvida que está sendo respondida
  const [scope, setScope] = useState<'chapter' | 'part'>('chapter');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false); // clicou num retrato: a lista grande fica aberta até fechar
  useEffect(() => {
    if (!pinned) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setPinned(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [pinned]);
  const seq = useRef(0);

  const load = useCallback(() => {
    const n = ++seq.current;
    fetch(`/api/projects/${projectId}/names?shot=${encodeURIComponent(shot.id)}`)
      .then((r) => (r.ok ? (r.json() as Promise<NameReview>) : null))
      .then((d) => n === seq.current && setData(d))
      .catch(() => n === seq.current && setData(null));
  }, [projectId, shot.id]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load, shot.text]);
  // borda amarela só quando a fala usa termo genérico para alguém ou a IA ficou em dúvida de quem fala
  const flagged = !!data && (data.mentions.some((m) => m.kind === 'descricao') || data.doubts.length > 0);
  // sem nome, termo genérico nem dúvida, a fala não fala de ninguém: o painel não pede ajuste
  const relevant = !!data && (data.mentions.length > 0 || data.doubts.length > 0);
  useEffect(() => {
    onFlag?.(flagged);
  }, [flagged, onFlag]);
  useEffect(() => () => onFlag?.(false), [onFlag]);
  useEffect(() => {
    setFrom('');
    setTo('');
    setDoubt(null);
    setNote('');
  }, [shot.id]);

  // só um nome/termo na fala: já vem selecionado (o ✔ só vale com "o que trocar" e "por quem")
  const justApplied = useRef(false);
  useEffect(() => {
    if (!data || from || doubt || justApplied.current) return;
    if (data.mentions.length === 1) setFrom(data.mentions[0].label);
  }, [data, from, doubt]);
  useEffect(() => {
    justApplied.current = false;
  }, [shot.id]);

  const suggestions = useMemo(() => (data?.pool ?? []).filter((n) => n.toLowerCase() !== from.toLowerCase()).slice(0, 5), [data, from]);
  const parts = useMemo(() => {
    const text = shot.text ?? '';
    const marks = (data?.mentions ?? []).map((m) => m.label).sort((a, b) => b.length - a.length);
    if (!marks.length) return [{ t: text, hit: false }];
    const re = new RegExp(`(?<![\\p{L}\\p{N}'’-])(${marks.map(esc).join('|')})(?![\\p{L}\\p{N}'’-])`, 'giu');
    const out: { t: string; hit: boolean }[] = [];
    let last = 0;
    for (const m of text.matchAll(re)) {
      if (m.index! > last) out.push({ t: text.slice(last, m.index), hit: false });
      out.push({ t: m[0], hit: true });
      last = m.index! + m[0].length;
    }
    if (last < text.length) out.push({ t: text.slice(last), hit: false });
    return out;
  }, [data, shot.text]);

  const apply = async () => {
    const f = from.trim(), t = to.trim();
    if (!f || !t || busy || disabled) return;
    setBusy(true);
    try {
      let ids = [shot.id];
      let subject = false;
      if (!doubt) {
        const chapter = pages.find((x) => x.id === shot.pageId)?.chapter;
        const re = nameRe(f, 'u');
        ids = shots
          .filter((s) => (scope === 'part' ? s.id === shot.id : pages.find((x) => x.id === s.pageId)?.chapter === chapter) && re.test(s.text ?? ''))
          .map((s) => s.id);
        if (ids.length) onReplace(ids, f, t);
        else subject = true;
      }
      const r = await fetch(`/api/projects/${projectId}/names`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ from: f, to: t, scope, shotId: shot.id, shotIds: ids.length ? ids : [shot.id], doubtText: doubt ?? undefined, subject }),
      });
      const j = (await r.json().catch(() => ({}))) as { pages?: number; cast?: string };
      setNote(
        subject
          ? `Guardado: ${t} é o personagem desta parte. O nome entra no texto ao renderizar (ajuste mínimo da IA).`
          : doubt
          ? `Guardado: ${t} fala essa fala. O texto da parte é ajustado ao renderizar.`
          : `Trocado em ${ids.length} parte(s)${scope === 'chapter' ? ' do capítulo' : ''}${j.cast === 'apelido' ? ` · "${f}" agora vale ${t} nos próximos capítulos` : ''}. A voz dessas partes é refeita.`,
      );
      justApplied.current = true;
      setFrom('');
      setTo('');
      setDoubt(null);
      load();
    } finally {
      setBusy(false);
    }
  };

  const pick = (label: string, d: string | null = null) => {
    setFrom(label);
    setDoubt(d);
    setNote('');
  };

  return (
    <aside className="flex min-h-0 flex-col gap-2 overflow-y-auto rounded-lg border bg-card p-2 text-xs">
      <p className="font-medium text-amber-300">Nomes · parte {shots.findIndex((s) => s.id === shot.id) + 1}</p>
      <div className="rounded border border-amber-400/60 bg-amber-400/5 p-2 text-[13px] leading-snug">
        {parts.map((x, i) =>
          x.hit ? (
            <mark key={i} className="rounded bg-amber-300/30 px-0.5 text-amber-200">
              {x.t}
            </mark>
          ) : (
            <span key={i}>{x.t}</span>
          ),
        )}
        {!shot.text?.trim() && <span className="text-muted-foreground">(parte sem fala)</span>}
      </div>

      {data && data.doubts.length > 0 && (
        <div className="space-y-1 rounded border border-orange-400/60 bg-orange-400/5 p-2">
          <p className="font-medium text-orange-300">❓ A IA ficou em dúvida de quem fala</p>
          {data.doubts.map((d, i) => (
            <div key={i} className="space-y-1">
              <button type="button" className={`block w-full rounded px-1 py-0.5 text-left ${doubt === d.text ? 'bg-orange-400/20' : 'hover:bg-white/5'}`} onClick={() => pick(d.label, d.text)}>
                <span className="text-orange-200">{d.label}:</span> <span className="text-muted-foreground">“{d.text}”</span>
              </button>
              {doubt === d.text && (
                <div className="flex flex-wrap gap-1">
                  {d.candidates.map((c) => (
                    <button key={c} type="button" className={`btn px-1.5 py-0.5 ${to === c ? 'border-primary bg-primary/20' : ''}`} onClick={() => setTo(c)}>
                      {c}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {!relevant ? (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">Esta fala não cita ninguém · trocar mesmo assim</summary>
          <div className="mt-2 space-y-2 text-foreground">
      <div className="space-y-1">
        <p className="text-muted-foreground">{doubt ? 'Respondendo a dúvida acima' : 'Nome ou descrição usado na fala (clique para trocar)'}</p>
        <div className="flex flex-wrap gap-1">
          {(data?.mentions ?? []).map((m) => (
            <button key={m.label} type="button" className={`btn px-1.5 py-0.5 ${!doubt && from === m.label ? 'border-amber-300 bg-amber-300/20' : ''}`} title={m.kind === 'descricao' ? 'Descrição de figurante' : 'Nome da ficha'} onClick={() => pick(m.label)}>
              {m.label}
              {m.kind === 'descricao' ? ' ·desc.' : ''}
            </button>
          ))}
          {!data?.mentions.length && <span className="text-muted-foreground">Nenhum nome da ficha nesta fala. Digite o trecho que quer trocar:</span>}
        </div>
        {!doubt && <input className="field w-full py-1" placeholder="trecho do texto a trocar" value={from} onChange={(e) => setFrom(e.target.value)} />}
      </div>

      {data && data.appears.length > 0 && (
        <div className="space-y-1">
          <p className="text-muted-foreground">Na página, mas a fala não cita pelo nome (clique para dar nome)</p>
          <div className="flex flex-wrap gap-1">
            {data.appears.map((a) => (
              <button key={a.label} type="button" className={`btn px-1.5 py-0.5 ${!doubt && from === a.label ? 'border-amber-300 bg-amber-300/20' : ''} ${a.generic ? 'text-amber-200' : ''}`} title={a.generic ? 'A leitura só descreveu: sem nome' : 'Personagem da ficha'} onClick={() => pick(a.label)}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-1">
        <p className="text-muted-foreground">Sugestões (da ficha da obra)</p>
        <div className="flex flex-wrap gap-1">
          {suggestions.map((n) => (
            <button key={n} type="button" className={`btn px-1.5 py-0.5 ${to === n ? 'border-primary bg-primary/20' : ''}`} onClick={() => setTo(n)}>
              {n}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <input className="field min-w-0 flex-1 py-1" placeholder="ou digite o nome" value={to} onChange={(e) => setTo(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && apply()} />
          <button type="button" className="btn border-green-400 px-2 py-1 text-green-300 disabled:opacity-40" disabled={!from.trim() || !to.trim() || busy || disabled} onClick={apply} title="Aplicar o nome">
            ✔
          </button>
        </div>
        {!doubt && (
          <div className="flex gap-3 text-muted-foreground">
            <label className="flex items-center gap-1">
              <input type="radio" checked={scope === 'chapter'} onChange={() => setScope('chapter')} /> capítulo todo
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" checked={scope === 'part'} onChange={() => setScope('part')} /> só esta parte
            </label>
          </div>
        )}
        {!from.trim() && to.trim() && <p className="text-amber-300">Falta escolher o que trocar: clique no nome ou termo acima (ou digite o trecho).</p>}
        {note && <p className="text-green-300">{note}</p>}
      </div>

          </div>
        </details>
      ) : (
        <>
      <div className="space-y-1">
        <p className="text-muted-foreground">{doubt ? 'Respondendo a dúvida acima' : 'Nome ou descrição usado na fala (clique para trocar)'}</p>
        <div className="flex flex-wrap gap-1">
          {(data?.mentions ?? []).map((m) => (
            <button key={m.label} type="button" className={`btn px-1.5 py-0.5 ${!doubt && from === m.label ? 'border-amber-300 bg-amber-300/20' : ''}`} title={m.kind === 'descricao' ? 'Descrição de figurante' : 'Nome da ficha'} onClick={() => pick(m.label)}>
              {m.label}
              {m.kind === 'descricao' ? ' ·desc.' : ''}
            </button>
          ))}
          {!data?.mentions.length && <span className="text-muted-foreground">Nenhum nome da ficha nesta fala. Digite o trecho que quer trocar:</span>}
        </div>
        {!doubt && <input className="field w-full py-1" placeholder="trecho do texto a trocar" value={from} onChange={(e) => setFrom(e.target.value)} />}
      </div>

      {data && data.appears.length > 0 && (
        <div className="space-y-1">
          <p className="text-muted-foreground">Na página, mas a fala não cita pelo nome (clique para dar nome)</p>
          <div className="flex flex-wrap gap-1">
            {data.appears.map((a) => (
              <button key={a.label} type="button" className={`btn px-1.5 py-0.5 ${!doubt && from === a.label ? 'border-amber-300 bg-amber-300/20' : ''} ${a.generic ? 'text-amber-200' : ''}`} title={a.generic ? 'A leitura só descreveu: sem nome' : 'Personagem da ficha'} onClick={() => pick(a.label)}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-1">
        <p className="text-muted-foreground">Sugestões (da ficha da obra)</p>
        <div className="flex flex-wrap gap-1">
          {suggestions.map((n) => (
            <button key={n} type="button" className={`btn px-1.5 py-0.5 ${to === n ? 'border-primary bg-primary/20' : ''}`} onClick={() => setTo(n)}>
              {n}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <input className="field min-w-0 flex-1 py-1" placeholder="ou digite o nome" value={to} onChange={(e) => setTo(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && apply()} />
          <button type="button" className="btn border-green-400 px-2 py-1 text-green-300 disabled:opacity-40" disabled={!from.trim() || !to.trim() || busy || disabled} onClick={apply} title="Aplicar o nome">
            ✔
          </button>
        </div>
        {!doubt && (
          <div className="flex gap-3 text-muted-foreground">
            <label className="flex items-center gap-1">
              <input type="radio" checked={scope === 'chapter'} onChange={() => setScope('chapter')} /> capítulo todo
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" checked={scope === 'part'} onChange={() => setScope('part')} /> só esta parte
            </label>
          </div>
        )}
        {!from.trim() && to.trim() && <p className="text-amber-300">Falta escolher o que trocar: clique no nome ou termo acima (ou digite o trecho).</p>}
        {note && <p className="text-green-300">{note}</p>}
      </div>

        </>
      )}

      {data && data.cast.length > 0 && (
        <div className="mt-auto space-y-1 border-t pt-2">
          <p className="text-muted-foreground">Quem é quem (passe o mouse)</p>
          <div className="flex flex-wrap gap-1.5">
            {data.cast.slice(0, 15).map((c) => (
              <button key={c.name} type="button" className="flex flex-col items-center gap-0.5" onMouseEnter={() => setHover(c.name)} onMouseLeave={() => setHover(null)} onClick={() => { setHover(c.name); setPinned(true); }} title="Clique para abrir a lista de quem é quem">
                {c.portrait ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/projects/${projectId}/names?retrato=${c.portrait}`} alt={c.name} className={`h-11 w-11 rounded-full border-2 object-cover ${c.protagonist ? 'border-amber-300' : 'border-white/20'}`} />
                ) : (
                  <span className={`flex h-11 w-11 items-center justify-center rounded-full border-2 bg-white/5 text-base ${c.protagonist ? 'border-amber-300' : 'border-white/20'}`}>{c.name.slice(0, 1)}</span>
                )}
                <span className="max-w-[52px] truncate text-[10px]">{c.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {(hover || pinned) && data && (
        <div className={`fixed inset-0 z-[60] flex items-center justify-center p-8 ${pinned ? 'bg-black/50' : 'pointer-events-none'}`} onClick={() => pinned && setPinned(false)}>
          <div className="relative max-h-[85vh] w-full max-w-[920px] overflow-y-auto rounded-xl border border-amber-300/60 bg-black/95 p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            {pinned && (
              <button type="button" className="btn sticky right-0 top-0 float-right ml-2 px-2 py-0.5 text-base" onClick={() => setPinned(false)} title="Fechar (Esc)">
                ✕
              </button>
            )}
            <div className="grid grid-cols-2 gap-3">
              {data.cast.map((c) => (
                <div key={c.name} className={`flex gap-3 rounded-lg p-2 ${c.name === hover ? 'bg-amber-300/15 ring-1 ring-amber-300' : ''}`}>
                  {c.portrait ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/projects/${projectId}/names?retrato=${c.portrait}`} alt="" className="h-24 w-24 shrink-0 rounded-lg object-cover" />
                  ) : (
                    <span className="flex h-24 w-24 shrink-0 items-center justify-center rounded-lg bg-white/5 text-3xl">{c.name.slice(0, 1)}</span>
                  )}
                  <div className="min-w-0 text-sm">
                    <p className="text-base font-semibold text-amber-200">{c.name}</p>
                    <p className="text-xs text-primary">{c.role}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{c.look || 'sem descrição na ficha'}</p>
                    {pinned && (
                      <button type="button" className="btn mt-1 px-1.5 py-0.5 text-xs" onClick={() => { setTo(c.name); setPinned(false); }}>
                        Usar este nome
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
