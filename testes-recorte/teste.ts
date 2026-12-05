// Teste isolado de três jeitos de recortar, em 25 partes que o dono ajustou à mão. SÓ LÊ o projeto.
// Uso (na pasta clippermanga, CLIPPER_ROOT=<monorepo videos>): node ../videos/node_modules/tsx/dist/cli.mjs testes-recorte/teste.ts
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createLLM, type LLMImage } from '@clipper/ai-providers';
import { getAppSettings } from '@clipper/shared/server';
import { extractJson } from '@clipper/editing-planner';
import { runFfmpeg } from '@clipper/video-processing';
import { bulkSaves, logFile } from '../lib/learning';
import { projectDir, readProject } from '../lib/store';
import type { Rect, Shot, StudioPage } from '../lib/types';

for (const k of Object.keys(process.env)) if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK)/.test(k)) delete process.env[k];

const ID = 'fbd4a5ba-49ce-4227-8f81-e963f01d575f';
const FROM = 1073, TO = 1342, N = 25; // revisadas depois da 5ª rodada; o treino usa só as partes antes de FROM
const DIR = path.resolve('testes-recorte');
const IMG = path.join(DIR, 'img');
const file = (n: string) => path.join(DIR, n);
const PYTHON = 'J:/proprio/modelo-recorte/.venv/Scripts/python.exe';

const p = readProject(ID)!;
const pages = new Map(p.pages.map((x) => [x.id, x]));
const pageFile = (pg: StudioPage) => path.join(projectDir(ID), pg.file);
const same = (a: Rect, b: Rect) => (['x0', 'y0', 'x1', 'y1'] as const).every((k) => Math.abs(a[k] - b[k]) < 0.002);
const area = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
const iou = (a: Rect, b: Rect) => {
  const i = area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
  return i / (area(a) + area(b) - i || 1);
};

type State = Record<string, { before: { focus: Rect }; after: { focus: Rect } }[]>;
const state = JSON.parse(fs.readFileSync(path.join(projectDir(ID), '.progress', 'modelo-local.json'), 'utf8')) as State;
function aiFocus(id: string, focus: Rect): Rect {
  const list = state[id] ?? [];
  let f = focus;
  for (let i = list.length - 1; i >= 0; i--) if (same(list[i].after.focus, f)) f = list[i].before.focus;
  return f;
}

type Entry = { at: string; kind: string; id: string; changes?: { focus?: [Rect, Rect]; pageId?: unknown } };
const entries = fs.readFileSync(logFile(ID), 'utf8').split('\n').flatMap((l) => {
  try { return l ? [JSON.parse(l) as Entry] : []; } catch { return []; }
});
const bulk = bulkSaves(entries);
const manual = new Map<string, { from?: Rect; to: Rect; swapped: boolean }>();
for (const e of entries) {
  const f = e.changes?.focus;
  if (e.kind !== 'change' || !f?.[1] || bulk.has(e.at)) continue;
  const old = manual.get(e.id);
  manual.set(e.id, { from: old ? old.from : f[0], to: f[1], swapped: !!old?.swapped || !!e.changes?.pageId });
}

const row = (s: Shot, pg: StudioPage, before: Rect) => ({ projectId: ID, shotId: s.id, pageId: pg.id, image: pageFile(pg), width: pg.width, height: pg.height, before });
const python = (...a: string[]) => execFileSync(PYTHON, ['-u', '-W', 'ignore', file('computador.py'), ...a], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, PYTHONUTF8: '1', TORCH_HOME: 'J:/proprio/modelo-recorte/pesos' } });

type Item = { n: number; s: Shot; pg: StudioPage; ai: Rect; mine: Rect };
function pick(): Item[] {
  const all = p.shots.flatMap((s, i): Item[] => {
    const n = i + 1, pg = pages.get(s.pageId), m = manual.get(s.id);
    if (n < FROM || n > TO || !pg || !m?.from || m.swapped || !same(m.to, s.focus)) return [];
    if (s.rotate || s.scroll || s.fit === 'cover' || s.hook || s.extra?.length || !s.text) return [];
    const ai = state[s.id]?.[0]?.before.focus ?? m.from;
    return same(ai, s.focus) ? [] : [{ n, s, pg, ai, mine: s.focus }];
  });
  console.log('candidatas', all.length);
  let seed = 29;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return all.map((x) => [rnd(), x] as const).sort((a, b) => a[0] - b[0]).slice(0, N).map((x) => x[1]).sort((a, b) => a.n - b.n);
}

