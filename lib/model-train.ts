// Retreino do modelo local pedido pelo botão do topo. Roda como processo próprio (continua mesmo se o app reiniciar) e
// escreve o andamento em ../modelo-recorte/treino-estado.json.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = () => process.env.CROP_MODEL_DIR || path.resolve(process.cwd(), '..', 'modelo-recorte');
const stateFile = () => path.join(dir(), 'treino-estado.json');
const python = () => path.join(dir(), '.venv', 'Scripts', 'python.exe');

export interface TrainState {
  status: 'running' | 'done' | 'error';
  progress: number;
  message: string;
  pid?: number;
  startedAt?: number;
  updatedAt?: number;
  endedAt?: number;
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
  const s: TrainState = { status: 'running', progress: 0, message: 'Começando', pid: child.pid, startedAt: Date.now() };
  fs.writeFileSync(stateFile(), JSON.stringify(s), 'utf8');
  return s;
}

export async function stopTraining(): Promise<void> {
  const s = trainState();
  if (s?.status !== 'running' || !s.pid) throw new Error('Não há retreino rodando');
  // /T: o treino roda num processo filho
  await new Promise<void>((ok) => execFile('taskkill', ['/PID', String(s.pid), '/T', '/F'], () => ok()));
  fs.writeFileSync(stateFile(), JSON.stringify({ ...s, status: 'error', message: 'Retreino cancelado: o modelo atual continua valendo', endedAt: Date.now() }), 'utf8');
}
