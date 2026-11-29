// Manda o navegador para a tela de autorização do Google. ?de=<id do projeto> volta para a página Publicar dele.
import { authUrl } from '@/lib/youtube-upload';

export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  try {
    const from = new URL(req.url).searchParams.get('de') ?? '';
    const headers = new Headers({ location: authUrl() });
    if (/^[0-9a-f-]{36}$/.test(from)) headers.set('set-cookie', `yt-de=${from}; Path=/api/youtube; Max-Age=900; HttpOnly; SameSite=Lax`);
    return new Response(null, { status: 302, headers });
  } catch (e) {
    return new Response((e as Error).message, { status: 409 });
  }
}