function computer(items: { it: Item; before: Rect }[], tag: string): Map<string, Rect> {
  fs.writeFileSync(file(`${tag}.entrada.json`), JSON.stringify(items.map((x) => row(x.it.s, x.it.pg, x.before))));
  python('enquadrar', file(`${tag}.entrada.json`), file(`${tag}.saida.json`));
  const out = JSON.parse(fs.readFileSync(file(`${tag}.saida.json`), 'utf8')) as Record<string, Rect>;
  // igual ao app: caixa degenerada ou quase igual à de entrada fica como estava
  return new Map(items.map(({ it, before }) => {
    const b = out[it.s.id];
    return [it.s.id, !b || b.x1 - b.x0 < 0.05 || b.y1 - b.y0 < 0.01 || iou(b, before) >= 0.9 ? before : b];
  }));
}

/** Página com tracinhos a cada 10% e as caixas por cima. */
async function drawn(pg: StudioPage, boxes: { f: Rect; color: string }[]): Promise<LLMImage> {
  const W = Math.max(120, Math.round(Math.min(520, (7800 * pg.width) / pg.height)));
  const H = Math.max(1, Math.round((W * pg.height) / pg.width));
  const out = path.join(IMG, `ia-${pg.id}-${Math.random().toString(36).slice(2, 8)}.jpg`);
  const vf = [`scale=${W}:${H}`];
  for (let i = 1; i < 10; i++) vf.push(`drawbox=x=0:y=${Math.round((H * i) / 10)}:w=${i === 5 ? 40 : 20}:h=2:color=blue:t=fill`);
  for (const { f, color } of boxes) vf.push(`drawbox=x=${Math.round(f.x0 * W)}:y=${Math.round(f.y0 * H)}:w=${Math.max(2, Math.round((f.x1 - f.x0) * W))}:h=${Math.max(2, Math.round((f.y1 - f.y0) * H))}:color=${color}:t=3`);
  await runFfmpeg(['-y', '-i', pageFile(pg), '-vf', vf.join(','), '-frames:v', '1', '-q:v', '4', out]);
  const base64 = fs.readFileSync(out).toString('base64');
  fs.rmSync(out);
  return { mimeType: 'image/jpeg', base64 };
}

/** Só o recorte, como imagem. */
async function crop(pg: StudioPage, f: Rect, name: string): Promise<string> {
  const out = path.join(IMG, `${name}.jpg`);
  const w = Math.max(2, Math.round((f.x1 - f.x0) * pg.width)), h = Math.max(2, Math.round((f.y1 - f.y0) * pg.height));
  await runFfmpeg(['-y', '-i', pageFile(pg), '-vf', `crop=${Math.min(w, pg.width)}:${Math.min(h, pg.height)}:${Math.round(f.x0 * pg.width)}:${Math.round(f.y0 * pg.height)},scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease`, '-frames:v', '1', '-q:v', '4', out]);
  return out;
}
const asImage = (f: string): LLMImage => ({ mimeType: 'image/jpeg', base64: fs.readFileSync(f).toString('base64') });

const RULES = `Você confere recortes de um vídeo de resumo de manhwa (tela 16:9). Prioridade única: a CENA — os personagens, o enquadramento deles, o que está acontecendo e o assunto da fala (se fala do dragão, o dragão), sem cortar rosto à toa, sem pegar sobra de quadro vizinho nem faixas vazias.
BALÕES DE FALA E CAIXAS DE TEXTO NÃO TÊM NENHUMA RELEVÂNCIA: podem ser cortados à vontade. Nunca reprove, ajuste nem aumente um recorte por causa deles.
Coordenadas são frações da página (0 a 1); os tracinhos azuis à esquerda marcam cada 10% da altura (o mais comprido é 50%).`;
const line = (it: Item) => `Fala anterior: "${p.shots[it.n - 2]?.text ?? ''}"\nFALA DESTE RECORTE: "${it.s.text}"\nPróxima fala: "${p.shots[it.n]?.text ?? ''}"`;
const r3 = (r: Rect) => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v * 1000) / 1000])));

