// node study.mjs <pasta-do-estudo> study|apply
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const PROJ = 'J:/proprio/clippermanga/projetos/8dbf0cfd-b662-4531-8727-37fd096c1909';
const DIR = process.argv[2];
const A = 700, B = 725;
const VAR = process.argv[4]; // a = mesmas condições do Sonnet; b = com o retorno do dono (reaproveitar imagem, giro) // prova (1-based, inclusive)
const p = JSON.parse(fs.readFileSync(path.join(DIR, 'project-antes-do-sonnet.json')));
const log = fs.readFileSync(path.join(DIR, 'editlog.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const notes = JSON.parse(fs.readFileSync(path.join(PROJ, 'page-notes.json')));
const pages = new Map(p.pages.map((x) => [x.id, x]));

const first = new Map();
for (const e of log) if (e.kind === 'change') for (const [f, [a]] of Object.entries(e.changes ?? {})) { if (!first.has(e.id)) first.set(e.id, new Map()); if (!first.get(e.id).has(f)) first.get(e.id).set(f, a); }
/** Como a parte estava antes das suas edições. O scroll não é anotado no registro: sai do movimento "pan". */
function orig(s) {
  const o = structuredClone(s);
  for (const [f, a] of first.get(s.id) ?? []) { if (a === undefined || a === null) delete o[f]; else o[f] = a; }
  if (o.motion === 'pan') o.scroll = s.scroll ?? 'down'; else delete o.scroll;
  return o;
}
const view = (s) => ({ focus: round(s.focus), fit: s.fit ?? 'contain', rotate: s.rotate ?? 0, stretch: r3(s.stretch ?? 1), zoom: r3(s.zoom ?? 1), scroll: s.scroll ?? null, ...(s.extra?.length ? { extra: s.extra.map((x) => ({ pageId: x.pageId, focus: round(x.focus), fit: x.fit ?? 'contain', rotate: x.rotate ?? 0, stretch: r3(x.stretch ?? 1), scroll: x.scroll ?? null })) } : {}) });
const r3 = (v) => Math.round(v * 1000) / 1000;
const round = (r) => ({ x0: r3(r.x0), y0: r3(r.y0), x1: r3(r.x1), y1: r3(r.y1) });
const changed = (s) => JSON.stringify(view(orig(s))) !== JSON.stringify(view(s));

/** Página com linhas-guia a cada 10% da altura e caixas por cima. */
function draw(pageId, boxes) {
  const pg = pages.get(pageId);
  const W = 520, H = Math.round((W * pg.height) / pg.width);
  const out = path.join(os.tmpdir(), `st-${process.pid}-${Math.random().toString(36).slice(2, 8)}.jpg`);
  const vf = [`scale=${W}:${H}`];
  for (let i = 1; i < 10; i++) vf.push(`drawbox=x=0:y=${Math.round((H * i) / 10)}:w=${i === 5 ? 40 : 20}:h=2:color=blue:t=fill`);
  for (const { f, color } of boxes) vf.push(`drawbox=x=${Math.round(f.x0 * W)}:y=${Math.round(f.y0 * H)}:w=${Math.max(2, Math.round((f.x1 - f.x0) * W))}:h=${Math.max(2, Math.round((f.y1 - f.y0) * H))}:color=${color}:t=3`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(PROJ, pg.file), '-vf', vf.join(','), '-frames:v', '1', '-q:v', '4', out]);
  const b = fs.readFileSync(out).toString('base64');
  fs.rmSync(out);
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b } };
}

