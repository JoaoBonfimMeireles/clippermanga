// Volta do Google depois de autorizar.
import { finishAuth } from '@/lib/youtube-upload';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const from = /(?:^|;\s*)yt-de=([0-9a-f-]{36})/.exec(req.headers.get('cookie') ?? '')?.[1];
  let error = q.get('error') ? 'Autorização cancelada no Google' : '';
  if (!error) {
    try {
      await finishAuth(q.get('code') ?? '', q.get('state') ?? '');
    } catch (e) {
      error = (e as Error).message;
    }
  }
  const to = `${from ? `/p/${from}/publicar` : '/'}?youtube=${encodeURIComponent(error || 'ok')}`;
  return new Response(null, { status: 302, headers: { location: to } });
}
