import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppSettings, LLMRole } from '@clipper/shared';
import { getEnvValue, runProcess } from '@clipper/shared/server';

export interface LLMImage {
  mimeType: 'image/jpeg' | 'image/png';
  base64: string;
}

export interface LLMRequest {
  system: string;
  prompt: string;
  images?: LLMImage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Porte da tarefa, para o Claude Code: small = Haiku, manager = Opus, vazio = o modelo configurado (ou readModel). */
  tier?: 'small' | 'manager';
  /** Modelo pedido para esta leitura de páginas quando não há tier (ex.: 'sonnet'). */
  readModel?: string;
  /** Identificador da conta do Claude (ex.: 'a' | 'b') para separar limites e estado de login. */
  claudeSlot?: string;
  /** Pasta CLAUDE_CONFIG_DIR para esta chamada (null = usa o login padrão do sistema, removendo CLAUDE_CONFIG_DIR). */
  claudeConfigDir?: string | null;
}

export interface LLMUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

/** Uma chamada concluída: o worker grava no banco, por job e etapa. */
export interface LLMUsageEvent {
  provider: string;
  model: string;
  /** Entrada total, incluindo o que veio do cache. */
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  free: boolean;
  /** false quando o provedor não devolveu a contagem de tokens. */
  measured: boolean;
}

/** O worker roda um job por vez: um ouvinte global basta para atribuir cada chamada ao job atual. */
let usageListener: ((e: LLMUsageEvent) => void) | null = null;
export function setLLMUsageListener(fn: ((e: LLMUsageEvent) => void) | null): void {
  usageListener = fn;
}

function reportUsage(p: LLMProvider, u: { inputTokens: number; cacheReadTokens?: number; outputTokens: number; model?: string; costUsd?: number }): void {
  p.usage.calls++;
  p.usage.inputTokens += u.inputTokens;
  p.usage.outputTokens += u.outputTokens;
  if (!usageListener) return;
  const model = u.model || p.model;
  const one = { calls: 1, inputTokens: u.inputTokens, outputTokens: u.outputTokens };
  try {
    usageListener({
      provider: p.name,
      model,
      inputTokens: u.inputTokens,
      cacheReadTokens: u.cacheReadTokens ?? 0,
      outputTokens: u.outputTokens,
      costUsd: u.costUsd ?? estimateCostUsd(model, one),
      free: p.free,
      measured: u.inputTokens + u.outputTokens > 0,
    });
  } catch {
    /* registrar uso nunca derruba a chamada */
  }
}

export interface LLMProvider {
  name: string;
  model: string;
  supportsImages: boolean;
  /** Tamanho máximo de transcrição por chamada (caracteres); acima disso o texto é dividido. */
  maxPromptChars: number;
  /** true quando as chamadas não geram cobrança (plano gratuito / modelo local). */
  free: boolean;
  usage: LLMUsage;
  /** Avisos operacionais (ex.: troca para o modelo reserva) — o pipeline registra nos logs do job. */
  onNotice?: (msg: string) => void;
  complete(req: LLMRequest): Promise<string>;
}

const TIMEOUT_MS = 5 * 60_000;
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

function withTimeout(signal?: AbortSignal): AbortSignal {
  const t = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, t]) : t;
}

class HttpError extends Error {
  constructor(
    public status: number,
    public body: string,
    host: string,
  ) {
    super(`HTTP ${status} de ${host}: ${body.slice(0, 400)}`);
  }
}

async function postJson(url: string, body: unknown, headers: Record<string, string>, signal?: AbortSignal): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: withTimeout(signal),
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, text, new URL(url).host);
  return JSON.parse(text);
}

