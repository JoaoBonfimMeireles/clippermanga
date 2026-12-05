import fs from 'node:fs';
import path from 'node:path';
import { antigravityRecords, type AntigravityUsageRecord } from '@clipper/ai-providers';

export interface AntigravityUsageSummary {
  /** Percentual 0..100 de quanto da janela de 5 horas foi gasto na última hora */
  lastHour: number | null;
  /** Percentual 0..100 da janela de 5 horas já consumido */
  fiveHour: number | null;
  /** Timestamp ms em que a janela de 5 horas renova */
  fiveHourResetsAt: number | null;
  /** Percentual 0..100 do limite semanal gasto nas últimas 24 horas */
  last24h: number | null;
  sevenDay: number | null;
  /** Detalhes de tokens e chamadas para auditoria em tempo real */
  tokensLastHour: number;
  tokens5h: number;
  tokens24h: number;
  callsLastHour: number;
  calls5h: number;
  calls24h: number;
  model: string;
  updatedAt: number | null;
}

const FILE = path.join(process.cwd(), 'projetos', '_antigravity-usage.json');
const KEEP_MS = 8 * 24 * 3.6e6;

// Calibração real 1:1 aferida diretamente na interface oficial do Google Antigravity:
// Janela de 5 horas = ~54.000.000 tokens (540.000 tokens = 1%)
// Limite Semanal (7 dias) = ~200.000.000 tokens (2.000.000 tokens = 1%)
const TOKENS_PER_PERCENT_5H = 540_000;
const TOKENS_PER_PERCENT_WEEKLY = 2_000_000;

function load(): AntigravityUsageRecord[] {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}

export function antigravityUsage(): AntigravityUsageSummary {
  const now = Date.now();
  let samples = load();

  // Sincronizar com registros em memória
  try {
    const inMemory = antigravityRecords();
    const lastDiskAt = samples.at(-1)?.at ?? 0;
    const newRecords = inMemory.filter((r) => r.at > lastDiskAt);
    if (newRecords.length > 0) {
      samples = [...samples, ...newRecords].filter((s) => now - s.at < KEEP_MS);
      fs.writeFileSync(FILE, JSON.stringify(samples, null, 2));
    }
  } catch {
    /* fallback seguro para permissões */
  }

  const h1 = samples.filter((s) => s.at >= now - 3.6e6);
  const h5 = samples.filter((s) => s.at >= now - 5 * 3.6e6);
  const h24 = samples.filter((s) => s.at >= now - 24 * 3.6e6);

  const rawTokens = (list: AntigravityUsageRecord[]) =>
    list.reduce((acc, s) => acc + (s.inputTokens || 0) + (s.outputTokens || 0), 0);

  const tokensLastHour = rawTokens(h1);
  const tokens5h = rawTokens(h5);
  const tokens24h = rawTokens(h24);

  const earliestIn5h = h5.length > 0 ? h5[0].at : null;
  const fiveHourResetsAt = earliestIn5h ? earliestIn5h + 5 * 3.6e6 : null;

  const lastHourPct = Math.round((tokensLastHour / TOKENS_PER_PERCENT_5H) * 10) / 10;
  const fiveHourPct = Math.round((tokens5h / TOKENS_PER_PERCENT_5H) * 10) / 10;
  const last24hPct = Math.round((tokens24h / TOKENS_PER_PERCENT_WEEKLY) * 10) / 10;

  const lastSample = samples.at(-1);

  return {
    lastHour: Math.min(100, lastHourPct),
    fiveHour: Math.min(100, fiveHourPct),
    fiveHourResetsAt,
    last24h: Math.min(100, last24hPct),
    sevenDay: Math.min(100, last24hPct),
    tokensLastHour,
    tokens5h,
    tokens24h,
    callsLastHour: h1.length,
    calls5h: h5.length,
    calls24h: h24.length,
    model: lastSample?.model || 'gemini-4-hydrogen-low',
    updatedAt: lastSample?.at ?? null,
  };
}
