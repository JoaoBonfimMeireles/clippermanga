// Duas contas do Claude (A e B), cada uma com sua própria sessão (CLAUDE_CONFIG_DIR):
// - Conta A: usa o login padrão do computador (~/.claude), sem sobrescrever CLAUDE_CONFIG_DIR.
// - Conta B: usa uma pasta isolada (~/.claude-b) via CLAUDE_CONFIG_DIR.
// Quando a conta ativa bate o limite de 5 h (ou falha por limite/login), o app troca automaticamente para a outra
// conta disponível e refaz a chamada. MANGA_CLAUDE_CONFIG_DIRS (separada por ";") ainda pode sobrescrever as pastas.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  claudeLimits,
  claudeLimitsFor,
  setClaudeAuthErrorListener,
  type LLMProvider,
  type LLMRequest,
} from '@clipper/ai-providers';

export type ClaudeSlot = 'a' | 'b';
export const CLAUDE_SLOTS: readonly ClaudeSlot[] = ['a', 'b'] as const;

const FILE = path.join(process.cwd(), 'projetos', '.claude-accounts.json');
/** Quanto tempo uma conta que bateu o limite fica de fora antes de ser testada de novo. */
const OUT_TTL_MS = 20 * 60_000;

interface State {
  active: ClaudeSlot;
  out: Partial<Record<ClaudeSlot, number>>;
  authDown: Partial<Record<ClaudeSlot, number>>;
}

const gAccounts = globalThis as unknown as {
  __claudeAuthFailedHook?: ((slot: ClaudeSlot) => void) | null;
};

export function registerClaudeAuthFailedHook(fn: ((slot: ClaudeSlot) => void) | null): void {
  gAccounts.__claudeAuthFailedHook = fn;
}

export function claudeSlotLabel(slot: ClaudeSlot): string {
  return slot === 'a' ? 'Claude A' : 'Claude B';
}

/**
 * Pasta CLAUDE_CONFIG_DIR para o slot:
 * - null significa usar o login padrão do sistema (~/.claude), removendo CLAUDE_CONFIG_DIR do ambiente.
 * - string significa passar CLAUDE_CONFIG_DIR=<pasta> para isolar a sessão.
 */
export function claudeSlotConfigDir(slot: ClaudeSlot): string | null {
  const custom = process.env.MANGA_CLAUDE_CONFIG_DIRS?.split(';').map((s) => s.trim()).filter(Boolean);
  if (custom?.length) {
    if (slot === 'a') return custom[0] ?? null;
    return custom[1] ?? path.join(os.homedir(), '.claude-b');
  }
  return slot === 'a' ? null : path.join(os.homedir(), '.claude-b');
}

/** Indica se o slot já tem alguma configuração/pasta criada neste computador. */
export function hasClaudeSlotConfig(slot: ClaudeSlot): boolean {
  const dir = claudeSlotConfigDir(slot);
  if (dir === null) return true; // conta A (padrão do sistema)
  try {
    return fs.existsSync(dir);
  } catch {
    return false;
  }
}

function normalizeSlot(v: unknown): ClaudeSlot {
  return v === 'b' ? 'b' : 'a';
}

function load(): State {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const active = normalizeSlot(j.active);
    const out: Partial<Record<ClaudeSlot, number>> = {};
    const authDown: Partial<Record<ClaudeSlot, number>> = {};
    if (j.out && typeof j.out === 'object') {
      for (const s of CLAUDE_SLOTS) {
        if (typeof j.out[s] === 'number') out[s] = j.out[s];
      }
    }
    if (j.authDown && typeof j.authDown === 'object') {
      for (const s of CLAUDE_SLOTS) {
        if (typeof j.authDown[s] === 'number') authDown[s] = j.authDown[s];
      }
    }
    return { active, out, authDown };
  } catch {
    return { active: 'a', out: {}, authDown: {} };
  }
}

function save(s: State): void {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(s));
  } catch {
    /* sem permissão de escrita: segue só em memória */
  }
}

function applyEnvForSlot(slot: ClaudeSlot): void {
  const dir = claudeSlotConfigDir(slot);
  if (dir === null) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = dir;
}

