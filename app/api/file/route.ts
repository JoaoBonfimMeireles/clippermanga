// Serve páginas do projeto (?project=<id>&f=pages/...) e o último vídeo (?project=<id>&video=1), com Range.
// &w=<px>: miniatura JPEG com essa largura (gerada uma vez e guardada em .progress/thumbs) para listas e linhas do tempo,
// que antes baixavam a página inteira (tiras de webtoon com vários MB) para mostrar 100 px.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isInside } from '@clipper/shared/server';
import { runFfmpeg } from '@clipper/video-processing';
import { projectDir, peekProject } from '@/lib/store';
import { fileStream } from '@/lib/file-stream';
import { shownPage } from '@/lib/balloons';

export const dynamic = 'force-dynamic';

const TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.mp4': 'video/mp4' };
const THUMB_WIDTHS = [96, 160, 240, 320, 480];
const pendingThumbs = new Map<string, Promise<void>>();

/** Pasta das miniaturas do projeto. No Windows uma pasta apagada pela metade (arquivo ainda aberto) fica "pendente" e recusa tudo (EPERM): usa outra. */
function thumbsDir(dir: string): string {
  for (const name of ['thumbs', 'thumbs2', 'thumbs3']) {
    const d = path.join(dir, '.progress', name);
    try {
      fs.mkdirSync(d, { recursive: true });
      fs.accessSync(d, fs.constants.W_OK);
      fs.readdirSync(d);
      return d;
    } catch {
      /* tenta a próxima */
    }
  }
  return path.join(dir, '.progress', 'thumbs');
}

/** Miniatura em cache (largura fixa, altura proporcional, no máx. 4x a largura para tiras muito longas). */
async function thumbOf(dir: string, full: string, w: number): Promise<string> {
  const st = fs.statSync(full);
  const key = createHash('sha1').update(`${path.relative(dir, full)}|${st.size}|${st.mtimeMs}|${w}`).digest('hex').slice(0, 20);
  const out = path.join(thumbsDir(dir), `${key}.jpg`);
  if (fs.existsSync(out)) return out;
  if (!pendingThumbs.has(out)) {
    const job = (async () => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = `${out}.${process.pid}.tmp.jpg`;
      // corta o topo da tira (a miniatura é sempre object-cover) para não gerar imagens enormes
      await runFfmpeg(['-i', full, '-vf', `scale=${w}:-2:flags=bilinear,crop=iw:'min(ih,iw*4)':0:0`, '-frames:v', '1', '-q:v', '5', tmp]);
      fs.renameSync(tmp, out);
    })().finally(() => pendingThumbs.delete(out));
    pendingThumbs.set(out, job);
  }
  await pendingThumbs.get(out);
  return out;
}

