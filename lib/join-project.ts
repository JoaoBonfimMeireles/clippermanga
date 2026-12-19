// Projeto de junção: as partes escolhidas viram UM projeto editável (contínuo, sem ganchos), com as imagens, os cortes, a narração
// e a música de cada parte. Cada imagem guarda de qual parte veio (`src`).
//
// Fluxo próprio de junção (diferente do de uma parte): as partes já foram editadas, validadas e ajustadas uma a uma, então aqui
// não há roteiro, edição, validação nem ajuste no computador. Só:
//   1. "Revisar emendas" (job `seams`): a IA lê o fim de uma parte com o começo da seguinte e reescreve ou tira falas repetidas,
//      estranhas ou fora de ordem (a imagem de uma fala tirada sai junto).
//   2. Renderizar.
//
// TRAVA: toda página copiada já nasce travada (lockedPages), e cada imagem tem uma impressão digital (`joinOf.snap`) do que
// a junção deixou. A revisão só mexe em imagem cuja impressão ainda é a mesma: se você editou qualquer coisa dela à mão
// (texto, recorte, zoom, estica, música do corte, imagem extra), ela fica como está. Sem impressão registrada, nada é mexido.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { extractJson } from '@clipper/editing-planner';
import { jobLLM } from './ai-meter';
import type { JobCtx } from './jobs';
import { isHook, partNumber } from './part-hooks';
import { seriesKey } from './series';
import { createProject, listProjects, projectDir, readProject, updateProject } from './store';
import { cleanSpeechText } from './speech-text';
import type { Shot, StudioPage, StudioProject } from './types';

/** Quantas falas de cada lado da emenda a IA vê (e pode consertar). */
const WINDOW = 20;
/** Trava de segurança: quantas falas saem por passada (repetição de sentido). */
const MAX_DROP = 10;
/** Passadas por emenda: a seguinte relê o que ficou e conserta o que sobrou; para quando não muda mais nada. */
const MAX_PASSES = 3;

/** Arquivos da pasta da parte que não vão para o projeto de junção (o projeto próprio, vídeos, publicação e caches). */
const SKIP = new Set(['project.json', 'videos', 'publish', '.progress', 'page-notes.json', 'page-hashes.json']);

const SYSTEM_SEAM = `Você é o revisor de CONTINUIDADE de um vídeo narrado de mangá, em primeira pessoa pelo protagonista, em português do Brasil.
Um projeto junta várias partes da mesma história, que foram narradas separadamente. Você recebe as ÚLTIMAS falas da parte anterior e as PRIMEIRAS falas da parte seguinte, numeradas (#n), com o capítulo de cada uma.
Deixe o trecho inteiro linear e natural, como se o vídeo tivesse sido narrado de uma vez só. Procure e CONSERTE:
- fala repetida ou duplicada, ou duas falas que contam a mesma coisa com outras palavras (inclusive dentro da mesma parte);
- fala estranha, sem nexo, truncada ou que não se liga à anterior nem à seguinte;
- salto, contradição, coisa fora de ordem, pessoa que aparece sem ser apresentada, pergunta ou ação que ficou no ar;
- recomeço da parte seguinte que volta a contar ou a apresentar o que já foi contado.
Você tem liberdade para mexer em QUALQUER fala mostrada:
- "edits": reescrever a fala. Mantenha o jeito de narrar e um tamanho parecido, e NÃO invente fato novo.
- "drop": tirar a fala que só repete ou que não serve (a imagem dela sai junto). Nunca tire uma fala que traz fato necessário: nesse caso, reescreva.
- Se a imagem não combina com a fala, NÃO tire por isso: escreva em "notes" para o dono do canal decidir.
Todo problema de TEXTO que você citar em "notes" tem que vir consertado em "edits" ou "drop": apontar sem consertar deixa o erro ir para o vídeo.
Se não houver nada a consertar, responda "edits": [], "drop": [] e "ok": true.
Responda SOMENTE JSON: {"ok": true|false, "notes": "1 frase curta sobre a emenda", "edits": [{"n": 12, "text": "..."}], "drop": [{"n": 13, "why": "..."}]}`;