/** Preço público por 1M tokens (US$) — usado só para estimar custo nos logs. Saída inclui "thinking". */
const GEMINI_PRICES: { match: RegExp; input: number; output: number }[] = [
  { match: /claude-opus-5-5/i, input: 4.0, output: 20.0 },
  { match: /claude-opus/i, input: 5.0, output: 25.0 },
  { match: /claude-sonnet/i, input: 2.0, output: 10.0 },
  { match: /claude-haiku-5/i, input: 0.1, output: 0.5 },
  { match: /claude-fable/i, input: 10.0, output: 50.0 },
  { match: /pro/i, input: 2.0, output: 12.0 },
  { match: /3\.[68]-flash/i, input: 0.75, output: 3.75 },
  { match: /flash-lite/i, input: 0.25, output: 1.5 },
  { match: /3-flash/i, input: 0.5, output: 3.0 },
  { match: /flash/i, input: 0.3, output: 2.5 },
];

export function estimateCostUsd(model: string, usage: LLMUsage): number {
  const p = GEMINI_PRICES.find((x) => x.match.test(model));
  if (!p) return 0;
  return (usage.inputTokens * p.input + usage.outputTokens * p.output) / 1e6;
}

/** No plano gratuito, todas as instâncias compartilham o mesmo ritmo (o limite é por projeto/minuto). */
let lastGeminiCall = 0;
/** Modelos cuja cota DIÁRIA acabou hoje (vale para todos os jobs até a virada do dia). */
const exhaustedToday = new Map<string, string>();
const today = () => new Date().toISOString().slice(0, 10);
const isExhausted = (model: string) => exhaustedToday.get(model) === today();

class GeminiProvider implements LLMProvider {
  name = 'gemini';
  supportsImages = true;
  maxPromptChars = 600_000;
  usage: LLMUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  private thinkingSupported = true;
  onNotice?: (msg: string) => void;

  constructor(
    public model: string,
    private apiKey: string,
    public free: boolean,
    /** Nível de raciocínio do Gemini 3: alto para escolher cortes, baixo para tarefas rápidas. */
    private thinkingLevel: 'low' | 'high',
    /** Modelo usado quando a cota diária do principal acaba (ex.: Flash-Lite, que tem cota própria). */
    private fallbackModel = '',
  ) {
    if (isExhausted(model) && fallbackModel && !isExhausted(fallbackModel)) this.model = fallbackModel;
  }

