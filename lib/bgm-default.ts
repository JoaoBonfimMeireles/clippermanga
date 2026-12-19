// Volume padrão da música de fundo, o mesmo para todas as obras (projetos/_preferencias.json). O dono muda pela caixinha
// "padrão para todas as obras" no editor. Um volume ajustado só numa obra vale nela até o padrão ser marcado de novo.
import path from 'node:path';
import { readJsonRetry, writeJsonAtomic } from './json-file';
import { studioDir } from './store';
import type { StudioProject } from './types';

export type BgmDefault = { volume: number; at: number };
const file = () => path.join(studioDir(), '_preferencias.json');
const prefs = (): { bgm?: Partial<BgmDefault> } => {
  try {
    return readJsonRetry(file());
  } catch {
    return {};
  }
};

export function readBgmDefault(): BgmDefault {
  const d = prefs().bgm;
  return { volume: d?.volume ?? 2, at: d?.at ?? 0 };
}

export function saveBgmDefault(volume: number): BgmDefault {
  const bgm = { volume: Math.round(Math.min(100, Math.max(0, volume))), at: Date.now() };
  writeJsonAtomic(file(), { ...prefs(), bgm });
  return bgm;
}

/** Volume que vale nesta obra: o ajuste dela (se for mais novo que o padrão) ou o padrão global. */
export function bgmVolumeFor(p: Pick<StudioProject, 'bgm'>): number {
  const d = readBgmDefault();
  return (p.bgm?.ownAt ?? 0) > d.at ? p.bgm!.volume : d.volume;
}