function cli() {
  const base = path.join(process.env.LOCALAPPDATA, 'Claude-Data');
  const found = [];
  for (const pkg of fs.readdirSync(base)) { const cc = path.join(base, pkg, 'claude-code'); if (!fs.existsSync(cc)) continue; for (const v of fs.readdirSync(cc)) { const vd = path.join(cc, v); if (!fs.statSync(vd).isDirectory()) continue; for (const f of [path.join(vd, 'claude.exe'), ...fs.readdirSync(vd).map((h) => path.join(vd, h, 'claude.exe'))]) if (fs.existsSync(f)) found.push({ f, t: fs.statSync(f).mtimeMs }); } }
  const custom = /^CLAUDE_CLI_PATH=(.+)$/m.exec(fs.readFileSync('J:/proprio/clippermanga/.env', 'utf8'))?.[1]?.trim();
  return custom || found.sort((a, b) => b.t - a.t)[0]?.f || path.join(os.homedir(), '.local/bin/claude.exe');
}
const usage = { calls: 0, in: 0, out: 0, usd: 0, five: null };
/** Mesma forma de chamada que o app usa (assinatura, sem ferramentas), com o Sonnet. */
function ask(system, content) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'estudo-cc-'));
  fs.writeFileSync(path.join(d, 'system.txt'), system);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK)/.test(k)));
  return new Promise((res, rej) => {
    const c = spawn(cli(), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', 'claude-haiku-5-5', '--system-prompt-file', path.join(d, 'system.txt'), '--tools', '', '--strict-mcp-config', '--setting-sources', 'local', '--no-session-persistence'], { cwd: d, env });
    let o = '', e = '';
    const t = setTimeout(() => c.kill(), 600_000);
    c.stdout.on('data', (x) => (o += x)); c.stderr.on('data', (x) => (e += x));
    c.on('error', rej);
    c.on('close', (code) => {
      clearTimeout(t); fs.rmSync(d, { recursive: true, force: true });
      let json;
      for (const l of o.split('\n')) { try { const ev = JSON.parse(l); if (ev.type === 'result') json = ev; if (ev.type === 'rate_limit_event') usage.five = ev.rate_limit_info?.unifiedWindows?.five_hour?.utilization ?? usage.five; } catch { /* linha parcial */ } }
      if (!json || json.is_error || !json.result) return rej(new Error(`claude ${code}: ${(json?.result || e || o).slice(-300)}`));
      const u = json.usage ?? {};
      usage.calls++; usage.in += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0); usage.out += u.output_tokens ?? 0; usage.usd += json.total_cost_usd ?? 0;
      res(json.result);
    });
    c.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
  });
}
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } })); }
const text = (t) => ({ type: 'text', text: t });

const FORMAT = `As páginas são tiras verticais. Coordenadas são frações da página (0 a 1). Os tracinhos azuis na borda esquerda marcam cada 10% da altura (o mais comprido é 50%).
Campos de um enquadramento: focus {x0,y0,x1,y1}; fit "contain" (quadro inteiro, laterais desfocadas) ou "cover" (tela cheia); rotate 0/90/180/270 (graus no sentido horário aplicados ao recorte); stretch (esticar na horizontal, 1 a 1.4); zoom; scroll null/"down"/"up" (a tela percorre um recorte alto durante a fala; vem com fit "cover"); extra (outras imagens mostradas em sequência durante a mesma fala). A tela do vídeo é horizontal 16:9.`;


