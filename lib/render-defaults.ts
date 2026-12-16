// Padrão do dono para o vídeo principal (todo render, todos os projetos): velocidade 1,1x na linha do tempo inteira e a
// trilha de meditação em 5% baixando na narração. Fica gravado no projeto, para o editor mostrar o que vai no vídeo.
import { readTracks } from './bgm';
import type { StudioProject } from './types';

export const RENDER_SPEED = 1.1;
export const RENDER_BGM_TITLE = 'MIND-BLOWING 60 Minute Meditation Experience with Ambient Drone Music';
export const RENDER_BGM = { volume: 5, start: 0, loop: true, duck: true, fade: 3 };

/** Aplica o padrão no projeto. Devolve o aviso para o log quando a música não está na biblioteca. */
export function applyRenderDefaults(p: StudioProject): string | null {
  for (const s of p.shots) s.speed = RENDER_SPEED;
  const track = readTracks().find((t) => t.title === RENDER_BGM_TITLE);
  if (!track) return `Trilha padrão "${RENDER_BGM_TITLE}" não está na biblioteca de músicas: baixe-a de novo (a trilha do projeto fica como está)`;
  p.bgm = { ...RENDER_BGM, trackId: track.id };
  return null;
}