/** Recorte da página (frações x0,y0,x1,y1) já na largura pedida, em cache: o modal de dúvidas baixava a tira inteira (vários MB) para cada miniatura. */
async function cropOf(dir: string, full: string, crop: number[], w: number): Promise<string> {
  const st = fs.statSync(full);
  const key = createHash('sha1').update(`${path.relative(dir, full)}|${st.size}|${st.mtimeMs}|${crop.map((n) => n.toFixed(4)).join(',')}|${w}`).digest('hex').slice(0, 20);
  const out = path.join(thumbsDir(dir), `c${key}.jpg`);
  if (fs.existsSync(out)) return out;
  if (!pendingThumbs.has(out)) {
    const job = (async () => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = `${out}.${process.pid}.tmp.jpg`;
      const [x0, y0, x1, y1] = crop;
      await runFfmpeg(['-i', full, '-vf', `crop=iw*${(x1 - x0).toFixed(5)}:ih*${(y1 - y0).toFixed(5)}:iw*${x0.toFixed(5)}:ih*${y0.toFixed(5)},scale='min(${w},iw)':-2:flags=bilinear`, '-frames:v', '1', '-q:v', '4', tmp]);
      fs.renameSync(tmp, out);
    })().finally(() => pendingThumbs.delete(out));
    pendingThumbs.set(out, job);
  }
  await pendingThumbs.get(out);
  return out;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get('project') ?? '';
  const isVideo = url.searchParams.has('video');
  let full = '';
  if (isVideo) full = peekProject(id)?.lastRender?.file ?? '';
  else {
    const dir = projectDir(id);
    full = path.resolve(dir, url.searchParams.get('f') ?? '');
    if (!isInside(dir, full)) full = '';
    // páginas: mostra a cópia com os balões em branco, quando já existe (&original=1 mostra a página como veio)
    else if (/^pages\//.test(url.searchParams.get('f') ?? '') && !url.searchParams.has('original')) full = shownPage(id, url.searchParams.get('f')!);
  }
  let st: fs.Stats | null = null;
  try {
    st = full ? fs.statSync(full) : null;
  } catch {
    st = null;
  }
  if (!st?.isFile()) return new Response('Não encontrado', { status: 404 });

  // recorte (&crop=x0,y0,x1,y1 em frações da página, &w=largura): só para imagens das páginas
  let cropErr = '';
  const crop = (url.searchParams.get('crop') ?? '').split(',').map(Number);
  if (!isVideo && crop.length === 4 && crop.every((n) => Number.isFinite(n)) && crop[2] > crop[0] && crop[3] > crop[1] && /\.(jpe?g|png|webp)$/i.test(full)) {
    const c = crop.map((n) => Math.min(1, Math.max(0, n)));
    const cw = Math.min(1200, Math.max(120, Math.round(Number(url.searchParams.get('w')) || 480)));
    try {
      full = await cropOf(projectDir(id), full, c, cw);
      st = fs.statSync(full);
    } catch (e) {
      cropErr = (e as Error).message.replace(/[^ -~]/g, ' ').slice(0, 300);
      /* sem ffmpeg: serve a página inteira */
    }
  }
  // miniatura: só para imagens das páginas
  const w = crop.length === 4 && /[\/]thumbs\d*[\/]c[0-9a-f]+\.jpg$/.test(full) ? 0 : Number(url.searchParams.get('w'));
  if (!isVideo && w > 0 && /\.(jpe?g|png|webp)$/i.test(full)) {
    const width = THUMB_WIDTHS.find((x) => x >= w) ?? THUMB_WIDTHS[THUMB_WIDTHS.length - 1];
    try {
      full = await thumbOf(projectDir(id), full, width);
      st = fs.statSync(full);
    } catch {
      /* sem ffmpeg/imagem estranha: serve a original */
    }
  }

  const size = st.size;
  // páginas (pages/<pasta nova por importação>/) e miniaturas nunca mudam no mesmo caminho: cache longo.
  // O resto (ex.: publish/refs/ref_1.jpg, sobrescrito) revalida pelo ETag. O vídeo já vem com &v=<data do render>.
  const immutable = !isVideo && url.searchParams.has('original');
  const etag = `"${size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  const headers: Record<string, string> = {
    'content-type': TYPES[path.extname(full).toLowerCase()] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': immutable ? 'private, max-age=31536000, immutable' : isVideo ? 'private, max-age=3600' : 'private, no-cache',
    etag,
    ...(cropErr ? { 'x-crop-error': cropErr } : {}),
    'last-modified': st.mtime.toUTCString(),
  };
  if (url.searchParams.has('download')) headers['content-disposition'] = `attachment; filename="${encodeURIComponent(path.basename(full))}"`;
  const range = req.headers.get('range');
  if (!range && req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  const m = /bytes=(\d*)-(\d*)/.exec(range ?? '');
  if (m) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    return new Response(fileStream(full, { start, end }), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } });
  }
  return new Response(fileStream(full), { headers: { ...headers, 'content-length': String(size) } });
}
