'use client';
// Dropdown do header: escolhe quem trabalha. Fica vermelho quando o limite de uma das IAs acaba; quem migra é o usuário.
import { useCallback, useEffect, useRef, useState } from 'react';

type Mode = 'default' | 'claude-only' | 'google-only';
interface Status {
  mode: Mode;
  claudeOut: boolean;
  googleOut: boolean;
}

const OPTIONS: { mode: Mode; label: string; hint: string }[] = [
  { mode: 'default', label: 'Padrão: Google + Claude', hint: 'Google lê as imagens; Claude faz roteiro, validação e o resto' },
  { mode: 'claude-only', label: 'Só Claude', hint: 'Use quando o Google acabar: tudo no Claude (leitura e roteiro com Sonnet)' },
  { mode: 'google-only', label: 'Só Google', hint: 'Use quando o Claude acabar: tudo no Gemini (texto equiparado ao Sonnet)' },
];

export function AiModeSwitch() {
  const [s, setS] = useState<Status | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(
    () =>
      fetch('/api/ai-mode', { cache: 'no-store' })
        .then((r) => r.json())
        .then(setS)
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!s) return null;
  const choose = (mode: Mode) => {
    setOpen(false);
    fetch('/api/ai-mode', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }) })
      .then((r) => r.json())
      .then(setS)
      .catch(() => {});
  };

  // só avisa o que ainda não foi resolvido: se já migrou para a outra IA, o alerta da que acabou deixa de gritar
  const alerts: string[] = [];
  if (s.claudeOut) alerts.push(s.mode === 'google-only' ? 'Claude sem limite — usando o Google' : 'Acabou o limite do Claude');
  if (s.googleOut) alerts.push(s.mode === 'claude-only' ? 'Google sem limite — usando o Claude' : 'Sem limite no Anti-Gravity (Google)');
  const unresolved = (s.claudeOut && s.mode !== 'google-only') || (s.googleOut && s.mode !== 'claude-only');
  const current = OPTIONS.find((o) => o.mode === s.mode)!;
  const red = s.claudeOut || s.googleOut;

  return (
    <div ref={box} className="relative ml-4">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={alerts.length ? alerts.join(' · ') : current.hint}
        className={`flex max-w-[260px] items-center gap-2 rounded border px-2 py-1 text-xs ${
          red ? `border-red-500 bg-red-500/10 text-red-500 ${unresolved ? 'font-semibold' : ''}` : 'text-muted-foreground hover:text-foreground'
        }`}
      >
        <span className="truncate">{alerts.length ? alerts.join(' · ') : current.label}</span>
        <span aria-hidden>▾</span>
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-72 rounded border bg-background p-1 shadow-lg">
          {OPTIONS.map((o) => {
            const needed = (o.mode === 'claude-only' && s.googleOut) || (o.mode === 'google-only' && s.claudeOut) || (o.mode === 'default' && s.mode !== 'default' && !s.claudeOut && !s.googleOut);
            return (
              <button
                key={o.mode}
                type="button"
                onClick={() => choose(o.mode)}
                className={`block w-full rounded px-2 py-1.5 text-left text-xs hover:bg-muted ${o.mode === s.mode ? 'bg-muted' : ''}`}
              >
                <span className="flex items-center justify-between font-medium text-foreground">
                  {o.label}
                  {o.mode === s.mode ? <span>✓</span> : needed ? <span className="text-red-500">usar agora</span> : null}
                </span>
                <span className="text-muted-foreground">{o.hint}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
