// Duas (ou mais) contas do Claude, cada uma numa pasta de login própria (CLAUDE_CONFIG_DIR): quando a conta ativa bate o
// limite de 5 h, o app passa para a próxima e refaz a chamada. Sem 2+ pastas, nada muda (usa o login padrão ~/.claude).
//
// Pastas: as ~/.claude-* que tenham .credentials.json (ex.: ~/.claude-manhwacapy, ~/.claude-joao), ou a lista em
// MANGA_CLAUDE_CONFIG_DIRS (separada por ";"). Criar uma: $env:CLAUDE_CONFIG_DIR='C:\Users\<eu>\.claude-nome'; claude auth login
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeLimits, type LLMProvider, type LLMRequest } from '@clipper/ai-providers';

const FILE = path.join(process.cwd(), 'projetos', '.claude-accounts.json');
/** Quanto tempo uma conta que bateu o limite fica de fora antes de ser testada de novo. */
const OUT_TTL_MS = 20 * 60_000;

interface State { active?: string; out: Record<string, number> }

function listDirs(): string[] {
  const env = process.env.MANGA_CLAUDE_CONFIG_DIRS?.split(';').map((s) => s.trim()).filter(Boolean);
  if (env?.length) return env;
  try {
    const home = os.homedir();
    return fs
      .readdirSync(home)
      .filter((n) => /^\.claude-/.test(n) && fs.existsSync(path.join(home, n, '.credentials.json')))
      .sort()
      .map((n) => path.join(home, n));
  } catch {
    return [];
  }
}

function load(): State {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { active: typeof j.active === 'string' ? j.active : undefined, out: j.out && typeof j.out === 'object' ? j.out : {} };
  } catch {
    return { out: {} };
  }
}
function save(s: State) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(s));
  } catch {
    /* sem permissão de escrita: segue só em memória */
  }
}

/** Escolhe a conta ativa (a salva, se ainda serve; senão a primeira que não está de fora) e a põe em CLAUDE_CONFIG_DIR. */
export function applyClaudeAccount(): string | null {
  const dirs = listDirs();
  if (dirs.length < 2) return null; // uma conta só: o login padrão
  const s = load();
  const now = Date.now();
  const free = (d: string) => (s.out[d] ?? 0) <= now;
  const pick = s.active && dirs.includes(s.active) && free(s.active) ? s.active : (dirs.find(free) ?? s.active ?? dirs[0]);
  if (pick !== s.active) save({ ...s, active: pick });
  process.env.CLAUDE_CONFIG_DIR = pick;
  return pick;
}

/**
 * A conta que fez a chamada (`failed`) bateu o limite: fica de fora até `until` e passa para uma livre. Com chamadas em
 * paralelo, a 2ª falha da mesma conta não derruba a conta nova: se outra chamada já trocou, segue na atual.
 * null = não há outra conta livre.
 */
export function rotateClaudeAccount(failed?: string | null, until = Date.now() + OUT_TTL_MS): { from: string; to: string } | null {
  const dirs = listDirs();
  if (dirs.length < 2) return null;
  const s = load();
  const env = process.env.CLAUDE_CONFIG_DIR;
  const from = failed && dirs.includes(failed) ? failed : env && dirs.includes(env) ? env : (s.active ?? dirs[0]);
  const now = Date.now();
  const free = (d: string) => d !== from && (s.out[d] ?? 0) <= now;
  s.out[from] = Math.max(s.out[from] ?? 0, until);
  const to = s.active && dirs.includes(s.active) && free(s.active) ? s.active : dirs.find(free);
  if (!to) {
    save(s);
    return null;
  }
  save({ ...s, active: to });
  process.env.CLAUDE_CONFIG_DIR = to;
  return { from: path.basename(from), to: path.basename(to) };
}

/** Há outra conta para continuar agora (a ativa não está de fora)? Usado para trocar em vez de pausar. */
export function claudeAccountFree(): boolean {
  const pick = applyClaudeAccount();
  return !!pick && (load().out[pick] ?? 0) <= Date.now();
}

export const CLAUDE_LIMIT_RE = /Limite do seu plano do Claude atingido/;
/** Fração da janela de 5 h em que a conta é considerada cheia: troca para a outra (ou pausa, se não houver). */
export const CLAUDE_STOP_5H = () => Number(process.env.MANGA_CLAUDE_STOP_5H) || 0.95;
/** O processo do Claude Code não abriu ou morreu (não é resposta do modelo nem limite do plano). */
const CLI_CRASH_RE = /spawn (UNKNOWN|EAGAIN|EBUSY|ENOMEM)|Claude Code falhou \(código (3|134|139|3221225477|3221225495|3221226505)\)/;
const CLI_CRASH_WAITS = [10_000, 30_000, 60_000];

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((ok, fail) => {
    if (signal?.aborted) return fail(new Error('Cancelado'));
    const t = setTimeout(ok, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), fail(new Error('Cancelado'))), { once: true });
  });

const wrapped = new WeakSet<LLMProvider>();

/**
 * Toda chamada ao Claude do app passa por aqui: usa a conta livre, troca quando ela enche (95% da janela de 5 h) ou bate
 * o limite, e repete quando o claude.exe cai. Outros provedores voltam como vieram.
 */
export function withClaudeAccounts<T extends LLMProvider>(p: T): T {
  if (p.name !== 'claude-code' || wrapped.has(p)) return p;
  wrapped.add(p);
  const complete = p.complete.bind(p);
  p.complete = async (req: LLMRequest) => {
    let crashes = 0;
    for (let switches = 0; ; ) {
      const dir = applyClaudeAccount();
      const started = Date.now();
      try {
        const out = await complete(req);
        // o medidor lido logo após a resposta é o desta chamada, ou seja, da conta `dir`
        const l = claudeLimits();
        if (dir && l && l.at >= started && l.fiveHour != null && l.fiveHour >= CLAUDE_STOP_5H()) {
          const sw = rotateClaudeAccount(dir, l.fiveHourResetsAt && l.fiveHourResetsAt > Date.now() ? l.fiveHourResetsAt : undefined);
          if (sw && sw.from === path.basename(dir)) p.onNotice?.(`Conta ${sw.from} em ${Math.round(l.fiveHour * 100)}% do limite de 5 h; as próximas chamadas vão na ${sw.to}`);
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
        if (switches++ >= 3 || !CLAUDE_LIMIT_RE.test(msg)) throw e;
        const sw = rotateClaudeAccount(dir);
        if (!sw) throw e;
        p.onNotice?.(`Conta do Claude esgotada (${sw.from}); passando para ${sw.to} e repetindo a chamada`);
      }
    }
  };
  return p;
}