export function getActiveClaudeSlot(): ClaudeSlot {
  return load().active;
}

export function setActiveClaudeSlot(slot: ClaudeSlot): void {
  const s = load();
  s.active = slot;
  save(s);
  applyEnvForSlot(slot);
}

export function getClaudeAccountExhaustedUntil(slot: ClaudeSlot): number | null {
  const until = load().out[slot];
  return typeof until === 'number' && until > Date.now() ? until : null;
}

export function clearClaudeAccountExhausted(slot: ClaudeSlot): void {
  const s = load();
  if (s.out[slot] == null) return;
  delete s.out[slot];
  save(s);
}

export function isClaudeSlotAuthFailed(slot: ClaudeSlot): boolean {
  return load().authDown[slot] != null;
}

export function markClaudeSlotAuthFailed(slot: ClaudeSlot): void {
  const s = load();
  s.authDown[slot] = Date.now();
  save(s);
  try {
    gAccounts.__claudeAuthFailedHook?.(slot);
  } catch {
    /* não propaga */
  }
}

export function clearClaudeSlotAuthFailed(slot: ClaudeSlot): void {
  const s = load();
  if (s.authDown[slot] == null) return;
  delete s.authDown[slot];
  save(s);
}

function isSlotUsable(s: State, slot: ClaudeSlot, now: number): boolean {
  return hasClaudeSlotConfig(slot) && s.authDown[slot] == null && (s.out[slot] ?? 0) <= now;
}

/** Escolhe a conta ativa (a salva, se ainda serve; senão a outra se disponível) e ajusta CLAUDE_CONFIG_DIR. */
export function applyClaudeAccount(): ClaudeSlot {
  const s = load();
  const now = Date.now();
  const other: ClaudeSlot = s.active === 'a' ? 'b' : 'a';
  const pick: ClaudeSlot = isSlotUsable(s, s.active, now) ? s.active : isSlotUsable(s, other, now) ? other : s.active;
  if (pick !== s.active) save({ ...s, active: pick });
  applyEnvForSlot(pick);
  return pick;
}

/**
 * A conta `failed` bateu o limite: fica de fora até `until` e passa para a outra se estiver livre.
 * Retorna null se não houver outra conta disponível.
 */
export function rotateClaudeAccount(failed?: ClaudeSlot | null, until = Date.now() + OUT_TTL_MS): { from: ClaudeSlot; to: ClaudeSlot } | null {
  const s = load();
  const from: ClaudeSlot = failed ?? s.active;
  const to: ClaudeSlot = from === 'a' ? 'b' : 'a';
  const now = Date.now();
  s.out[from] = Math.max(s.out[from] ?? 0, until);
  if (!isSlotUsable(s, to, now)) {
    save(s);
    return null;
  }
  save({ ...s, active: to });
  applyEnvForSlot(to);
  return { from, to };
}

/** Troca para a outra conta quando a atual falhou por falta de login. */
function rotateOnAuthError(failed: ClaudeSlot): { from: ClaudeSlot; to: ClaudeSlot } | null {
  markClaudeSlotAuthFailed(failed);
  const s = load();
  const to: ClaudeSlot = failed === 'a' ? 'b' : 'a';
  if (!isSlotUsable(s, to, Date.now())) return null;
  save({ ...s, active: to });
  applyEnvForSlot(to);
  return { from: failed, to };
}

/** Há alguma conta livre para continuar agora? Usado para trocar em vez de pausar. */
export function claudeAccountFree(): boolean {
  const s = load();
  const now = Date.now();
  return CLAUDE_SLOTS.some((slot) => isSlotUsable(s, slot, now));
}

export const CLAUDE_LIMIT_RE = /Limite do seu plano do Claude atingido/;
export const CLAUDE_AUTH_RE = /Claude Code não está logado|not logged in|please run \/login|authentication_error|oauth.*expired|token.*expired|login required/i;
/** Fração da janela de 5 h em que a conta é considerada cheia: troca para a outra (ou pausa, se não houver). */
export const CLAUDE_STOP_5H = () => Number(process.env.MANGA_CLAUDE_STOP_5H) || 1;
/** O processo do Claude Code não abriu ou morreu (não é resposta do modelo nem limite do plano). */
const CLI_CRASH_RE = /spawn (UNKNOWN|EAGAIN|EBUSY|ENOMEM)|Claude Code falhou \(código (3|134|139|3221225477|3221225495|3221226505)\)/;
const CLI_CRASH_WAITS = [10_000, 30_000, 60_000];

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((ok, fail) => {
    if (signal?.aborted) return fail(new Error('Cancelado'));
    const t = setTimeout(ok, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), fail(new Error('Cancelado'))), { once: true });
  });