const calls: Record<string, number> = {};
async function ask(model: 'sonnet' | 'opus', prompt: string, images: LLMImage[]): Promise<Record<string, unknown>> {
  const llm = createLLM({ ...getAppSettings(), aiProvider: 'claude-code', claudeCodeModel: model }, 'edit')!;
  for (let attempt = 1; ; attempt++) {
    try {
      const raw = await llm.complete({ system: RULES, prompt, images, maxTokens: 1500 });
      calls[model] = (calls[model] ?? 0) + 1;
      return extractJson(raw) as Record<string, unknown>;
    } catch (e) {
      if (attempt >= 3 || /limite|limit|quota|429/i.test((e as Error).message)) throw e;
    }
  }
}
function rect(v: unknown): Rect | null {
  const f = v as Rect | undefined;
  if (!f) return null;
  const c = (x: unknown) => Math.min(1, Math.max(0, Number(x)));
  const r = { x0: c(f.x0), y0: c(f.y0), x1: c(f.x1), y1: c(f.y1) };
  return r.x1 - r.x0 > 0.05 && r.y1 - r.y0 > 0.01 ? r : null;
}
async function pool<T>(a: T[], n: number, f: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < a.length) await f(a[i++]); }));
}
async function review(it: Item, box: Rect, name: string) {
  const a = await ask('sonnet', `${line(it)}\nImagem 1: a página, com o recorte proposto em vermelho ${r3(box)}. Imagem 2: o recorte como aparece.\nO recorte mostra o que a fala conta? APROVE se a cena está boa (diferença de gosto não reprova). Reprove só se o assunto está errado ou fora, há rosto/personagem importante cortado, ou sobra grande de outro quadro/área vazia. NÃO ajuste a caixa; se reprovar, diga em "region" mais ou menos onde está a cena certa.\nResponda SOMENTE JSON: {"ok":true,"why":"curto","region":null}`, [await drawn(it.pg, [{ f: box, color: 'red' }]), asImage(await crop(it.pg, box, name))]);
  return { ok: a.ok !== false, why: String(a.why ?? ''), region: rect(a.region) };
}

type Result = { n: number; text: string; ai: Rect; mine: Rect; pc: Rect; touch: Rect; touchWhy: string; touched: boolean; ok: Rect; okWhy: string; okPath: string; img: Record<string, string> };

