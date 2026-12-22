// Provedor de IA com reserva: usa os modelos GRÁTIS do OmniRoute primeiro e só vai para o provedor do app de cortes
// (config/app-settings.json, Configurações — na prática o Claude) quando todos os grátis estão esgotados por mais tempo do que vale
// esperar. Se o OmniRoute não estiver configurado, usa direto o provedor do app.
//
// Ordem de cada chamada:
//   1. cadeia grátis do OmniRoute (lib/omniroute.ts: pula na hora os modelos que estão esfriando);
//   2. todos esfriando, mas o primeiro volta em ≤ MANGA_FREE_WAIT_MAX_S (90 s): espera e tenta de novo;
//   3. reserva paga — a não ser que { paidBackup: false } ou o limite MANGA_MAX_PAID_CALLS do job tenha sido atingido:
//      nesse caso lança erro de limite e withQuotaWait espera os grátis voltarem.
// OmniRoute fora do ar (servidor parado, chave recusada) é re-testado por tempo: a cada OMNIROUTE_RETEST_S (120 s).
import { AntigravityProvider, createLLM, resolveAgyCli, type AntigravityEffort, type LLMProvider, type LLMRequest, type LLMUsage } from '@clipper/ai-providers';
import { getAppSettings } from '@clipper/shared/server';
import fs from 'node:fs';
import path from 'node:path';
import { studioDir } from './store';
import { supervise } from './review';
import { createOmniRouteLLM, fmtWait, omniConfigured, OmniRouteError } from './omniroute';
import { getAiMode, markExhausted, markWorking, type AiProviderKey } from './ai-mode';
import { pauseGate } from './pause';
import { applyClaudeAccount, withClaudeAccounts } from './claude-accounts';

applyClaudeAccount(); // com 2+ pastas ~/.claude-*: já começa na conta livre (vale também para quem chama o CLI direto)

export interface MangaLLMOptions {
  /** false = nunca usa reserva paga (Claude): sem modelo grátis, lança erro de limite (o job espera). Padrão: true. */
  paidBackup?: boolean;
  /** Máximo de chamadas pagas nesta instância (um job/etapa). Padrão: MANGA_MAX_PAID_CALLS (vazio = sem limite). */
  maxPaidCalls?: number;
  /** Troca a fábrica da reserva (testes). Padrão: provedor do app de cortes. */
  backup?: () => LLMProvider | null;
  /** Portão do Claude do job (pergunta Sim/Não na tela). Sem ele, a reserva paga nunca é usada. */
  paidGate?: { allowed(): boolean; denied(): boolean; ask(): void };
  /** Etapa que usa só o Antigravity (gerar roteiro e editar com IA): sem cota, espera; não usa o Claude do usuário. */
  noClaude?: boolean;
  /** Projeto fixado num modelo do Claude (project.aiLevel): toda chamada vai nele, sem OmniRoute, Google, Haiku ou Opus. */
  level?: 'sonnet';
}

const envNum = (k: string): number | undefined => {
  const v = process.env[k]?.trim();
  const n = Number(v);
  return v && Number.isFinite(n) ? n : undefined;
};
/**
 * Trava de segurança: a reserva PAGA (Claude) só é usada se o usuário disser Sim na tela do job (paidGate). Não → o job
 * espera a OmniRoute voltar sem gastar (erro de limite → withQuotaWait testa de novo). Fora de um job: não usa.
 */
const PAID_LOCKED = 'Limite: OmniRoute indisponível e você não liberou o Claude; esperando a OmniRoute voltar (nada é gasto)';
const WAIT_MAX_MS = () => (envNum('MANGA_FREE_WAIT_MAX_S') ?? 15) * 1000;
const RETEST_MS = () => (envNum('OMNIROUTE_RETEST_S') ?? 45) * 1000;
/** Depois de cair na reserva (Claude), fica nela por este tempo em vez de tentar os grátis a cada chamada (cada tentativa falha custa ~10 s). */
const STICKY_MS = () => (envNum('MANGA_CLAUDE_STICKY_S') ?? 180) * 1000;
/** Rodadas de espera curta seguidas numa mesma chamada antes de aceitar a reserva. */
const MAX_WAIT_ROUNDS = 2;

