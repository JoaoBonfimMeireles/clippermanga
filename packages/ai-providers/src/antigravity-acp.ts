// Google Antigravity pela CLI `agy acp` (login da conta Google do usuário, feito por ele em `agy acp --login`).
// Fala o Agent Client Protocol: JSON-RPC 2.0, uma mensagem por linha, no stdin/stdout do processo.
//
// Recriado do que o app espera: o arquivo original ficou só na máquina antiga. Segue o protocolo público e foi testado
// com um servidor ACP de mentira (scripts/test-antigravity.ts), não com a CLI de verdade.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getEnvValue, killProcessTree } from '@clipper/shared/server';
import type { LLMProvider, LLMRequest, LLMUsage } from './llm';

export type AntigravityEffort = 'low' | 'medium' | 'high';

export interface AntigravityUsageRecord {
  at: number;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** true quando a CLI não informou os tokens e o número é uma estimativa pelo tamanho do texto. */
  estimated?: boolean;
}

const TIMEOUT_MS = 10 * 60_000;
const KEEP_RECORDS = 5000;

// No globalThis: o Next carrega este módulo uma vez por rota, e quem lê (cabeçalho) não é quem grava (jobs)
const g = globalThis as unknown as { __agyRecords?: AntigravityUsageRecord[]; __agyCli?: { at: number; file: string | null } };

/** Chamadas feitas desde que o servidor subiu (o app guarda em disco, ver lib/antigravity-usage.ts). */
export function antigravityRecords(): AntigravityUsageRecord[] {
  return [...(g.__agyRecords ?? [])];
}

function record(r: AntigravityUsageRecord) {
  const list = (g.__agyRecords ??= []);
  list.push(r);
  if (list.length > KEEP_RECORDS) list.splice(0, list.length - KEEP_RECORDS);
}

/** Executável da CLI: AGY_CLI_PATH → "agy" no PATH → pastas de instalação conhecidas. null = não instalada. */
export function resolveAgyCli(): string | null {
  // consultado a cada chamada de IA e pelo cabeçalho: lembra por 30 s para não varrer o PATH toda vez
  if (g.__agyCli && Date.now() - g.__agyCli.at < 30_000) return g.__agyCli.file;
  const file = findAgyCli();
  g.__agyCli = { at: Date.now(), file };
  return file;
}

function findAgyCli(): string | null {
  const custom = getEnvValue('AGY_CLI_PATH');
  if (custom) return fs.existsSync(custom) ? custom : null;
  const win = process.platform === 'win32';
  const name = win ? 'agy.exe' : 'agy';
  const dirs = (process.env.PATH ?? '').split(path.delimiter).map((d) => d.replace(/^"|"$/g, '')).filter(Boolean);
  if (win && process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin'));
  dirs.push(path.join(os.homedir(), '.local', 'bin'));
  return dirs.map((d) => path.join(d, name)).find((f) => fs.existsSync(f)) ?? null;
}

interface RpcMessage {
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: { code?: number; message?: string; data?: unknown };
}

class RpcError extends Error {
  constructor(public code: number | undefined, message: string) {
    super(message);
  }
}
const METHOD_NOT_FOUND = -32601;

const rpcText = (e: NonNullable<RpcMessage['error']>) => {
  const data = e.data == null ? '' : typeof e.data === 'string' ? e.data : JSON.stringify(e.data);
  return [e.message, data].filter(Boolean).join(' — ').slice(0, 600) || 'erro sem descrição';
};

/** Uma conversa com a CLI: abre o processo, troca mensagens e fecha. */
class AcpConnection {
  text = '';
  private child;
  private nextId = 1;
  private pending = new Map<number | string, { ok: (v: any) => void; fail: (e: Error) => void }>();
  private buf = '';
  private stderrTail = '';
  private closed: Error | null = null;

  constructor(cli: string, args: string[], cwd: string) {
    const env = { ...process.env };
    delete env.GEMINI_API_KEY; // a cota usada é a da conta Google, não a da chave de API
    this.child = spawn(cli, args, { cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdin.on('error', () => {}); // processo fechou antes: o motivo chega pelo 'close'
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (d: string) => this.onData(d));
    this.child.stderr.on('data', (d: string) => (this.stderrTail = (this.stderrTail + d).slice(-3000)));
    this.child.on('error', (e) => this.fail(new Error(`Antigravity não abriu: ${e.message}`)));
    this.child.on('close', (code) => this.fail(new Error(`Antigravity encerrou (código ${code}): ${this.stderrTail.trim().slice(-600) || 'sem mensagem'}`)));
  }

  fail(e: Error) {
    this.closed ??= e;
    for (const p of this.pending.values()) p.fail(this.closed);
    this.pending.clear();
  }

  close() {
    if (this.child.exitCode == null && this.child.pid) killProcessTree(this.child.pid);
  }

  request(method: string, params: unknown): Promise<any> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise((ok, fail) => {
      this.pending.set(id, { ok, fail });
      this.send({ id, method, params });
    });
  }

  private send(m: RpcMessage) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  }

  private onData(d: string) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line.startsWith('{')) continue; // aviso solto no stdout
      let m: RpcMessage;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      this.onMessage(m);
    }
  }

  private onMessage(m: RpcMessage) {
    if (m.method) {
      if (m.method === 'session/update') {
        const u = m.params?.update;
        if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') this.text += u.content.text ?? '';
      } else if (m.id != null) {
        // O app só quer a resposta em texto: nenhuma ferramenta, arquivo ou terminal é liberado para o agente
        if (m.method === 'session/request_permission') this.send({ id: m.id, result: { outcome: { outcome: 'cancelled' } } });
        else this.send({ id: m.id, error: { code: METHOD_NOT_FOUND, message: 'Não disponível neste cliente' } });
      }
      return;
    }
    const p = m.id != null ? this.pending.get(m.id) : undefined;
    if (!p) return;
    this.pending.delete(m.id!);
    if (m.error) p.fail(new RpcError(m.error.code, rpcText(m.error)));
    else p.ok(m.result ?? {});
  }
}

