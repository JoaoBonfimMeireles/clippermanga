// Apaga uma música da biblioteca (os projetos que a usavam ficam sem som de fundo).
import { removeTrack } from '@/lib/bgm';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(_: Request, { params }: Ctx) {
  try {
    removeTrack((await params).id);
    return Response.json({ ok: true });
  } catch (e) {
    return new Response((e as Error).message, { status: 404 });
  }
}
