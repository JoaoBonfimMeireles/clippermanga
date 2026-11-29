// node finish.mjs <pasta-do-estudo> compare|aplicar|voltar
import fs from 'node:fs';
import path from 'node:path';

const ID = '8dbf0cfd-b662-4531-8727-37fd096c1909';
const API = `http://127.0.0.1:3100/api/projects/${ID}`;
const DIR = process.argv[2], MODE = process.argv[3];
const A = 700, B = 725;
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

const range = mine.shots.slice(A - 1, B);
const byN = (file) => { const pr = read(file); const list = range.map((s, i) => proposed(s, pr[A + i]));
  // "usar a imagem anterior/posterior": copia a imagem da parte vizinha, como no editor
  const out = list.map((s, i) => { let j = i; const seen = new Set(); while (!seen.has(j)) { seen.add(j); const r = pr[A + j]?.reuse; const k = r === 'next' ? j + 1 : r === 'prev' ? j - 1 : j; if (k === j || k < 0 || k >= list.length) break; j = k; } if (j === i) return s; const n = structuredClone(s); for (const f of ['pageId', 'focus', 'fit', 'motion', 'scroll', 'rotate', 'stretch', 'zoom', 'bgBand']) { if (list[j][f] === undefined) delete n[f]; else n[f] = list[j][f]; } delete n.extra; return n; });
  return out; };
const g = read('grupos-haiku.json');
const cenas = byN('proposta-haiku-b.json');
for (const x of Object.values(g.imagens)) {
  const f = rect(x.focus, null); if (!f) continue;
  const view = { pageId: x.pageId, focus: f, fit: x.fit === 'cover' ? 'cover' : 'contain', motion: 'zoom-in', rotate: [90, 180, 270].includes(Number(x.rotate)) ? Number(x.rotate) : 0, stretch: num(x.stretch, 1, 1.4, 1), zoom: 1, bgBand: cenas[x.partes[0] - A].bgBand ?? 'bottom' };
  for (const n of x.partes) { const s = cenas[n - A]; Object.assign(s, structuredClone(view)); delete s.scroll; delete s.extra; }
}
const sets = { 'IA original': range.map(orig), Sonnet: byN('proposta.json'), 'Haiku anterior': byN('proposta-haiku-b.json'), 'Haiku por cena': cenas };
const cur = await (await fetch(API)).json();
const now = new Map(cur.shots.map((s) => [s.id, s]));
const sonnet = new Map(range.map((s, i) => [s.id, sets['Haiku anterior'][i]]));
const norm = (s) => JSON.stringify(s, Object.keys(s).sort());
const editedAfter = range.map((s, i) => (norm(now.get(s.id)) !== norm(sonnet.get(s.id)) ? A + i : 0)).filter(Boolean);
console.log('mudadas por você depois do Haiku', editedAfter.join(',') || 'nenhuma');
const ref = range;
const same = (x, y) => x.pageId === y.pageId && iou(x.focus, y.focus) > 0.98;
const pairs = ref.map((s, i) => i > 0 && same(s, ref[i - 1]));
for (const [k, v] of Object.entries(sets)) {
  score(v.map((x, i) => [x, ref[i]]), k.padEnd(18));
  const mineP = v.map((s, i) => i > 0 && same(s, v[i - 1]));
  console.log('   repetições: você', pairs.map((x, i) => x ? A + i : 0).filter(Boolean).join(','), '| esta', mineP.map((x, i) => x ? A + i : 0).filter(Boolean).join(',') || '-');
}
console.log('seu 712-714', ref.slice(12, 15).map((s) => s.focus.y0.toFixed(2) + '-' + s.focus.y1.toFixed(2)).join(' '), '| novo', cenas.slice(12, 15).map((s) => s.pageId + ' ' + s.focus.y0.toFixed(2) + '-' + s.focus.y1.toFixed(2)).join(' / '));
if (MODE.startsWith('aplicar')) {
  const jobs = await (await fetch(`${API}/jobs`)).json();
  if (jobs.some((j) => j.status === 'running')) throw new Error('há processo rodando');
  const pick = cenas;
  const target = new Map(range.map((s, i) => [s.id, pick[i]]).filter((_, i) => !editedAfter.includes(A + i)));
  fs.writeFileSync(path.join(DIR, `antes-das-cenas-${Date.now()}.json`), JSON.stringify(cur));
  const res = await fetch(API, { method: 'PUT', body: JSON.stringify({ shots: cur.shots.map((s) => target.get(s.id) ?? s), changedIds: [...target.keys()], removedIds: [] }) });
  console.log('PUT', res.status);
  const after = await (await fetch(API)).json();
  let ok = 0, outside = 0;
  after.shots.forEach((s, i) => { if (target.has(s.id)) ok += norm(s) === norm(target.get(s.id)); else outside += norm(s) !== norm(cur.shots[i]); });
  console.log('aplicadas', ok, '/', target.size, '| outras alteradas', outside);
}
