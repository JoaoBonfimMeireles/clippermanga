// GET: volume padrão da música de fundo (todas as obras). PUT { volume }: troca o padrão.
import { readBgmDefault, saveBgmDefault } from '@/lib/bgm-default';

export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json(readBgmDefault(), { headers: { 'cache-control': 'no-store' } });
}

export async function PUT(req: Request) {
  const { volume } = (await req.json().catch(() => ({}))) as { volume?: number };
  if (!Number.isFinite(volume)) return Response.json({ error: 'volume inválido' }, { status: 400 });
  return Response.json(saveBgmDefault(volume as number));
}
