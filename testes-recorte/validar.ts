// Confere o retoque do app (em blocos) nas mesmas 25 partes do teste, partindo das caixas do computador. Só lê.
import fs from 'node:fs';
import path from 'node:path';
import { touchCrops } from '../lib/crop-touch';
import { readProject } from '../lib/store';
import type { Rect } from '../lib/types';

for (const k of Object.keys(process.env)) if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK)/.test(k)) delete process.env[k];

const p = readProject('fbd4a5ba-49ce-4227-8f81-e963f01d575f')!;
const { results } = JSON.parse(fs.readFileSync(path.resolve('testes-recorte', 'resultado.json'), 'utf8')) as { results: { n: number; pc: Rect; touch: Rect; mine: Rect }[] };
const area = (r: Rect) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
const iou = (a: Rect, b: Rect) => {
  const i = area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
  return i / (area(a) + area(b) - i || 1);
};

async function main() {
  const items = results.map((r) => {
    const s = p.shots[r.n - 1];
    return { shotId: s.id, part: r.n, page: p.pages.find((x) => x.id === s.pageId)!, box: r.pc };
  });
  const out = await touchCrops(p, items, { log: console.log, progress: () => {} } as never);
  const stat = (f: (r: (typeof results)[number], i: number) => Rect) => {
    const v = results.map((r, i) => iou(f(r, i), r.mine));
    return `perto ${v.filter((x) => x >= 0.8).length}/${v.length}, média ${Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100)}%`;
  };
  console.log('só computador:', stat((r) => r.pc));
  console.log('retoque 1 por chamada (teste):', stat((r) => r.touch));
  console.log('retoque em blocos (app):', stat((r, i) => out.boxes.get(items[i].shotId) ?? r.pc));
  results.forEach((r, i) => {
    const b = out.boxes.get(items[i].shotId) ?? r.pc;
    if (iou(b, r.pc) < 0.999) console.log(r.n, Math.round(iou(r.pc, r.mine) * 100), '->', Math.round(iou(b, r.mine) * 100));
  });
  console.log('conferidas', out.boxes.size, 'retocadas', out.changed, 'falhas', out.failed, 'limite', out.limit);
  console.log(out.report);
}
void main();
