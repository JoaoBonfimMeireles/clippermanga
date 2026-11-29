// Retreino do modelo local: GET andamento; POST começa; DELETE cancela.
import { startTraining, stopTraining, trainState } from '@/lib/model-train';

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

export async function DELETE() {
  try {
    await stopTraining();
    return Response.json(trainState());
  } catch (e) {
    return new Response((e as Error).message, { status: 409 });
  }
}
