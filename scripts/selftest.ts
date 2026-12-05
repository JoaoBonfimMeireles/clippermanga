// Testes locais sem IA e sem tocar em projetos/. Uso: node ../videos/node_modules/tsx/dist/cli.mjs scripts/selftest.ts
import assert from 'node:assert/strict';
import { baseOf, mergeShots, shotsDelta } from '../lib/shots-merge';
import { forgetRemovedHooks, syncHookShots, isHook } from '../lib/part-hooks';
import { removeRepeats, replaceTexts } from '../lib/repeats';
import type { Shot, StudioProject } from '../lib/types';
import { durationWarnings, pageWeight, stitchRatio, totalWeight } from '../lib/page-weight';

const shot = (id: string, y0 = 0, extra: Partial<Shot> = {}): Shot => ({ id, pageId: 'p1', duration: 3, focus: { x0: 0, y0, x1: 1, y1: y0 + 0.1 }, motion: 'zoom-in', text: `fala ${id}`, ...extra });
let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`ok  ${name}`);
};

test('tela sem mudança não desfaz o que o job fez', () => {
  const loaded = [shot('a'), shot('b'), shot('c')];
  const base = baseOf(loaded);
  // o job (validação/piso) mexeu em b depois que a tela carregou
  const server = [shot('a'), shot('b', 0.5, { stretch: 1.25, pageId: 'p2' }), shot('c')];
  const delta = shotsDelta(base, loaded)!;
  assert.deepEqual(delta, { changedIds: [], removedIds: [] });
  assert.deepEqual(mergeShots(server, loaded, delta), server);
});

test('só a parte que a tela mudou é gravada', () => {
  const loaded = [shot('a'), shot('b'), shot('c')];
  const base = baseOf(loaded);
  const server = [shot('a', 0.3), shot('b', 0.5, { stretch: 1.25 }), shot('c')];
  const client = [loaded[0], loaded[1], { ...loaded[2], text: 'texto novo' }];
  const out = mergeShots(server, client, shotsDelta(base, client)!);
  assert.equal(out[0].focus.y0, 0.3); // do job
  assert.equal(out[1].stretch, 1.25); // do job
  assert.equal(out[2].text, 'texto novo'); // da tela
});

test('parte criada, apagada e movida pela tela', () => {
  const loaded = [shot('a'), shot('b'), shot('c')];
  const base = baseOf(loaded);
  const client = [loaded[2], loaded[0], shot('novo')]; // apagou b, moveu c para o começo, criou "novo"
  const delta = shotsDelta(base, client)!;
  assert.deepEqual(delta.removedIds, ['b']);
  assert.deepEqual(delta.changedIds, ['novo']);
  assert.deepEqual(mergeShots(loaded, client, delta).map((s) => s.id), ['c', 'a', 'novo']);
});

test('parte que o job apagou continua apagada; parte que o job criou fica no lugar', () => {
  const loaded = [shot('a'), shot('b'), shot('c')];
  const base = baseOf(loaded);
  const server = [shot('a'), shot('x'), shot('c')]; // job trocou b por x
  const client = [loaded[0], loaded[1], { ...loaded[2], duration: 5 }];
  const out = mergeShots(server, client, shotsDelta(base, client)!);
  assert.deepEqual(out.map((s) => s.id), ['a', 'x', 'c']);
  assert.equal(out[2].duration, 5);
});

test('tela antiga (sem retrato) continua salvando tudo', () => {
  assert.equal(shotsDelta(null, [shot('a')]), undefined);
});

const proj = (shots: Shot[], part?: StudioProject['part']) => ({ shots, part }) as StudioProject;

