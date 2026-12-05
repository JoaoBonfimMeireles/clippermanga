// Toca a música no navegador (com Range para o player de áudio).
import fs from 'node:fs';
import { readTracks, trackPath } from '@/lib/bgm';
import { fileStream } from '@/lib/file-stream';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const id = (await params).id;
  const t = readTracks().find((x) => x.id === id);
  if (!t) return new Response('Não encontrado', { status: 404 });
  const full = trackPath(t);
  let size: number;
  try {
    size = fs.statSync(full).size;
  } catch {
    return new Response('Arquivo sumiu', { status: 404 });
  }
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') ?? '');
  const start = m?.[1] ? Number(m[1]) : 0;
  const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m && (start > end || start >= size)) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  return new Response(fileStream(full, { start, end }), {
    status: m ? 206 : 200,
    headers: { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), ...(m ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) },
  });
}
