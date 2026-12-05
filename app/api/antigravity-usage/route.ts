import { antigravityUsage } from '@/lib/antigravity-usage';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  const data = antigravityUsage();
  return Response.json(data, {
    headers: {
      'cache-control': 'no-store, no-cache, must-revalidate, max-age=0',
      'pragma': 'no-cache',
    },
  });
}
