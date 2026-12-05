// Corrige a narração olhando as páginas: protagonista contado como outra pessoa, gente identificada por roupa/cabelo,
// falas atribuídas à pessoa errada. Só troca o texto (recortes e imagens ficam). Retoma de onde parou.
// Uso (na pasta clippermanga, CLIPPER_ROOT=<monorepo videos>):
//   node ../videos/node_modules/tsx/dist/cli.mjs scripts/fix-narration.ts <id>[:<fala inicial>[-<final>]] [...] [--paralelo=3]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractJson } from '@clipper/editing-planner';
import { runFfmpeg } from '@clipper/video-processing';
import { claudeLimits } from '@clipper/ai-providers';
import { managerProvider } from '../lib/llm';
import { labelsByLooks } from '../lib/looks';
import { NARRATOR_STYLE } from '../lib/narrator';
import { castFor, readNotes } from '../lib/page-notes';
import { findRepeats } from '../lib/repeats';
import { projectDir, readProject, updateProject } from '../lib/store';
import { cleanSpeechText } from '../lib/speech-text';

const PAGES = 7;
const MAX_LINES = 14;

const SYSTEM = `Você revisa a narração de um vídeo de resumo de manhwa, narrado em primeira pessoa pelo protagonista. A narração foi escrita por uma IA que muitas vezes não entendeu as páginas. Você VÊ as páginas (na ordem, com os balões em inglês) e recebe as falas atuais, cada uma ligada a uma página.
Reescreva TODA fala que tiver algum destes erros: o protagonista contado como outra pessoa; alguém identificado por roupa, cabelo, rosto ou corpo; fala atribuída à pessoa errada (confira o rabicho do balão); nome errado; fato que não bate com a página; frase que só descreve o quadro, confusa ou desligada da anterior. Fala que não tem nenhum desses erros NÃO deve ser devolvida: não reescreva por gosto, estilo, riqueza de detalhe ou porque você contaria melhor; na dúvida, mantenha.
Cada texto novo narra o que a página daquela fala mostra, continua a fala anterior, não repete nenhuma frase já dita e tem tamanho parecido com o atual (no máximo 30% a mais). Não adiante o que vem depois. Use só nomes que aparecem nas páginas, na ficha ou nas notas; não invente.
${NARRATOR_STYLE}
Responda SOMENTE JSON: {"fixes":{"<número da fala>":"texto novo"},"memo":"notas curtas e atualizadas para o próximo trecho (até 120 palavras): como é o protagonista agora, quem é quem, nomes já revelados e onde a história está"}`;

type Reply = { fixes?: Record<string, unknown>; memo?: unknown };
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
const log = (...a: unknown[]) => console.log(new Date().toLocaleTimeString('pt-BR'), ...a);

// Pausa pedida pelo usuário: ao chegar neste uso do limite semanal, não começa mais nenhum lote.
const WEEKLY_STOP = 0.75;
const overBudget = () => (claudeLimits()?.sevenDay ?? 0) >= WEEKLY_STOP;

// --manter=<id>:<de>-<ate> : falas que o usuário mandou não alterar
const isKept = (id: string, n: number) => process.argv.some((a) => {
  const m = /^--manter=([0-9a-f-]{36}):(\d+)-(\d+)$/.exec(a);
  return !!m && m[1] === id && n >= Number(m[2]) && n <= Number(m[3]);
});

async function busy(id: string): Promise<boolean> {
  try {
    const jobs = (await (await fetch(`http://127.0.0.1:3100/api/projects/${id}/jobs`)).json()) as { status: string }[];
    return jobs.some((j) => j.status === 'running');
  } catch {
    return false; // servidor desligado: nada rodando
  }
}