// Liga o listener global do CLI: qualquer falha de login marca a conta como vermelha na hora
setClaudeAuthErrorListener((slot) => {
  markClaudeSlotAuthFailed(slot === 'b' ? 'b' : getActiveClaudeSlot());
});

const wrapped = new WeakSet<LLMProvider>();

/**
 * Toda chamada ao Claude do app passa por aqui: usa a conta livre (A ou B), troca quando ela enche (100% da janela de 5 h),
 * bate o limite ou perde o login, e repete quando o claude.exe cai. Outros provedores voltam como vieram.
 */
export function withClaudeAccounts<T extends LLMProvider>(p: T): T {
  if (p.name !== 'claude-code' || wrapped.has(p)) return p;
  wrapped.add(p);
  const complete = p.complete.bind(p);
  p.complete = async (req: LLMRequest) => {
    let crashes = 0;
    for (let switches = 0; ; ) {
      const slot = applyClaudeAccount();
      const started = Date.now();
      try {
        const out = await complete({
          ...req,
          claudeSlot: slot,
          claudeConfigDir: claudeSlotConfigDir(slot),
        });
        clearClaudeSlotAuthFailed(slot);
        clearClaudeAccountExhausted(slot);
        // o medidor lido logo após a resposta é o desta chamada, ou seja, da conta `slot`
        const l = claudeLimitsFor(slot) ?? claudeLimits();
        if (l && l.at >= started && l.fiveHour != null && l.fiveHour >= CLAUDE_STOP_5H()) {
          const until = l.fiveHourResetsAt && l.fiveHourResetsAt > Date.now() ? l.fiveHourResetsAt : undefined;
          const sw = rotateClaudeAccount(slot, until);
          if (sw && sw.from === slot) {
            p.onNotice?.(`${claudeSlotLabel(sw.from)} em ${Math.round(l.fiveHour * 100)}% do limite de 5 h; as próximas chamadas vão na ${claudeSlotLabel(sw.to)}`);
          }
        }
        return out;
      } catch (e) {
        const msg = (e as Error)?.message ?? '';
        if (req.signal?.aborted) throw e;
        // o claude.exe nem abriu ou caiu (falta de memória com várias chamadas juntas): espera e repete
        if (CLI_CRASH_RE.test(msg) && crashes < CLI_CRASH_WAITS.length) {
          const wait = CLI_CRASH_WAITS[crashes++];
          p.onNotice?.(`Claude Code caiu (${msg.split('\n')[0].slice(0, 80)}); tentando de novo em ${wait / 1000} s`);
          await sleep(wait, req.signal);
          continue;
        }
        // falha por falta de login: marca a conta vermelha na hora e tenta a outra se disponível
        if (CLAUDE_AUTH_RE.test(msg)) {
          if (switches++ >= 1) {
            markClaudeSlotAuthFailed(slot);
            throw e;
          }
          const sw = rotateOnAuthError(slot);
          if (!sw) throw e;
          p.onNotice?.(`${claudeSlotLabel(sw.from)} sem login; passando para ${claudeSlotLabel(sw.to)} e repetindo a chamada`);
          continue;
        }
        if (switches++ >= 3 || !CLAUDE_LIMIT_RE.test(msg)) throw e;
        const l = claudeLimitsFor(slot);
        const until = l?.fiveHourResetsAt && l.fiveHourResetsAt > Date.now() ? l.fiveHourResetsAt : undefined;
        const sw = rotateClaudeAccount(slot, until);
        if (!sw) throw e;
        p.onNotice?.(`${claudeSlotLabel(sw.from)} esgotada; passando para ${claudeSlotLabel(sw.to)} e repetindo a chamada`);
      }
    }
  };
  return p;
}