  async complete(req: LLMRequest): Promise<string> {
    const parts: any[] = (req.images ?? []).map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } }));
    parts.push({ text: req.prompt });
    const isGemini3 = /gemini-3/i.test(this.model);
    const generationConfig: Record<string, unknown> = {
      responseMimeType: 'application/json',
      maxOutputTokens: req.maxTokens ?? 32768,
    };
    // Gemini 3: o Google recomenda manter a temperatura padrão (1.0); valores baixos causam repetição.
    if (!isGemini3) generationConfig.temperature = req.temperature ?? 0.4;
    if (isGemini3 && this.thinkingSupported) generationConfig.thinkingConfig = { thinkingLevel: this.thinkingLevel };

    const urlFor = () => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const body = { systemInstruction: { parts: [{ text: req.system }] }, contents: [{ role: 'user', parts }], generationConfig };

    const maxAttempts = this.free ? 6 : 4;
    for (let attempt = 1; ; attempt++) {
      if (this.free) {
        // ~8 chamadas/min: fica abaixo do limite por minuto do plano gratuito
        const wait = lastGeminiCall + 7500 - Date.now();
        if (wait > 0) await sleep(wait, req.signal);
        lastGeminiCall = Date.now();
      }
      try {
        const json = await postJson(urlFor(), body, { 'x-goog-api-key': this.apiKey }, req.signal);
        const um = json.usageMetadata ?? {};
        reportUsage(this, {
          inputTokens: um.promptTokenCount ?? 0,
          cacheReadTokens: um.cachedContentTokenCount ?? 0,
          outputTokens: (um.candidatesTokenCount ?? 0) + (um.thoughtsTokenCount ?? 0),
        });
        const cand = json.candidates?.[0];
        const text = cand?.content?.parts?.filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join('') ?? '';
        if (!text) throw new Error(`Gemini sem resposta (${cand?.finishReason ?? json.promptFeedback?.blockReason ?? 'desconhecido'})`);
        return text;
      } catch (e) {
        if (req.signal?.aborted) throw e;
        if (e instanceof HttpError) {
          // Modelo sem suporte a thinkingLevel: repete sem o parâmetro
          if (e.status === 400 && /thinking/i.test(e.body) && this.thinkingSupported) {
            this.thinkingSupported = false;
            delete generationConfig.thinkingConfig;
            continue;
          }
          // Cota DIÁRIA esgotada: não adianta esperar minutos. Troca para o reserva ou falha na hora.
          if (e.status === 429 && /PerDay/i.test(e.body)) {
            exhaustedToday.set(this.model, today());
            if (this.fallbackModel && this.model !== this.fallbackModel && !isExhausted(this.fallbackModel)) {
              this.onNotice?.(`Cota diária de ${this.model} esgotada; usando o modelo reserva ${this.fallbackModel}`);
              this.model = this.fallbackModel;
              this.thinkingSupported = true;
              generationConfig.thinkingConfig = isGemini3 ? { thinkingLevel: this.thinkingLevel } : undefined;
              continue;
            }
            const secs = Number(/"retryDelay"\s*:\s*"(\d+)/.exec(e.body)?.[1] ?? 0);
            const when = secs ? ` (libera em ~${secs >= 3600 ? `${(secs / 3600).toFixed(1)} h` : `${Math.ceil(secs / 60)} min`})` : '';
            throw new Error(`Cota diária gratuita do Gemini esgotada para ${this.model}${when}. Ative o faturamento (plano "Pago") ou configure um modelo reserva.`);
          }
          const retryable = e.status === 429 || e.status >= 500;
          if (retryable && attempt < maxAttempts) {
            await sleep(retryDelayMs(e.body) ?? Math.min(60_000, 4000 * 2 ** (attempt - 1)), req.signal);
            continue;
          }
          if (e.status === 429) {
            throw new Error(
              this.free
                ? 'Limite do plano gratuito do Gemini atingido (por minuto ou por dia). Aguarde, ou ative o faturamento e mude o plano para "Pago" nas Configurações.'
                : `Limite de requisições do Gemini atingido: ${e.message}`,
            );
          }
          if (e.status === 404) throw new Error(`Modelo "${this.model}" não encontrado ou desativado. Use "Listar modelos" nas Configurações.`);
          if (e.status === 403 || e.status === 401) throw new Error(`Chave do Gemini recusada (${e.status}). Verifique a GEMINI_API_KEY.`);
        } else if (attempt < maxAttempts && (e instanceof TypeError || /fetch failed|ECONNRESET|ETIMEDOUT|socket|network|timeout/i.test(String((e as Error)?.message)))) {
          // Queda de rede / timeout: tenta de novo em vez de cair direto no plano heurístico
          await sleep(Math.min(30_000, 3000 * 2 ** (attempt - 1)), req.signal);
          continue;
        }
        throw e;
      }
    }
  }
}

/** Lê o "retryDelay" (ex.: "17s") que a API do Google devolve em erros 429. */
function retryDelayMs(body: string): number | null {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  return m ? Math.min(90_000, Math.ceil(Number(m[1]) * 1000) + 500) : null;
}

type AnthropicEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * Claude via Messages API com streaming (SSE): respostas longas com raciocínio não estouram o tempo
 * limite de cabeçalhos do fetch. Pensamento adaptativo sempre ligado; a profundidade vem do `effort`.
 */