type SeamResult = { ok: boolean; notes: string; edits: { n: number; text: string }[]; drop: { n: number; why: string }[] };
type LLMLike = Pick<ReturnType<typeof jobLLM>, 'complete'>;

/** Impressão digital de uma imagem: tudo o que o usuário pode ter ajustado à mão. Qualquer mudança aqui conta como edição sua. */
export function hashShot(s: Shot): string {
  const picked = [s.pageId, s.text, s.duration, s.focus, s.motion, s.fit, s.scroll, s.rotate, s.stretch, s.zoom, s.bgBand, s.solo, s.speed, s.impact, s.audioCuts, s.extra, s.hook, s.src];
  return createHash('sha1').update(JSON.stringify(picked)).digest('hex').slice(0, 16);
}

/** Cópia de uma parte dentro do projeto de junção: a pasta inteira (páginas, gravações da narração), sem o que não é do vídeo. */
function copyPartFiles(fromId: string, toDir: string): void {
  const from = projectDir(fromId);
  fs.mkdirSync(toDir, { recursive: true });
  for (const entry of fs.readdirSync(from)) {
    if (SKIP.has(entry) || entry.endsWith('.tmp')) continue;
    fs.cpSync(path.join(from, entry), path.join(toDir, entry), { recursive: true, filter: (f) => !f.split(/[\/]/).includes('fx') });
  }
}

/** Vozes já geradas de cada parte (o cache é por texto+voz): o projeto de junção reaproveita e não gasta voz de novo. */
function copyVoiceCache(fromId: string, toTts: string): void {
  const src = path.join(projectDir(fromId), '.progress', 'tts');
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(toTts, { recursive: true });
  fs.cpSync(src, toTts, { recursive: true, force: false, errorOnExist: false }); // o que já existe fica como está
}

/** Título: "Tomb Raider King · Partes 1 e 2" (consecutivas: "Partes 1 a 4"); sem número: os nomes com " + ". */
function joinTitle(parts: StudioProject[], labels: string[]): string {
  const base = (parts[0].series?.trim() || parts[0].title).trim();
  const nums = parts.map(partNumber);
  if (nums.every(Boolean) && nums.every((x, i) => !i || x === nums[i - 1] + 1)) {
    return `${base} · ${nums.length === 2 ? `Partes ${nums[0]} e ${nums[1]}` : `Partes ${nums[0]} a ${nums[nums.length - 1]}`}`;
  }
  return `${base} · ${labels.join(' + ')}`;
}

/**
 * Cria o projeto de junção das partes escolhidas (na ordem dada; com números, pela ordem da história). Não renderiza.
 * `review: false` pula a revisão das emendas (útil para testar só a cópia).
 */
