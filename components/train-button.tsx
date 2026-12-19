'use client';
// Botão "Retreinar" do topo, com a barra do aprendizado enquanto o computador treina.
import { useCallback, useEffect, useState } from 'react';
import type { TrainState } from '@/lib/model-train';

const dur = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export function TrainButton() {
  const [s, setS] = useState<TrainState | null>(null);
  const load = useCallback(() => fetch('/api/model/train').then(async (r) => r.ok && setS((await r.json()) as TrainState | null)).catch(() => {}), []);
  const running = s?.status === 'running';
  useEffect(() => {
    void load();
    const t = setInterval(load, running ? 3000 : 30_000);
    return () => clearInterval(t);
  }, [load, running]);
  const send = async (method: 'POST' | 'DELETE', ask: string) => {
    if (!confirm(ask)) return;
    const r = await fetch('/api/model/train', { method }).catch(() => null);
    if (!r?.ok) alert(r ? await r.text() : 'Não consegui falar com o app.');
    await load();
  };
  const hold = async (paused: boolean) => {
    const r = await fetch('/api/model/train', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paused }) }).catch(() => null);
    if (!r?.ok) alert(r ? await r.text() : 'Não consegui falar com o app.');
    await load();
  };
  if (s && running) {
    const el = (s.pausedAt ?? Date.now()) - (s.startedAt ?? Date.now()) - (s.pausedMs ?? 0);
    // o ritmo só é confiável depois que as voltas de aprendizado começam
    const left = !s.pausedAt && s.progress > 0.2 ? ` · faltam ≈ ${dur((el * (1 - s.progress)) / s.progress)}` : '';
    return (
      <span className="ml-4 flex min-w-0 items-center gap-2 text-xs text-sky-300" title={s.message}>
        <span className="flex w-64 min-w-0 flex-col gap-0.5">
          <span className="truncate">{s.pausedAt ? '⏸ Pausado · ' : '🧠 '}{s.message}</span>
          <span className="h-1.5 overflow-hidden rounded-full bg-muted">
            <span className="block h-full bg-sky-400" style={{ width: `${Math.max(2, s.progress * 100)}%` }} />
          </span>
        </span>
        <span className="shrink-0 font-mono">
          {Math.round(s.progress * 100)}% · {dur(el)}
          {left}
        </span>
        <button className="shrink-0 text-muted-foreground hover:text-sky-300" title={s.pausedAt ? 'Retomar o retreino' : 'Pausar o retreino'} onClick={() => void hold(!s.pausedAt)}>
          {s.pausedAt ? '▶' : '⏸'}
        </button>
        <button className="shrink-0 text-muted-foreground hover:text-destructive" title="Cancelar o retreino" onClick={() => void send('DELETE', 'Cancelar o retreino? O que foi aprendido nesta rodada se perde; o modelo atual continua.')}>
          ✕
        </button>
      </span>
    );
  }
  const last = s ? `Último retreino (${new Date(s.endedAt ?? s.startedAt ?? 0).toLocaleString('pt-BR')}): ${s.message}` : 'Ainda não foi retreinado pelo botão';
  return (
    <button
      className="btn ml-4 shrink-0 px-2 py-0.5 text-xs"
      title={`Seu computador aprende com as correções de todos os projetos (1 a 2 horas) e só troca o modelo se o novo for melhor.\n${last}`}
      onClick={() => void send('POST', 'Retreinar agora? Leva de 1 a 2 horas e usa a placa de vídeo (renders e o ajuste no computador ficam mais lentos). Não desligue nem suspenda o computador.')}
    >
      🧠 Retreinar{s?.status === 'done' ? ' ✔' : s?.status === 'error' ? ' ⚠' : ''}
    </button>
  );
}
