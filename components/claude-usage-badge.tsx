'use client';
// Indicador das contas do Claude (A e B) no header:
// - Verde: conta logada (com e-mail) e disponível
// - Vermelho: sem login ou login expirado (clicar abre `claude auth login` no navegador)
// - Cinza: verificando ou não foi possível verificar
// - Mostra uso da janela de 5 h e horário de renovação ("sem dados ainda" quando nulo, nunca 0%)
// - Botão "Verificar agora" e failover automático A <-> B quando uma conta atinge o limite.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClaudeAccountStatus, ClaudeAuthOverview } from '@/lib/claude-auth';
import type { ClaudeSlot } from '@/lib/claude-accounts';

const SLOTS: readonly ClaudeSlot[] = ['a', 'b'];
const AUTH_REFRESH_MS = 3 * 60_000;
const LIGHT_POLL_MS = 30_000;
const LOGIN_POLL_MS = 3_000;
const LOGIN_POLL_MAX_MS = 3 * 60_000;

const fmtPct = (v: number | null) => (v == null ? 'sem dados ainda' : `${v < 10 ? v.toFixed(1).replace('.0', '') : Math.round(v)}%`);
const fmtTime = (ms: number | null) => (ms ? new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : null);
const usageTone = (v: number | null) => (v != null && v >= 90 ? 'text-red-500' : v != null && v >= 70 ? 'text-amber-500' : 'text-foreground');

type VisualState = 'green' | 'amber' | 'red' | 'gray';

function visualStateOf(acc: ClaudeAccountStatus | undefined, checking: boolean): VisualState {
  if (checking || !acc || acc.status === 'unknown') return 'gray';
  if (acc.status === 'logged_out') return 'red';
  if (acc.exhausted) return 'amber';
  return 'green';
}

function dotClass(state: VisualState, pulse: boolean): string {
  const base = 'inline-block h-2 w-2 shrink-0 rounded-full';
  const anim = pulse ? ' animate-pulse' : '';
  switch (state) {
    case 'green':
      return `${base} bg-emerald-500`;
    case 'amber':
      return `${base} bg-amber-500`;
    case 'red':
      return `${base} bg-red-500`;
    default:
      return `${base} bg-zinc-400${anim}`;
  }
}

function slotTooltip(slot: ClaudeSlot, acc: ClaudeAccountStatus | undefined, checking: boolean): string {
  const label = slot === 'a' ? 'Claude A' : 'Claude B';
  if (checking && !acc) return `${label}: verificando…`;
  if (!acc || acc.status === 'unknown') return `${label}: ${acc?.error || 'não foi possível verificar'}`;
  if (acc.status === 'logged_out') return `${label}: sem login ou expirado — clique para entrar no Claude`;
  const reset = fmtTime(acc.fiveHourResetsAt ?? acc.exhaustedUntil);
  const usage = acc.fiveHour == null ? '5 h: sem dados ainda' : `5 h: ${fmtPct(acc.fiveHour)}${reset ? ` (renova às ${reset})` : ''}`;
  const state = acc.exhausted ? ' · limite atingido (usando outra conta)' : acc.active ? ' · ativa' : '';
  return `${label}: ${acc.email || 'logado'}${state} · ${usage}`;
}