test('partes: gancho de abertura na frente e de fechamento no fim, com a imagem da primeira/última parte', () => {
  const p = proj([shot('a', 0.1), shot('b'), shot('c', 0.7)], { number: 3, intro: 'Esta é a parte 3.', outro: 'Na parte 4...' });
  assert.equal(syncHookShots(p), true);
  assert.deepEqual(p.shots.map((s) => s.id), ['hook-intro', 'a', 'b', 'c', 'hook-outro']);
  assert.equal(p.shots[0].focus.y0, 0.1);
  assert.equal(p.shots[4].focus.y0, 0.7);
  assert.equal(syncHookShots(p), false); // já em dia: nada muda
});

test('partes: texto do gancho editado na linha do tempo vale e volta para a parte', () => {
  const p = proj([shot('a'), shot('b')], { number: 2, intro: 'velho' });
  syncHookShots(p);
  p.shots[0].text = 'novo texto editado';
  syncHookShots(p);
  assert.equal(p.part!.intro, 'novo texto editado');
  assert.equal(p.shots.filter(isHook).length, 1); // sem fechamento escrito: não cria
});

test('partes: gancho apagado ou esvaziado na tela não volta no render', () => {
  const p = proj([shot('a'), shot('b')], { number: 1, intro: 'Esta é a parte 1.', outro: 'fim' });
  syncHookShots(p);
  const before = p.shots;
  p.shots = p.shots.filter((s) => s.hook !== 'intro');
  forgetRemovedHooks(p, before);
  assert.equal(syncHookShots(p), false);
  assert.deepEqual(p.shots.map((s) => s.id), ['a', 'b', 'hook-outro']);
  p.shots[2].text = '';
  syncHookShots(p);
  syncHookShots(p);
  assert.deepEqual(p.shots.map((s) => s.id), ['a', 'b']);
});

test('partes: sem número os ganchos saem; sem gancho escrito nada é criado', () => {
  const p = proj([shot('a'), shot('b')], { number: 2, intro: 'x', outro: 'y' });
  syncHookShots(p);
  p.part = undefined;
  syncHookShots(p);
  assert.deepEqual(p.shots.map((s) => s.id), ['a', 'b']);
  const q = proj([shot('a')], { number: 1 });
  assert.equal(syncHookShots(q), false);
});

test('falas repetidas: parte que junta as duas anteriores sai e a imagem diferente vai para a vizinha', () => {
  const a = 'Eu era apenas um veterinário, até ser invocado por um dragão.';
  const b = 'Tudo começou com uma lenda antiga.';
  const p = proj([shot('a', 0, { text: a }), shot('b', 0.1, { text: b }), shot('c', 0.5, { text: `${a} ${b}` }), shot('d', 0.6, { text: 'Dizem que existe um curandeiro.' })]);
  assert.equal(removeRepeats(p).length, 2);
  assert.deepEqual(p.shots.map((s) => s.id), ['a', 'b', 'd']);
  assert.equal(p.shots[1].extra?.length, 1);
  assert.equal(removeRepeats(p).length, 0);
});

test('falas repetidas: quase igual e frase dividida entre partes saem; frase curta e diferente ficam', () => {
  const p = proj([
    shot('a', 0, { text: 'Eu era apenas um veterinário tentando sobreviver, mas tudo mudou. Corre!' }),
    shot('b', 0.1, { text: 'Eu era só um veterinário tentando sobreviver, mas tudo mudou. Corre!' }),
    shot('c', 0.2, { text: 'Eu era apenas um veterinário tentando sobreviver,' }),
    shot('d', 0.3, { text: 'mas tudo mudou. O dragão rugiu para mim.' }),
  ]);
  removeRepeats(p);
  assert.deepEqual(p.shots.map((s) => s.text), ['Eu era apenas um veterinário tentando sobreviver, mas tudo mudou. Corre!', 'Corre!', 'O dragão rugiu para mim.']);
});

test('falas repetidas: a abertura perde para a história e não volta pelo gancho guardado', () => {
  const same = 'Eu era apenas um veterinário comum.';
  const p = proj([shot('a', 0, { text: same })], { number: 1, intro: `${same} Mas um dragão tinha outros planos.` });
  syncHookShots(p);
  removeRepeats(p);
  syncHookShots(p);
  assert.deepEqual(p.shots.map((s) => s.text), ['Mas um dragão tinha outros planos.', same]);
  p.shots[0].text = p.part!.intro = same;
  removeRepeats(p);
  syncHookShots(p);
  assert.deepEqual(p.shots.map((s) => s.id), ['a']);
});

