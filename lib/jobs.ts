// Jobs no próprio processo do Next (sem worker separado: o app é enxuto).
// Cada etapa (mudança de mensagem de progresso) e cada aviso vira uma linha com horário em job.logs,
// que a tela mostra ao expandir o job — sem custo de IA.
// O registro também é salvo em disco (<projeto>/.progress/jobs.json, últimas 24 h): se o servidor reiniciar,
// a tela ainda mostra o que foi feito, e o job aparece como interrompido. Os jobs longos (edição, roteiro)
// guardam o trabalho já concluído em lib/checkpoint.ts e o reaproveitam ao rodar de novo.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { claudeLimits } from '@clipper/ai-providers';
import { CHECKPOINT_TTL_MS } from './checkpoint';
import { PauseControl, pauseContext } from './pause';
import { peekProject, projectDir, updateProject } from './store';
import type { JobInfo } from './types';

const g = globalThis as unknown as { __mangaJobs?: Map<string, JobInfo> };
const jobs = (g.__mangaJobs ??= new Map());

export interface JobCtx {
  progress: (x: number, message?: string) => void;
  log: (m: string) => void;
  /** Disparado pelo botão Cancelar. */
  signal?: AbortSignal;
  /** Portão da reserva paga (Claude): pergunta na tela "usar o Claude?" e guarda a resposta do job. */
  paid?: PaidGate;
  /** Gerar roteiro e editar com IA: só Antigravity, sem a reserva do Claude. */
  noClaude?: boolean;
  /** Modelo fixado no projeto para leitura e roteiro (project.aiLevel). */
  aiLevel?: 'sonnet';
  /** Pausa o job e espera a resposta do usuário na tela (POST kind 'resume'). */
  pause?: (info: JobPause) => Promise<JobAnswer>;
}

export interface PaidGate {
  allowed(): boolean;
  denied(): boolean;
  ask(): void;
}

/** Resposta da tela à pergunta "OmniRoute fora: usar o Claude?" de um job. */
export function answerPaid(id: string, yes: boolean): boolean {
  const j = jobs.get(id);
  if (!j || j.status !== 'running') return false;
  j.paid = yes ? 'yes' : 'no';
  delete j.askPaid;
  j.logs.push(`${clock()}  ${yes ? '▶ Você liberou o Claude para este job' : '⏸ Você recusou o Claude: esperando a OmniRoute voltar (sem gastar)'}`);
  persist(j.projectId, true);
  return true;
}

/** Pergunta mostrada na tela enquanto o job está pausado. */
export interface JobPause {
  chapter: string;
  url: string;
  error: string;
  tried: string[];
}
export interface JobAnswer {
  url?: string;
  html?: string;
  skip?: boolean;
}
/** JobInfo com a pausa pendente (o tipo base fica em types.ts). */
export type JobWithPause = JobInfo & { pause?: JobPause };

const gw = globalThis as unknown as { __mangaJobWaits?: Map<string, (a: JobAnswer) => void> };
const waits: Map<string, (a: JobAnswer) => void> = (gw.__mangaJobWaits ??= new Map());

/** Responde a um job pausado; false se ele não está esperando. */
export function resumeJob(id: string, answer: JobAnswer): boolean {
  const w = waits.get(id);
  if (!w) return false;
  waits.delete(id);
  w(answer);
  return true;
}

const gc = globalThis as unknown as { __mangaJobAborts?: Map<string, AbortController> };
const aborts = (gc.__mangaJobAborts ??= new Map());

/** Cancela um job em andamento (o trabalho já salvo no progresso continua valendo). */
export function cancelJob(id: string): boolean {
  const a = aborts.get(id);
  if (!a) return false;
  a.abort();
  return true;
}

const gp = globalThis as unknown as { __mangaJobHolds?: Map<string, PauseControl> };
const holds = (gp.__mangaJobHolds ??= new Map());

/** Pausa ou retoma um job em andamento. O passo já começado (chamada de IA, parte do vídeo) termina; o próximo espera. */
export function holdJob(id: string, paused: boolean): boolean {
  const j = jobs.get(id);
  const h = holds.get(id);
  if (!j || !h || j.status !== 'running') return false;
  if (!!j.pausedAt === paused) return true;
  if (paused) j.pausedAt = Date.now();
  else {
    j.pausedMs = (j.pausedMs ?? 0) + Date.now() - j.pausedAt!;
    delete j.pausedAt;
  }
  j.logs.push(`${clock()}  ${paused ? '⏸ Pausado por você (o passo em andamento termina e o resto espera)' : '▶ Retomado'}`);
  h.set(paused);
  persist(j.projectId, true);
  return true;
}