function appProvider(): LLMProvider | null {
  try {
    return createLLM(getAppSettings(), 'edit');
  } catch {
    return null; // provedor do app sem chave/instalação: fica sem reserva
  }
}

/** Provedor do gestor: usa o Opus na CLI do Claude pessoal do usuário (sem gastar créditos terceiros do Antigravity). */
function managerClaudeProvider(): LLMProvider | null {
  // modo "só Google" (Claude sem limite): o gestor também roda no Gemini
  if (getAiMode() === 'google-only' && isAntigravityEnabled() && resolveAgyCli()) {
    return new AntigravityProvider(getGoogleTextModel(), 'high');
  }
  try {
    const s = getAppSettings();
    const cc = createLLM({ ...s, aiProvider: 'claude-code', claudeCodeModel: 'opus' }, 'select');
    if (cc) return withClaudeAccounts(cc);
  } catch {
    /* tenta fallback */
  }
  const cli = resolveAgyCli();
  if (isAntigravityEnabled() && cli) {
    const model = process.env.MANGA_OPUS_MODEL || process.env.MANGA_ANTIGRAVITY_MANAGER_MODEL || 'claude-opus-5-5-medium';
    const effort = (process.env.MANGA_ANTIGRAVITY_MANAGER_EFFORT as AntigravityEffort) || 'medium';
    return new AntigravityProvider(model, effort);
  }
  return appProvider();
}
export const managerProvider = managerClaudeProvider;

/** Verifica se o Antigravity está ativado: MANGA_ANTIGRAVITY=1 (ou 0 para desligar), AppSettings ou agy disponível. */
export function isAntigravityEnabled(): boolean {
  if (process.env.MANGA_ANTIGRAVITY === '0') return false;
  if (process.env.MANGA_ANTIGRAVITY === '1') return true;
  const s = getAppSettings();
  if (s.mangaAntigravity !== undefined) return s.mangaAntigravity;
  if (s.aiProvider === 'antigravity') return true;
  return !!resolveAgyCli();
}

export function isAntigravityVisionPrimary(): boolean {
  // modo "Só Claude": nunca manda o mosaico de páginas ao Antigravity/Haiku, mesmo com o Antigravity ligado
  return getAiMode() !== 'claude-only' && isAntigravityEnabled() && !!resolveAgyCli() && process.env.MANGA_ANTIGRAVITY_AS_BACKUP !== '1';
}

export function getAntigravityModel(): string {
  const fromSettings = getAppSettings().antigravityModel;
  const cleanSettings = fromSettings && !/3\.8-flash|carbon/i.test(fromSettings) ? fromSettings : undefined;
  return process.env.MANGA_ANTIGRAVITY_MODEL || cleanSettings || 'gemini-4-hydrogen-low';
}

/** Modelo Gemini para Leitura de Imagens / Visão (páginas de mangá/manhwa, recortes, OCR) */
export function getAntigravityVisionModel(): string {
  return process.env.MANGA_GEMINI_VISION_MODEL || process.env.MANGA_ANTIGRAVITY_VISION_MODEL || process.env.MANGA_ANTIGRAVITY_MODEL || 'gemini-4-hydrogen-low';
}

/** Modelo Gemini econômico reserva caso o modelo principal de visão esteja temporariamente indisponível no catálogo */
export function getAntigravityVisionFallbackModel(): string {
  return process.env.MANGA_GEMINI_VISION_FALLBACK_MODEL || 'gemini-4-neon-low';
}

const FLASH_RETRY_MS = 5 * 60_000;
let flashUnavailableUntil = 0;
let flashProbePromise: Promise<void> | null = null;

export const isModelUnavailableError = (e: unknown) =>
  /invalid model selection|is not recognized as a known model|model .* not found|unsupported model/i.test((e as Error)?.message ?? '');