test('fala cortada na revisão da abertura sai e a imagem diferente vai para a vizinha', () => {
  const p = proj([shot('a', 0), shot('b', 0.5), shot('c', 0.6)]);
  replaceTexts(p, new Map([['b', '']]));
  assert.deepEqual(p.shots.map((s) => s.id), ['a', 'c']);
  assert.equal(p.shots[0].extra?.length, 1);
});

test('falas repetidas: a mesma fala com outra pontuação, junta ou separada, sai', () => {
  const p = proj([
    shot('a', 0, { text: 'Achei que tinha salvado outro mundo.' }),
    shot('b', 0.1, { text: 'Mas a Terra virou um inferno.' }),
    shot('c', 0.2, { text: 'Achei que tinha salvado outro mundo, mas a Terra virou um inferno. Eu tomei um banho.' }),
  ]);
  removeRepeats(p);
  assert.deepEqual(p.shots.map((s) => s.text), ['Achei que tinha salvado outro mundo.', 'Mas a Terra virou um inferno.', 'Eu tomei um banho.']);
});

// peso das páginas: o tempo segue as imagens originais, não as tiras emendadas (regressão: capítulo de 11 imagens virou 4 páginas e encolheu o vídeo)
test('página original de mangá vale 1 imagem; tira emendada vale as imagens que contém', () => {
  assert.equal(Math.round(pageWeight({ width: 800, height: 1200 }) * 100) / 100, 1);
  // os quatro pedaços do capítulo 46 da parte 2 (800 px de largura): ~10,4 imagens, não 4 páginas
  const ch46 = [{ width: 800, height: 3236 }, { width: 800, height: 3336 }, { width: 800, height: 3642 }, { width: 800, height: 2458 }];
  const w = totalWeight(ch46);
  assert.ok(w > 10 && w < 11, `peso do capítulo: ${w}`);
  assert.ok(stitchRatio(ch46) > 2.5);
});

test('página minúscula conta pelo menos meia imagem', () => {
  assert.equal(pageWeight({ width: 800, height: 100 }), 0.5);
});

test('orçamento por imagem: capítulo emendado recebe o mesmo tempo que o original', () => {
  const raw = Array.from({ length: 11 }, (_, i) => ({ id: `r${i}`, chapter: 'c', width: 800, height: 1200 }));
  const strips = [
    { id: 's1', chapter: 'c', width: 800, height: 3236 },
    { id: 's2', chapter: 'c', width: 800, height: 3336 },
    { id: 's3', chapter: 'c', width: 800, height: 3642 },
    { id: 's4', chapter: 'c', width: 800, height: 2458 },
  ];
  const secPerImage = 7;
  const total = (pages: { width: number; height: number }[]) => pages.reduce((n, pg) => n + secPerImage * pageWeight(pg), 0);
  assert.ok(Math.abs(total(raw) - total(strips)) / total(raw) < 0.1, `raw ${total(raw)} strips ${total(strips)}`);
});

test('aviso quando capítulo com muitas imagens fica curto demais', () => {
  const pages = [
    { id: 'a', chapter: 'Capítulo 9', width: 800, height: 3236 },
    { id: 'b', chapter: 'Capítulo 9', width: 800, height: 3336 },
    { id: 'c', chapter: 'Capítulo 9', width: 800, height: 3642 },
    { id: 'd', chapter: 'Capítulo 9', width: 800, height: 2458 },
  ];
  assert.equal(durationWarnings(pages, () => 2).length, 1); // ~10 imagens x 2 s = 21 s

  assert.equal(durationWarnings(pages, () => 7).length, 0);
});

console.log(`\n${n} testes passaram`);
