// Pausar e retomar processos. Cada job roda dentro de um PauseControl (AsyncLocalStorage), então os pontos comuns do
// trabalho (chamada de IA, ffmpeg, fila, voz, download, envio) só precisam de `await pauseGate()` para obedecer à pausa,
// sem saber de qual job são. Fora de um job não faz nada. O que já começou termina; o próximo passo espera a retomada.
// Programas longos (scripts Python) são congelados no sistema operacional (suspendable).
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, type ChildProcess } from 'node:child_process';

export class PauseControl {
  paused = false;
  private waiters = new Set<() => void>();
  private listeners = new Set<(paused: boolean) => void>();

  constructor(readonly signal?: AbortSignal) {
    signal?.addEventListener('abort', () => this.wake(), { once: true }); // cancelar um processo pausado funciona
  }

  set(paused: boolean) {
    if (paused === this.paused) return;
    this.paused = paused;
    for (const l of this.listeners) l(paused);
    if (!paused) this.wake();
  }

  onChange(l: (paused: boolean) => void): () => void {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }

  async gate(): Promise<void> {
    while (this.paused && !this.signal?.aborted) await new Promise<void>((ok) => this.waiters.add(ok));
    if (this.signal?.aborted) throw new Error('Cancelado');
  }

  private wake() {
    const w = [...this.waiters];
    this.waiters.clear();
    for (const ok of w) ok();
  }
}

const g = globalThis as unknown as { __mangaPauseAls?: AsyncLocalStorage<PauseControl> };
export const pauseContext = (g.__mangaPauseAls ??= new AsyncLocalStorage<PauseControl>());

/** Ponto de parada: espera enquanto o job atual estiver pausado. */
export async function pauseGate(): Promise<void> {
  const c = pauseContext.getStore();
  if (c?.paused) await c.gate();
}

/** Congela (ou descongela) um processo e todos os filhos dele (o python de um venv no Windows é um filho do python.exe). */
export function freeze(pid: number, on: boolean): Promise<void> {
  if (process.platform !== 'win32') {
    try {
      process.kill(pid, on ? 'SIGSTOP' : 'SIGCONT');
    } catch {
      /* já terminou */
    }
    return Promise.resolve();
  }
  const script = `$ProgressPreference='SilentlyContinue'
Add-Type -Namespace M -Name P -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int a, bool i, int p); [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h); [DllImport("ntdll.dll")] public static extern int ${on ? 'NtSuspendProcess' : 'NtResumeProcess'}(IntPtr h);'
$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId
$ids = @(${Math.floor(pid)})
for ($i = 0; $i -lt $ids.Count; $i++) { $ids += @($all | Where-Object { $_.ParentProcessId -eq $ids[$i] -and $ids -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId }) }
foreach ($p in $ids) { $h = [M.P]::OpenProcess(0x800, $false, $p); if ($h -ne [IntPtr]::Zero) { [void][M.P]::${on ? 'NtSuspendProcess' : 'NtResumeProcess'}($h); [void][M.P]::CloseHandle($h) } }`;
  return new Promise((ok) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore', windowsHide: true });
    ps.on('close', () => ok());
    ps.on('error', () => ok());
  });
}

/**
 * Liga um programa filho a um controle de pausa (padrão: o do job atual): pausou, ele congela; retomou, continua.
 * `timeoutMs` substitui o timeout do spawn e só conta o tempo rodando (pausa longa não mata o programa).
 */
export function suspendable(child: ChildProcess, opts: { control?: PauseControl; timeoutMs?: number } = {}): void {
  const control = opts.control ?? pauseContext.getStore();
  let left = opts.timeoutMs ?? 0;
  let since = 0;
  let timer: NodeJS.Timeout | undefined;
  const run = () => {
    if (!left) return;
    since = Date.now();
    timer = setTimeout(() => child.kill(), left);
  };
  const halt = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    left = Math.max(1, left - (Date.now() - since));
  };
  let queue = Promise.resolve();
  let frozen = false;
  const apply = (on: boolean) => {
    if (on) halt();
    else run();
    queue = queue.then(async () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null || on === frozen) return;
      await freeze(child.pid, on);
      frozen = on;
    });
  };
  const off = control?.onChange(apply);
  // o servidor fechando com o programa congelado não pode deixá-lo parado para sempre na memória
  const kill = () => void (frozen && child.kill());
  process.once('exit', kill);
  const done = () => {
    clearTimeout(timer);
    off?.();
    process.removeListener('exit', kill);
  };
  child.once('close', done);
  child.once('error', done);
  if (control?.paused) apply(true);
  else run();
}
