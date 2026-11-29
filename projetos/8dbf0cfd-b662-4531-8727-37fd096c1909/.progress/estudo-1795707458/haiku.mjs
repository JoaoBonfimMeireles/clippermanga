// node study.mjs <pasta-do-estudo> study|apply
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const PROJ = 'J:/proprio/clippermanga/projetos/8dbf0cfd-b662-4531-8727-37fd096c1909';
const DIR = process.argv[2], MODE = process.argv[3];
const A = 700, B = 750;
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

async function study() {
  const S = p.shots.slice(0, A - 1).map((s, i) => ({ s, n: i + 1 }));
  const ch = S.filter((x) => changed(x.s)), same = S.filter((x) => !changed(x.s));
  const spread = (a, n) => (a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.floor((i + 0.5) * a.length / n)]));
  const picked = new Map();
  const add = (a) => a.forEach((x) => picked.set(x.n, x));
  add(spread(ch.filter((x) => x.s.scroll || orig(x.s).scroll), 16));
  add(spread(ch.filter((x) => (x.s.rotate ?? 0) !== (orig(x.s).rotate ?? 0)), 24));
  add(spread(ch.filter((x) => x.s.extra?.length), 22));
  add(spread(ch.filter((x) => !picked.has(x.n)), 52));
  add(spread(same, 14));
  const list = [...picked.values()].sort((a, b) => a.n - b.n);
  const c = (f) => ch.filter(f).length;
  const stats = {
    partes: S.length, alteradas: ch.length, mantidas: same.length,
    larguraTodaDepois: c((x) => x.s.focus.x1 - x.s.focus.x0 > 0.99),
    maisBaixo: c((x) => { const o = orig(x.s).focus; return x.s.focus.y1 - x.s.focus.y0 < o.y1 - o.y0 - 0.01; }),
    maisAlto: c((x) => { const o = orig(x.s).focus; return x.s.focus.y1 - x.s.focus.y0 > o.y1 - o.y0 + 0.01; }),
    comScroll: S.filter((x) => x.s.scroll).length, comExtra: S.filter((x) => x.s.extra?.length).length, giradas: S.filter((x) => x.s.rotate).length,
    proporcaoAlturaLarguraSemScroll: quant(S.filter((x) => !x.s.scroll && !x.s.rotate).map((x) => ratio(x.s))),
    proporcaoAlturaLarguraComScroll: quant(S.filter((x) => x.s.scroll).map((x) => ratio(x.s))),
    esticarFinal: quant(S.map((x) => x.s.stretch ?? 1)),
  };
  console.log(JSON.stringify(stats), 'exemplos', list.length);
  const batches = Array.from({ length: Math.ceil(list.length / 10) }, (_, k) => list.slice(k * 10, k * 10 + 10));
  const obs = [];
  await pool(batches, 3, async (b, k) => {
    const content = [];
    for (const { s, n } of b) {
      const o = orig(s);
      const boxes = [{ f: o.focus, color: 'red' }, { f: s.focus, color: 'lime' }, ...(s.extra ?? []).filter((x) => x.pageId === s.pageId).map((x) => ({ f: x.focus, color: 'cyan' }))];
      content.push(text(`PARTE ${n} — fala: "${s.text}"\n${changed(s) ? 'O dono MUDOU.' : 'O dono APROVOU sem mudar.'}\nIA (vermelho): ${JSON.stringify(view(o))}\nDono (verde; ciano = imagens extras): ${JSON.stringify(view(s))}`), draw(s.pageId, boxes));
    }
    content.push(text('Para cada exemplo, explique em uma ou duas linhas o que o dono fez e por quê, olhando a imagem. Depois liste os padrões deste lote como regras com condição observável (quando X na imagem/fala, faça Y, com números).'));
    obs[k] = await ask(`Você estuda como o dono de um canal de resumo de manhwa reenquadra os recortes de um vídeo. ${FORMAT}`, content);
    console.log('lote', k + 1, '/', batches.length);
  });
  const profile = await ask(`Você escreve o manual de um editor de recortes, a partir das correções do dono. ${FORMAT}`, [text(`Números medidos nas partes 1–${A - 1}:\n${JSON.stringify(stats)}\n\nObservações dos lotes:\n${obs.join('\n\n---\n\n')}\n\nEscreva o PERFIL DE EDIÇÃO desta obra: regras práticas, em ordem de importância, cada uma com condição observável e ação com números (recorte, largura, altura, bordas de quadro, balões, scroll, girar, imagens extras, esticar, fit, quando NÃO mexer). Diga a frequência esperada de cada ação rara para não exagerar. Máximo 1200 palavras, só o perfil.`)]);
  fs.writeFileSync(path.join(DIR, 'observacoes.md'), obs.join('\n\n---\n\n'));
  fs.writeFileSync(path.join(DIR, 'perfil.md'), profile);
  fs.writeFileSync(path.join(DIR, 'stats.json'), JSON.stringify(stats, null, 1));
}
function ratio(s) { const pg = pages.get(s.pageId); return ((s.focus.y1 - s.focus.y0) * pg.height) / ((s.focus.x1 - s.focus.x0) * pg.width); }
function quant(a) { const s = [...a].sort((x, y) => x - y); return s.length ? [0.1, 0.25, 0.5, 0.75, 0.9].map((q) => r3(s[Math.floor(q * (s.length - 1))])) : []; }

