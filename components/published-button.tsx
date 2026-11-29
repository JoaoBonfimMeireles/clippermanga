'use client';
// "Marcar como publicado hoje" fora da home (mesma regra do quadradinho laranja de lá), com o desfazer.
import { useState } from 'react';
import type { StudioProject } from '@/lib/types';

export function PublishedButton({ id, p, onChanged }: { id: string; p: StudioProject; onChanged: () => unknown }) {
  const [busy, setBusy] = useState(false);
  const today = !!p.publishedAt && new Date(p.publishedAt).toDateString() === new Date().toDateString();
  const set = async (publishedAt: string) => {
    setBusy(true);
    const r = await fetch(`/api/projects/${id}`, { method: 'PUT', body: JSON.stringify({ publishedAt }) }).catch(() => null);
    if (!r?.ok) alert(r ? await r.text() : 'Não consegui salvar.');
    await onChanged();
    setBusy(false);
  };
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      {today ? (
        <span className="rounded-md border border-green-500 bg-green-600/25 px-3 py-1.5 text-green-300">✔ Publicado hoje</span>
      ) : (
        <button className="btn border-orange-400 text-orange-300" disabled={busy} onClick={() => set(new Date().toISOString())} title="Marca a obra como publicada hoje (concluída), como o quadradinho da home">
          ✅ Marcar como publicado hoje
        </button>
      )}
      {p.publishedAt && !today && <span className="text-xs text-muted-foreground">última vez: {new Date(p.publishedAt).toLocaleDateString('pt-BR')}</span>}
      {p.publishedAt && (
        <button className="text-xs text-orange-400 hover:underline" disabled={busy} onClick={() => set(p.prevPublishedAt ?? '')} title="Clicou sem querer? Volta para a data anterior">
          {p.prevPublishedAt ? `↩ voltar ${new Date(p.prevPublishedAt).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}` : 'limpar data'}
        </button>
      )}
    </span>
  );
}
