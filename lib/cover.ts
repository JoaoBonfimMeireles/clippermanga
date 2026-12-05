// Toda página entra no vídeo: a linha do tempo (parte por parte) tem que cobrir TODAS as páginas do projeto que ainda
// não estão prontas, na ordem das páginas. Antes, roteiro e edição só trabalhavam nas páginas que já tinham parte na
// linha do tempo; um projeto com 453 páginas e 34 cobertas virava 34 páginas de vídeo e o resto "sumia".
import { lockedSet } from './lock';
import { newShot } from './timeline';
import { readProject, updateProject } from './store';
import type { Shot } from './types';

/**
 * Acrescenta uma parte vazia para cada página sem nenhuma (fora dos capítulos prontos), mantendo a ordem das páginas.
 * `secOf` dá a duração da parte nova (o roteiro usa o tempo por capítulo); sem ele, a padrão de uma parte.
 * Devolve quantas partes entraram.
 */
export function coverAllPages(projectId: string, secOf?: (pageId: string, chapter: string) => number): number {
  const p = readProject(projectId);
  if (!p || !p.pages.length) return 0;
  const voice = p.narration !== 'text';
  let added = 0;
  updateProject(projectId, (cur) => {
    const locked = lockedSet(cur);
    const byPage = new Map<string, Shot[]>();
    for (const s of cur.shots) {
      const list = byPage.get(s.pageId);
      if (list) list.push(s);
      else byPage.set(s.pageId, [s]);
    }
    const out: Shot[] = [];
    for (const pg of cur.pages) {
      const have = byPage.get(pg.id);
      byPage.delete(pg.id);
      if (have) {
        out.push(...have);
        continue;
      }
      if (locked.has(pg.id)) continue; // capítulo pronto: não mexe
      const sh = newShot(pg.id, voice);
      if (secOf) sh.duration = Math.max(1, Math.round(secOf(pg.id, pg.chapter) * 10) / 10);
      out.push(sh);
      added++;
    }
    // partes de páginas que não existem mais no projeto: ficam no fim, como estavam
    for (const rest of byPage.values()) out.push(...rest);
    if (added) cur.shots = out;
  });
  return added;
}
