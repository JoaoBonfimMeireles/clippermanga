// Botão "Logar no Antigravity" do topo: abre uma janela de terminal rodando `agy acp --login` neste computador.
// O login em si (navegador e códigos) é feito pelo usuário na janela; o app não vê nem guarda nada.
import { spawn } from 'node:child_process';
import { resolveAgyCli } from '@clipper/ai-providers';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  // só a própria tela do app pode disparar (outro site aberto no navegador não abre janelas aqui)
  const origin = req.headers.get('origin');
  if (!origin || new URL(origin).host !== req.headers.get('host')) return new Response('Origem não permitida', { status: 403 });
  if (process.platform !== 'win32') return new Response('Rode "agy acp --login" no terminal', { status: 501 });
  const cli = resolveAgyCli();
  if (!cli) return new Response('Antigravity (agy) não encontrado neste computador', { status: 500 });
  const env = { ...process.env };
  delete env.GEMINI_API_KEY; // o login é o da conta Google, não o da chave de API
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"start "Login do Antigravity" cmd /k ""${cli}" acp --login""`], {
    env,
    detached: true,
    stdio: 'ignore',
    windowsVerbatimArguments: true,
  });
  child.on('error', (e) => console.error('[antigravity-login]', e.message));
  child.unref();
  return new Response(null, { status: 204 });
}
