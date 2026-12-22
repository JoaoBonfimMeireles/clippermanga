import { createHash } from 'node:crypto';
import { deleteProject, peekProject, readProjectRaw, updateProject } from '@/lib/store';
import { cancelJob, projectJobs } from '@/lib/jobs';
import { renameProject, RenameError } from '@/lib/series';
import type { Doubt, StudioProject } from '@/lib/types';
import { dedupeImports, hasDuplicateImports, healTest } from '@/lib/cut-profiles';
import { logDoubtAnswers, logEdits } from '@/lib/learning';
import { mergeShots } from '@/lib/shots-merge';
import { forgetRemovedHooks, syncHookShots } from '@/lib/parts';
import { noteGaps } from '@/lib/gap-fill';
import { applyChapterLimit } from '@/lib/chapter-limit';
import { bgmVolumeFor } from '@/lib/bgm-default';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

/** Devolve o JSON como está no disco (sem parse + stringify) e responde 304 se o navegador já tem esta versão. */
export async function GET(req: Request, { params }: Ctx) {
  const pid = (await params).id;
  let r = readProjectRaw(pid);
  if (!r) return new Response('Não encontrado', { status: 404 });
  // conserta um teste que estacionou os próprios capítulos (reimportação com o teste ativo)
  const pk = peekProject(pid);
  // durante um download as duas cópias de um capítulo convivem até o fim (a nova substitui a antiga): limpar agora apagaria a nova
  const importing = projectJobs(pid).some((j) => j.kind === 'import' && j.status === 'running');
  const duplicated = !!pk && !importing && hasDuplicateImports(pk);
  if (pk && ((pk.test && pk.parked?.some((x) => pk.test!.chapters.includes(x.chapter))) || duplicated)) {
    updateProject(pid, (cur) => { healTest(cur); if (!importing) dedupeImports(cur); });
    r = readProjectRaw(pid) ?? r;
  }
  // volume da música: o padrão global pode ter mudado depois que esta obra foi gravada
  const saved = peekProject(pid)?.bgm;
  const volume = saved && bgmVolumeFor({ bgm: saved });
  const stale = !!saved && volume !== saved.volume;
  const etag = `"${createHash('sha1').update(r.version + (stale ? `:${volume}` : '')).digest('hex').slice(0, 16)}"`;
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-cache', etag };
  if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  if (!stale) return new Response(r.raw, { headers });
  const p = JSON.parse(r.raw) as StudioProject;
  return new Response(JSON.stringify({ ...p, bgm: { ...p.bgm, volume } }), { headers });
}

/** Salva o que o editor muda (título, contexto, formato, narração, linha do tempo). Páginas e render ficam com o servidor. */
export async function PUT(req: Request, { params }: Ctx) {
  const body = (await req.json()) as Partial<StudioProject> & { doubtAnswers?: (Doubt & { manual?: boolean })[]; changedIds?: string[]; removedIds?: string[] };
  try {
    const pid = (await params).id;
    // "Usar X capítulos": mexe nas páginas e na linha do tempo, então não pode ser durante um processo nem durante o teste
    if ('chapterLimit' in body) {
      if (projectJobs(pid).some((j) => j.status === 'running')) return new Response('Tem processo rodando neste projeto: espere terminar antes de mudar quantos capítulos usar.', { status: 409 });
      if (peekProject(pid)?.test) return new Response('Termine o modo teste antes de mudar quantos capítulos usar.', { status: 409 });
    }
    const p = updateProject(pid, (cur) => {
      if ('chapterLimit' in body) applyChapterLimit(cur, body.chapterLimit == null ? undefined : Number(body.chapterLimit));
      // a tela diz quais partes mudou: só essas valem; o resto fica como está no disco (um job pode ter mexido depois
      // que a tela carregou). Sem isso o salvamento desfazia o trabalho do job e anotava a diferença como correção sua.
      if (body.shots && Array.isArray(body.changedIds)) body.shots = mergeShots(cur.shots, body.shots, { changedIds: body.changedIds, removedIds: body.removedIds ?? [] });
      const shotsBefore = cur.shots;
      // anota o que o usuário mudou na linha do tempo (a IA aprende com isso depois do render)
      if (body.shots) {
        try {
          logEdits(pid, cur.shots, body.shots);
        } catch {
          /* log é só aprendizado */
        }
      }
      if (body.doubtAnswers) {
        try {
          logDoubtAnswers(pid, body.doubtAnswers);
        } catch {
          /* log é só aprendizado */
        }
      }
      // parte da série: só número e link vêm da tela (os ganchos vivem na linha do tempo, que um job pode ter mudado)
      if (body.part !== undefined) {
        const n = Math.floor(Number(body.part?.number));
        cur.part = body.part && n > 0 ? { ...cur.part, number: n, recapUrl: String(body.part.recapUrl ?? '').trim() || undefined } : undefined;
        if (cur.part) syncHookShots(cur);
        else cur.shots = cur.shots.filter((s) => !s.hook);
      }
      for (const k of ['title', 'context', 'format', 'narration', 'voice', 'subtitles', 'endSilence', 'endTalkPad', 'chapterContexts', 'shots', 'cutWords', 'bgm', 'targetMinutes', 'minMinutes', 'englishAudio', 'autoPaid', 'aiLevel', 'series', 'fullVideoUrl', 'doubts', 'lockedPages', 'lastImportUrl', 'ytTitle', 'publishedAt', 'partLabel', 'auto', 'holdBeforeEdit', 'publishAfterRender'] as const) {
        if (body[k] === undefined) continue;
        // guarda a data anterior para poder voltar (trocar de lugar com a atual = desfazer/refazer)
        if (k === 'publishedAt' && (body[k] || undefined) !== cur.publishedAt) cur.prevPublishedAt = cur.publishedAt;
        // string vazia = limpar o campo
        (cur as unknown as Record<string, unknown>)[k] = (k === 'ytTitle' || k === 'publishedAt' || k === 'partLabel' || k === 'aiLevel') && !body[k] ? undefined : body[k];
      }
      // gancho apagado na tela: o texto guardado sai junto (o render não pode recriar)
      if (body.shots) forgetRemovedHooks(cur, shotsBefore);
      // parte com fala apagada: a IA costura o roteiro em volta no próximo render
      if (body.shots) noteGaps(cur, shotsBefore, cur.shots);
    });
    return Response.json(p);
  } catch (e) {
    return new Response((e as Error).message, { status: 404 });
  }
}

/** Renomear geral: título, memória da série e arquivo do vídeo. */
export async function PATCH(req: Request, { params }: Ctx) {
  const { title } = (await req.json().catch(() => ({}))) as { title?: string };
  try {
    return Response.json(renameProject((await params).id, title ?? ''));
  } catch (e) {
    return new Response((e as Error).message, { status: e instanceof RenameError ? e.status : 500 });
  }
}

export async function DELETE(_: Request, { params }: Ctx) {
  const id = (await params).id;
  // para o que estiver rodando, senão o processo recria arquivos na pasta apagada
  const running = projectJobs(id).filter((j) => j.status === 'running');
  running.forEach((j) => cancelJob(j.id));
  if (running.length) await new Promise((r) => setTimeout(r, 1500));
  try {
    deleteProject(id);
  } catch (e) {
    return new Response((e as Error).message, { status: 500 });
  }
  return Response.json({ ok: true });
}
