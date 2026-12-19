// Retreino do modelo local: GET andamento; POST começa; DELETE cancela.
import { holdTraining, startTraining, stopTraining, trainState } from '@/lib/model-train';

export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json(trainState());
}

export function POST() {
  try {
    return Response.json(startTraining());
  } catch (e) {
    return new Response((e as Error).message, { status: 409 });
  }
}

export async function PATCH(req: Request) {
  try {
    const { paused } = (await req.json()) as { paused?: boolean };
    await holdTraining(!!paused);
    return Response.json(trainState());
  } catch (e) {
    return new Response((e as Error).message, { status: 409 });
  }
}

export async function DELETE() {
  try {
    await stopTraining();
    return Response.json(trainState());
  } catch (e) {
    return new Response((e as Error).message, { status: 409 });
  }
}
