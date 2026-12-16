// Modo de IA escolhido no header: quem faz o quê quando uma das duas assinaturas (Claude / Google Antigravity) acaba.
//   default     — padrão: Google (Gemini) lê as imagens; Claude faz roteiro, validação e o resto.
//   claude-only — Google sem limite: tudo vai para o Claude (leitura das páginas e roteiro com Sonnet).
//   google-only — Claude sem limite: tudo vai para o Google (texto/roteiro com o Gemini equiparado ao Sonnet).
// O modo fica em disco (projetos/.ai-mode.json) para valer em qualquer job e sobreviver a reinícios.
// Nunca troca sozinho: o header só avisa em vermelho que acabou o limite e quem decide é o usuário.
import fs from 'node:fs';
import path from 'node:path';

export type AiMode = 'default' | 'claude-only' | 'google-only';
export type AiProviderKey = 'claude' | 'google';

interface State {
  mode: AiMode;
  /** Quando cada IA bateu no limite (ms). Vale por EXHAUST_TTL_MS ou até uma chamada dela dar certo. */
  exhausted: Partial<Record<AiProviderKey, number>>;
}

const FILE = path.join(process.cwd(), 'projetos', '.ai-mode.json');
const EXHAUST_TTL_MS = 20 * 60_000;

function read(): State {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const mode: AiMode = j.mode === 'claude-only' || j.mode === 'google-only' ? j.mode : 'default';
    return { mode, exhausted: j.exhausted && typeof j.exhausted === 'object' ? j.exhausted : {} };
  } catch {
    return { mode: 'default', exhausted: {} };
  }
}

function write(s: State) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(s));
  } catch {
    /* sem permissão de escrita: segue com o que estava */
  }
}

export const getAiMode = (): AiMode => read().mode;

export function setAiMode(mode: AiMode) {
  write({ ...read(), mode });
}

/** Chamada a uma IA falhou por limite: o header fica vermelho. */
export function markExhausted(p: AiProviderKey) {
  const s = read();
  s.exhausted[p] = Date.now();
  write(s);
}

/** Chamada deu certo: o limite dela voltou. */
export function markWorking(p: AiProviderKey) {
  const s = read();
  if (s.exhausted[p] == null) return;
  delete s.exhausted[p];
  write(s);
}

/** IAs com limite esgotado agora (por erro recente de limite). */
export function exhaustedByError(): Record<AiProviderKey, boolean> {
  const { exhausted } = read();
  const now = Date.now();
  return {
    claude: exhausted.claude != null && now - exhausted.claude < EXHAUST_TTL_MS,
    google: exhausted.google != null && now - exhausted.google < EXHAUST_TTL_MS,
  };
}