export function ClaudeUsageBadge() {
  const [data, setData] = useState<ClaudeAuthOverview | null>(null);
  const [checking, setChecking] = useState(true);
  const [open, setOpen] = useState(false);
  const [waitingLogin, setWaitingLogin] = useState<ClaudeSlot | null>(null);
  const [avoidEmail, setAvoidEmail] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const loginStartedAt = useRef<number>(0);

  const load = useCallback(async (opts: { refresh?: boolean; showChecking?: boolean } = {}) => {
    if (opts.showChecking) setChecking(true);
    try {
      const url = opts.refresh ? '/api/claude-auth?refresh=1' : '/api/claude-auth';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as ClaudeAuthOverview;
      setData(json);
      return json;
    } catch {
      return null;
    } finally {
      setChecking(false);
    }
  }, []);

  // Verifica ao abrir a página, atualiza dados leves a cada 30 s e refaz `claude auth status` a cada 3 min
  useEffect(() => {
    void load({ showChecking: true });
    // aba escondida não consulta; ao voltar para ela, atualiza na hora
    const light = setInterval(() => void (document.hidden || load()), LIGHT_POLL_MS);
    const onShow = () => void (document.hidden || load());
    document.addEventListener('visibilitychange', onShow);
    const full = setInterval(() => void load({ refresh: true }), AUTH_REFRESH_MS);
    return () => {
      clearInterval(light);
      clearInterval(full);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [load]);

  // Polling rápido após disparar o login para ficar verde sem recarregar a página
  useEffect(() => {
    if (!waitingLogin) return;
    const slot = waitingLogin;
    const timer = setInterval(async () => {
      if (Date.now() - loginStartedAt.current > LOGIN_POLL_MAX_MS) {
        setWaitingLogin(null);
        return;
      }
      const next = await load({ refresh: true });
      const acc = next?.accounts[slot];
      if (acc?.status === 'logged_in') {
        setWaitingLogin(null);
        setAvoidEmail(null);
        setActionError(null);
      } else if (acc?.duplicateEmail) {
        setWaitingLogin(null);
        setAvoidEmail(null);
        setOpen(true);
        setActionError(acc.error || 'Não é permitido usar o mesmo e-mail nas duas contas. Entre com o outro e-mail.');
      }
    }, LOGIN_POLL_MS);
    return () => clearInterval(timer);
  }, [waitingLogin, load]);

  // Fecha o popover ao clicar fora
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const startLogin = async (slot: ClaudeSlot) => {
    setActionError(null);
    const otherSlot: ClaudeSlot = slot === 'a' ? 'b' : 'a';
    const otherEmail = data?.accounts[otherSlot]?.status === 'logged_in' ? data.accounts[otherSlot].email : null;
    setAvoidEmail(otherEmail);
    setWaitingLogin(slot);
    setOpen(true);
    loginStartedAt.current = Date.now();
    try {
      const res = await fetch('/api/claude-auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slot }),
      });
      const j = (await res.json().catch(() => null)) as { error?: string; avoidEmail?: string | null } | null;
      if (!res.ok) {
        setActionError(j?.error || 'Não foi possível abrir o login do Claude.');
        setWaitingLogin(null);
        setAvoidEmail(null);
      } else if (j?.avoidEmail) {
        setAvoidEmail(j.avoidEmail);
      }
    } catch {
      setActionError('Não foi possível falar com o servidor local.');
      setWaitingLogin(null);
      setAvoidEmail(null);
    }
  };

  const selectActive = async (slot: ClaudeSlot) => {
    setActionError(null);
    try {
      const res = await fetch('/api/claude-auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ activeSlot: slot }),
      });
      if (res.ok) setData((await res.json()) as ClaudeAuthOverview);
    } catch {
      setActionError('Não foi possível alternar a conta ativa.');
    }
  };

  const activeAcc = data ? data.accounts[data.activeSlot] : undefined;
  const activeReset = fmtTime(activeAcc?.fiveHourResetsAt ?? null);

  return (
    <div ref={boxRef} className="relative shrink-0">
      <div className="flex items-center gap-1.5 whitespace-nowrap rounded border px-2 py-px text-xs leading-tight text-muted-foreground">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="shrink-0 font-medium text-foreground hover:opacity-80"
          title="Ver detalhes das contas Claude A e B"
        >
          Claude
        </button>

        {SLOTS.map((slot) => {
          const acc = data?.accounts[slot];
          const vState = visualStateOf(acc, checking);
          const isRed = vState === 'red';
          const isActive = acc?.active;
          const letter = slot.toUpperCase();
          return (
            <button
              key={slot}
              type="button"
              data-claude-slot={slot}
              data-claude-state={vState}
              title={slotTooltip(slot, acc, checking)}
              onClick={() => {
                if (isRed) {
                  void startLogin(slot);
                } else {
                  setOpen((v) => !v);
                }
              }}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-px transition-colors ${
                isRed
                  ? 'border border-red-500/60 bg-red-500/10 text-red-400 hover:bg-red-500/20'
                  : isActive
                    ? 'border border-emerald-500/40 bg-emerald-500/10 text-foreground hover:bg-emerald-500/20'
                    : 'border border-transparent hover:bg-muted hover:text-foreground'
              }`}
            >
              <span className={dotClass(vState, checking || waitingLogin === slot)} />
              <span className="font-medium">{letter}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="ml-0.5 flex shrink-0 items-center gap-1 whitespace-nowrap hover:text-foreground"
          title={activeAcc ? slotTooltip(activeAcc.slot, activeAcc, checking) : 'Verificando status do Claude…'}
        >
          <span>
            5 h{' '}
            <b className={`tabular-nums ${usageTone(activeAcc?.fiveHour ?? null)}`}>
              {activeAcc ? fmtPct(activeAcc.fiveHour) : 'sem dados ainda'}
            </b>
            {activeAcc?.fiveHour != null && activeReset ? <span className="ml-1 text-[11px] text-muted-foreground">· {activeReset}</span> : null}
          </span>
          <span aria-hidden className="text-[10px] opacity-70">
            ▾
          </span>
        </button>
      </div>

      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-96 rounded border bg-background p-2.5 text-xs shadow-lg">
          <div className="mb-2 flex items-center justify-between gap-2 border-b pb-1.5">
            <span className="font-medium text-foreground">Contas do Claude (A / B)</span>
            <button
              type="button"
              disabled={checking}
              onClick={() => void load({ refresh: true, showChecking: true })}
              className="rounded border px-2 py-0.5 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
            >
              {checking ? 'Verificando…' : 'Verificar agora'}
            </button>
          </div>

          <div className="space-y-2">
            {SLOTS.map((slot) => {
              const acc = data?.accounts[slot];
              const vState = visualStateOf(acc, checking);
              const reset = fmtTime(acc?.fiveHourResetsAt ?? acc?.exhaustedUntil ?? null);
              const isWaiting = waitingLogin === slot;

              return (
                <div
                  key={slot}
                  data-claude-card={slot}
                  data-claude-state={vState}
                  className={`rounded border p-2 ${acc?.active ? 'border-primary/50 bg-card/60' : 'bg-card/20'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className={dotClass(vState, checking || isWaiting)} />
                      <span className="font-medium text-foreground">{slot === 'a' ? 'Claude A' : 'Claude B'}</span>
                      {acc?.active ? (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-px text-[10px] font-medium text-emerald-400">Ativa</span>
                      ) : null}
                      {acc?.exhausted ? (
                        <span className="rounded bg-amber-500/15 px-1.5 py-px text-[10px] font-medium text-amber-400">Sem limite</span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {acc?.status === 'logged_in' && !acc.active ? (
                        <button
                          type="button"
                          onClick={() => void selectActive(slot)}
                          className="rounded border px-1.5 py-0.5 text-[11px] text-foreground hover:bg-muted"
                        >
                          Usar agora
                        </button>
                      ) : null}
                      {acc?.status === 'logged_out' ? (
                        <button
                          type="button"
                          onClick={() => void startLogin(slot)}
                          className="rounded border border-red-500/60 bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-400 hover:bg-red-500/25"
                        >
                          {isWaiting ? 'Aguardando…' : `Entrar no Claude ${slot.toUpperCase()}`}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void startLogin(slot)}
                          className="rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                          title={`Abre claude auth login para ${slot === 'a' ? 'Claude A' : 'Claude B'}`}
                        >
                          {isWaiting ? 'Aguardando…' : 'Trocar login'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-1 truncate text-muted-foreground">
                    {vState === 'gray' ? (
                      <span>{checking ? 'Verificando status…' : acc?.error || 'Não foi possível verificar'}</span>
                    ) : vState === 'red' ? (
                      <span className="text-red-400">{acc?.error || 'Sem login ou login expirado'}</span>
                    ) : (
                      <span className="text-foreground">
                        {acc?.email || 'Conta conectada'}
                        {acc?.plan ? <span className="ml-1 text-muted-foreground">({acc.plan})</span> : null}
                      </span>
                    )}
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                    <span>
                      Limite 5 h:{' '}
                      <b className={`tabular-nums ${usageTone(acc?.fiveHour ?? null)}`}>{fmtPct(acc?.fiveHour ?? null)}</b>
                      {acc?.fiveHour != null && reset ? ` · renova às ${reset}` : ''}
                    </span>
                    {acc?.exhausted && reset ? <span className="text-amber-400">renova às {reset}</span> : null}
                  </div>

                  {isWaiting ? (
                    <div className="mt-1 text-[11px] text-primary">
                      {avoidEmail
                        ? `Entre no navegador com um e-mail diferente de ${avoidEmail}; o indicador fica verde automaticamente.`
                        : 'Conclua o login na janela que abriu; o indicador fica verde automaticamente.'}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          {actionError ? <div className="mt-2 rounded border border-red-500/50 bg-red-500/10 p-1.5 text-[11px] text-red-400">{actionError}</div> : null}

          <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
            Quando a conta ativa atingir o limite de 5 h, o app alterna automaticamente para a outra conta logada.
          </p>
        </div>
      )}
    </div>
  );
}
