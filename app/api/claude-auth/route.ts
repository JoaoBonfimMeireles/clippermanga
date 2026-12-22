// GET /api/claude-auth: status de login (via `claude auth status`) e uso de 5 h das contas Claude A e B.
// POST /api/claude-auth: alterna manualmente a conta ativa entre A e B.
// Aceita acesso apenas deste computador (localhost / loopback).
import { setActiveClaudeSlot, type ClaudeSlot } from '@/lib/claude-accounts';
import { getClaudeAuthOverview, isLocalRequest } from '@/lib/claude-auth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  if (!isLocalRequest(req)) {
    return Response.json({ error: 'Acesso permitido apenas deste computador' }, { status: 403 });
  }
  const url = new URL(req.url);
  const refresh = url.searchParams.get('refresh') === '1';
  const data = await getClaudeAuthOverview({ refresh });
  return Response.json(data, { headers: { 'cache-control': 'no-store' } });
}

export async function POST(req: Request) {
  if (!isLocalRequest(req, { requireSameOrigin: true })) {
    return Response.json({ error: 'Acesso permitido apenas deste computador' }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { activeSlot?: string };
  const slot: ClaudeSlot | null = body.activeSlot === 'a' || body.activeSlot === 'b' ? body.activeSlot : null;
  if (!slot) {
    return Response.json({ error: 'Conta inválida (use "a" ou "b")' }, { status: 400 });
  }
  setActiveClaudeSlot(slot);
  const data = await getClaudeAuthOverview({ refresh: false });
  return Response.json(data, { headers: { 'cache-control': 'no-store' } });
}
