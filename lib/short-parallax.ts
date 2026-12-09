// Parallax 2.5D do quadro de abertura de um short (opcional, MANGA_SHORT_PARALLAX=1): chama scripts/short_parallax.py.
// Qualquer falha (sem Python/cv2/rembg, máscara ruim, tempo esgotado, cancelamento) devolve null e o render segue
// pelo zoompan normal, sem erro. Só servidor (usa child_process).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Tempo máximo do script (s): o render não pode esperar o modelo além disso. */
const TIMEOUT_MS = 8000;

export function shortParallax(canvas: string, out: string, duration: number, w: number, h: number, signal?: AbortSignal): Promise<string | null> {
  const script = path.resolve(process.cwd(), 'scripts', 'short_parallax.py');
  if (!fs.existsSync(script)) return Promise.resolve(null);
  // Python do projeto de recorte, se existir (com rembg/cv2 instalados); senão o python do PATH
  const venv = path.resolve(process.cwd(), '..', 'modelo-recorte', '.venv', 'Scripts', 'python.exe');
  const py = fs.existsSync(venv) ? venv : 'python';
  fs.rmSync(out, { force: true });
  return new Promise((resolve) => {
    const child = execFile(
      py,
      ['-I', script, '--input', canvas, '--output', out, '--width', String(w), '--height', String(h), '--duration', duration.toFixed(3), '--fps', '30'],
      { timeout: TIMEOUT_MS, windowsHide: true },
      (err) => resolve(!err && fs.existsSync(out) ? out : null),
    );
    signal?.addEventListener('abort', () => child.kill(), { once: true });
  });
}