class AnthropicProvider implements LLMProvider {
  name = 'anthropic';
  supportsImages = true;
  maxPromptChars = 600_000;
  free = false;
  usage: LLMUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  onNotice?: (msg: string) => void;
  constructor(
    public model: string,
    private apiKey: string,
    private effort: AnthropicEffort,
  ) {}
  async complete(req: LLMRequest): Promise<string> {
    const content: any[] = (req.images ?? []).map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.base64 } }));
    content.push({ type: 'text', text: req.prompt });
    // Fallback no servidor (Opus/Sonnet 5.5): se o modelo recusar por política, outro modelo responde na mesma chamada
    const fallback = /claude-(opus-5|sonnet-5-5|fable)/i.test(this.model);
    const body = {
      model: this.model,
      max_tokens: req.maxTokens && req.maxTokens > 4000 ? req.maxTokens : 32000,
      stream: true,
      thinking: { type: 'adaptive' },
      output_config: { effort: this.effort },
      system: req.system,
      messages: [{ role: 'user', content }],
      ...(fallback ? { fallbacks: 'default' } : {}),
    };
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-api-key': this.apiKey,
      'anthropic-version': '2023-06-01',
      ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
    };
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.streamOnce(body, headers, req.signal);
      } catch (e) {
        if (req.signal?.aborted) throw e;
        const status = e instanceof HttpError ? e.status : 0;
        // 429 (limite), 529 (sobrecarga), 5xx e falhas de rede: espera e tenta de novo
        const retryable = status === 429 || status === 529 || status >= 500 || (!status && /fetch failed|network|ECONNRESET|terminated/i.test(String((e as Error).message)));
        if (!retryable || attempt >= 4) throw e;
        const wait = 5000 * attempt * attempt;
        this.onNotice?.(`Claude ${status || 'rede'}: tentando de novo em ${Math.round(wait / 1000)}s (${attempt}/3)`);
        await sleep(wait, req.signal);
      }
    }
  }

  private async streamOnce(body: unknown, headers: Record<string, string>, signal?: AbortSignal): Promise<string> {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20 * 60_000)]) : AbortSignal.timeout(20 * 60_000),
    });
    if (!res.ok || !res.body) throw new HttpError(res.status, await res.text(), 'api.anthropic.com');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let text = '';
    let stop = '';
    let refusal = '';
    let inTok = 0;
    let cacheTok = 0;
    let outTok = 0;
    let model = '';
    const handle = (ev: any) => {
      switch (ev.type) {
        case 'message_start':
          cacheTok += ev.message?.usage?.cache_read_input_tokens ?? 0;
          inTok += (ev.message?.usage?.input_tokens ?? 0) + (ev.message?.usage?.cache_read_input_tokens ?? 0) + (ev.message?.usage?.cache_creation_input_tokens ?? 0);
          // Com fallback no servidor, quem respondeu pode ser outro modelo
          model = ev.message?.model ?? model;
          break;
        case 'content_block_delta':
          if (ev.delta?.type === 'text_delta') text += ev.delta.text;
          break;
        case 'message_delta':
          stop = ev.delta?.stop_reason ?? stop;
          if (ev.delta?.stop_details?.category) refusal = ev.delta.stop_details.category;
          outTok = ev.usage?.output_tokens ?? outTok;
          break;
        case 'error':
          throw new HttpError(ev.error?.type === 'overloaded_error' ? 529 : 500, JSON.stringify(ev.error), 'api.anthropic.com');
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line.startsWith('data:')) handle(JSON.parse(line.slice(5)));
      }
    }
    reportUsage(this, { inputTokens: inTok, cacheReadTokens: cacheTok, outputTokens: outTok, model });
    if (stop === 'refusal') throw new Error(`Claude recusou o pedido${refusal ? ` (${refusal})` : ''}`);
    if (stop === 'max_tokens' && !text.trim().endsWith('}')) throw new Error('Resposta do Claude cortada (limite de tokens)');
    if (!text) throw new Error('Claude sem resposta');
    return text;
  }
}

class OllamaProvider implements LLMProvider {
  name = 'ollama';
  maxPromptChars = 24_000; // modelos locais costumam ter contexto de 8k tokens
  free = true;
  usage: LLMUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  supportsImages: boolean;
  constructor(
    public model: string,
    private baseUrl: string,
  ) {
    this.supportsImages = /llava|vision|gemma3|qwen2\.5vl|qwen2-vl|minicpm-v|moondream/i.test(model);
  }
  async complete(req: LLMRequest): Promise<string> {
    const json = await postJson(
      `${this.baseUrl.replace(/\/+$/, '')}/api/chat`,
      {
        model: this.model,
        stream: false,
        format: 'json',
        options: { temperature: req.temperature ?? 0.4, num_ctx: 8192 },
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.prompt, ...(this.supportsImages && req.images?.length ? { images: req.images.map((i) => i.base64) } : {}) },
        ],
      },
      {},
      req.signal,
    );
    reportUsage(this, { inputTokens: json.prompt_eval_count ?? 0, outputTokens: json.eval_count ?? 0, costUsd: 0 });
    const text = json.message?.content ?? '';
    if (!text) throw new Error('Ollama sem resposta');
    return text;
  }
}