export async function createJoinProject(ids: string[], ctx: JobCtx, opts: { review?: boolean; llm?: LLMLike } = {}): Promise<string> {
  const uniq = [...new Set(ids)];
  if (uniq.length < 2) throw new Error('Marque pelo menos duas partes para criar o projeto de junção.');
  const parts = uniq.map((id) => {
    const o = readProject(id);
    if (!o) throw new Error('Uma das partes escolhidas não existe mais');
    return o;
  });
  // ordem da história: pelo número da parte (o painel da tela pode mandar fora de ordem); sem números, a ordem dada
  if (parts.every((o) => partNumber(o))) parts.sort((a, b) => partNumber(a) - partNumber(b));
  const key = seriesKey(parts[0]);
  if (parts.some((o) => seriesKey(o) !== key)) throw new Error('As partes escolhidas são de obras diferentes: escolha só partes da mesma obra');
  if (new Set(parts.map((o) => o.format)).size > 1) throw new Error('As partes têm formatos diferentes (horizontal/vertical): não dá para juntar');
  const semRoteiro = parts.find((o) => !o.shots.some((s) => !isHook(s)));
  if (semRoteiro) throw new Error(`"${semRoteiro.title}" ainda não tem imagens: gere o roteiro antes de juntar`);
  const existing = listProjects().find((o) => o.joinOf && o.joinOf.ids.length === uniq.length && uniq.every((x) => o.joinOf!.ids.includes(x)));
  if (existing) throw new Error(`Já existe o projeto de junção destas partes: "${existing.title}"`);

  const labels = parts.map((o) => o.partLabel?.trim() || (partNumber(o) ? `Parte ${partNumber(o)}` : o.title));
  const title = joinTitle(parts, labels);
  const last = parts[parts.length - 1];
  const proj = createProject(title);
  const dir = projectDir(proj.id);

  ctx.progress(0.02, 'Copiando as partes para o projeto de junção');
  const pages: StudioPage[] = [];
  const shots: Shot[] = [];
  const pageScript: Record<string, string> = {};
  const chapterContexts: Record<string, string> = {};
  const chapterRelevance: Record<string, 'alta' | 'media' | 'baixa' | 'pular'> = {};
  const cutWords = new Set<string>();
  parts.forEach((o, i) => {
    const rel = `partes/${i + 1}`;
    copyPartFiles(o.id, path.join(dir, rel));
    copyVoiceCache(o.id, path.join(dir, '.progress', 'tts'));
    const pm = new Map<string, string>();
    for (const pg of o.pages) {
      const nid = `${i + 1}-${pg.id}`;
      pm.set(pg.id, nid);
      pages.push({ ...pg, id: nid, file: `${rel}/${pg.file}` });
      if (o.pageScript?.[pg.id]) pageScript[nid] = o.pageScript[pg.id];
    }
    for (const s of o.shots) {
      if (isHook(s)) continue;
      shots.push({
        ...structuredClone(s),
        id: randomUUID(),
        pageId: pm.get(s.pageId) ?? s.pageId,
        extra: s.extra?.map((v) => ({ ...v, pageId: pm.get(v.pageId) ?? v.pageId })),
        src: o.id,
      });
    }
    Object.assign(chapterContexts, o.chapterContexts ?? {});
    Object.assign(chapterRelevance, o.chapterRelevance ?? {});
    for (const w of o.cutWords ?? []) cutWords.add(w);
  });
  // música: a última parte que tinha uma; começa no início do vídeo junto e vale por tudo (o volume e o corte são seus)
  const bgmFrom = [...parts].reverse().find((o) => o.bgm?.trackId);
  const snap = Object.fromEntries(shots.map((s) => [s.id, hashShot(s)]));

  updateProject(proj.id, (cur) => {
    cur.series = parts[0].series?.trim() || parts[0].title;
    cur.context = last.context;
    cur.format = last.format;
    cur.narration = last.narration;
    cur.voice = last.voice;
    cur.endSilence = last.endSilence;
    cur.endTalkPad = last.endTalkPad;
    cur.subtitles = last.subtitles;
    cur.englishAudio = last.englishAudio;
    cur.autoPaid = last.autoPaid;
    cur.scrollEdit = last.scrollEdit;
    cur.auto = false;
    cur.pages = pages;
    cur.shots = shots;
    cur.pageScript = pageScript;
    cur.chapterContexts = chapterContexts;
    cur.chapterRelevance = chapterRelevance;
    // todas as páginas travadas: roteiro, edição, validação e ajuste no computador não tocam em nada desta junção
    cur.lockedPages = pages.map((x) => x.id);
    if (cutWords.size) cur.cutWords = [...cutWords];
    if (bgmFrom?.bgm) cur.bgm = { ...bgmFrom.bgm, start: 0, length: undefined };
    cur.joinOf = { ids: parts.map((o) => o.id), labels, at: new Date().toISOString(), snap };
  });

  ctx.log(`Projeto de junção criado: ${shots.length} imagens de ${parts.length} partes (tudo travado para edição automática)`);
  if (opts.review === false) return `Projeto de junção criado: "${title}" (${shots.length} imagens). Revise as emendas e renderize.`;
  const msg = await reviewJoinSeams(proj.id, ctx, { llm: opts.llm });
  return `Projeto de junção criado: "${title}" (${shots.length} imagens, ${parts.length} partes). ${msg}`;
}

/** Quem pode ser alterado pela revisão: a imagem ainda igual ao que a junção (ou a própria revisão) deixou. */
const untouched = (snap: Record<string, string>) => (s: Shot) => !!snap[s.id] && snap[s.id] === hashShot(s);

