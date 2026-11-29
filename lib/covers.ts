// Imagens de preview da obra (até 3), mostradas na home. Ficam em <projeto>/preview/, fora do project.json.
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from './store';

export const MAX_COVERS = 3;
const NAME = /^[a-z0-9-]+\.jpg$/;

export const coverDir = (id: string) => path.join(projectDir(id), 'preview');

export function listCovers(id: string): string[] {
  try {
    return fs.readdirSync(coverDir(id)).filter((f) => NAME.test(f)).sort().slice(0, MAX_COVERS);
  } catch {
    return [];
  }
}

/** O arquivo enviado, sem redução (preview/original/<mesmo nome>.<ext>); null nas imagens antigas. */
export function originalOf(id: string, cover: string): string | null {
  const dir = path.join(coverDir(id), 'original');
  const base = cover.replace(/\.jpg$/, '');
  try {
    const f = fs.readdirSync(dir).find((x) => path.parse(x).name === base);
    return f ? path.join(dir, f) : null;
  } catch {
    return null;
  }
}
