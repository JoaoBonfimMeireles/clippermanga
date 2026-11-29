// Conta do YouTube: GET situação (sem segredos); POST salva as chaves do app no Google; DELETE desconecta o canal.
import { disconnect, saveKeys, youtubeStatus } from '@/lib/youtube-upload';

export const dynamic = 'force-dynamic';

/** Só aceita mudanças pedidas pela própria tela do app (outro site aberto no navegador não pode). */
const foreign = (req: Request) => {
  const origin = req.headers.get('origin');
  return !!origin && new URL(origin).host !== req.headers.get('host');
};

export function GET() {
  return Response.json(youtubeStatus());
}

export async function POST(req: Request) {
  if (foreign(req)) return new Response('Origem não permitida', { status: 403 });
  const b = (await req.json().catch(() => ({}))) as { clientId?: string; clientSecret?: string };
  try {
    saveKeys(String(b.clientId ?? '').trim(), String(b.clientSecret ?? '').trim());
    return Response.json(youtubeStatus());
  } catch (e) {
    return new Response((e as Error).message, { status: 400 });
  }
}

export function DELETE(req: Request) {
  if (foreign(req)) return new Response('Origem não permitida', { status: 403 });
  disconnect();
  return Response.json(youtubeStatus());
}
