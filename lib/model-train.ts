// Retreino do modelo local pedido pelo botão do topo. Roda como processo próprio (continua mesmo se o app reiniciar) e
// escreve o andamento em ../modelo-recorte/treino-estado.json.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { freeze } from './pause';

const dir = () => process.env.CROP_MODEL_DIR || path.resolve(process.cwd(), '..', 'modelo-recorte');
const stateFile = () => path.join(dir(), 'treino-estado.json');
const pauseFile = () => path.join(dir(), 'treino-pausa.json');
const python = () => path.join(dir(), '.venv', 'Scripts', 'python.exe');

export interface TrainState {
  status: 'running' | 'done' | 'error';
  progress: number;
  message: string;
  pid?: number;
  startedAt?: number;
  updatedAt?: number;
  endedAt?: number;
  /** Pausado por você (o processo fica congelado). */
  pausedAt?: number;
  pausedMs?: number;
}

const alive = (pid?: number) => {
  try {
    return !!pid && process.kill(pid, 0);
  } catch {
    return false;
  }
};

export function trainState(): TrainState | null {
  let s: TrainState;
  try {
    s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as TrainState;
  } catch {
    return null;
  }
  if (s.status === 'running') {
    try {
      const h = JSON.parse(fs.readFileSync(pauseFile(), 'utf8')) as { pid: number; pausedAt?: number; pausedMs?: number };
      if (h.pid === s.pid) s = { ...s, pausedAt: h.pausedAt, pausedMs: h.pausedMs };
    } catch {
      /* nunca foi pausado */
    }
  }
  // "rodando" sem processo: o computador foi desligado ou o treino caiu
  if (s.status === 'running' && !alive(s.pid)) return { ...s, status: 'error', message: 'Interrompido (o computador reiniciou ou o treino foi fechado). Clique em retreinar de novo.' };
  return s;
}

export function startTraining(): TrainState {
  if (trainState()?.status === 'running') throw new Error('O retreino já está rodando');
  if (!fs.existsSync(python())) throw new Error(`Modelo local não encontrado em ${dir()}`);
  const log = fs.openSync(path.join(dir(), 'treino.log'), 'w');
  const child = spawn(python(), ['-u', '-W', 'ignore', 'retreinar.py'], {
    cwd: dir(),
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, PYTHONUTF8: '1', TORCH_HOME: path.join(dir(), 'pesos') },
  });
  child.unref();
  fs.closeSync(log);
  fs.rmSync(pauseFile(), { force: true });
  const s: TrainState = { status: 'running', progress: 0, message: 'Começando', pid: child.pid, startedAt: Date.now() };
  fs.writeFileSync(stateFile(), JSON.stringify(s), 'utf8');
  return s;
}

export async function holdTraining(paused: boolean): Promise<void> {
  const s = trainState();
  if (s?.status !== 'running' || !s.pid) throw new Error('Não há retreino rodando');
  if (!!s.pausedAt === paused) return;
  await freeze(s.pid, paused);
  const pausedMs = (s.pausedMs ?? 0) + (paused ? 0 : Date.now() - (s.pausedAt ?? Date.now()));
  fs.writeFileSync(pauseFile(), JSON.stringify({ pid: s.pid, pausedAt: paused ? Date.now() : undefined, pausedMs }), 'utf8');
}

export async function stopTraining(): Promise<void> {
  const s = trainState();
  if (s?.status !== 'running' || !s.pid) throw new Error('Não há retreino rodando');
  // /T: o treino roda num processo filho
  await new Promise<void>((ok) => execFile('taskkill', ['/PID', String(s.pid), '/T', '/F'], () => ok()));
  fs.writeFileSync(stateFile(), JSON.stringify({ ...s, status: 'error', message: 'Retreino cancelado: o modelo atual continua valendo', endedAt: Date.now() }), 'utf8');
}