export interface SmartVisionProvider extends LLMProvider {
  effort: AntigravityEffort;
}

/**
 * Provedor de visão Gemini com tentativa rápida no modelo principal (gemini-3.8-flash-low):
 * se ele não estiver no catálogo, cai imediatamente para o substituto econômico (gemini-4-carbon-low)
 * e testa novamente o principal a cada 5 minutos. Se a API do Google falhar de verdade, propaga o erro para parar a operação.
 */
export function createAntigravityVisionProvider(): SmartVisionProvider | null {
  if (!isAntigravityEnabled() || !resolveAgyCli()) return null;
  const primary = new AntigravityProvider(getAntigravityVisionModel(), 'low');
  const fallback = new AntigravityProvider(getAntigravityVisionFallbackModel(), 'low');
  let active: AntigravityProvider = Date.now() < flashUnavailableUntil ? fallback : primary;
  let notice: ((m: string) => void) | undefined;
  const usage: LLMUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };

  const runTarget = async (target: AntigravityProvider, req: LLMRequest): Promise<string> => {
    active = target;
    const before = { ...target.usage };
    const out = await target.complete(req);
    usage.calls++;
    addUsage(usage, target.usage, before);
    return out;
  };

  return {
    name: 'antigravity',
    get model() { return active.model; },
    get effort() { return active.effort; },
    supportsImages: true,
    maxPromptChars: 600_000,
    free: true,
    usage,
    get onNotice() { return notice; },
    set onNotice(fn) {
      notice = fn;
      primary.onNotice = fn;
      fallback.onNotice = fn;
    },
    async complete(req: LLMRequest): Promise<string> {
      const hasFallback = primary.model !== fallback.model;
      if (!hasFallback) return runTarget(primary, req);

      // Se outra chamada já está testando se o flash-low voltou, aguarda o resultado para não repetir probes à toa
      if (flashProbePromise) await flashProbePromise.catch(() => {});

      if (Date.now() >= flashUnavailableUntil) {
        const wasDown = flashUnavailableUntil > 0;
        let resolveProbe!: () => void;
        flashProbePromise = new Promise<void>((r) => { resolveProbe = r; });
        try {
          const out = await runTarget(primary, req);
          if (wasDown) {
            flashUnavailableUntil = 0;
            notice?.(`${primary.model} voltou ao catálogo; retomando o uso dele!`);
          }
          return out;
        } catch (e) {
          if (req.signal?.aborted) throw e;
          if (isModelUnavailableError(e) || isQuotaError(e)) {
            flashUnavailableUntil = Date.now() + FLASH_RETRY_MS;
            const why = isQuotaError(e) ? 'cota/ritmo atingido' : 'indisponível no catálogo';
            notice?.(`${primary.model} (${why}); alternando para ${fallback.model} por 5 min`);
            resolveProbe();
            flashProbePromise = null;
            return await runTarget(fallback, req);
          }
          throw e;
        } finally {
          resolveProbe();
          flashProbePromise = null;
        }
      }

      return await runTarget(fallback, req);
    },
  };
}

/** Modelo Claude para Criação de Texto e Roteiro (narração do YouTube, diálogos, resumos) */
export function getAntigravityTextModel(): string {
  return process.env.MANGA_CLAUDE_TEXT_MODEL || process.env.MANGA_ANTIGRAVITY_TEXT_MODEL || 'claude-sonnet-5-5-medium';
}

/** Modelo Gemini equiparado ao Sonnet, usado para texto/roteiro quando o Claude está sem limite (modo "só Google"). */
export function getGoogleTextModel(): string {
  return process.env.MANGA_GOOGLE_TEXT_MODEL || getAntigravityModel();
}

/** Modelo do Gestor / Auditoria / Revisão (Opus) */
export function getAntigravityManagerModel(): string {
  return process.env.MANGA_OPUS_MODEL || process.env.MANGA_ANTIGRAVITY_MANAGER_MODEL || 'claude-opus-5-5-medium';
}