/** Quanto das janelas do plano do Claude já foi usado (fração 0..1), como o CLI informou na última chamada. */
export interface ClaudeLimits {
  at: number;
  fiveHour?: number;
  sevenDay?: number;
  fiveHourResetsAt?: number;
  sevenDayResetsAt?: number;
}
// No globalThis: o Next carrega este módulo uma vez por rota, e quem lê (cabeçalho) não é quem grava (jobs)
const gLimits = globalThis as unknown as {
  __claudeLimits?: ClaudeLimits;
  __claudeLimitsBySlot?: Record<string, ClaudeLimits>;
  __claudeAuthErrorListener?: ((slot?: string) => void) | null;
};
export function claudeLimits(): ClaudeLimits | null {
  return gLimits.__claudeLimits ?? null;
}
export function claudeLimitsFor(slot: string): ClaudeLimits | null {
  return gLimits.__claudeLimitsBySlot?.[slot] ?? null;
}
/** Medição completa vinda do `/usage` (lib/claude-live-usage.ts). `active`: é a conta em uso, então vale também para a pausa automática. */
export function setClaudeLimits(slot: string, l: ClaudeLimits, active: boolean): void {
  (gLimits.__claudeLimitsBySlot ??= {})[slot] = l;
  if (active) gLimits.__claudeLimits = l;
}
export function setClaudeAuthErrorListener(fn: ((slot?: string) => void) | null): void {
  gLimits.__claudeAuthErrorListener = fn;
}

type RateInfo = { rateLimitType?: string; utilization?: number; resetsAt?: number };
/**
 * Evento rate_limit_event do CLI: resetsAt em segundos; utilization nem sempre vem (aí mantém o último valor, mas só dentro da MESMA
 * janela: com janela nova, os 95% da antiga pausavam a leitura por mais 5 h com o limite recém-renovado).
 */
export function mergeClaudeLimits(prev: ClaudeLimits | undefined, info: RateInfo, key: 'fiveHour' | 'sevenDay', now = Date.now()): ClaudeLimits {
  const next: ClaudeLimits = { ...prev, at: now };
  const reset = typeof info.resetsAt === 'number' ? info.resetsAt * 1000 : undefined;
  const old = prev?.[`${key}ResetsAt`];
  if (typeof info.utilization === 'number') next[key] = info.utilization;
  else if (old != null && (now >= old || (reset != null && reset > old + 60_000))) delete next[key];
  if (reset != null) next[`${key}ResetsAt`] = reset;
  return next;
}
function noteClaudeLimits(info: RateInfo | undefined, slot?: string): void {
  const key = info?.rateLimitType === 'five_hour' ? 'fiveHour' : info?.rateLimitType === 'seven_day' ? 'sevenDay' : null;
  if (!info || !key) return;
  const merge = (prev?: ClaudeLimits) => mergeClaudeLimits(prev, info, key);
  gLimits.__claudeLimits = merge(gLimits.__claudeLimits);
  if (slot) {
    gLimits.__claudeLimitsBySlot ??= {};
    gLimits.__claudeLimitsBySlot[slot] = merge(gLimits.__claudeLimitsBySlot[slot]);
  }
}

/** Limite de uso da assinatura (o CLI devolve isso como texto do resultado ou no stderr). */
const USAGE_LIMIT_RE = /usage limit|limit reached|limit will reset|rate limit|5-hour limit|weekly limit|out of extra usage/i;
const CLAUDE_CODE_TIMEOUT_MS = 10 * 60_000;