/**
 * Revisa as emendas de um projeto de junção (job `seams`). Só mexe em imagens SEM edição sua: o que você ajustou à mão fica como está.
 * Atualiza a impressão digital das imagens que a própria revisão mudou, para não tratá-las como edição sua depois.
 */
export async function reviewJoinSeams(projectId: string, ctx: JobCtx, opts: { llm?: LLMLike } = {}): Promise<string> {
  const p = readProject(projectId);
  if (!p?.joinOf) throw new Error('Este projeto não é um projeto de junção');
  const shots = [...p.shots];
  const snap: Record<string, string> = { ...(p.joinOf.snap ?? {}) };
  const canEdit = untouched(snap);
  const labels = p.joinOf.labels;
  const chapterOf = new Map(p.pages.map((pg) => [pg.id, pg.chapter]));
  const chapterOfSrc = (src: string, pick: 'last' | 'first') => {
    const cs = [...new Set(shots.filter((s) => s.src === src).map((s) => chapterOf.get(s.pageId) ?? ''))].filter(Boolean);
    const sel = pick === 'last' ? cs.slice(-2) : cs.slice(0, 2);
    return sel.map((c) => `${c}: ${p.chapterContexts?.[c] ?? ''}`).join('\n').slice(0, 1200);
  };
  const llm = (opts.llm ?? jobLLM(ctx)) as ReturnType<typeof jobLLM>;
  const notes: string[] = [];
  let protectedCount = 0;
  const ids = p.joinOf.ids;
  for (let k = 1; k < ids.length; k++) {
    ctx.progress(0.1 + ((k - 1) / (ids.length - 1)) * 0.85, `Revisando a emenda ${labels[k - 1]} → ${labels[k]}`);
    const seam = {
      series: p.series || p.title,
      prevLabel: labels[k - 1],
      nextLabel: labels[k],
      prevCtx: chapterOfSrc(ids[k - 1], 'last'),
      nextCtx: chapterOfSrc(ids[k], 'first'),
    };
    let note = '';
    let total = 0;
    try {
      for (let pass = 1; pass <= MAX_PASSES; pass++) {
        const b = shots.findIndex((s) => s.src === ids[k]);
        if (b <= 0) break;
        const r = await reviewSeam(llm, shots, b, seam, chapterOf, ctx);
        const before = shots.length;
        const res = applySeam(shots, b, r, ctx, canEdit);
        for (const id of res.changed) {
          const s = shots.find((x) => x.id === id);
          if (s) snap[id] = hashShot(s);
        }
        protectedCount += res.protectedCount;
        note = r.notes || (r.ok ? 'emenda ok' : 'confira a emenda');
        const done = res.changed.length + (before - shots.length);
        total += done;
        if (!done) break;
      }
      if (note) notes.push(`${labels[k - 1]} → ${labels[k]}: ${note}${total ? ` (${total} ajuste(s))` : ''}`);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      const msg = (e as Error).message.slice(0, 160);
      ctx.log(`Revisão da emenda ${labels[k - 1]} → ${labels[k]} não saiu (${msg}): confira a emenda à mão`);
      notes.push(`${labels[k - 1]} → ${labels[k]}: revisão não saiu`);
    }
  }
  if ('report' in llm) ctx.log((llm as ReturnType<typeof jobLLM>).report());
  updateProject(projectId, (cur) => {
    cur.shots = shots;
    cur.joinOf = { ...cur.joinOf!, snap };
  });
  for (const n of notes) ctx.log(`Emenda: ${n}`);
  if (protectedCount) ctx.log(`${protectedCount} fala(s) não foram mexidas: você já tinha editado a imagem à mão`);
  return `Emendas revisadas: ${notes.join(' | ')}`;
}

