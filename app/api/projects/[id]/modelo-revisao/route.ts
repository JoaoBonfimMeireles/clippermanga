// Revisão do que o modelo local mudou: lista (GET) e decisão do dono por recorte (POST). Ver lib/local-model.ts.
import { projectJobs } from '@/lib/jobs';
import { reviewAct, reviewList } from '@/lib/local-model';
import type { Rect } from '@/lib/types';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: Ctx) {
  try {
    return Response.json(reviewList((await params).id));
  } catch (e) {
    return new Response((e as Error).message, { status: 404 });
  }
}

export async function POST(req: Request, { params }: Ctx) {
  const id = (await params).id;
  const b = (await req.json().catch(() => ({}))) as { shotId?: string; action?: string; focus?: Rect };
  if (!b.shotId || !['ai', 'model', 'ok', 'set'].includes(b.action ?? '')) return new Response('Pedido inválido', { status: 400 });
  const busy = projectJobs(id).find((j) => j.status === 'running' && ['edit', 'check', 'model', 'modelUndo', 'render', 'polish', 'replicate', 'restyle', 'enforce', 'balloons', 'onepanel'].includes(j.kind));
  if (busy) return new Response(`Tem um processo rodando neste projeto (${busy.kind}): espere terminar antes de mexer nos cortes.`, { status: 409 });
  try {
    return Response.json({ verdict: reviewAct(id, b.shotId, b.action as 'ai' | 'model' | 'ok' | 'set', b.focus) });
  } catch (e) {
    return new Response((e as Error).message, { status: 400 });
  }
}