export function getAntigravityEffort(): AntigravityEffort {
  return (process.env.MANGA_ANTIGRAVITY_EFFORT as AntigravityEffort) || getAppSettings().antigravityEffort || 'low';
}

function createAgyInstance(): AntigravityProvider | null {
  if (!isAntigravityEnabled()) return null;
  const cli = resolveAgyCli();
  if (!cli) return null;
  return new AntigravityProvider(getAntigravityModel(), getAntigravityEffort());
}

/** O filtro de segurança do modelo recusou o pedido (acontece em falso positivo com história de mangá): esperar não resolve. */
export const isRefusalError = (e: unknown) => /can.t help with this|legal\/aup|usage policy/i.test((e as Error)?.message ?? '');

/** Erro de limite/cota do plano (Claude, OmniRoute, etc.): esperar resolve, trocar de página não. */
export const isQuotaError = (e: unknown) => !isRefusalError(e) && /limite|limit|quota|cota|429|rate|esgot|exhaust|usage/i.test((e as Error)?.message ?? '');

const QUICK_RETRIES = 3;
const QUICK_WAIT_MS = 10_000;
const POLL_MS = 3 * 60_000;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((ok, fail) => {
    if (signal?.aborted) return fail(new Error('Cancelado'));
    const t = setTimeout(ok, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), fail(new Error('Cancelado'))), { once: true });
  });

/**
 * Sem limite em nenhuma IA: em vez de queimar as páginas seguintes falhando, tenta 3 vezes e depois TRAVA,
 * testando a cada 5 min até alguma IA voltar a ter limite. O job continua sozinho do ponto onde parou
 * (ou o usuário cancela e roda de novo: o progresso fica salvo).
 */
function withQuotaWait<T extends LLMProvider>(inner: T): T {
  const complete = inner.complete.bind(inner);
  inner.complete = async (req: LLMRequest) => {
    for (let attempt = 1; ; attempt++) {
      await pauseGate();
      try {
        const out = await complete(req);
        if (attempt > QUICK_RETRIES + 1) inner.onNotice?.('Limite da IA voltou; continuando de onde parou');
        return out;
      } catch (e) {
        if (req.signal?.aborted || !isQuotaError(e)) throw e;
        const msg = (e as Error).message.slice(0, 220);
        if (attempt <= QUICK_RETRIES) {
          inner.onNotice?.(`Limite da IA (${msg}); tentativa ${attempt}/${QUICK_RETRIES}, tentando de novo em ${QUICK_WAIT_MS / 1000} s`);
          await sleep(QUICK_WAIT_MS, req.signal);
        } else {
          inner.onNotice?.(`Sem limite em nenhuma IA (${msg}). Pausado: testo de novo a cada 5 min (${new Date(Date.now() + POLL_MS).toLocaleTimeString('pt-BR')}). O que já foi feito está salvo.`);
          await sleep(POLL_MS, req.signal);
        }
      }
    }
  };
  return inner;
}

/** Arquivo-sinal `.force-claude` na pasta dos projetos: pula os modelos grátis e usa o Claude desde o início (sem reiniciar o servidor). */
const forceClaudeFlag = () => {
  try {
    return fs.existsSync(path.join(studioDir(), '.force-claude'));
  } catch {
    return false;
  }
};

/** Provedor usado pelo app. `paidCalls` = chamadas que foram para a reserva paga nesta instância. */
export type MangaLLM = LLMProvider & { readonly paidCalls: number };

export function createMangaLLM(opts: MangaLLMOptions = {}): MangaLLM {
  // revisão do gestor (Opus, só texto) sobre toda resposta; reprovou = refaz (lib/review.ts)
  return supervise(withQuotaWait(createRawLLM(opts)), () => managerProvider());
}

function addUsage(to: LLMUsage, from: LLMUsage, before: LLMUsage) {
  to.inputTokens += from.inputTokens - before.inputTokens;
  to.outputTokens += from.outputTokens - before.outputTokens;
}

