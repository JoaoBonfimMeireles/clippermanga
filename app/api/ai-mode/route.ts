// GET /api/ai-mode: modo atual + quais IAs estão sem limite. POST { mode }: troca o modo.
import { claudeUsage } from '@/lib/claude-usage';
import { antigravityUsage } from '@/lib/antigravity-usage';
import { exhaustedByError, getAiMode, setAiMode, type AiMode } from '@/lib/ai-mode';

export const dynamic = 'force-dynamic';

function status() {
  const byError = exhaustedByError();
  const c = claudeUsage();
  const g = antigravityUsage();
  const full = (...v: (number | null | undefined)[]) => v.some((x) => x != null && x >= 100);
  return {
    mode: getAiMode(),
    claudeOut: byError.claude || full(c.fiveHour, c.sevenDay),
    googleOut: byError.google || full(g.fiveHour, g.last24h),
  };
}

export async function GET() {
  return Response.json(status(), { headers: { 'cache-control': 'no-store' } });
}

export async function POST(req: Request) {
  const { mode } = (await req.json().catch(() => ({}))) as { mode?: AiMode };
  if (mode !== 'default' && mode !== 'claude-only' && mode !== 'google-only') return Response.json({ error: 'modo inválido' }, { status: 400 });
  setAiMode(mode);
  return Response.json(status(), { headers: { 'cache-control': 'no-store' } });
}
