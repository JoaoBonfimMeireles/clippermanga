import { inheritFromPart } from '@/lib/chapter-limit';
import { listCovers } from '@/lib/covers';
import { projectJobs } from '@/lib/jobs';
import { projectSteps } from '@/lib/stage';
import { seriesKey } from '@/lib/series';
import { cleanTitle } from '@/lib/youtube';
import type { StudioProject } from '@/lib/types';
import { createProject, duplicateProject, listSummaries, peekProject, studioDir, updateProject } from '@/lib/store';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

/** A lista da tela inicial só precisa do nome e das contagens (o projeto inteiro tem roteiro, partes, legendas...). */
export type ProjectSummary = { id: string; title: string; updatedAt: string; pages: number; shots: number; ytTitle: string; ytTitles: string[]; ytTitleIsCustom: boolean; seriesKey: string; seriesName: string; part: number; partLabel: string; publishedAt: string | null; steps: number; prevPublishedAt: string | null; joined: { url: string; duration: number; labels: string[]; at: string } | null; job: { kind: string; progress: number; message: string; startedAt?: number } | null; isNew: boolean; paused: boolean; doubts: number; covers: string[] };

const summarize = (p: StudioProject): Omit<ProjectSummary, 'job' | 'steps' | 'isNew' | 'paused' | 'doubts' | 'covers'> => ({
  id: p.id,
  title: p.title,
  updatedAt: p.updatedAt,
  pages: p.pages.length,
  shots: p.shots.length,
  ytTitle: p.ytTitle?.trim() || cleanTitle(p.publish?.title ?? ''),
  ytTitles: (p.publish?.titles?.length ? p.publish.titles : p.publish?.title ? [p.publish.title] : []).slice(0, 3).map(cleanTitle),
  ytTitleIsCustom: !!p.ytTitle?.trim(),
  seriesKey: seriesKey(p),
  seriesName: p.series?.trim() || p.title,
  part: p.part?.number ?? 0,
  partLabel: p.partLabel?.trim() ?? '',
  publishedAt: p.publishedAt ?? null,
  prevPublishedAt: p.prevPublishedAt ?? null,
  joined: p.joined ? { url: `/api/file?project=${p.id}&f=${encodeURIComponent(p.joined.file.replace(/\\/g, '/').split(`${p.id}/`).pop() ?? '')}`, duration: p.joined.duration, labels: p.joined.labels ?? p.joined.parts.map((n) => `Parte ${n}`), at: p.joined.at } : null,
});

/** Ids trazidos de outro computador (projetos/_novos.json): ganham o selo "Novo" na home. Fica fora do project.json para não alterar os projetos. */
function importedIds(): Set<string> {
  try {
    return new Set(JSON.parse(fs.readFileSync(path.join(studioDir(), '_novos.json'), 'utf8')) as string[]);
  } catch {
    return new Set();
  }
}

export function GET() {
  const novos = importedIds();
  return Response.json(
    listSummaries(summarize).map((s): ProjectSummary => ({
      ...s,
      isNew: novos.has(s.id),
      paused: projectJobs(s.id).some((x) => x.status === 'running' && !!x.pausedAt),
      covers: listCovers(s.id),
      doubts: peekProject(s.id)?.doubts?.length ?? 0,
      steps: projectSteps(peekProject(s.id), projectJobs(s.id)),
      job: (() => {
        const j = projectJobs(s.id).filter((x) => x.status === 'running').at(-1);
        return j ? { kind: j.kind, progress: j.progress, message: j.message, startedAt: j.startedAt } : null;
      })(),
    })),
  );
}

export async function POST(req: Request) {
  const { title, duplicateOf, series, part } = (await req.json().catch(() => ({}))) as { title?: string; duplicateOf?: string; series?: string; part?: number };
  if (duplicateOf) {
    try {
      return Response.json(duplicateProject(duplicateOf));
    } catch (e) {
      return new Response((e as Error).message, { status: 404 });
    }
  }
  const p = createProject(title?.trim() || 'Novo mangá');
  if (series?.trim()) {
    // parte nova dentro de uma obra: já nasce com o nome da série e o número da parte
    // herda voz, contexto e link de importação da parte anterior (a de maior número antes desta)
    const prev = listSummaries(summarize)
      .filter((x) => x.id !== p.id && x.seriesKey === seriesKey({ title: p.title, series }) && (!part || x.part < part))
      .sort((a, b) => b.part - a.part)[0];
    const src = prev && peekProject(prev.id);
    return Response.json(updateProject(p.id, (cur) => {
      if (src) Object.assign(cur, inheritFromPart(src));
      cur.series = series.trim();
      if (part && part > 0) cur.part = { number: Math.floor(part) };
    }));
  }
  return Response.json(p);
}