async function apply() {
  const profile = fs.readFileSync(path.join(DIR, 'perfil.md'), 'utf8');
  const S = p.shots.slice(0, A - 1).map((s, i) => ({ s, n: i + 1 })).filter((x) => changed(x.s));
  // exemplos fixos do dono: um de cada tipo
  const ex = [S.find((x) => x.s.scroll), S.find((x) => x.s.rotate), S.find((x) => x.s.extra?.length), S.filter((x) => !x.s.scroll && !x.s.rotate && !x.s.extra)[40]].filter(Boolean);
  const shown = [];
  for (const { s, n } of ex) shown.push(text(`EXEMPLO (parte ${n}) fala: "${s.text}"\nIA (vermelho): ${JSON.stringify(view(orig(s)))}\nDono (verde): ${JSON.stringify(view(s))}`), draw(s.pageId, [{ f: orig(s).focus, color: 'red' }, { f: s.focus, color: 'lime' }]));
  const groups = [];
  for (let i = A - 1; i < B; i++) { const s = p.shots[i]; const g = groups.at(-1); if (g && g.pageId === s.pageId) g.items.push({ s, n: i + 1 }); else groups.push({ pageId: s.pageId, items: [{ s, n: i + 1 }] }); }
  let calls = []; for (const g of groups) { const c = calls.at(-1); if (c && c.length < 3 && c.reduce((a, x) => a + x.items.length, 0) + g.items.length <= 7) c.push(g); else calls.push([g]); }
  const same = (x, y) => x.pageId === y.pageId && JSON.stringify(x.focus) === JSON.stringify(y.focus);
  let reuse = '';
  if (VAR === 'b') {
    const st = p.shots.slice(0, A - 1);
    const n = st.filter((s, i) => i && same(s, st[i - 1])).length;
    reuse = `

REAPROVEITAR A MESMA IMAGEM (muito importante para o dono): quando falas seguidas tratam da mesma cena, use UMA imagem que mostre a cena inteira (todos os personagens e o que está acontecendo) e repita nas falas vizinhas, em vez de fatiar a cena em recortes pequenos com um personagem cada. Nas partes 1–${A - 1}, ${n} falas repetem exatamente a imagem da anterior. Para repetir, responda "reuse":"next" (usa a imagem da parte seguinte) ou "reuse":"prev" (usa a da anterior) naquela parte; a parte que fornece a imagem deve ter um recorte amplo que sirva para todas.

GIRO: gire só arte deitada e confira o resultado: depois de girar, a cabeça tem de ficar em cima e os pés embaixo. Cabeça apontando para a ESQUERDA no original = rotate 90; cabeça apontando para a DIREITA = rotate 270.`;
  }
  const file = path.join(DIR, `proposta-haiku-${VAR}.json`);
  const out = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
  const system = `Você é o editor de recortes deste canal. Receba o recorte feito por uma IA e entregue como o dono deixaria. ${FORMAT}\n\nPERFIL DE EDIÇÃO DO DONO:\n${profile}${reuse}`;
  console.log('chamadas', calls.length);
  await pool(calls, 3, async (c, k) => {
    if (c.every((g) => g.items.every((x) => out[x.n]))) return;
    const content = [...shown, text('AGORA EDITE estas partes (caixa vermelha = recorte atual da IA):')];
    for (const g of c) {
      const panels = (notes[g.pageId]?.panels ?? []).map((q) => ({ box: round(q.box), what: q.what }));
      const prev = p.shots[g.items[0].n - 2];
      content.push(text(`PÁGINA com as partes ${g.items.map((x) => x.n).join(', ')}. Quadros lidos na página (referência de bordas): ${JSON.stringify(panels)}\nFala anterior: "${prev?.text ?? ''}"\n${g.items.map((x) => `Parte ${x.n} — fala: "${x.s.text}"\n  atual: ${JSON.stringify(view(orig(x.s)))}`).join('\n')}`), draw(g.pageId, g.items.map((x) => ({ f: orig(x.s).focus, color: 'red' }))));
    }
    content.push(text(`Responda SOMENTE JSON: {"r":[{"part":700,"focus":{"x0":0,"y0":0.1,"x1":1,"y1":0.4},"fit":"contain","rotate":0,"stretch":1,"zoom":1,"scroll":null,"extra":[{"focus":{...},"fit":"contain","stretch":1}],"conf":"alta","why":"curto"${VAR === 'b' ? ',"reuse":null' : ''}}]}. Uma entrada para CADA parte pedida. "extra" só quando houver (na mesma página); lista vazia tira as extras. conf "baixa" quando tiver dúvida.`));
    for (let tent = 0; tent < 3; tent++) {
      try {
        const raw = await ask(system, content);
        const j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
        for (const r of j.r) out[r.part] = r;
        break;
      } catch (e) { console.log('chamada', k + 1, 'falhou:', e.message.slice(0, 200)); if (/limit|limite/i.test(e.message)) throw e; }
    }
    fs.writeFileSync(file, JSON.stringify(out));
    console.log('chamada', k + 1, '/', calls.length);
  });
  const missing = []; for (let n = A; n <= B; n++) if (!out[n]) missing.push(n);
  console.log('propostas', B - A + 1 - missing.length, 'faltando', missing.join(','));
}
await (MODE === 'study' ? study() : apply());
console.log('uso', JSON.stringify(usage));