/**
 * Executável do Claude Code: CLAUDE_CLI_PATH (.env.local) → "claude" no PATH → cópia que vem com o app desktop.
 * Arquivos .cmd não rodam sem shell; por isso só .exe (ou binário sem extensão fora do Windows).
 */
export function resolveClaudeCli(): string | null {
  const custom = getEnvValue('CLAUDE_CLI_PATH');
  if (custom) return fs.existsSync(custom) ? custom : null;
  const win = process.platform === 'win32';
  const names = win ? ['claude.exe'] : ['claude'];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const n of names) {
      const f = path.join(dir.replace(/^"|"$/g, ''), n);
      if (dir && fs.existsSync(f)) return f;
    }
  }
  const candidates = [path.join(os.homedir(), '.local', 'bin', names[0])];
  // App desktop: %LOCALAPPDATA%\Claude-Data\<pacote>\claude-code\<versão>\<hash>\claude.exe (a mais nova)
  const base = win && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Claude-Data') : null;
  if (base && fs.existsSync(base)) {
    const found: { file: string; mtime: number }[] = [];
    for (const pkg of fs.readdirSync(base)) {
      const cc = path.join(base, pkg, 'claude-code');
      if (!fs.existsSync(cc)) continue;
      for (const ver of fs.readdirSync(cc)) {
        const vdir = path.join(cc, ver);
        if (!fs.statSync(vdir).isDirectory()) continue;
        for (const h of fs.readdirSync(vdir)) {
          const f = path.join(vdir, h, 'claude.exe');
          if (fs.existsSync(f)) found.push({ file: f, mtime: fs.statSync(f).mtimeMs });
        }
      }
    }
    candidates.push(...found.sort((a, b) => b.mtime - a.mtime).map((x) => x.file));
  }
  return candidates.find((f) => fs.existsSync(f)) ?? null;
}

/**
 * Claude pela ASSINATURA do usuário (Pro/Max), via Claude Code CLI em modo não interativo.
 * Sem custo por token: consome o limite do plano. Só a ferramenta Read fica liberada, e só para ler os frames.
 */
class ClaudeCodeProvider implements LLMProvider {
  name = 'claude-code';
  supportsImages = true;
  maxPromptChars = 600_000;
  free = true;
  usage: LLMUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  constructor(public model: string) {}

