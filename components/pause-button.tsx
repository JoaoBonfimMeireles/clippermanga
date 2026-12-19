'use client';
// Botão Pausar / Retomar de um processo em andamento. A tela já consulta os jobs sozinha, então o estado volta em ~1 s.
import { useState } from 'react';
import type { JobInfo } from '@/lib/types';

export function PauseButton({ projectId, job, className = 'btn px-2 py-0.5 text-xs' }: { projectId: string; job: Pick<JobInfo, 'id' | 'status' | 'pausedAt'>; className?: string }) {
  const [busy, setBusy] = useState(false);
  if (job.status !== 'running' && !(job.status === 'error' && job.pausedAt)) return null;
  const paused = !!job.pausedAt;
  return (
    <button
      type="button"
      className={`${className} ${paused ? 'border-amber-400 text-amber-300' : ''}`}
      disabled={busy}
      title={paused ? 'Continua de onde parou' : 'Segura o processo. A chamada de IA ou a parte que já começou termina; o resto espera você retomar.'}
      onClick={async (e) => {
        e.preventDefault(); // dentro de um <summary>: não abre/fecha o registro
        setBusy(true);
        const r = await fetch(`/api/projects/${projectId}/jobs?job=${job.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paused: !paused }) }).catch(() => null);
        if (!r?.ok) alert(r ? await r.text() : 'Não consegui falar com o app.');
        setBusy(false);
      }}
    >
      {paused ? '▶ Retomar' : '⏸ Pausar'}
    </button>
  );
}