/** ~4 caracteres por token; imagem conta por volta de 1.100. Só para o medidor quando a CLI não informa. */
const estimateTokens = (chars: number, images = 0) => Math.ceil(chars / 4) + images * 1100;

export class AntigravityProvider implements LLMProvider {
  name = 'antigravity';
  supportsImages = true;
  maxPromptChars = 600_000;
  free = true; // assinatura: não cobra por token
  usage: LLMUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  onNotice?: (msg: string) => void;

  constructor(
    public model: string,
    public effort: AntigravityEffort = 'low',
    /** Só para testes: outro programa no lugar de `agy acp`. */
    private command?: { cli: string; args: string[] },
  ) {}

  async complete(req: LLMRequest): Promise<string> {
    const cli = this.command?.cli ?? resolveAgyCli();
    if (!cli) throw new Error('Antigravity (agy) não encontrado: instale a CLI ou defina AGY_CLI_PATH no .env');
    if (req.signal?.aborted) throw new Error('Cancelado');
    // pasta vazia: o agente não enxerga o projeto
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-agy-'));
    const conn = new AcpConnection(cli, this.command?.args ?? ['acp'], dir);
    const onAbort = () => (conn.fail(new Error('Cancelado')), conn.close());
    req.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => (conn.fail(new Error(`Antigravity não respondeu em ${TIMEOUT_MS / 60_000} min`)), conn.close()), TIMEOUT_MS);
    try {
      await conn.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      const session = await conn.request('session/new', { cwd: dir, mcpServers: [] });
      await this.selectModel(conn, session);
      const images = req.images ?? [];
      const prompt = [
        { type: 'text', text: `${req.system}\n\n---\n\n${req.prompt}` },
        ...images.map((i) => ({ type: 'image', mimeType: i.mimeType, data: i.base64 })),
      ];
      const res = await conn.request('session/prompt', { sessionId: session.sessionId, prompt });
      const text = conn.text.trim();
      if (res.stopReason === 'refusal') throw new Error("Antigravity recusou o pedido (can't help with this)");
      if (!text) throw new Error(`Antigravity sem resposta (${res.stopReason ?? 'motivo desconhecido'})`);
      const u = res.usage;
      const measured = typeof u?.inputTokens === 'number' && typeof u?.outputTokens === 'number';
      const inputTokens = measured ? u.inputTokens : estimateTokens(req.system.length + req.prompt.length, images.length);
      const outputTokens = measured ? u.outputTokens : estimateTokens(text.length);
      this.usage.calls++;
      this.usage.inputTokens += inputTokens;
      this.usage.outputTokens += outputTokens;
      record({ at: Date.now(), model: this.model, inputTokens, outputTokens, ...(measured ? {} : { estimated: true }) });
      return text;
    } catch (e) {
      if (e instanceof RpcError && /auth|log ?in|unauthenticated/i.test(e.message)) {
        throw new Error(`Antigravity não está logado: use o botão "Logar no Antigravity" (${e.message})`);
      }
      throw e;
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
      conn.close();
      // no Windows a pasta fica presa até o processo sair de vez
      void fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  }

  /** Modelo e esforço pelas opções que a sessão anunciou; sem elas, pelo session/set_model. */
  private async selectModel(conn: AcpConnection, session: any) {
    const { sessionId } = session;
    const options: any[] = Array.isArray(session.configOptions) ? session.configOptions : [];
    const option = (category: string) => options.find((o) => o?.category === category || o?.id === category);
    const model = option('model');
    if (model) await conn.request('session/set_config_option', { sessionId, configId: model.id, value: this.model });
    else {
      try {
        await conn.request('session/set_model', { sessionId, modelId: this.model });
      } catch (e) {
        if (!(e instanceof RpcError) || e.code !== METHOD_NOT_FOUND) throw e;
        this.onNotice?.(`Esta versão do Antigravity não deixa escolher o modelo (${this.model}); usando o padrão da conta`);
      }
    }
    const effort = option('thought_level');
    if (effort) await conn.request('session/set_config_option', { sessionId, configId: effort.id, value: this.effort }).catch(() => {});
  }
}