/** Trecho em volta de uma emenda: as últimas falas da parte anterior e as primeiras da seguinte (índice da emenda = primeira imagem da seguinte). */
async function reviewSeam(
  llm: ReturnType<typeof jobLLM>,
  shots: Shot[],
  b: number,
  seam: { series: string; prevLabel: string; nextLabel: string; prevCtx: string; nextCtx: string },
  chapterOf: Map<string, string>,
  ctx: JobCtx,
): Promise<SeamResult> {
  const lo = Math.max(0, b - WINDOW);
  const hi = Math.min(shots.length, b + WINDOW);
  const lines = shots.slice(lo, hi).map((s, j) => {
    const i = lo + j;
    const where = i < b ? seam.prevLabel : seam.nextLabel;
    return `#${i + 1} | ${where} | ${chapterOf.get(s.pageId) ?? '?'} | ${s.text.replace(/\s+/g, ' ').trim() || '(sem fala)'}`;
  });
  const raw = await llm.complete({
    system: SYSTEM_SEAM,
    prompt: `Obra: ${seam.series}\nResumo do fim da parte anterior:\n${seam.prevCtx || '(sem resumo)'}\nResumo do começo da parte seguinte:\n${seam.nextCtx || '(sem resumo)'}\n\nFalas (a emenda é entre #${b} e #${b + 1}):\n${lines.join('\n')}`,
    maxTokens: 6000,
    temperature: 0.3,
    signal: ctx.signal,
  });
  const out = extractJson(raw) as Partial<SeamResult> & { edits?: unknown[]; drop?: unknown[] };
  return {
    ok: out.ok !== false,
    notes: cleanSpeechText(String(out.notes ?? '')).trim(),
    edits: (out.edits ?? []).map((e) => e as { n: number; text: string }).filter((e) => Number.isFinite(e?.n) && typeof e.text === 'string'),
    drop: (out.drop ?? []).map((d) => d as { n: number; why: string }).filter((d) => Number.isFinite(d?.n)),
  };
}

/**
 * Aplica a revisão: reescreve falas do trecho e tira as que repetem. Só mexe em imagem que `canEdit` aceita (sem edição sua).
 * Devolve os ids das imagens alteradas e quantas foram protegidas.
 */
function applySeam(shots: Shot[], b: number, r: SeamResult, ctx: JobCtx, canEdit: (s: Shot) => boolean): { changed: string[]; protectedCount: number } {
  const changed: string[] = [];
  let protectedCount = 0;
  // o mesmo trecho que a IA viu: o que ela aponta ali, ela consegue consertar
  const lo = Math.max(0, b - WINDOW);
  const hi = Math.min(shots.length, b + WINDOW);
  for (const e of r.edits) {
    const idx = e.n - 1;
    const text = cleanSpeechText(e.text).trim();
    if (idx < lo || idx >= hi || !text || text === shots[idx].text) continue;
    if (!canEdit(shots[idx])) {
      protectedCount++;
      ctx.log(`Emenda: fala #${e.n} protegida (você editou essa imagem à mão): não mexi`);
      continue;
    }
    ctx.log(`Emenda: fala #${e.n} reescrita: "${text}"`);
    shots[idx] = { ...shots[idx], text, audioCuts: undefined };
    changed.push(shots[idx].id);
  }
  const drops = [...new Set(r.drop.slice(0, MAX_DROP).map((d) => d.n - 1))]
    .filter((idx) => idx >= lo && idx < hi && idx >= 0 && idx < shots.length && !!shots[idx].text.trim());
  for (const idx of drops.sort((x, y) => y - x)) {
    if (!canEdit(shots[idx])) {
      protectedCount++;
      ctx.log(`Emenda: fala #${idx + 1} protegida (você editou essa imagem à mão): não tirei`);
      continue;
    }
    const why = r.drop.find((d) => d.n - 1 === idx)?.why ?? '';
    ctx.log(`Emenda: fala #${idx + 1} tirada (repetia a outra parte)${why ? `: ${why}` : ''}`);
    shots.splice(idx, 1);
  }
  return { changed, protectedCount };
}

/**
 * Escopo dos shorts de um projeto de junção: só as imagens da última parte (a mais recente). Projeto comum: o próprio projeto.
 * A linha do tempo inteira continua intacta; o plano de shorts só enxerga esse trecho.
 */
export function shortsScope(p: StudioProject): StudioProject {
  if (!p.joinOf?.ids.length) return p;
  const last = p.joinOf.ids[p.joinOf.ids.length - 1];
  const start = p.shots.findIndex((s) => s.src === last);
  return start > 0 ? { ...p, shots: p.shots.slice(start) } : p;
}
