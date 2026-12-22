// Estado de login das contas do Claude (A e B) via `claude auth status`.
// Nunca pede, lê, mostra ou salva senhas ou tokens: apenas consulta o CLI oficial.
import { resolveClaudeCli } from '@clipper/ai-providers';
import { runProcess } from '@clipper/shared/server';
import {
  CLAUDE_SLOTS,
  claudeSlotConfigDir,
  claudeSlotLabel,
  clearClaudeSlotAuthFailed,
  getActiveClaudeSlot,
  getClaudeAccountExhaustedUntil,
  isClaudeSlotAuthFailed,
  registerClaudeAuthFailedHook,
  type ClaudeSlot,
} from './claude-accounts';
import { refreshLiveUsage } from './claude-live-usage';
import { claudeUsageFor, type ClaudeUsageSummary } from './claude-usage';

export type ClaudeAuthState = 'logged_in' | 'logged_out' | 'unknown';

interface CachedProbe {
  at: number;
  status: ClaudeAuthState;
  email: string | null;
  plan: string | null;
  duplicateEmail?: boolean;
  error?: string;
}

export interface ClaudeAccountStatus extends ClaudeUsageSummary {
  slot: ClaudeSlot;
  label: string;
  status: ClaudeAuthState;
  email: string | null;
  plan: string | null;
  active: boolean;
  exhausted: boolean;
  exhaustedUntil: number | null;
  duplicateEmail?: boolean;
  error?: string;
}

export interface ClaudeAuthOverview {
  activeSlot: ClaudeSlot;
  cliFound: boolean;
  checkedAt: number;
  accounts: Record<ClaudeSlot, ClaudeAccountStatus>;
}

const CACHE_TTL_MS = 120_000;
const STATUS_TIMEOUT_MS = 15_000;

const gAuth = globalThis as unknown as {
  __claudeAuthCache?: Partial<Record<ClaudeSlot, CachedProbe>>;
  __claudeAuthInflight?: Partial<Record<ClaudeSlot, Promise<CachedProbe>>>;
  __claudeLastLoginSlot?: ClaudeSlot;
  __claudeDuplicateError?: Partial<Record<ClaudeSlot, string>>;
};

export function noteClaudeLoginStarted(slot: ClaudeSlot): void {
  gAuth.__claudeLastLoginSlot = slot;
  if (gAuth.__claudeDuplicateError) delete gAuth.__claudeDuplicateError[slot];
}

export function getCachedClaudeEmail(slot: ClaudeSlot): string | null {
  const c = cacheMap()[slot];
  return c?.status === 'logged_in' ? c.email : null;
}

function cacheMap(): Partial<Record<ClaudeSlot, CachedProbe>> {
  return (gAuth.__claudeAuthCache ??= {});
}

function inflightMap(): Partial<Record<ClaudeSlot, Promise<CachedProbe>>> {
  return (gAuth.__claudeAuthInflight ??= {});
}

/** Marca uma conta como deslogada imediatamente no cache (ex.: quando uma chamada ao Claude falha por falta de login). */
export function markClaudeAuthLoggedOut(slot: ClaudeSlot, reason = 'Sessão expirada ou sem login'): void {
  const prev = cacheMap()[slot];
  cacheMap()[slot] = {
    at: Date.now(),
    status: 'logged_out',
    email: prev?.email ?? null,
    plan: null,
    error: reason,
  };
}

/** Invalida o cache para forçar nova checagem na próxima consulta (ex.: após disparar login). */
export function invalidateClaudeAuthCache(slot?: ClaudeSlot): void {
  const map = cacheMap();
  if (slot) delete map[slot];
  else {
    delete map.a;
    delete map.b;
  }
}

// Conecta o hook de claude-accounts para ficar vermelho na hora em erro de login real
registerClaudeAuthFailedHook((slot) => {
  markClaudeAuthLoggedOut(slot, 'Chamada falhou por falta de login');
});

/** Ambiente limpo para rodar `claude auth status` / `claude auth login` no slot escolhido. */
export function buildClaudeAuthEnv(slot: ClaudeSlot): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK)/.test(k)),
  ) as NodeJS.ProcessEnv;
  const dir = claudeSlotConfigDir(slot);
  if (dir === null) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = dir;
  return env;
}

