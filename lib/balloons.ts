// BALÕES EM BRANCO: cópia das páginas com o texto de balões e caixas de narração tampado (scripts/tampar_baloes.py).
// Só o vídeo e a prévia usam a cópia; a página original fica intacta, e é dela que a IA lê as falas. O detector fica
// fora do app, em ../teste-limpeza (ambiente Python e modelo). Desligar: MANGA_BALOES_BRANCOS=0.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from './store';
import type { JobCtx } from './jobs';
import { suspendable } from './pause';

const toolDir = () => process.env.MANGA_BALOES_DIR || path.resolve(process.cwd(), '..', 'teste-limpeza');
const python = () => path.join(toolDir(), '.venv', 'Scripts', 'python.exe');
const model = () => path.join(toolDir(), 'baixados', 'detector');
const enabled = () => process.env.MANGA_BALOES_BRANCOS !== '0';

// mudou a regra do que tampar: troque o número, e as cópias são refeitas
const cleanRel = (file: string) => path.join('limpas-v3', file);

/** Caminho da página que aparece na tela: a cópia sem texto nos balões, se já foi gerada; senão a original. */
export function shownPage(projectId: string, file: string): string {
  if (enabled()) {
    const clean = path.join(projectDir(projectId), cleanRel(file));
    if (fs.existsSync(clean)) return clean;
  }
  return path.join(projectDir(projectId), file);
}

export const isClean = (projectId: string, file: string) => shownPage(projectId, file) !== path.join(projectDir(projectId), file);

/** Gera as cópias que faltam. Sem o detector instalado (ou desligado) não faz nada. */
export async function cleanPages(projectId: string, files: string[], ctx: JobCtx, signal?: AbortSignal): Promise<void> {
  if (!enabled() || !fs.existsSync(python()) || !fs.existsSync(model())) return;
  const dir = projectDir(projectId);
  const todo = [...new Set(files)]
    .filter((f) => f.startsWith('pages/') && !fs.existsSync(path.join(dir, cleanRel(f))))
    .map((f) => [path.join(dir, f), path.join(dir, cleanRel(f))]);
  if (!todo.length) return;
  ctx.log(`Tampando o texto dos balões em ${todo.length} página(s)`);
  const list = path.join(dir, '.progress', 'baloes.entrada.json');
  fs.mkdirSync(path.dirname(list), { recursive: true });
  fs.writeFileSync(list, JSON.stringify(todo), 'utf8');
  try {
    await new Promise<void>((resolve, reject) => {
      const script = path.join(process.cwd(), 'scripts', 'tampar_baloes.py');
      const child = spawn(python(), ['-u', '-W', 'ignore', script, model(), list], { signal, env: { ...process.env, PYTHONUTF8: '1' } });
      suspendable(child, { timeoutMs: 60 * 60_000 });
      let buf = '', err = '';
      child.stdout.on('data', (d: Buffer) => {
        const lines = (buf + d.toString('utf8')).split(/\r?\n/);
        buf = lines.pop() ?? '';
        for (const line of lines) {
          const m = /^PROGRESSO ([\d.]+) (.+)$/.exec(line);
          if (m) ctx.progress(Number(m[1]) * 0.05, m[2]);
        }
      });
      child.stderr.on('data', (d: Buffer) => (err = (err + d.toString('utf8')).slice(-2000)));
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split('\n').slice(-3).join(' ') || `código ${code}`))));
    });
  } finally {
    fs.rmSync(list, { force: true });
  }
}
