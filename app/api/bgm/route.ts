// Biblioteca de músicas de fundo: lista (GET) e baixa um ou mais links do YouTube (POST { url } ou { urls }).
// Resposta: { tracks: músicas baixadas, erros: [{ link, motivo }] }.
import { addTracks, readTracks } from '@/lib/bgm';

export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json(readTracks().sort((a, b) => b.addedAt.localeCompare(a.addedAt)));
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { url?: string; urls?: string };
  const links = `${body.url ?? ''}\n${body.urls ?? ''}`.split(/[\s,]+/).filter(Boolean);
  if (!links.length) return new Response('Cole pelo menos um link do YouTube', { status: 400 });
  return Response.json(await addTracks(links));
}