const same = (x, y) => x.pageId === y.pageId && JSON.stringify(x.focus) === JSON.stringify(y.focus);
const json = (raw) => JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
const base = JSON.parse(fs.readFileSync(path.join(DIR, 'proposta-haiku-b.json')));
// exemplos do dono (partes antes da prova): falas seguidas com a mesma imagem
const runs = [];
for (let i = 0; i < A - 1; ) { let j = i + 1; while (j < A - 1 && same(p.shots[j], p.shots[i])) j++; if (j - i > 1) runs.push([i, j]); i = j; }
const spread = Array.from({ length: 8 }, (_, k) => runs[Math.floor((k + 0.5) * runs.length / 8)]);
const examples = [];
spread.forEach(([i, j], k) => {
  examples.push(text(`EXEMPLO ${k + 1}: o dono usou UMA imagem (caixa verde) para as ${j - i} falas seguidas:\n${p.shots.slice(i, j).map((s) => `- "${s.text}"`).join('\n')}`));
  if (k < 4) examples.push(draw(p.shots[i].pageId, [{ f: p.shots[i].focus, color: 'lime' }]));
});
console.log('exemplos: grupos do dono antes da prova', runs.length);
// etapa 1: agrupar
const content = [...examples, text(`AGORA as partes ${A} a ${B}, em ordem. Cada página aparece uma vez, com o recorte atual de cada parte em vermelho.`)];
const seen = new Set();
for (let n = A; n <= B; n++) {
  const s = orig(p.shots[n - 1]);
  content.push(text(`PARTE ${n} — fala: "${s.text}"\npágina ${s.pageId}, recorte atual ${JSON.stringify(round(s.focus))}`));
  if (!seen.has(s.pageId)) { seen.add(s.pageId); content.push(draw(s.pageId, p.shots.slice(A - 1, B).map(orig).filter((x) => x.pageId === s.pageId).map((x) => ({ f: x.focus, color: 'red' })))); }
}
content.push(text('Junte as falas SEGUIDAS que falam da mesma cena ou do mesmo momento e podem dividir uma única imagem mostrando tudo (personagens e ação). Exemplo típico: uma fala apresenta um personagem, a seguinte reage e a terceira conta o que acontece no mesmo ambiente. Não junte cenas diferentes. Responda SOMENTE JSON: {"grupos":[{"partes":[700],"why":"curto"}]} cobrindo todas as partes, em ordem, sem repetir; grupo de uma parte só é permitido.'));
const g1 = json(await ask(`Você é o montador de um canal de resumo de manhwa. Decide quais falas seguidas dividem a mesma imagem, como o dono faz. ${FORMAT}`, content)).grupos;
const groups = g1.map((g) => g.partes.map(Number).filter((n) => n >= A && n <= B).sort((a, b) => a - b)).filter((g) => g.length > 1 && g.every((n, i) => !i || n === g[i - 1] + 1));
console.log('grupos', JSON.stringify(groups));
// etapa 2: uma imagem por grupo
const out = {};
const profile = fs.readFileSync(path.join(DIR, 'perfil.md'), 'utf8');
await pool(groups, 3, async (g) => {
  const items = g.map((n) => orig(p.shots[n - 1]));
  const ids = [...new Set(items.map((s) => s.pageId))];
  const c = [text(`Falas que vão dividir UMA ÚNICA imagem:\n${items.map((s, i) => `Parte ${g[i]}: "${s.text}"\n  recorte atual: página ${s.pageId} ${JSON.stringify(round(s.focus))}`).join('\n')}`)];
  for (const id of ids) c.push(text(`Página ${id}. Quadros lidos: ${JSON.stringify((notes[id]?.panels ?? []).map((q) => ({ box: round(q.box), what: q.what })))}`), draw(id, items.filter((s) => s.pageId === id).map((s) => ({ f: s.focus, color: 'red' }))));
  c.push(text('Escolha UMA página e UM recorte amplo que mostre TUDO o que essas falas contam (todos os personagens citados e o ambiente da ação), inclusive juntando quadros vizinhos da mesma cena num só recorte. Normalmente é MAIOR que cada recorte atual. Responda SOMENTE JSON: {"pageId":"...","focus":{"x0":0,"y0":0.2,"x1":1,"y1":0.7},"fit":"contain","rotate":0,"stretch":1}'));
  try {
    const r = json(await ask(`Você é o editor de recortes deste canal. ${FORMAT}\n\nPERFIL DE EDIÇÃO DO DONO:\n${profile}`, c));
    if (ids.includes(r.pageId)) out[g[0]] = { partes: g, ...r };
  } catch (e) { console.log('grupo', g.join(','), 'falhou', e.message.slice(0, 150)); }
});
fs.writeFileSync(path.join(DIR, 'grupos-haiku.json'), JSON.stringify({ grupos: groups, imagens: out }, null, 1));
console.log(JSON.stringify(Object.values(out).map((x) => ({ p: x.partes, pg: x.pageId, y: [x.focus.y0, x.focus.y1], rot: x.rotate }))));
console.log('uso', JSON.stringify(usage));