async function fix(id: string, first: number, last: number): Promise<void> {
  let p = readProject(id);
  if (!p) throw new Error(`Projeto ${id} não encontrado`);
  const title = p.title.trim();
  if (p.publishedAt) return log(title, '— publicado: não altero');
  const llm = managerProvider();
  if (!llm) throw new Error('Sem Claude configurado');
  // MANGA_FIX_MODEL=sonnet troca o modelo da revisão (padrão: o do gestor)
  if (process.env.MANGA_FIX_MODEL) Object.assign(llm, { model: process.env.MANGA_FIX_MODEL });
  log(title, `— revisão com ${llm.name} (${llm.model})`);
  const progress = path.join(projectDir(id), '.progress');
  fs.mkdirSync(progress, { recursive: true });
  const backup = path.join(progress, 'antes-dos-rotulos.json');
  if (!fs.existsSync(backup)) fs.copyFileSync(path.join(projectDir(id), 'project.json'), backup);
  const ckFile = path.join(progress, 'correcao-narracao.json');
  let ck: { next: number; memo: string; changed: number; failed: number[][] } = { next: first, memo: '', changed: 0, failed: [] };
  try {
    ck = { ...ck, ...JSON.parse(fs.readFileSync(ckFile, 'utf8')) };
  } catch {
    /* começo */
  }
  const end = Math.min(last, p.shots.length);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-narr-'));
  let i = Math.max(ck.next, first) - 1;
  while (i < end) {
    if (overBudget()) return log(title, `— PAUSA: limite semanal em ${Math.round(claudeLimits()!.sevenDay! * 100)}%; retoma na fala ${Math.max(ck.next, first)}`);
    while (await busy(id)) {
      log(title, '— processo rodando no projeto; esperando');
      await sleep(120_000);
    }
    p = readProject(id)!;
    // lote: falas seguidas até completar PAGES páginas
    const rows: number[] = [];
    const pages: string[] = [];
    while (i < end && rows.length < MAX_LINES) {
      const s = p.shots[i];
      if (!pages.includes(s.pageId)) {
        if (pages.length >= PAGES) break;
        pages.push(s.pageId);
      }
      if (s.text && !s.hook && !isKept(id, i + 1)) rows.push(i);
      i++;
    }
    if (!rows.length) continue;
    const images = [];
    for (const [k, pid] of pages.entries()) {
      const pg = p.pages.find((x) => x.id === pid)!;
      const out = path.join(tmp, `${k}.jpg`);
      await runFfmpeg(['-y', '-i', path.join(projectDir(id), pg.file), '-vf', "scale='min(560,iw)':'min(2200,ih)':force_original_aspect_ratio=decrease", '-q:v', '5', '-frames:v', '1', out]);
      images.push({ mimeType: 'image/jpeg' as const, base64: fs.readFileSync(out).toString('base64') });
    }
    const notes = readNotes(id);
    const said = p.shots.slice(Math.max(0, rows[0] - 8), rows[0]).map((s) => s.text).filter(Boolean).join(' ');
    const after = p.shots.slice(i, i + 3).map((s) => s.text).filter(Boolean).join(' ');
    const list = rows
      .map((n) => `[${n + 1}] (imagem ${pages.indexOf(p!.shots[n].pageId) + 1}, ${p!.pages.find((x) => x.id === p!.shots[n].pageId)!.chapter}) ${p!.shots[n].text}${labelsByLooks(p!.shots[n].text) ? '  ⚠ identifica por aparência' : ''}`)
      .join('\n');
    const prompt = `${p.context ? `Obra: ${p.context.slice(0, 1200)}\n` : ''}${castFor(id, pages.flatMap((x) => notes[x]?.characters ?? []))}${ck.memo ? `Notas do trecho anterior: ${ck.memo}\n` : ''}${said ? `Já narrado: "${said.slice(-900)}"\n` : ''}${after ? `Vem depois (não adiante): "${after.slice(0, 300)}"\n` : ''}\nFalas atuais:\n${list}`;
    let got = null as Reply | null;
    for (let attempt = 1; !got; ) {
      try {
        got = extractJson(await llm.complete({ system: SYSTEM, prompt, images, maxTokens: 4000, temperature: 0.4 })) as Reply;
      } catch (e) {
        if (overBudget()) break;
        const msg = (e as Error).message;
        if (/limite|limit|quota|429|overloaded/i.test(msg)) {
          log(title, '— limite da IA; tento de novo em 10 min:', msg.slice(0, 120));
          await sleep(600_000);
        } else if (attempt++ >= 3) {
          log(title, `— falas ${rows[0] + 1}-${rows.at(-1)! + 1} falharam: ${msg.slice(0, 160)}`);
          ck.failed.push([rows[0] + 1, rows.at(-1)! + 1]);
          break;
        } else await sleep(20_000);
      }
    }
    if (got) {
      const before = new Map(rows.map((n) => [p!.shots[n].id, p!.shots[n].text]));
      const wanted = new Map<string, string>();
      for (const [k, v] of Object.entries(got.fixes ?? {})) {
        const n = Number(k) - 1;
        const text = typeof v === 'string' ? cleanSpeechText(v.trim()) : '';
        if (!rows.includes(n) || !text || labelsByLooks(text) || words(text) > Math.ceil(words(p.shots[n].text) * 1.5) + 6) continue;
        wanted.set(p.shots[n].id, text);
      }
      updateProject(id, (cur) => {
        const touched = new Set<string>();
        const put = (sid: string, text: string) => {
          const s = cur.shots.find((x) => x.id === sid);
          if (!s) return;
          s.text = text;
          s.audioCuts = undefined;
          touched.add(s.pageId);
        };
        // só troca o que continua igual ao que foi lido (edição feita no meio tempo vence)
        for (const [sid, text] of wanted) if (cur.shots.find((x) => x.id === sid)?.text === before.get(sid)) put(sid, text);
        // texto novo que repete algo já dito volta ao anterior
        for (const r of findRepeats(cur.shots).removed as { id: string }[]) if (wanted.has(r.id)) { put(r.id, before.get(r.id)!); wanted.delete(r.id); }
        for (const pg of touched) if (cur.pageScript?.[pg]) cur.pageScript[pg] = cur.shots.filter((s) => s.pageId === pg && !s.hook).map((s) => s.text).filter(Boolean).join(' ');
      });
      ck.changed += wanted.size;
      ck.memo = String(got.memo ?? ck.memo).slice(0, 900);
      log(title, `— falas ${rows[0] + 1}-${rows.at(-1)! + 1} de ${end}: ${wanted.size} reescrita(s)`);
    }
    if (!got && overBudget()) continue; // lote não feito: não avança o ponto de retomada
    ck.next = i + 1;
    fs.writeFileSync(ckFile, JSON.stringify(ck));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  log(title, `— FIM: ${ck.changed} fala(s) reescrita(s)${ck.failed.length ? `; trechos que falharam: ${JSON.stringify(ck.failed)}` : ''}`);
}

const args = process.argv.slice(2);
const parallel = Number(args.find((a) => a.startsWith('--paralelo='))?.split('=')[1]) || 1;
const queue = args.filter((a) => !a.startsWith('--'));
async function main() {
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      for (let a = queue.shift(); a; a = queue.shift()) {
        const [id, range] = a.split(':');
        const [from, to] = (range ?? '').split('-').map(Number);
        try {
          await fix(id, from || 1, to || Infinity);
        } catch (e) {
          log(id, 'ERRO:', (e as Error).message);
        }
      }
    }),
  );
}
void main();