async function main() {
  fs.mkdirSync(IMG, { recursive: true });
  const items = pick();
  if (!fs.existsSync(file('pesos.pt'))) {
    const train = p.shots.slice(0, FROM - 1).flatMap((s) => {
      const pg = pages.get(s.pageId), m = manual.get(s.id);
      if (!pg || s.rotate || s.scroll || s.hook) return [];
      if (m) {
        if (m.swapped || !m.from) return [];
        const before = aiFocus(s.id, m.from);
        return same(before, m.to) ? [] : [{ ...row(s, pg, before), after: m.to, accepted: false }];
      }
      return s.fit === 'cover' ? [] : [{ ...row(s, pg, aiFocus(s.id, s.focus)), after: s.focus, accepted: true }];
    });
    console.log('treino', train.length);
    fs.writeFileSync(file('treino.json'), JSON.stringify(train));
    python('aprender', file('treino.json'));
  }
  const pc = computer(items.map((it) => ({ it, before: it.ai })), 'computador');
  console.log('computador pronto');
  const results: Result[] = [];
  await pool(items, 3, async (it) => {
    const base = pc.get(it.s.id)!;
    const baseImg = await crop(it.pg, base, `${it.n}-base`);
    // B) computador + retoque da IA
    const t = await ask('sonnet', `${line(it)}\nImagem 1: a página, com o recorte feito pelo computador em vermelho ${r3(base)}. Imagem 2: o recorte como aparece.\nDê os retoques finais SE necessário: ajuste as bordas ou a região para a cena ficar melhor. Se já está bom, devolva changed false.\nResponda SOMENTE JSON: {"changed":false,"focus":{"x0":0,"y0":0,"x1":1,"y1":1},"why":"curto"}`, [await drawn(it.pg, [{ f: base, color: 'red' }]), asImage(baseImg)]);
    const touch: Rect = (t.changed ? rect(t.focus) : null) ?? base;
    // C) computador + IA só aprovando; reprovou: computador refaz na região indicada; reprovou de novo: Opus decide
    let ok = base, okPath = 'aprovado de primeira', okWhy = '';
    const a = await review(it, base, `${it.n}-r1`);
    okWhy = a.why;
    if (!a.ok) {
      if (!a.region) okPath = 'reprovado sem indicar região: vai para você';
      else {
        const again = computer([{ it, before: a.region }], `de-novo-${it.n}`).get(it.s.id)!;
        const b = await review(it, again, `${it.n}-r2`);
        if (b.ok) (ok = again), (okPath = 'reprovado, refeito pelo computador e aprovado'), (okWhy = `${a.why} → ${b.why}`);
        else {
          const options: Record<string, Rect> = { A: base, B: again, C: a.region };
          const imgs = [await drawn(it.pg, [{ f: base, color: 'red' }, { f: again, color: 'lime' }, { f: a.region, color: 'cyan' }])];
          for (const [k, f] of Object.entries(options)) imgs.push(asImage(await crop(it.pg, f, `${it.n}-op${k}`)));
          const o = await ask('opus', `${line(it)}\nImagem 1: a página com três opções (A vermelho, B verde, C ciano). Imagens 2, 3 e 4: os recortes A, B e C.\nEscolha a que melhor mostra a cena. Se nenhuma servir, responda "duvida".\nResponda SOMENTE JSON: {"escolha":"A","why":"curto"}`, imgs);
          const k = String(o.escolha).toUpperCase();
          if (options[k]) (ok = options[k]), (okPath = `Opus escolheu a opção ${k === 'A' ? 'do 1º enquadramento' : k === 'B' ? 'refeita pelo computador' : 'indicada pela IA'}`);
          else okPath = 'Opus ficou em dúvida: vai para você';
          okWhy = String(o.why ?? '');
        }
      }
    }
    const img: Record<string, string> = {};
    for (const [k, f] of Object.entries({ mine: it.mine, ai: it.ai, pc: base, touch, ok } as Record<string, Rect>)) img[k] = asImage(await crop(it.pg, f, `${it.n}-${k}`)).base64!;
    results.push({ n: it.n, text: it.s.text, ai: it.ai, mine: it.mine, pc: base, touch, touchWhy: String(t.why ?? ''), touched: touch !== base, ok: ok as Rect, okWhy, okPath, img });
    console.log(`parte ${it.n} pronta (${results.length}/${items.length}) · ${okPath}`);
  });
  results.sort((a, b) => a.n - b.n);
  page(results);
}

