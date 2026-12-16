// Painel de nomes do editor: GET ?shot=<id> (nomes da parte, sugestões, dúvidas, elenco) · GET ?retrato=<chave> (imagem) · POST (aplica a escolha do dono).
import fs from 'node:fs';
import { readProject } from '@/lib/store';
import { ensurePortraits, portraitBank } from '@/lib/cast-sheet';
import { applyNamePick, nameReview, type NamePick } from '@/lib/name-review';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id;
  const p = readProject(id);
  if (!p) return new Response('Projeto não encontrado', { status: 404 });
  const url = new URL(req.url);
  const retrato = url.searchParams.get('retrato');
  if (retrato) {
    const hit = portraitBank(p).find((b) => b.key === retrato);
    if (!hit) return new Response('Sem retrato', { status: 404 });
    return new Response(new Uint8Array(fs.readFileSync(hit.file)), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=300' } });
  }
  await ensurePortraits(p).catch(() => 0); // retratos que faltam no banco da obra (uma vez por sessão)
  const r = nameReview(p, url.searchParams.get('shot') ?? '');
  if (!r) return new Response('Parte não encontrada', { status: 404 });
  return Response.json(r);
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id;
  const body = (await req.json()) as Partial<NamePick>;
  if (!body.from?.trim() || !body.to?.trim() || !body.shotId) return new Response('Faltou o nome antigo, o novo ou a parte', { status: 400 });
  const r = applyNamePick(id, { from: body.from, to: body.to, scope: body.scope === 'part' ? 'part' : 'chapter', shotId: body.shotId, shotIds: Array.isArray(body.shotIds) ? body.shotIds : [body.shotId], doubtText: body.doubtText, subject: !!body.subject });
  return Response.json(r);
}
