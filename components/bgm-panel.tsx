'use client';
// Som de fundo da edição: escolhe uma música da biblioteca (ou nenhuma), ouve, ajusta volume, início, duração e repetição.
// A biblioteca recebe links do YouTube (Creative Commons) e guarda o áudio; o render mistura a trilha por cima do vídeo.
import { useEffect, useState } from 'react';
import type { StudioProject } from '@/lib/types';

type Bgm = NonNullable<StudioProject['bgm']>;
type Track = { id: string; title: string; url: string; uploader?: string; license?: string; cc: boolean; duration: number };

const DEFAULT: Bgm = { volume: 2, start: 0, loop: true, duck: true, fade: 3 };
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

export function BgmPanel({ bgm, videoSeconds, onChange }: { bgm: Bgm | undefined; videoSeconds?: number; onChange: (b: Bgm | undefined) => void }) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // volume padrão de todas as obras (a caixinha ao lado do volume)
  const [std, setStd] = useState<number | null>(null);
  useEffect(() => {
    fetch('/api/bgm/default').then((r) => r.json()).then((d: { volume: number }) => setStd(d.volume)).catch(() => {});
  }, []);

  const load = () => fetch('/api/bgm').then((r) => r.json()).then(setTracks).catch(() => setErr('Não consegui carregar a biblioteca de músicas'));
  useEffect(() => {
    load();
  }, []);

  const cur = tracks.find((t) => t.id === bgm?.trackId);
  const set = (patch: Partial<Bgm>) => onChange({ ...DEFAULT, volume: std ?? DEFAULT.volume, ...bgm, ...patch });

  async function makeDefault(volume: number) {
    setErr('');
    const r = await fetch('/api/bgm/default', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ volume }) }).catch(() => null);
    if (!r?.ok) return setErr('Não consegui salvar o volume padrão');
    setStd(volume);
    set({ ownAt: undefined });
  }

  async function add() {
    setBusy(true);
    setErr('');
    try {
      const r = await fetch('/api/bgm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ urls: link }) });
      if (!r.ok) throw new Error(await r.text());
      const res = (await r.json()) as { tracks: Track[]; erros: { link: string; motivo: string }[] };
      // os links que falharam voltam na caixa, para tentar de novo sem colar tudo outra vez
      setLink(res.erros.map((e) => e.link).join('\n'));
      if (res.erros.length) setErr(res.erros.map((e) => `${e.link}: ${e.motivo}`).join('\n'));
      await load();
      if (res.tracks[0]) set({ trackId: res.tracks[0].id });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!confirm('Apagar esta música da biblioteca? Os vídeos que a usam ficam sem som de fundo.')) return;
    await fetch(`/api/bgm/${id}`, { method: 'DELETE' });
    await load();
    if (bgm?.trackId === id) onChange(bgm && { ...bgm, trackId: undefined });
  }

  const num = (v: number | undefined, fallback: number) => (Number.isFinite(v) ? (v as number) : fallback);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <select className="field max-w-md py-0.5 text-xs" value={bgm?.trackId ?? ''} onChange={(e) => set({ trackId: e.target.value || undefined })}>
          <option value="">Sem som de fundo (vídeo sem música)</option>
          {tracks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
              {t.uploader ? ` · ${t.uploader}` : ''} · {mmss(t.duration)}
              {t.cc ? '' : ' · licença não é CC'}
            </option>
          ))}
        </select>
        {cur && <audio controls preload="none" src={`/api/bgm/${cur.id}/file`} className="h-8" />}
        {cur && (
          <button className="text-destructive underline" onClick={() => remove(cur.id)}>
            apagar da biblioteca
          </button>
        )}
      </div>

      {cur && !cur.cc && (
        <p className="rounded border border-amber-500 p-1 text-amber-600">
          Esta música não está marcada como Creative Commons ({cur.license || 'licença desconhecida'}). Confira a licença antes de publicar.
        </p>
      )}
      {cur?.cc && (
        <p className="text-muted-foreground">
          Creative Commons. Se a licença pedir crédito, ponha na descrição: "{cur.title}" por {cur.uploader || 'autor desconhecido'} ({cur.url}).
        </p>
      )}

      {bgm?.trackId && (
        <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
          <div className="flex items-center gap-1">
            <label className="flex flex-1 items-center gap-1">
              <span className="w-24 shrink-0 whitespace-nowrap text-muted-foreground">volume</span>
              <input type="range" min={0} max={100} value={bgm.volume} onChange={(e) => set({ volume: Number(e.target.value), ownAt: Date.now() })} className="min-w-0 flex-1" />
              <span className="w-9 text-right">{bgm.volume}%</span>
            </label>
            <label className="flex shrink-0 items-center gap-1" title="Marque para este volume valer em todas as obras, desta em diante. Sem marcar, o ajuste vale só nesta obra.">
              <input type="checkbox" checked={std === bgm.volume} disabled={std === null} onChange={() => makeDefault(bgm.volume)} /> padrão
            </label>
          </div>
          <label className="flex items-center gap-1" title="Segundo do vídeo em que a música começa">
            <span className="w-24 shrink-0 whitespace-nowrap text-muted-foreground">começa aos</span>
            <input className="field w-16 py-0.5" type="number" min={0} step={1} value={bgm.start} onChange={(e) => set({ start: Math.max(0, num(Number(e.target.value), 0)) })} />s
          </label>
          <label className="flex items-center gap-1" title="Vazio = toca até o fim do vídeo. Mude para esticar ou encurtar o trecho.">
            <span className="w-24 shrink-0 whitespace-nowrap text-muted-foreground">toca por</span>
            <input
              className="field w-16 py-0.5"
              type="number"
              min={1}
              step={1}
              placeholder="até o fim"
              value={bgm.length ?? ''}
              onChange={(e) => set({ length: e.target.value ? Math.max(1, Number(e.target.value)) : undefined })}
            />s
            <button className="btn text-[10px]" onClick={() => set({ length: undefined, loop: true })} title="Toca até o fim do vídeo, repetindo a música se precisar">
              preencher
            </button>
          </label>
          <label className="flex items-center gap-1" title="Quando a música acaba antes do fim do trecho, recomeça">
            <input type="checkbox" checked={bgm.loop} onChange={(e) => set({ loop: e.target.checked })} /> repetir
          </label>
          <label className="flex items-center gap-1" title="Baixa a música quando a narração fala">
            <input type="checkbox" checked={bgm.duck} onChange={(e) => set({ duck: e.target.checked })} /> baixar na narração
          </label>
          <label className="flex items-center gap-1">
            <span className="w-24 shrink-0 whitespace-nowrap text-muted-foreground">fade final</span>
            <input className="field w-16 py-0.5" type="number" min={0} max={30} step={0.5} value={bgm.fade} onChange={(e) => set({ fade: Math.min(30, Math.max(0, Number(e.target.value) || 0)) })} />s
          </label>
          {videoSeconds ? <p className="col-span-full text-muted-foreground">Vídeo renderizado: {mmss(videoSeconds)}. A música entra no próximo render.</p> : null}
        </div>
      )}

      <div className="flex flex-wrap items-start gap-2">
        <textarea
          className="field min-w-0 flex-1 py-0.5 text-xs"
          rows={3}
          placeholder={'Cole um ou mais links do YouTube (Creative Commons), um por linha'}
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <button className="btn text-xs" disabled={busy || !link.trim()} onClick={add}>
          {busy ? 'Baixando o áudio… (pode levar alguns minutos)' : 'Baixar e guardar'}
        </button>
      </div>
      {err && <p className="whitespace-pre-line text-destructive">{err}</p>}
    </div>
  );
}