function parseAuthJson(stdout: string): Record<string, unknown> | null {
  const s = stdout.trim();
  if (!s) return null;
  try {
    const j = JSON.parse(s);
    return j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
  } catch {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const j = JSON.parse(s.slice(start, end + 1));
        return j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function probeSlot(slot: ClaudeSlot, cli: string): Promise<CachedProbe> {
  const env = buildClaudeAuthEnv(slot);
  try {
    const res = await runProcess(cli, ['auth', 'status'], {
      env,
      timeoutMs: STATUS_TIMEOUT_MS,
      stderrTailBytes: 2000,
    });
    const json = parseAuthJson(res.stdout);
    if (json && typeof json.loggedIn === 'boolean') {
      if (json.loggedIn) {
        const exp = typeof json.loginExpiresAt === 'string' ? Date.parse(json.loginExpiresAt) : NaN;
        if (Number.isFinite(exp) && exp <= Date.now()) {
          return {
            at: Date.now(),
            status: 'logged_out',
            email: typeof json.email === 'string' ? json.email : null,
            plan: null,
            error: 'Login expirado',
          };
        }
        clearClaudeSlotAuthFailed(slot);
        const plan =
          typeof json.planTier === 'string'
            ? json.planTier
            : typeof json.subscriptionType === 'string'
              ? json.subscriptionType
              : null;
        return {
          at: Date.now(),
          status: 'logged_in',
          email: typeof json.email === 'string' ? json.email : null,
          plan,
        };
      }
      return {
        at: Date.now(),
        status: 'logged_out',
        email: null,
        plan: null,
      };
    }

    const combined = `${res.stdout} ${res.stderrTail}`;
    if (/not logged in|logged out|please run \/login|no credentials/i.test(combined)) {
      return { at: Date.now(), status: 'logged_out', email: null, plan: null };
    }
    return {
      at: Date.now(),
      status: 'unknown',
      email: null,
      plan: null,
      error: res.code === null ? 'Tempo esgotado ao verificar o Claude' : 'Não foi possível verificar o Claude',
    };
  } catch {
    return {
      at: Date.now(),
      status: 'unknown',
      email: null,
      plan: null,
      error: 'Erro ao executar claude auth status',
    };
  }
}

async function getSlotProbe(slot: ClaudeSlot, cli: string | null, refresh: boolean): Promise<CachedProbe> {
  if (!cli) {
    return {
      at: Date.now(),
      status: 'unknown',
      email: null,
      plan: null,
      error: 'Claude Code CLI não encontrado',
    };
  }
  const map = cacheMap();
  const cached = map[slot];
  if (!refresh && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    // Se uma chamada real falhou por login depois do último probe, reflete vermelho na hora
    if (isClaudeSlotAuthFailed(slot) && cached.status === 'logged_in') {
      return { ...cached, status: 'logged_out', error: 'Chamada falhou por falta de login' };
    }
    return cached;
  }
  const inflight = inflightMap();
  if (!inflight[slot]) {
    inflight[slot] = probeSlot(slot, cli)
      .then((res) => {
        map[slot] = res;
        return res;
      })
      .finally(() => {
        delete inflight[slot];
      });
  }
  return inflight[slot]!;
}

/** Consulta o status e uso das duas contas (A e B) sem gastar chamadas de IA. */
export async function getClaudeAuthOverview(opts: { refresh?: boolean } = {}): Promise<ClaudeAuthOverview> {
  const cli = resolveClaudeCli();
  const refresh = !!opts.refresh;
  const [probeA, probeB] = await Promise.all(CLAUDE_SLOTS.map((slot) => getSlotProbe(slot, cli, refresh)));
  const probes: Record<ClaudeSlot, CachedProbe> = { a: probeA, b: probeB };

  // Impede duas contas logadas com o mesmo e-mail: desloga apenas a conta duplicada e pede outro e-mail
  const emailA = probeA.status === 'logged_in' ? probeA.email?.trim().toLowerCase() : null;
  const emailB = probeB.status === 'logged_in' ? probeB.email?.trim().toLowerCase() : null;
  if (emailA && emailB && emailA === emailB) {
    const dupSlot: ClaudeSlot = gAuth.__claudeLastLoginSlot === 'a' ? 'a' : 'b';
    const otherSlot: ClaudeSlot = dupSlot === 'a' ? 'b' : 'a';
    const dupEmail = probes[dupSlot].email || emailA;
    if (cli) {
      await runProcess(cli, ['auth', 'logout'], {
        env: buildClaudeAuthEnv(dupSlot),
        timeoutMs: STATUS_TIMEOUT_MS,
        stderrTailBytes: 1000,
      }).catch(() => {});
    }
    const msg = `E-mail repetido (${dupEmail}): use um e-mail diferente da ${claudeSlotLabel(otherSlot)}.`;
    gAuth.__claudeDuplicateError ??= {};
    gAuth.__claudeDuplicateError[dupSlot] = msg;
    const rejected: CachedProbe = {
      at: Date.now(),
      status: 'logged_out',
      email: null,
      plan: null,
      duplicateEmail: true,
      error: msg,
    };
    probes[dupSlot] = rejected;
    cacheMap()[dupSlot] = rejected;
  } else {
    // Limpa erro de duplicidade se a conta agora estiver logada com e-mail distinto
    for (const slot of CLAUDE_SLOTS) {
      if (probes[slot].status === 'logged_in' && gAuth.__claudeDuplicateError?.[slot]) {
        delete gAuth.__claudeDuplicateError[slot];
      }
    }
  }

  // número real das contas logadas, sem gastar tokens (guardado por 25 s)
  await Promise.all(CLAUDE_SLOTS.filter((s) => probes[s].status === 'logged_in').map((s) => refreshLiveUsage(s, buildClaudeAuthEnv(s))));

  const activeSlot = getActiveClaudeSlot();

  const build = (slot: ClaudeSlot): ClaudeAccountStatus => {
    const p = probes[slot];
    const u = claudeUsageFor(slot);
    const exhaustedUntil = getClaudeAccountExhaustedUntil(slot);
    const exhausted = exhaustedUntil != null || (u.fiveHour != null && u.fiveHour >= 100);
    const dupErr = p.status === 'logged_out' ? (p.error ?? gAuth.__claudeDuplicateError?.[slot]) : undefined;
    return {
      slot,
      label: claudeSlotLabel(slot),
      status: p.status,
      email: p.email,
      plan: p.plan,
      active: activeSlot === slot,
      exhausted,
      exhaustedUntil: exhaustedUntil ?? (u.fiveHour != null && u.fiveHour >= 100 ? u.fiveHourResetsAt : null),
      duplicateEmail: p.duplicateEmail || (p.status === 'logged_out' && !!gAuth.__claudeDuplicateError?.[slot]),
      error: dupErr ?? p.error,
      ...u,
    };
  };

  return {
    activeSlot,
    cliFound: !!cli,
    checkedAt: Math.max(probes.a.at, probes.b.at),
    accounts: {
      a: build('a'),
      b: build('b'),
    },
  };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** Garante que a rota só aceite requisições originadas deste computador (loopback). */
export function isLocalRequest(req: Request, opts: { requireSameOrigin?: boolean } = {}): boolean {
  const hostHeader = req.headers.get('host')?.trim().toLowerCase() ?? '';
  if (!hostHeader) return false;
  // Remove porta (respeitando IPv6 [::1]:3100)
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(0, hostHeader.indexOf(']') + 1)
    : hostHeader.split(':')[0];
  if (!LOOPBACK_HOSTS.has(hostname)) return false;

  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const ips = xff.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (ips.some((ip) => !LOOPBACK_IPS.has(ip))) return false;
  }
  const realIp = req.headers.get('x-real-ip')?.trim().toLowerCase();
  if (realIp && !LOOPBACK_IPS.has(realIp)) return false;

  if (opts.requireSameOrigin) {
    const origin = req.headers.get('origin');
    if (!origin) return false;
    try {
      if (new URL(origin).host.toLowerCase() !== hostHeader) return false;
    } catch {
      return false;
    }
  }
  return true;
}
