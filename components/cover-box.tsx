'use client';
// Quadradinho de preview da obra na home: envia até 3 imagens; com o mouse em cima, mostra as 3 grandes.
import { useRef, useState } from 'react';

const MAX = 3;

export function CoverBox({ id, covers, onChange }: { id: string; covers: string[]; onChange: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [pop, setPop] = useState<React.CSSProperties | null>(null); // posição fixa: a seção da obra corta o que sai dela
  const [busy, setBusy] = useState(false);
  const url = (f: string) => `/api/file?project=${id}&f=${encodeURIComponent(`preview/${f}`)}`;
  const run = async (req: Promise<Response>) => {
    setBusy(true);
    const r = await req.catch(() => null);
    setBusy(false);
    if (!r?.ok) alert(r ? await r.text() : 'Não consegui salvar a imagem.');
    onChange();
  };
  const send = (list: FileList | null) => {
    if (!list?.length) return;
    const fd = new FormData();
    for (const f of Array.from(list)) fd.append('files', f);
    void run(fetch(`/api/projects/${id}/preview`, { method: 'POST', body: fd }));
    if (input.current) input.current.value = '';
  };
  const open = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    // em cima do quadradinho; perto do topo da tela, embaixo
    setPop(r.top > 340 ? { left: r.left, bottom: window.innerHeight - r.top } : { left: r.left, top: r.bottom });
  };
  const full = covers.length >= MAX;
  return (
    <div className="ml-3 shrink-0" onMouseEnter={open} onMouseLeave={() => setPop(null)}>
      <button type="button" disabled={busy} onClick={() => !full && input.current?.click()} title={covers.length ? undefined : 'Enviar até 3 imagens para saber qual é a obra'} className="relative flex size-16 items-center justify-center overflow-hidden rounded-md border border-dashed bg-muted/40 text-xl text-muted-foreground hover:border-primary">
        {covers[0] ? <img src={url(covers[0])} alt="Preview da obra" className="size-full object-cover" /> : busy ? '…' : '+'}
        {covers.length > 1 && <span className="absolute bottom-0 right-0 rounded-tl bg-black/70 px-1 text-[10px] text-white">{covers.length}</span>}
      </button>
      <input ref={input} type="file" accept="image/*" multiple className="hidden" onChange={(e) => send(e.target.files)} />
      {pop && covers.length > 0 && (
        <div className="fixed z-50 py-2" style={pop}>
          <div className="flex items-stretch gap-2 rounded-lg border bg-card p-2 shadow-xl">
            {covers.map((f) => (
              <div key={f} className="relative">
                <a href={`/api/projects/${id}/preview?download=${encodeURIComponent(f)}`} download title="Clique para baixar no tamanho original">
                  <img src={url(f)} alt="" className="h-72 w-auto max-w-60 cursor-pointer rounded object-contain" />
                </a>
                <button type="button" disabled={busy} title="Tirar esta imagem" className="absolute right-1 top-1 rounded-full bg-black/75 px-1.5 text-xs text-white hover:bg-destructive" onClick={() => void run(fetch(`/api/projects/${id}/preview?f=${encodeURIComponent(f)}`, { method: 'DELETE' }))}>
                  ✕
                </button>
              </div>
            ))}
            {!full && (
              <button type="button" disabled={busy} className="w-24 rounded border border-dashed text-xs text-muted-foreground hover:border-primary" onClick={() => input.current?.click()}>
                {busy ? 'Enviando…' : `+ imagem (${covers.length}/${MAX})`}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
