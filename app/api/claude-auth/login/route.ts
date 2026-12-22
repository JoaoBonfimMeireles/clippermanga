// POST /api/claude-auth/login: abre o login oficial do Claude Code (`claude auth login`) para a conta A ou B.
// O app nunca pede, lê, mostra ou salva senha ou token — o login acontece direto no navegador pelo CLI oficial.
// Aceita acesso apenas deste computador (localhost + mesma origem).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { resolveClaudeCli } from '@clipper/ai-providers';
import { claudeSlotConfigDir, claudeSlotLabel, type ClaudeSlot } from '@/lib/claude-accounts';
import { buildClaudeAuthEnv, getCachedClaudeEmail, invalidateClaudeAuthCache, isLocalRequest, noteClaudeLoginStarted } from '@/lib/claude-auth';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  if (!isLocalRequest(req, { requireSameOrigin: true })) {
    return Response.json({ error: 'Acesso permitido apenas deste computador' }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { slot?: string };
  const slot: ClaudeSlot = body.slot === 'b' ? 'b' : 'a';

  const cli = resolveClaudeCli();
  if (!cli) {
    return Response.json({ error: 'Claude Code CLI não encontrado neste computador' }, { status: 500 });
  }

  const dir = claudeSlotConfigDir(slot);
  if (dir) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      return Response.json({ error: `Não foi possível preparar a pasta da conta ${claudeSlotLabel(slot)}` }, { status: 500 });
    }
  }

  const env = buildClaudeAuthEnv(slot);
  const otherSlot: ClaudeSlot = slot === 'a' ? 'b' : 'a';
  const avoidEmail = getCachedClaudeEmail(otherSlot);
  const title = `Login ${claudeSlotLabel(slot)}`;

  noteClaudeLoginStarted(slot);

  if (process.platform === 'win32') {
    const hint = avoidEmail
      ? `echo Use um e-mail DIFERENTE de ${avoidEmail.replace(/[&|<>^%"]/g, '')} & echo. & `
      : '';
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `"start "${title}" cmd /c "${hint}"${cli}" auth login || pause""`], {
      env,
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    });
    child.on('error', (e) => console.error('[claude-auth-login]', e.message));
    child.unref();
  } else {
    const child = spawn(cli, ['auth', 'login'], {
      env,
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', (e) => console.error('[claude-auth-login]', e.message));
    child.unref();
  }

  invalidateClaudeAuthCache(slot);
  return Response.json({ ok: true, slot, avoidEmail }, { headers: { 'cache-control': 'no-store' } });
}
