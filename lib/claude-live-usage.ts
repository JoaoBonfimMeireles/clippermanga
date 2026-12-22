// Uso do plano EM TEMPO REAL, por conta. O aviso que o Claude Code manda a cada chamada só traz a porcentagem quando ela passa de ~90%:
// abaixo disso o cabeçalho ficava vazio ou parado no número antigo. O comando `/usage` do próprio Claude Code responde sempre, sem
// gastar tokens (custo 0, ~2 s). O número também entra em `claudeLimits`, então a pausa automática usa o valor certo.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { resolveClaudeCli, setClaudeLimits, type ClaudeLimits } from '@clipper/ai-providers';
import { getActiveClaudeSlot, type ClaudeSlot } from './claude-accounts';

const TTL_MS = 25_000;
const TIMEOUT_MS = 20_000;
// no globalThis: o Next carrega o módulo uma vez por rota, e duas abas abertas não podem dobrar as consultas
const g = globalThis as unknown as { __claudeLive?: Partial<Record<ClaudeSlot, { at: number; run?: Promise<void> }>> };

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "Dec 22, 6:40am (America/Sao_Paulo)" → ms. Outro fuso que não o deste computador: undefined. */
function resetMs(s: string, now: Date, zone: string): number | undefined {
  const m = /([A-Z][a-z]{2}) (\d{1,2}),? (?:at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([^)]+)\))?/i.exec(s);
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (!m || month < 0 || (m[6] && m[6] !== zone)) return undefined;
  const d = new Date(now.getFullYear(), month, Number(m[2]), (Number(m[3]) % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0), Number(m[4] ?? 0));
  if (d.getTime() < now.getTime() - 30 * 86_400_000) d.setFullYear(d.getFullYear() + 1); // virada do ano
  return d.getTime();
}

/** Texto do `/usage` → frações 0..1. null quando não traz a janela de 5 h (formato mudou, conta sem plano). */
export function parseUsage(text: string, now = new Date(), zone = Intl.DateTimeFormat().resolvedOptions().timeZone): Omit<ClaudeLimits, 'at'> | null {
  const line = (re: RegExp) => text.split('\n').find((l) => re.test(l)) ?? '';
  const pct = (l: string) => (/(\d+(?:\.\d+)?)% used/.test(l) ? Number(RegExp.$1) / 100 : undefined);
  const five = line(/^\s*current session\b/i), week = line(/^\s*current week \(all models\)/i);
  if (pct(five) == null) return null;
  return { fiveHour: pct(five), sevenDay: pct(week), fiveHourResetsAt: resetMs(five, now, zone), sevenDayResetsAt: resetMs(week, now, zone) };
}

function ask(cli: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((ok) => {
    let out = '';
    // haiku e sem ferramentas: se um dia "/usage" deixar de ser comando, vira no máximo uma pergunta minúscula
    const c = spawn(cli, ['-p', '/usage', '--output-format', 'json', '--model', 'haiku', '--tools', ''], { cwd: os.tmpdir(), env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const t = setTimeout(() => c.kill(), TIMEOUT_MS);
    c.stdout.on('data', (d) => (out += d));
    c.on('error', () => (clearTimeout(t), ok('')));
    c.on('close', () => {
      clearTimeout(t);
      try {
        ok(String((JSON.parse(out) as { result?: unknown }).result ?? ''));
      } catch {
        ok('');
      }
    });
  });
}

/** Atualiza o uso da conta (no máximo uma consulta a cada 25 s). Nunca lança: sem resposta, fica o último número conhecido. */
export async function refreshLiveUsage(slot: ClaudeSlot, env: NodeJS.ProcessEnv): Promise<void> {
  const all = (g.__claudeLive ??= {});
  const cur = all[slot];
  if (cur?.run) return cur.run;
  if (cur && Date.now() - cur.at < TTL_MS) return;
  const cli = resolveClaudeCli();
  if (!cli) return;
  const run = ask(cli, env).then((text) => {
    const u = text ? parseUsage(text) : null;
    if (u) setClaudeLimits(slot, { at: Date.now(), ...u }, getActiveClaudeSlot() === slot);
    all[slot] = { at: Date.now() };
  });
  all[slot] = { at: cur?.at ?? 0, run };
  return run;
}
