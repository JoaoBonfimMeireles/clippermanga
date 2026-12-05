'use client';
// Uso do plano do Antigravity (Google / Gemini) no header: 1 h, 5 h e 24 h.
import { useEffect, useState } from 'react';
import type { AntigravityUsageSummary } from '@/lib/antigravity-usage';

const fmt = (v: number | null) => (v == null ? '0%' : `${v < 10 ? v.toFixed(1).replace('.0', '') : Math.round(v)}%`);
const tone = (v: number | null) => (v != null && v >= 90 ? 'text-red-500' : v != null && v >= 70 ? 'text-amber-500' : 'text-foreground');
const fmtTok = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export function AntigravityUsageBadge() {
  const [u, setU] = useState<AntigravityUsageSummary | null>(null);

  useEffect(() => {
    let off = false;
    const load = () =>
      fetch(`/api/antigravity-usage?_=${Date.now()}`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => !off && setU(j))
        .catch(() => {});
    load();
    const t = setInterval(load, 30_000);
    return () => {
      off = true;
      clearInterval(t);
    };
  }, []);

  if (!u) return null;

  const reset = u.fiveHourResetsAt ? Math.max(0, Math.round((u.fiveHourResetsAt - Date.now()) / 6e4)) : null;
  const title = [
    `Google Antigravity (${u.model}):`,
    `• 1 h: ${fmt(u.lastHour)} da janela (${fmtTok(u.tokensLastHour)} tokens, ${u.callsLastHour} chamadas)`,
    `• 5 h: ${fmt(u.fiveHour)} da janela (${fmtTok(u.tokens5h)} tokens, ${u.calls5h} chamadas)${reset != null && reset > 0 ? ` [renova em ~${Math.floor(reset / 60)}h ${reset % 60}m]` : ''}`,
    `• 24 h: ${fmt(u.last24h)} da cota semanal (${fmtTok(u.tokens24h)} tokens, ${u.calls24h} chamadas)`,
    `• Gestor Opus (Google): Cota parceira ativa`,
  ].join('\n');

  return (
    <div className="flex items-center gap-3 rounded border px-2 py-px text-xs leading-tight text-muted-foreground" title={title}>
      <span className="font-medium text-foreground">Google</span>
      <span>
        1 h <b className={`tabular-nums ${tone(u.lastHour)}`}>{fmt(u.lastHour)}</b>
      </span>
      <span>
        5 h <b className={`tabular-nums ${tone(u.fiveHour)}`}>{fmt(u.fiveHour)}</b>
      </span>
      <span>
        24 h <b className={`tabular-nums ${tone(u.last24h)}`}>{fmt(u.last24h)}</b>
      </span>
    </div>
  );
}