function createRawLLM(opts: MangaLLMOptions): MangaLLM {
  const makeBackup = opts.backup ?? appProvider;
  const maxPaid = opts.maxPaidCalls ?? envNum('MANGA_MAX_PAID_CALLS');
  const cli = resolveAgyCli();
  const agyEnabled = isAntigravityEnabled() && !!cli;

  // Provedores Antigravity especializados por função:
  // - Visão / Imagens: Gemini (flash-low com fallback automático para carbon-low e retry a cada 5 min)
  // - Texto / Roteiro: Claude Sonnet (fallback para Claude Haiku do usuário se esgotar cota)
  // - Gestor / Auditoria: Claude Opus (raciocínio profundo)
  const agyVision = agyEnabled ? createAntigravityVisionProvider() : null;
  const agyText = agyEnabled ? new AntigravityProvider(getAntigravityTextModel(), 'medium') : null;
  const agyManager = agyEnabled ? new AntigravityProvider(getAntigravityManagerModel(), 'medium') : null;
  const agy = agyVision ?? agyText;
  let agyClaudeDownUntil = 0;

  const omniActive = omniConfigured();
  const agyActive = agy != null;

  if (!omniActive && !agyActive && !opts.level) {
    const app = makeBackup();
    if (!app) throw new Error('Configure o Antigravity, OmniRoute ou um provedor de IA no app de cortes');
    if (opts.paidBackup === false) throw new Error('OmniRoute não configurado e o provedor do app é pago (reserva paga desativada nesta etapa)');
    if (!opts.paidGate?.allowed()) throw new Error('Nenhum modelo grátis configurado: libere a assinatura para prosseguir');
    return Object.assign(app, { paidCalls: 0 });
  }

  const omni = omniActive ? createOmniRouteLLM() : null;
  let backup: LLMProvider | null | undefined = opts.level ? createLLM({ ...getAppSettings(), aiProvider: 'claude-code', claudeCodeModel: opts.level }, 'edit') : undefined;
  let current: LLMProvider = backup ? backup : agyActive && process.env.MANGA_ANTIGRAVITY_AS_BACKUP !== '1' ? agy : (omni ?? agy!);
  let downUntil = 0; // OmniRoute fora do ar: só re-testa depois disso
  let claudeUntil = 0; // reserva em uso: segue nela até aqui sem testar os grátis
  let paidCalls = 0;
  let notice: ((m: string) => void) | undefined;
  const usage: LLMUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  const time = (t: number) => new Date(t).toLocaleTimeString('pt-BR');

  if (agyVision) agyVision.onNotice = (m) => notice?.(m);
  if (agyText) agyText.onNotice = (m) => notice?.(m);
  if (agyManager) agyManager.onNotice = (m) => notice?.(m);

  // pergunta na tela (uma vez por job) e espera a resposta; true = pode usar a cota da assinatura/pago
  const gateOpen = async (signal?: AbortSignal): Promise<boolean> => {
    const g = opts.paidGate;
    if (!g) return false;
    if (g.allowed()) return true;
    if (g.denied()) return false;
    g.ask();
    while (!g.allowed() && !g.denied()) await sleep(1500, signal);
    return g.allowed();
  };

  const useBackup = async (req: LLMRequest, reason: string, retryIn?: number): Promise<string> => {
    // Se o usuário escolheu explicitamente "Só Claude" no header, permite usar o Claude em qualquer etapa
    if (opts.noClaude && getAiMode() !== 'claude-only') {
      throw new Error(`Cota do Antigravity esgotada; esta etapa não usa o seu Claude (${reason.slice(0, 160)})`);
    }
    if (backup === undefined) {
      backup = makeBackup();
      if (backup) backup.onNotice = notice;
    }
    const b = backup;
    const paid = !!b;
    const block = !b
      ? 'sem reserva: configure um provedor de IA no app de cortes'
      : req.images?.length && !b.supportsImages
        ? `a reserva ${b.name} não aceita imagens`
        : paid && opts.paidBackup === false
          ? 'reserva paga desativada nesta etapa'
          : paid && req.tier !== 'manager' && !(await gateOpen(req.signal))
            ? 'Claude travado'
          : paid && maxPaid != null && paidCalls >= maxPaid
            ? `limite de ${maxPaid} chamada(s) paga(s) por job atingido (MANGA_MAX_PAID_CALLS)`
            : null;
    if (block === 'Claude travado' && !opts.paidGate) throw new Error(`${reason.slice(0, 160)} (OmniRoute fora do ar; o Claude fica travado para não gastar o seu plano)`);
    if (block === 'Claude travado') throw new Error(PAID_LOCKED);
    if (block || !b) {
      if (retryIn != null) throw new Error(`Limite: modelos grátis esgotados por ora (o primeiro volta em ${fmtWait(retryIn)}); ${block}`);
      throw new Error(`${reason} (${block})`);
    }
    const tag = paid ? ` — chamada ${paidCalls + 1}${maxPaid != null ? `/${maxPaid}` : ''} neste job` : '';
    const modelLabel = req.tier === 'small' && b.name === 'claude-code' ? 'haiku' : req.tier === 'manager' && b.name === 'claude-code' ? 'opus' : b.model;
    notice?.(/^Claude pessoal/.test(reason) ? `${b.name} (${modelLabel})${tag}` : `${current !== b ? 'Plano secundário acionado' : 'Plano secundário'} (${reason.slice(0, 220)}); usando ${b.name} (${modelLabel})${tag}`);
    current = b;
    if (paid) paidCalls++;
    const before = { ...b.usage };
    // duas contas do Claude (pastas ~/.claude-*): troca quando uma enche e repete quando o claude.exe cai
    withClaudeAccounts(b);
    const run = (r: LLMRequest) => b.complete(r);
    let out: string;
    try {
      out = await run(req);
    } catch (e) {
      // o modelo pequeno recusou: repete UMA vez no modelo principal (Sonnet), que avalia o pedido de novo
      if (req.signal?.aborted || req.tier !== 'small' || !isRefusalError(e)) throw e;
      notice?.(`${modelLabel} recusou este pedido (filtro de segurança); repetindo com ${b.model}`);
      if (paid) paidCalls++;
      out = await run({ ...req, tier: undefined });
    }
    usage.calls++;
    addUsage(usage, b.usage, before);
    return out;
  };

  // Antigravity sem cota: tenta os modelos grátis do OmniRoute e só então o Claude (última opção, para economizar)
  const lastResort = async (req: LLMRequest, reason: string): Promise<string> => {
    // o gestor (regras de aprendizado) não vai para modelo grátis: reescreve as regras mal
    if (!opts.noClaude && req.tier !== 'manager' && omni && Date.now() >= downUntil && process.env.MANGA_FORCE_CLAUDE !== '1' && !forceClaudeFlag()) {
      try {
        const before = { ...omni.usage };
        const out = await omni.complete(req);
        if (current !== omni) notice?.(`${reason}; usando os modelos grátis do OmniRoute`);
        current = omni;
        usage.calls++;
        addUsage(usage, omni.usage, before);
        return out;
      } catch (e) {
        if (req.signal?.aborted) throw e;
        if (!(e instanceof OmniRouteError && e.retryInMs != null)) downUntil = Date.now() + RETEST_MS();
        notice?.(`OmniRoute sem resposta (${(e as Error).message.slice(0, 160)}); indo para a última opção`);
      }
    }
    return useBackup(req, reason);
  };

  const useAntigravityCall = async (target: AntigravityProvider | SmartVisionProvider, req: LLMRequest, roleLabel: string): Promise<string> => {
    if (opts.paidBackup === false) throw new Error('Reserva da assinatura/paga desativada nesta etapa');
    if (!(await gateOpen(req.signal))) {
      if (!opts.paidGate) throw new Error('Antigravity travado: libere a assinatura no job para continuar');
      throw new Error(PAID_LOCKED.replace('Claude', 'Antigravity'));
    }
    if (maxPaid != null && paidCalls >= maxPaid) {
      throw new Error(`Limite de ${maxPaid} chamada(s) paga(s) por job atingido (MANGA_MAX_PAID_CALLS)`);
    }
    const tag = ` — chamada ${paidCalls + 1}${maxPaid != null ? `/${maxPaid}` : ''} neste job`;
    notice?.(`${current !== target ? `Antigravity [${roleLabel}]` : 'Antigravity'} (${target.model}, effort: ${target.effort})${tag}`);
    current = target;
    paidCalls++;
    const before = { ...target.usage };
    const out = await target.complete(req);
    usage.calls++;
    addUsage(usage, target.usage, before);
    return out;
  };

  let googleText: AntigravityProvider | undefined;
  let googleManager: AntigravityProvider | undefined;

  // avisa o header (vermelho) quando a IA bate no limite e tira o aviso quando ela volta a responder
  const tracked = async <T,>(key: AiProviderKey, fn: () => Promise<T>): Promise<T> => {
    try {
      const out = await fn();
      markWorking(key);
      return out;
    } catch (e) {
      if (isQuotaError(e) && !/travado|libere|desativada/i.test((e as Error).message)) markExhausted(key);
      throw e;
    }
  };

  const p: MangaLLM = {
    get name() { return current.name; },
    get model() { return current.model; },
    supportsImages: true,
    get maxPromptChars() { return current.maxPromptChars; },
    get free() { return current.free; },
    usage,
    get paidCalls() { return paidCalls; },
    get onNotice() { return notice; },
    set onNotice(fn) {
      notice = fn;
      if (omni) omni.onNotice = fn;
      if (agyVision) agyVision.onNotice = fn;
      if (agyText) agyText.onNotice = fn;
      if (agyManager) agyManager.onNotice = fn;
      if (backup) backup.onNotice = fn;
    },
    async complete(req) {
      const isVision = !!(req.images && req.images.length > 0);
      const isManager = req.tier === 'manager';

      // 1. Divisão especializada:
      // - Visão (leitura em mosaico de 28 págs, validação visual, retoque): Antigravity Gemini Hydrogen (Low) -> fallback Neon (Low)
      // - Gestor / Revisão (tier 'manager'): Claude pessoal do usuário -> Opus
      // - Roteiro / Narração (texto sem tier): Claude pessoal do usuário -> Sonnet
      // - Edição / Estilo / Contexto (texto com tier 'small'): Claude pessoal do usuário -> Haiku
      const claudeCall = async (r: LLMRequest, roleModel: string) => {
        // teste Haiku x Sonnet (MANGA_SMALL_MODEL=sonnet): o que iria no Haiku (leitura de imagens, edição) vai no Sonnet
        if (process.env.MANGA_SMALL_MODEL === 'sonnet' && r.tier === 'small') { r = { ...r, tier: undefined }; roleModel = 'sonnet'; }
        if (backup === undefined) {
          backup = createLLM({ ...getAppSettings(), aiProvider: 'claude-code', claudeCodeModel: 'sonnet' }, 'edit') ?? makeBackup();
          if (backup) backup.onNotice = notice;
        }
        return backup ? tracked('claude', () => useBackup(r, `Claude pessoal (${roleModel})`)) : null;
      };

      if (opts.level) {
        const out = await claudeCall({ ...req, tier: undefined, readModel: opts.level }, opts.level);
        if (out == null) throw new Error('Este projeto está fixado no Claude (Sonnet) para leitura e roteiro, mas o Claude não está disponível');
        return out;
      }

      // Modo escolhido no header (lib/ai-mode.ts): uma das duas assinaturas acabou e o usuário migrou tudo para a outra.
      const mode = getAiMode();
      if (mode === 'google-only' && agyActive) {
        // Claude sem limite → Google faz tudo: imagens e tarefas leves no modelo de visão; roteiro/texto e gestor no Gemini equiparado ao Sonnet/Opus
        const target = isVision || req.tier === 'small' ? agyVision : isManager ? (googleManager ??= new AntigravityProvider(getGoogleTextModel(), 'high')) : (googleText ??= new AntigravityProvider(getGoogleTextModel(), 'medium'));
        if (target) {
          if (target !== agyVision) target.onNotice = notice;
          return await tracked('google', () => useAntigravityCall(target, req, isVision ? 'Visão Gemini' : 'Gemini (no lugar do Claude)'));
        }
      }
      if (mode === 'claude-only') {
        // Google sem limite → Claude faz tudo; a leitura de imagens vai no Haiku
        // a leitura de páginas pede Sonnet (readModel) quando quer; o resto da visão segue no Haiku
        const readSonnet = isVision && (req as { readModel?: string }).readModel === 'sonnet';
        const out = await claudeCall(isVision && !readSonnet ? { ...req, tier: 'small' } : req, readSonnet ? 'sonnet' : isVision || req.tier === 'small' ? 'haiku' : isManager ? 'opus' : 'sonnet');
        if (out != null) return out;
      }

      // 1. Visão: Gemini no Antigravity
      if (agyActive && process.env.MANGA_ANTIGRAVITY_AS_BACKUP !== '1' && isVision && agyVision) {
        return await tracked('google', () => useAntigravityCall(agyVision, req, 'Visão Gemini'));
      }

      // 2. Tarefas de Texto, Roteiro (Sonnet), Edição (Haiku) e Gestor (Opus) vão direto para a CLI do Claude pessoal do usuário
      if (!isVision) {
        const out = await claudeCall(req, isManager ? 'opus' : req.tier === 'small' ? 'haiku' : 'sonnet');
        if (out != null) return out;
      }

      // 3. O gestor caso ainda não atendido
      if (req.tier === 'manager') {
        return useBackup(req, 'gestor: tier manager');
      }

      // 3. Caso contrário, segue fluxo do OmniRoute com fallback
      for (let round = 0; ; round++) {
        let reason: string;
        let retryIn: number | undefined;
        if (process.env.MANGA_FORCE_CLAUDE === '1' || forceClaudeFlag()) reason = 'teste: só Claude (MANGA_FORCE_CLAUDE=1)';
        else if (Date.now() < claudeUntil) reason = 'Reserva preferida por ora (os modelos grátis estão falhando)';
        else if (omni && Date.now() >= downUntil) {
          try {
            const before = { ...omni.usage };
            const out = await omni.complete(req);
            if (current !== omni) notice?.('OmniRoute voltou; usando os modelos grátis de novo');
            current = omni;
            usage.calls++;
            addUsage(usage, omni.usage, before);
            return out;
          } catch (e) {
            if (req.signal?.aborted) throw e;
            reason = (e as Error).message;
            const oe = e instanceof OmniRouteError ? e : null;
            if (oe?.retryInMs != null) {
              retryIn = oe.retryInMs;
              if (retryIn <= WAIT_MAX_MS() && round < MAX_WAIT_ROUNDS) {
                if (retryIn > 0) {
                  notice?.(`Modelos grátis em espera; ${oe.nextModel} volta em ${fmtWait(retryIn)} — esperando em vez de usar a reserva paga`);
                  await sleep(retryIn + 300, req.signal);
                }
                continue;
              }
            } else {
              downUntil = Date.now() + RETEST_MS();
              notice?.(`OmniRoute indisponível (${reason.slice(0, 200)}); testo de novo às ${time(downUntil)}`);
            }
          }
        } else reason = omni ? `OmniRoute indisponível; novo teste às ${time(downUntil)}` : 'OmniRoute não configurado';

        if (agyActive && agyVision) {
          return useAntigravityCall(agyVision, req, isVision ? 'Visão Gemini' : 'Gemini');
        }
        const out = await useBackup(req, reason, retryIn);
        if (!/^teste:|^gestor:|^Reserva preferida/.test(reason)) claudeUntil = Date.now() + STICKY_MS();
        return out;
      }
    },
  };
  return p;
}