  async complete(req: LLMRequest): Promise<string> {
    const cli = resolveClaudeCli();
    if (!cli) throw new Error('Claude Code CLI não encontrado: instale o Claude Code ou defina CLAUDE_CLI_PATH no .env.local');
    // Pasta temporária vazia como cwd: o CLI não carrega CLAUDE.md nem enxerga o repositório
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-cc-'));
    try {
      fs.writeFileSync(path.join(dir, 'system.txt'), req.system, 'utf8');
      let prompt = req.prompt;
      const images = req.images ?? [];
      if (images.length) {
        const imgDir = path.join(dir, 'frames');
        fs.mkdirSync(imgDir);
        const files = images.map((img, i) => {
          const f = path.join(imgDir, `frame_${String(i + 1).padStart(3, '0')}.${img.mimeType === 'image/png' ? 'png' : 'jpg'}`);
          fs.writeFileSync(f, Buffer.from(img.base64, 'base64'));
          return f;
        });
        prompt =
          `Antes de responder, use a ferramenta Read para abrir TODAS as ${files.length} imagens abaixo, na ordem (elas são as imagens anexadas a este pedido):\n` +
          files.map((f, i) => `${i + 1}. ${f}`).join('\n') +
          `\n\n${prompt}`;
      }
      const args = [
        '-p',
        // stream-json (exige --verbose): além do resultado, traz os avisos de limite do plano (rate_limit_event)
        '--output-format', 'stream-json', '--verbose',
        '--model', req.tier === 'small' ? 'haiku' : req.tier === 'manager' ? 'opus' : req.readModel || this.model,
        '--system-prompt-file', path.join(dir, 'system.txt'),
        // Nenhuma ferramenta além de Read (sem Bash, Edit, Write, WebFetch); sem MCP, sem configurações do usuário
        '--tools', images.length ? 'Read' : '',
        ...(images.length ? ['--allowedTools', 'Read', '--add-dir', path.join(dir, 'frames')] : []),
        '--strict-mcp-config',
        '--setting-sources', 'local',
        '--no-session-persistence',
      ];
      // Sem chave da API (senão o CLI cobraria por token) e sem as variáveis de uma sessão do Claude Code que
      // tenha iniciado o worker: o CLI usa o próprio login (assinatura)
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK)/.test(k))) as NodeJS.ProcessEnv;
      if (req.claudeConfigDir === null) delete env.CLAUDE_CONFIG_DIR;
      else if (typeof req.claudeConfigDir === 'string') env.CLAUDE_CONFIG_DIR = req.claudeConfigDir;
      const res = await runProcess(cli, args, { cwd: dir, env, input: prompt, signal: req.signal, timeoutMs: CLAUDE_CODE_TIMEOUT_MS, stderrTailBytes: 4000 });
      let json: any = null;
      for (const line of res.stdout.split('\n')) {
        if (!line.includes('"result"') && !line.includes('"rate_limit_event"')) continue; // não faz parse das mensagens intermediárias
        try {
          const m = JSON.parse(line);
          if (m?.type === 'result') json = m;
          else if (m?.type === 'rate_limit_event') noteClaudeLimits(m.rate_limit_info, req.claudeSlot);
        } catch {
          /* linha não-JSON: a falta do resultado é tratada abaixo */
        }
      }
      const text = String(json?.result ?? '').trim();
      const errText = `${json?.is_error ? text : ''} ${res.stderrTail}`;
      if (USAGE_LIMIT_RE.test(errText)) throw new Error('Limite do seu plano do Claude atingido; tente depois que renovar');
      if (/not logged in|please run \/login|invalid api key|authentication_error|oauth.*expired|token.*expired|login required/i.test(errText)) {
        try {
          gLimits.__claudeAuthErrorListener?.(req.claudeSlot);
        } catch {
          /* listener nunca derruba o erro original */
        }
        throw new Error('Claude Code não está logado: rode "claude auth login" no terminal (uma vez) e tente de novo');
      }
      if (res.code !== 0 || !json || json.is_error) {
        if (res.code === null) throw new Error(`Claude Code não respondeu em ${CLAUDE_CODE_TIMEOUT_MS / 60_000} min`);
        throw new Error(`Claude Code falhou (código ${res.code}): ${(text || res.stderrTail || res.stdout).slice(0, 400)}`);
      }
      const u = json.usage ?? {};
      // modelUsage traz o id real do modelo (o "sonnet" do argumento é só um apelido)
      const models = Object.entries((json.modelUsage ?? {}) as Record<string, { outputTokens?: number }>);
      const realModel = models.sort((a, b) => (b[1]?.outputTokens ?? 0) - (a[1]?.outputTokens ?? 0))[0]?.[0];
      reportUsage(this, {
        inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        model: realModel,
        // Equivalente na API que o CLI calcula (a assinatura não cobra por token)
        costUsd: typeof json.total_cost_usd === 'number' ? json.total_cost_usd : undefined,
      });
      if (!text) throw new Error('Claude Code sem resposta');
      return text;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** Qual modelo Gemini atende cada papel, conforme o plano escolhido. */
export function geminiModelFor(settings: AppSettings, role: LLMRole): string {
  if (role === 'select' && settings.geminiPlan === 'hybrid') return settings.geminiProModel || 'gemini-3.1-pro-preview';
  return settings.geminiFlashModel || 'gemini-3-flash-preview';
}

/**
 * Cria o provedor configurado para um papel (seleção de cortes, edição ou tradução).
 * Retorna null para o modo 'heuristic' (100% local, sem LLM).
 */
