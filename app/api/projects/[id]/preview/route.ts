// Preview da obra (home e publicação): GET lista; POST envia imagens (até 3 no total); DELETE ?f=<nome> tira uma.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runFfmpeg } from '@clipper/video-processing';
import { coverDir, listCovers, MAX_COVERS } from '@/lib/covers';
import { peekProject } from '@/lib/store';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const id = (await params).id;
  if (!peekProject(id)) return new Response('Projeto não encontrado', { status: 404 });
  return Response.json(listCovers(id));
}

export async function POST(req: Request, { params }: Ctx) {
  const id = (await params).id;
  if (!peekProject(id)) return new Response('Projeto não encontrado', { status: 404 });
  const files = (await req.formData()).getAll('files').filter((f): f is File => f instanceof File);
  const free = MAX_COVERS - listCovers(id).length;
  if (!files.length) return new Response('Nenhuma imagem', { status: 400 });
  if (files.length > free) return new Response(free ? `Cabem só mais ${free} imagem(ns): são no máximo ${MAX_COVERS}.` : `Já tem ${MAX_COVERS} imagens: tire uma antes.`, { status: 400 });
  const dir = coverDir(id);
  fs.mkdirSync(dir, { recursive: true });
  for (const [i, f] of files.entries()) {
    const name = `${Date.now()}-${i}-${randomUUID().slice(0, 6)}`;
    const tmp = path.join(dir, `${name}.upload`);
    fs.writeFileSync(tmp, Buffer.from(await f.arrayBuffer()));
    try {
      // reduz para no máximo 600x900: a home carrega rápido
      await runFfmpeg(['-y', '-i', tmp, '-vf', "scale='min(600,iw)':'min(900,ih)':force_original_aspect_ratio=decrease", '-frames:v', '1', '-q:v', '3', path.join(dir, `${name}.jpg`)]);
    } catch {
      return new Response(`Não consegui ler "${f.name}": envie uma imagem (JPG, PNG ou WebP).`, { status: 400 });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  return Response.json(listCovers(id));
}

export async function DELETE(req: Request, { params }: Ctx) {
  const id = (await params).id;
  const f = new URL(req.url).searchParams.get('f') ?? '';
  if (!listCovers(id).includes(f)) return new Response('Imagem não encontrada', { status: 404 });
  fs.rmSync(path.join(coverDir(id), f), { force: true });
  return Response.json(listCovers(id));
}