const MAX_LOGS = 500;
const clock = () => new Date().toLocaleTimeString('pt-BR', { hour12: false });
const INTERRUPTED = 'Interrompido (o servidor reiniciou). Rode de novo: o que já foi feito é reaproveitado.';

// pausado quando o app reiniciou: continua contando como pausado, e Retomar roda a etapa de novo
const PAUSED_RESTART = 'Pausado (o app reiniciou). Clique em Retomar: o que já foi feito é reaproveitado.';

const jobsFile = (projectId: string) => path.join(projectDir(projectId), '.progress', 'jobs.json');

// a tela consulta os jobs a cada ~1 s: só relê o arquivo quando ele muda (stat é bem mais barato que ler + JSON.parse)
const diskCache = new Map<string, { key: string; list: JobInfo[] }>();
function readDisk(projectId: string): JobInfo[] {
  try {
    const f = jobsFile(projectId);
    const st = fs.statSync(f);
    const key = `${st.mtimeMs}:${st.size}`;
    let hit = diskCache.get(f);
    if (hit?.key !== key) diskCache.set(f, (hit = { key, list: JSON.parse(fs.readFileSync(f, 'utf8')) as JobInfo[] }));
    const list = hit.list;
    const now = Date.now();
    return list.filter((j) => now - (j.endedAt ?? j.pausedAt ?? j.startedAt ?? 0) < CHECKPOINT_TTL_MS);
  } catch {
    return [];
  }
}

/** Grava os jobs do projeto (memória + o que já estava em disco), no máximo a cada 1 s por projeto. */
const pending = new Map<string, NodeJS.Timeout>();
function persist(projectId: string, now = false) {
  const write = () => {
    pending.delete(projectId);
    try {
      if (!fs.existsSync(path.join(projectDir(projectId), 'project.json'))) return; // projeto excluído: não recria a pasta
      const mem = [...jobs.values()].filter((j) => j.projectId === projectId);
      const ids = new Set(mem.map((j) => j.id));
      const all = [...readDisk(projectId).filter((j) => !ids.has(j.id)), ...mem].slice(-50);
      const f = jobsFile(projectId);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(all));
      try {
        fs.renameSync(tmp, f);
      } catch {
        fs.writeFileSync(f, fs.readFileSync(tmp));
        fs.rmSync(tmp, { force: true });
      }
    } catch {
      /* registro é só conveniência: nunca derruba o job */
    }
  };
  if (now) {
    clearTimeout(pending.get(projectId));
    return write();
  }
  if (!pending.has(projectId)) pending.set(projectId, setTimeout(write, 1000));
}

/** Passos que o modo automático emenda: download → roteiro → edição → validação → ajuste no computador → render → inglês (se marcado). */
const AUTO_NEXT: Record<string, string | undefined> = { import: 'script', script: 'edit', edit: 'check', check: 'model', model: 'render', render: 'english', seams: 'render' /* só existe em projeto de junção */ };