function page(results: Result[]) {
  const cols = [['mine', 'Seu corte (referência)'], ['pc', '1 · Só o computador'], ['touch', '2 · Computador + retoque da IA'], ['ok', '3 · Computador + IA aprovando'], ['ai', 'IA original (para comparar)']] as const;
  const stat = (k: 'pc' | 'touch' | 'ok' | 'ai') => {
    const v = results.map((r) => iou(r[k], r.mine));
    return { perto: v.filter((x) => x >= 0.8).length, media: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) };
  };
  const table = (['ai', 'pc', 'touch', 'ok'] as const).map((k) => ({ k, ...stat(k) }));
  console.log(JSON.stringify(table), JSON.stringify(calls), 'retocadas', results.filter((r) => r.touched).length);
  results.forEach((r) => console.log(r.n, [r.pc, r.touch, r.ok].map((x) => Math.round(iou(x, r.mine) * 100)).join('/'), r.okPath));
  fs.writeFileSync(file('resultado.json'), JSON.stringify({ table, calls, results: results.map(({ img, ...r }) => r) }, null, 1));
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const cards = results.map((r) => `<section><h2>Parte ${r.n}</h2><p class="fala">“${esc(r.text)}”</p><div class="grid">${cols.map(([k, name]) => `<figure class="${k}"><figcaption><b>${name}</b>${k === 'mine' ? '' : ` <span>${Math.round(iou(r[k], r.mine) * 100)}%</span>`}</figcaption><div class="tela"><img src="data:image/jpeg;base64,${r.img[k]}" alt=""></div><small>${k === 'touch' ? esc(r.touched ? `Retocou: ${r.touchWhy}` : 'Não mexeu') : k === 'ok' ? esc(`${r.okPath}${r.okWhy ? ` — ${r.okWhy}` : ''}`) : ''}</small>${['pc', 'touch', 'ok'].includes(k) ? `<label><input type="checkbox" data-k="${k}" data-n="${r.n}"> ficou bom</label>` : ''}</figure>`).join('')}</div></section>`).join('');
  const names = { ai: 'IA original', pc: '1 · Só o computador', touch: '2 · + retoque da IA', ok: '3 · + IA aprovando' };
  fs.writeFileSync(file('comparacao.html'), `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Teste de recorte · Demon King</title><style>
body{margin:0;background:#111;color:#eee;font:14px system-ui,sans-serif;padding:16px}h1{margin:0 0 8px}h2{margin:24px 0 4px;font-size:16px}.fala{margin:0 0 8px;color:#bbb}
table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #333;padding:6px 12px;text-align:left}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px}figure{margin:0;background:#1b1b1b;border:1px solid #333;border-radius:8px;padding:8px}figure.mine{border-color:#3a7}
figcaption span{float:right;color:#9cf}.tela{aspect-ratio:16/9;background:#000;margin:6px 0;display:flex}.tela img{width:100%;height:100%;object-fit:contain;cursor:zoom-in}.tela img.z{position:fixed;inset:0;width:100vw;height:100vh;background:#000e;z-index:9;cursor:zoom-out}small{display:block;color:#999;min-height:1em}label{display:block;margin-top:6px}</style>
<h1>Teste de recorte · The Demon King Overrun by Heroes</h1>
<p>${results.length} partes que você ajustou à mão (entre ${FROM} e ${TO}). O computador aprendeu só com as partes anteriores à ${FROM}. A porcentagem é o quanto o recorte coincide com o seu; “perto” = 80% ou mais. Clique numa imagem para ampliar.</p>
<table><tr><th>Método</th><th>Perto do seu</th><th>Coincidência média</th><th>Você marcou “ficou bom”</th></tr>${table.map((t) => `<tr><td>${names[t.k]}</td><td>${t.perto} de ${results.length}</td><td>${t.media}%</td><td id="v-${t.k}">${t.k === 'ai' ? '—' : 0}</td></tr>`).join('')}</table>${cards}
<script>const KEY='teste-recorte';let m={};try{m=JSON.parse(localStorage.getItem(KEY))||{}}catch{}const boxes=[...document.querySelectorAll('input[type=checkbox]')];const count=()=>{for(const k of ['pc','touch','ok'])document.getElementById('v-'+k).textContent=boxes.filter(b=>b.dataset.k===k&&b.checked).length};for(const b of boxes){const id=b.dataset.n+b.dataset.k;b.checked=!!m[id];b.onchange=()=>{m[id]=b.checked;try{localStorage.setItem(KEY,JSON.stringify(m))}catch{}count()}}count();for(const i of document.querySelectorAll('.tela img'))i.onclick=()=>i.classList.toggle('z')</script></html>`);
  console.log('PRONTO', file('comparacao.html'));
}
void main().catch((e) => {
  console.error('ERRO', (e as Error).message);
  process.exit(1);
});