export function createLLM(settings: AppSettings, role: LLMRole = 'edit'): LLMProvider | null {
  switch (settings.aiProvider) {
    case 'gemini': {
      const key = getEnvValue('GEMINI_API_KEY');
      if (!key) throw new Error('GEMINI_API_KEY não configurada (Configurações ou .env.local)');
      return new GeminiProvider(geminiModelFor(settings, role), key, settings.geminiPlan === 'free', role === 'select' ? 'high' : 'low', settings.geminiFallbackModel);
    }
    case 'anthropic': {
      const key = getEnvValue('ANTHROPIC_API_KEY');
      if (!key) throw new Error('ANTHROPIC_API_KEY não configurada (Configurações ou .env.local)');
      // Opus escolhe os cortes (raciocínio alto); Sonnet faz edição/textos; tradução com pouco raciocínio
      const model = role === 'select' ? settings.anthropicSelectModel || 'claude-opus-5-5' : settings.anthropicModel || 'claude-sonnet-5-5';
      return new AnthropicProvider(model, key, role === 'select' ? 'high' : role === 'translate' ? 'low' : 'medium');
    }
    case 'claude-code':
      return new ClaudeCodeProvider(settings.claudeCodeModel || 'sonnet');
    case 'ollama': {
      const url = settings.ollamaUrl || 'http://127.0.0.1:11434';
      if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error(`URL do Ollama inválida: ${url}`);
      return new OllamaProvider(settings.ollamaModel || 'llama3', url);
    }
    // 'antigravity' é montado pelo app de mangá (lib/llm.ts), que escolhe o modelo por tarefa
    default:
      return null;
  }
}

export function imageFromFile(file: string): LLMImage {
  return { mimeType: file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg', base64: fs.readFileSync(file).toString('base64') };
}

/** Teste rápido de conectividade (usado na tela de Configurações): testa cada modelo usado pelo plano. */
export async function pingLLM(settings: AppSettings): Promise<{ ok: boolean; message: string }> {
  try {
    const roles: LLMRole[] = (settings.aiProvider === 'gemini' && settings.geminiPlan === 'hybrid') || settings.aiProvider === 'anthropic' ? ['select', 'edit'] : ['edit'];
    const msgs: string[] = [];
    for (const role of roles) {
      const llm = createLLM(settings, role);
      if (!llm) return { ok: true, message: 'Modo heurístico local (sem LLM).' };
      const out = await llm.complete({ system: 'Responda apenas JSON.', prompt: 'Retorne {"ok":true}', maxTokens: 2000, temperature: 0 });
      if (!/ok/i.test(out)) return { ok: false, message: `${llm.model} respondeu algo inesperado: ${out.slice(0, 80)}` };
      msgs.push(`${llm.model} ✓`);
    }
    if (settings.aiProvider === 'claude-code') return { ok: true, message: `Claude Code instalado e logado — ${msgs.join(' · ')} (usa o limite do seu plano)` };
    return { ok: true, message: `Conexão OK — ${msgs.join(' · ')}` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** Lista os modelos Gemini disponíveis para a chave configurada (endpoint ListModels). */
export async function listGeminiModels(): Promise<{ id: string; name: string }[]> {
  const key = getEnvValue('GEMINI_API_KEY');
  if (!key) throw new Error('Configure a GEMINI_API_KEY primeiro.');
  const out: { id: string; name: string }[] = [];
  let pageToken = '';
  for (let i = 0; i < 5; i++) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const res = await fetch(url, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(20_000) });
    const json: any = await res.json();
    if (!res.ok) throw new Error(json.error?.message ?? `HTTP ${res.status}`);
    for (const m of json.models ?? []) {
      if (!(m.supportedGenerationMethods ?? []).includes('generateContent')) continue;
      const id = String(m.name).replace(/^models\//, '');
      if (/^gemini-/.test(id) && !/tts|image|live|embedding|transcribe|audio/i.test(id)) out.push({ id, name: m.displayName ?? id });
    }
    if (!json.nextPageToken) break;
    pageToken = json.nextPageToken;
  }
  return out.sort((a, b) => b.id.localeCompare(a.id));
}
