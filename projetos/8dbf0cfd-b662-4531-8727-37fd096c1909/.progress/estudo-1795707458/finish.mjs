// node finish.mjs <pasta-do-estudo> compare|aplicar|voltar
import fs from 'node:fs';
import path from 'node:path';

const ID = '8dbf0cfd-b662-4531-8727-37fd096c1909';
const API = `http://127.0.0.1:3100/api/projects/${ID}`;
const DIR = process.argv[2], MODE = process.argv[3];
const A = 700, B = 875;
const read = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f)));
const mine = read('project-antes-do-sonnet.json');
const log = fs.readFileSync(path.join(DIR, 'editlog.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const first = new Map();
for (const e of log) if (e.kind === 'change') for (const [f, [a]] of Object.entries(e.changes ?? {})) { if (!first.has(e.id)) first.set(e.id, new Map()); if (!first.get(e.id).has(f)) first.get(e.id).set(f, a); }
function orig(s) {
  const o = structuredClone(s);
  for (const [f, a] of first.get(s.id) ?? []) { if (a === undefined || a === null) delete o[f]; else o[f] = a; }
  if (o.motion === 'pan') o.scroll = s.scroll ?? 'down'; else delete o.scroll;
  return o;
}
const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
const rect = (f, d) => {
  if (!f) return d;
  const r = { x0: num(f.x0, 0, 1, NaN), y0: num(f.y0, 0, 1, NaN), x1: num(f.x1, 0, 1, NaN), y1: num(f.y1, 0, 1, NaN) };
  return r.x1 - r.x0 > 0.05 && r.y1 - r.y0 > 0.02 ? r : d;
};
/** A proposta do Sonnet em cima da parte como a IA original tinha deixado. */
function proposed(s, r) {
  const o = orig(s);
  if (!r) return o;
  const n = structuredClone(o);
  n.focus = rect(r.focus, o.focus);
  n.rotate = [0, 90, 180, 270].includes(Number(r.rotate)) ? Number(r.rotate) : o.rotate ?? 0;
  n.stretch = num(r.stretch, 1, 1.4, o.stretch ?? 1);
  n.zoom = num(r.zoom, 0.2, 3, o.zoom ?? 1);
  n.fit = r.fit === 'cover' ? 'cover' : 'contain';
  if (r.scroll === 'down' || r.scroll === 'up') Object.assign(n, { scroll: r.scroll, fit: 'cover', motion: 'pan', stretch: 1, rotate: 0 });
  else { delete n.scroll; if (n.motion === 'pan') n.motion = 'zoom-in'; if (o.scroll) n.zoom = 1; }
  if (Array.isArray(r.extra)) {
    const ex = r.extra.map((x) => ({ x, f: rect(x?.focus, null) })).filter((v) => v.f).map(({ x, f }) => ({ pageId: n.pageId, focus: f, fit: x.fit === 'cover' ? 'cover' : 'contain', rotate: [90, 180, 270].includes(Number(x.rotate)) ? Number(x.rotate) : 0, stretch: num(x.stretch, 1, 1.4, 1), zoom: 1, motion: 'zoom-in', bgBand: 'bottom' }));
    if (ex.length) n.extra = ex; else delete n.extra;
  }
  return n;
}
const area = (r) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
const iou = (a, b) => { const i = area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) }); return i / (area(a) + area(b) - i || 1); };
function score(list, label) {
  const r = { n: list.length, parecidas85: 0, parecidas70: 0, media: 0, giroIgual: 0, scrollIgual: 0, extraIgual: 0 };
  for (const [x, u] of list) {
    const v = x.pageId === u.pageId ? iou(x.focus, u.focus) : 0;
    const g = (x.rotate ?? 0) === (u.rotate ?? 0), sc = !!x.scroll === !!u.scroll, ex = (x.extra?.length ?? 0) === (u.extra?.length ?? 0);
    r.media += v; r.giroIgual += g; r.scrollIgual += sc; r.extraIgual += ex;
    if (v >= 0.85 && g && sc) r.parecidas85++;
    if (v >= 0.7 && g && sc) r.parecidas70++;
  }
  r.media = Math.round((r.media / r.n) * 1000) / 1000;
  console.log(label, JSON.stringify(r));
}

const prop = read('proposta.json');
const range = mine.shots.slice(A - 1, B);
if (MODE === 'compare') {
  const touched = range.filter((s) => JSON.stringify(orig(s)) !== JSON.stringify(s));
  console.log('partes', range.length, 'que você mudou', touched.length);
  score(range.map((s) => [orig(s), s]), 'IA original x você (todas) ');
  score(range.map((s) => [proposed(s, prop[s.n] ?? prop[mine.shots.indexOf(s) + 1]), s]), 'Sonnet x você (todas)      ');
  score(touched.map((s) => [orig(s), s]), 'IA original x você (mudadas)');
  score(touched.map((s) => [proposed(s, prop[mine.shots.indexOf(s) + 1]), s]), 'Sonnet x você (mudadas)    ');
  const out = range.map((s) => proposed(s, prop[mine.shots.indexOf(s) + 1]));
  const at = (f) => out.map((s, i) => (f(s) ? A + i : 0)).filter(Boolean);
  console.log('scroll', at((s) => s.scroll).join(','), '\ngiradas', out.map((s, i) => (s.rotate ? `${A + i}(${s.rotate})` : '')).filter(Boolean).join(','), '\ncom extra', at((s) => s.extra?.length).join(','), '\nbaixa confiança', Object.values(prop).filter((x) => x.conf === 'baixa').map((x) => x.part).join(','));
  console.log('seu scroll', range.map((s, i) => (s.scroll ? A + i : 0)).filter(Boolean).join(','), '| seu giro', range.map((s, i) => (s.rotate ? `${A + i}(${s.rotate})` : '')).filter(Boolean).join(','));
} else {
  const jobs = await (await fetch(`${API}/jobs`)).json();
  if (jobs.some((j) => j.status === 'running')) throw new Error('há processo rodando neste projeto');
  const cur = await (await fetch(API)).json();
  const ids = range.map((s) => s.id);
  const target = new Map(range.map((s, i) => [s.id, MODE === 'voltar' ? s : proposed(s, prop[A + i])]));
  fs.writeFileSync(path.join(DIR, `antes-de-${MODE}-${Date.now()}.json`), JSON.stringify(cur));
  if (MODE === 'aplicar') {
    const moved = range.filter((s) => JSON.stringify(cur.shots.find((x) => x.id === s.id)) !== JSON.stringify(s));
    if (moved.length) throw new Error(`${moved.length} parte(s) da faixa mudaram depois da cópia: nada aplicado`);
  }
  const shots = cur.shots.map((s) => target.get(s.id) ?? s);
  const res = await fetch(API, { method: 'PUT', body: JSON.stringify({ shots, changedIds: ids, removedIds: [] }) });
  console.log('PUT', res.status);
  const after = await (await fetch(API)).json();
  const same = (a, b) => JSON.stringify(a, Object.keys(a).sort()) === JSON.stringify(b, Object.keys(b).sort());
  let ok = 0, outside = 0;
  after.shots.forEach((s, i) => { if (target.has(s.id)) ok += same(s, target.get(s.id)); else outside += JSON.stringify(s) !== JSON.stringify(cur.shots[i]); });
  console.log('partes na faixa iguais ao esperado', ok, '/', ids.length, '| fora da faixa alteradas', outside, '| total', after.shots.length);
}
