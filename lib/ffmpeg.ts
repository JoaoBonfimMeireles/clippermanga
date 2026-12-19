// ffmpeg que obedece à pausa: não começa um novo enquanto o job estiver pausado (os que já começaram terminam).
import { runFfmpeg as run } from '@clipper/video-processing';
import { pauseGate } from './pause';

export const runFfmpeg = async (...args: Parameters<typeof run>): Promise<Awaited<ReturnType<typeof run>>> => {
  await pauseGate();
  return run(...args);
};