/** Modo automático no servidor: o passo terminou bem e o projeto está com `auto` → pede o próximo pela própria rota (mesmas travas). */
function chainNext(job: JobInfo, tries = 0): void {
  const p = peekProject(job.projectId);
  const next = AUTO_NEXT[job.kind];
  if (!p?.auto || !next || (job.kind === 'render' && !p.englishAudio)) return;
  if (next === 'edit' && p.holdBeforeEdit) return void console.log(`[manga:auto] ${job.projectId}: parado antes de Editar com IA (holdBeforeEdit)`);
  // baixou capítulos: o roteiro começa quando o último download terminar (junção não tem roteiro)
  if (job.kind === 'import' && (p.joinOf || projectJobs(job.projectId).some((j) => j.kind === 'import' && j.status === 'running'))) return;
  // modo teste: não renderiza (o dono ainda vai ajustar os cortes, e o "Teste finalizado" refaz tudo)
  if (next === 'render' && p.test) return;
  const port = process.env.PORT || '3100';
  fetch(`http://127.0.0.1:${port}/api/projects/${job.projectId}/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: next }) })
    .then(async (r) => {
      if (r.ok) {
        console.log(`[manga:auto] ${job.projectId}: ${job.kind} → ${next}`);
        return;
      }
      // outro processo ainda terminando: tenta de novo; recusa de verdade (ex.: falta validar) para a cadeia
      if (r.status === 409 && tries < 20) return void setTimeout(() => chainNext(job, tries + 1), 3000);
      console.error(`[manga:auto] ${job.projectId}: não consegui iniciar ${next}: ${await r.text().catch(() => r.status)}`);
    })
    .catch(() => {
      if (tries < 5) setTimeout(() => chainNext(job, tries + 1), 3000);
    });
}

/** Pede uma etapa pela própria rota; rota ocupada (409) tenta de novo por até ~1 min. */
function postStep(projectId: string, route: string, body: FormData | string, tries = 0): void {
  const headers: Record<string, string> = typeof body === 'string' ? { 'content-type': 'application/json' } : {};
  fetch(`http://127.0.0.1:${process.env.PORT || '3100'}/api/projects/${projectId}/${route}`, { method: 'POST', headers, body })
    .then(async (r) => {
      if (r.ok) return void console.log(`[manga:pos-render] ${projectId}: ${route} iniciado`);
      if (r.status === 409 && tries < 20) return void setTimeout(() => postStep(projectId, route, body, tries + 1), 3000);
      console.error(`[manga:pos-render] ${projectId}: ${route} não iniciou: ${await r.text().catch(() => r.status)}`);
    })
    .catch(() => {
      if (tries < 5) setTimeout(() => postStep(projectId, route, body, tries + 1), 3000);
    });
}

/** Título, descrição, tags e shorts do vídeo que acabou de sair (mesmos padrões dos botões da tela 3). */
function publishAndShorts(projectId: string): void {
  const p = peekProject(projectId);
  if (!p) return;
  const form = new FormData();
  form.append('prompt', p.publish?.prompt ?? '');
  postStep(projectId, 'publish', form);
  postStep(projectId, 'jobs', JSON.stringify({ kind: 'shorts', count: 5 }));
}

export function startJob(kind: JobInfo['kind'], projectId: string, run: (ctx: JobCtx, signal: AbortSignal) => Promise<string | void>, opts: { chain?: boolean } = {}): JobInfo {
  const ac = new AbortController();
  const job: JobInfo = { id: randomUUID(), kind, projectId, status: 'running', progress: 0, message: 'Começando…', logs: [], startedAt: Date.now() };
  jobs.set(job.id, job);
  if (peekProject(projectId)?.autoPaid) job.paid = 'yes'; // check do topo: usa o Claude direto se a OmniRoute acabar
  aborts.set(job.id, ac);
  const hold = new PauseControl(ac.signal);
  holds.set(job.id, hold);
  // quanto do limite de 5 h do plano do Claude este processo gasta: soma das subidas do medidor (descidas = janela renovou)
  // o medidor oscila (respostas fora de ordem: 52→54→52): vale a MAIOR leitura desde o começo; só uma queda grande é janela renovada
  let qBase: number | null = null, qPeak = 0, qDone = 0;
  const sampleQuota = () => {
    try {
      const l = claudeLimits();
      if (!l || typeof l.fiveHour !== 'number' || Date.now() - l.at > 15 * 60_000) return;
      const q = l.fiveHour;
      if (qBase === null) qBase = qPeak = q;
      else if (q < qPeak - 0.15) {
        qDone += qPeak - qBase;
        qBase = qPeak = q;
      } else if (q > qPeak) qPeak = q;
      job.quotaUsed = qDone + (qPeak - qBase);
    } catch {
      /* medidor é só informação */
    }
  };
  sampleQuota();
  const push = (line: string) => {
    sampleQuota();
    job.logs.push(`${clock()}  ${line}`);
    if (job.logs.length > MAX_LOGS) job.logs.splice(0, job.logs.length - MAX_LOGS);
    persist(projectId);
  };
  const ctx: JobCtx = {
    progress: (x, m) => {
      job.progress = Math.max(0, Math.min(1, x));
      if (m && m !== job.message) push(m);
      if (m) job.message = m;
    },
    log: (m) => {
      push(m);
      console.log(`[manga:${kind}] ${m}`);
    },
    signal: ac.signal,
    noClaude: false,
    aiLevel: ['import', 'script', 'context', 'hooks', 'polish'].includes(kind) ? peekProject(projectId)?.aiLevel : undefined,
    paid: {
      // lê o check na hora: marcado depois do processo começar também vale (senão ele fica parado na pergunta)
      allowed: () => job.paid === 'yes' || (job.paid !== 'no' && !!peekProject(projectId)?.autoPaid),
      denied: () => job.paid === 'no',
      ask: () => {
        if (job.askPaid || job.paid) return;
        job.askPaid = true;
        push('⚠ OmniRoute fora do ar: usar o Claude (gasta o seu plano)? Responda Sim ou Não na tela');
        persist(projectId, true);
      },
    },
    pause: (info) =>
      new Promise<JobAnswer>((ok, err) => {
        const j = job as JobWithPause;
        j.pause = info;
        j.message = `Pausado: ${info.chapter} falhou — informe o link certo na aba "Importar e páginas"`;
        push(`⏸ ${info.chapter} falhou (${info.url}): ${info.error}`);
        const done = () => {
          delete j.pause;
          waits.delete(job.id);
        };
        waits.set(job.id, (a: JobAnswer) => {
          done();
          push(a.skip ? `▶ ${info.chapter} pulado` : `▶ Continuando ${info.chapter} com ${a.url || 'o HTML colado'}`);
          ok(a);
        });
        ac.signal.addEventListener('abort', () => (done(), err(new Error('Cancelado'))), { once: true });
      }),
  };
  push('Começando…');
  pauseContext
    .run(hold, async () => {
      const m = await run(ctx, ac.signal);
      await hold.gate(); // pausado no último passo: só conclui (e emenda o próximo do automático) depois de retomar
      return m;
    })
    .finally(() => {
      aborts.delete(job.id);
      holds.delete(job.id);
      if (job.pausedAt) job.pausedMs = (job.pausedMs ?? 0) + Date.now() - job.pausedAt;
      delete job.pausedAt;
    })
    .then((m) => {
      sampleQuota();
      // desmarca ANTES de dar o render por pronto: a tela recarrega o projeto nessa hora
      const publishNow = kind === 'render' && !!opts.chain && !!peekProject(projectId)?.publishAfterRender;
      if (publishNow) updateProject(projectId, (cur) => void delete cur.publishAfterRender);
      Object.assign(job, { status: 'done', progress: 1, message: m || 'Pronto', endedAt: Date.now() });
      push(`✔ ${m || 'Pronto'}`);
      persist(projectId, true);
      if (opts.chain) setTimeout(() => chainNext(job), 1500);
      if (publishNow) setTimeout(() => publishAndShorts(projectId), 1500);
    })
    .catch((e: Error) => {
      sampleQuota();
      console.error(e);
      const msg = ac.signal.aborted ? 'Cancelado' : e.message;
      Object.assign(job, { status: 'error', message: msg, endedAt: Date.now() });
      push(`✖ ${msg}`);
      persist(projectId, true);
    });
  return job;
}

export const getJob = (id: string) => jobs.get(id) ?? null;

/** Jobs do projeto: os da memória e, das últimas 24 h, os salvos em disco (os que ficaram "rodando" sem processo = interrompidos). */
export function projectJobs(projectId: string): JobInfo[] {
  const mem = [...jobs.values()].filter((j) => j.projectId === projectId);
  const ids = new Set(mem.map((j) => j.id));
  const old = readDisk(projectId)
    .filter((j) => !ids.has(j.id))
    .map((j) => (j.status === 'running' ? { ...j, status: 'error' as const, message: j.pausedAt ? PAUSED_RESTART : INTERRUPTED } : j));
  return [...old, ...mem].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
}

/** Há processo pausado no projeto: rodando e pausado, ou pausado antes de o app reiniciar e ainda não rodado de novo. */
export function isPaused(list: JobInfo[]): boolean {
  return list.some((j) => !!j.pausedAt && (j.status === 'running' || (j.status === 'error' && !list.some((o) => o.kind === j.kind && (o.startedAt ?? 0) > (j.startedAt ?? 0)))));
}
