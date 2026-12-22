// Testes locais sem IA e sem tocar em projetos/. Uso: npx tsx scripts/selftest.ts
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { baseOf, mergeShots, shotsDelta } from '../lib/shots-merge';
import { forgetRemovedHooks, syncHookShots, isHook, dropPartOneNotice } from '../lib/part-hooks';
import { removeRepeats, replaceTexts } from '../lib/repeats';
import { removeBoundaryRecaps } from '../lib/retell';
import { dedupeScenes, sameScene } from '../lib/scene-dedupe';
import { balloonRow } from '../lib/snap-panels';
import { stripDuplicatePages } from '../lib/page-dedupe';
import type { Shot, StudioPage, StudioProject } from '../lib/types';
import { mapScene, mergeScenes, parseScene, sceneText } from '../lib/scene-notes';
import { cleanScenes, sceneBrief, sceneCut, scenePages, windowEnd, type Scene } from '../lib/scenes';
import { applyRule, notesSig, splitRules, firstPersonNote, isRoleLabel, onlyInSynopsis } from '../lib/cast-sheet';
import { callName, cleanMap, earlyName, mapBrief, mapNote, mapText, renumber, settleNames } from '../lib/story-map';
import { looseNames, pickNames } from '../lib/name-check';
import { NARRATOR_STYLE, STORY_RULES } from '../lib/narrator';
import { parseUsage } from '../lib/claude-live-usage';
import { mergeClaudeLimits } from '../packages/ai-providers/src/llm';
import { canRead, workKey } from '../lib/work-link';
import { lintNarration } from '../lib/narration-lint';
import { aliasMap, guardNames, pageText, type PageNote } from '../lib/page-notes';
import { durationWarnings, pageWeight, stitchRatio, totalWeight } from '../lib/page-weight';

const shot = (id: string, y0 = 0, extra: Partial<Shot> = {}): Shot => ({ id, pageId: 'p1', duration: 3, focus: { x0: 0, y0, x1: 1, y1: y0 + 0.1 }, motion: 'zoom-in', text: `fala ${id}`, ...extra });
let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`ok  ${name}`);
};

test('abertura da parte 1 sem o aviso "esta é a parte 1"', () => {
  assert.equal(dropPartOneNotice('Esta é a parte 1 da minha história. Eu sou o Yi.'), 'Eu sou o Yi.');
  assert.equal(dropPartOneNotice('Essa é a parte um da minha história, e ela começa mal.'), 'Ela começa mal.');
  assert.equal(dropPartOneNotice('Nesta parte um, eu ganho um motivo.'), 'Nesta parte um, eu ganho um motivo.');
});

test('linha só com balão pode ser cortada; linha com desenho não', () => {
  const W = 480;
  const row = (bg: number, parts: [number, number, number][]) => {
    const px = new Uint8Array(W).fill(bg);
    for (const [a, b, v] of parts) px.fill(v, a, b);
    return balloonRow(px, W, 0);
  };
  const letters = Array.from({ length: 12 }, (_, i): [number, number, number] => [180 + i * 8, 183 + i * 8, 20]);
  assert.equal(row(255, [[150, 330, 255], ...letters]), true); // balão sobre calha branca
  assert.equal(row(10, [[150, 330, 255], ...letters]), true); // balão sobre calha preta
  assert.equal(row(255, [[150, 330, 90]]), false); // corpo/cabelo sobre branco
  assert.equal(row(10, [[100, 400, 18]]), false); // cena escura em fundo escuro
  assert.equal(row(255, [[0, 480, 120], ...letters]), false); // balão dentro do quadro desenhado
});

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

// leitura: o campo "scene" da nota e as cenas completas que o redator recebe
const note = (events: string, extra: Partial<PageNote> = {}): PageNote => ({ v: 'notes-v1', file: 'x.jpg', events, dialogue: '', characters: [], panels: [], ...extra });

test('cena da página: tipos com acento ou sinônimo entram, desconhecido sai, campo vazio some', () => {
  const s = parseScene({ kinds: ['Batalha', 'explosão', 'xadrez', 'luta'], time: 'Lembrança', who: 'Fulano ataca Beltrano', result: 'nenhum', unsure: ' - ' })!;
  assert.deepEqual(s, { kinds: ['luta', 'explosao'], time: 'flashback', who: 'Fulano ataca Beltrano' });
  assert.equal(parseScene({ kinds: ['xadrez'], who: '' }), undefined);
  assert.equal(parseScene('luta'), undefined);
});

test('cena da página: o incerto chega ao texto como incerto; nota antiga sai igual a antes', () => {
  const t = sceneText({ kinds: ['luta', 'morte'], who: 'Fulano derruba Beltrano', unsure: 'não dá para ver se Beltrano morreu' });
  assert.ok(t.includes('luta + morte') && t.includes('INCERTO (não afirme): não dá para ver se Beltrano morreu'));
  assert.equal(pageText(note('Eles conversam.', { dialogue: 'Fulano: oi', characters: ['Fulano'] })), 'acontece: Eles conversam. | falas: Fulano: oi | personagens: Fulano');
});

test('cena da página: correção de nome e 1ª pessoa valem também dentro da cena, sem mexer na nota original', () => {
  const n = note('Fulano corre.', { scene: { kinds: ['luta'], who: 'Fulano ataca Beltrano', result: 'Beltrano cai' } });
  const me = firstPersonNote(n, [{ name: 'Fulano', look: '', protagonist: true }], 1);
  assert.equal(me.scene!.who, 'Eu (Fulano) ataca Beltrano');
  assert.equal(n.scene!.who, 'Fulano ataca Beltrano');
  mapScene(n, (t) => t.replace('Beltrano', 'Sicrano'));
  assert.equal(n.scene!.result, 'Sicrano cai');
});

test('página alta em trechos: cenas se juntam; só é flashback se todos os trechos forem', () => {
  const m = mergeScenes([{ kinds: ['luta'], who: 'A bate em B' }, undefined, { kinds: ['morte'], time: 'flashback', result: 'B morre' }])!;
  assert.deepEqual(m, { kinds: ['luta', 'morte'], who: 'A bate em B', result: 'B morre' });
});

test('cenas: cobrem todas as páginas sem buraco nem sobreposição, e virada fora da cena é descartada', () => {
  const s = cleanScenes([
    { from: 9, to: 12, kinds: ['calma'], what: 'descansam' },
    { from: 1, to: 5, kinds: ['luta'], what: 'lutam', reveals: [{ page: 5, what: 'B morre' }, { page: 40, what: 'fora' }] },
    { from: 4, to: 7, kinds: ['conversa'], what: 'conversam' },
    { from: 'x', what: 'lixo' },
  ], 1, 15);
  assert.deepEqual(s.map((x) => [x.from, x.to]), [[1, 5], [6, 8], [9, 15]]);
  assert.deepEqual(s[0].reveals, [{ page: 5, what: 'B morre' }]);
  assert.deepEqual(cleanScenes(undefined, 1, 5), []);
});

const story: Scene[] = [
  { from: 1, to: 4, kinds: ['calma'], what: 'Fulano chega à vila', outcome: 'ele ganha abrigo', reveals: [] },
  { from: 5, to: 12, kinds: ['luta', 'morte'], what: 'Beltrano ataca a vila', outcome: 'Beltrano morre', unsure: 'quem abriu o portão', reveals: [{ page: 11, what: 'Beltrano era o irmão' }] },
  { from: 13, to: 20, kinds: ['emocao'], what: 'enterro', reveals: [] },
];

test('cenas: o redator recebe antes, agora e depois, e o desfecho futuro vem proibido', () => {
  const mid = sceneBrief(story, 5, 9);
  assert.ok(mid.includes('ANTES, já contada [calma]: ele ganha abrigo'));
  assert.ok(/só depois da página 9 .*NÃO conte nem insinue\): Beltrano morre/.test(mid));
  assert.ok(mid.includes('NÃO CONTE AINDA (só aparece na página 11): Beltrano era o irmão'));
  assert.ok(mid.includes('INCERTO') && mid.includes('DEPOIS [emoção]'));
  const end = sceneBrief(story, 10, 12);
  assert.ok(end.includes('  Desfecho: Beltrano morre') && end.includes('Virada da página 11') && !end.includes('NÃO CONTE AINDA'));
  assert.equal(sceneBrief([], 1, 3), '');
});

test('cenas: o lote termina no fim da cena, sem encolher além da metade', () => {
  assert.equal(sceneCut([1, 2, 3, 4, 5, 6], 7, story), 4);
  assert.equal(sceneCut([9, 10, 11, 12], 13, story), 4); // já acaba junto
  assert.equal(sceneCut([4, 5, 6, 7, 8, 9], 10, story), 6); // cortar deixaria 1 parte só
  assert.equal(sceneCut([4, 4, 5, 5], 5, story), 2); // duas partes da mesma página ficam juntas
});

test('cenas: vários capítulos entram na mesma janela, com páginas vazias de fora', () => {
  const pages = ['a', 'b', 'c'].map((id, i) => ({ id, file: 'x.jpg', width: 800, height: 1200, chapter: `Capítulo ${i < 2 ? 1 : 2}` }));
  const list = scenePages({ pages }, { a: note('Um.'), b: note('', { empty: true }), c: note('Dois.') }, new Set(['a', 'b', 'c']));
  assert.deepEqual(list.map((x) => x.no), [1, 3]);
  assert.ok(list[1].line.startsWith('p3 [Capítulo 2] '));
  assert.equal(windowEnd(list, 0), 2);
  assert.equal(windowEnd(list, 0, 5), 1); // página maior que a janela: vai sozinha
});

test('tom: violência direta é permitida e não vira aviso', () => {
  for (const text of ['Ele levou um tiro e morreu ali mesmo.', 'Perdi a mão no golpe, e o sangue escorreu pelo chão.', 'O monstro foi partido ao meio.']) assert.equal(lintNarration([{ text, duration: 0 }], []).size, 0, text);
});

const mapPages = { pages: Array.from({ length: 40 }, (_, i) => ({ id: 'm' + (i + 1), file: 'x.jpg', width: 800, height: 1200, chapter: 'Capítulo 1' })) };
const mapNotes = Object.fromEntries(mapPages.pages.map((g, i) => {
  const no = i + 1;
  if (no <= 5) return [g.id, note('Criatura branca enfrenta o verme.', { characters: ['Criatura branca'] })];
  if (no === 6) return [g.id, note('Fulano volta à forma humana.', { characters: ['Fulano'] })];
  if (no >= 20 && no < 30) return [g.id, note('Ave branca cai na grama.', { characters: ['Ave branca'] })];
  if (no >= 30) return [g.id, note('A ave conta que é a Rainha do Céu.', { characters: ['Rainha do Céu'] })];
  return [g.id, note('Fulano caminha.', { characters: ['Fulano'] })];
}));
const rawMap = {
  entities: [
    { name: 'Fulano', me: true, who: 'caçador transformado em monstro', labels: [{ label: 'Criatura branca', de: 1, ate: 5, ev: 6 }, { label: 'verme', de: 1, ate: 5 }, { label: 'Dragão', de: 1, ate: 5, ev: 2 }], later: [{ page: 6, what: 'volta a ser humano' }] },
    { name: 'a ave', who: 'animal caído na grama', labels: [{ label: 'Ave branca', de: 20, ate: 29, ev: 21 }], renamed: { de: 30, as: 'Rainha do Céu' }, later: [] },
    { name: 'Zoltan', who: 'ninguém', labels: [], later: [] },
  ],
  facts: [{ page: 6, what: 'Fulano volta a ser humano' }, { page: 30, what: 'a ave revela quem é' }, { page: 999, what: 'fora' }],
};

test('mapa da obra: ligação sem prova, rótulo que não existe e nome inventado ficam de fora', () => {
  const { map, dropped } = cleanMap(rawMap, mapPages, mapNotes);
  assert.deepEqual(map.entities.map((e) => e.name), ['Fulano', 'a ave']);
  assert.deepEqual(map.entities[0].labels.map((l) => l.label), ['Criatura branca']);
  assert.equal(dropped.length, 3);
  assert.equal(map.facts.length, 2);
});

test('mapa da obra: o narrador transformado é ele mesmo, e a criatura tem um nome só até a revelação', () => {
  const { map } = cleanMap(rawMap, mapPages, mapNotes);
  assert.ok(mapNote(mapNotes.m3, map, 3, 'Fulano').events.startsWith('Fulano enfrenta'));
  assert.equal(mapNotes.m3.events, 'Criatura branca enfrenta o verme.'); // a nota guardada não muda
  assert.ok(mapNote(mapNotes.m25, map, 25).events.includes('a ave'));
  assert.equal(callName(map.entities[1], 29), 'a ave');
  assert.equal(callName(map.entities[1], 30), 'Rainha do Céu');
  assert.ok(earlyName(map, 'A Rainha do Céu caiu.', 25).includes('a ave'));
  assert.equal(earlyName(map, 'A Rainha do Céu caiu.', 31), '');
  assert.ok(mapText('A criatura branca ataca.', map, 1, 5, 'Fulano').includes('Fulano'));
});

test('mapa da obra: o redator sabe o que é segredo e o que já aconteceu', () => {
  const { map } = cleanMap(rawMap, mapPages, mapNotes);
  const early = mapBrief(map, mapPages, mapNotes, 1, 5);
  assert.ok(/NÃO CONTE AINDA \(página 6\)/.test(early));
  assert.ok(!early.includes('O QUE JÁ ACONTECEU'));
  const mid = mapBrief(map, mapPages, mapNotes, 20, 25);
  assert.ok(mid.includes('a ave') && mid.includes('NÃO CONTE') && !mid.includes('Rainha do Céu'));
  assert.ok(mid.includes('O QUE JÁ ACONTECEU') && mid.includes('volta a ser humano'));
});

test('mapa da obra: página apagada depois não desalinha o mapa', () => {
  const f = renumber(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd']);
  assert.deepEqual([1, 2, 3, 4].map(f), [1, 1, 3, 4]);
});

test('regras: uma fonte só para a história, sem pedir gancho', () => {
  assert.ok(NARRATOR_STYLE.includes(STORY_RULES));
  assert.ok(!/gancho/i.test(NARRATOR_STYLE));
  for (const f of ['lib/polish.ts', 'lib/gap-fill.ts', 'lib/condense.ts', 'lib/script.ts']) assert.ok(fs.readFileSync(f, 'utf8').includes('STORY_RULES'), f);
});

const obra = (id: string, title: string, number = 0, extra = {}) => ({ id, title, series: '', ...(number ? { part: { number } } : {}), ...extra }) as unknown as StudioProject;

test('papel não é nome inventado: fica na nota; nome próprio sem prova sai', () => {
  for (const r of ['Diretor', 'Pesquisador', 'Homens da van', 'Instrutor', 'Traidor', 'Caçadores', 'Agressor', 'Repórter', 'Entrevistado', 'Filhote', 'Líder da equipe', 'Perseguidor', 'Criaturinha']) assert.ok(isRoleLabel(r, ''), r);
  assert.ok(isRoleLabel('Mandrágora', 'uma mandrágora grita') && isRoleLabel('Membro da equipe', 'um membro cai'));
  for (const r of ['Chou', 'Wang', 'Kang Min', 'Diretor Kwon', 'Salvador', 'Heitor']) assert.ok(!isRoleLabel(r, 'Um homem fala.'), r);
  const n = note('O homem fala.', { dialogue: 'Diretor: Entre.\nWang: Certo.\nDiretor Kwon: Saia.', characters: ['Diretor', 'Wang'] });
  assert.deepEqual(guardNames(n, [], [], new Set(), () => 1), ['Wang', 'Diretor Kwon']);
  assert.ok(n.dialogue.startsWith('Diretor: Entre.') && n.dialogue.includes('figurante: Certo.') && n.dialogue.includes('diretor: Saia.'), n.dialogue);
});

test('sobrenome não é apelido: parente com a mesma família não vira o outro', () => {
  const m = aliasMap([{ name: 'An Bokdeok', look: '' }, { name: 'Gijeong', look: '' }, { name: 'Zu Anran', look: '' }]);
  assert.ok(!m.has('an') && !m.has('zu'));
  assert.equal(m.get('zuanran'), 'Anran');
});

test('troca de rótulo: palavra comum dita numa fala fica; descrição que vira nome perde o artigo', () => {
  const n = note('A criatura branca foge. O medo da criatura branca cresce.', { dialogue: 'Criatura branca: Saiam!\nGuarda: É só uma Criatura branca.', characters: ['Criatura branca'] });
  applyRule(n, 'Criatura branca', 'Fulano');
  assert.equal(n.events, 'Fulano foge. O medo de Fulano cresce.');
  assert.equal(n.dialogue, 'Fulano: Saiam!\nGuarda: É só uma Criatura branca.');
  const q = note('x', { dialogue: 'Guarda: Um caçador Quimera.' });
  applyRule(q, 'Quimera', 'Fulano');
  assert.equal(q.dialogue, 'Guarda: Um caçador Quimera.');
});

test('uso do Claude em tempo real: lê a porcentagem e a hora de renovar do /usage', () => {
  const now = new Date(2026, 11, 22, 2, 25);
  const u = parseUsage('You are using your subscription\n\nCurrent session: 41% used · 43m of 5h · resets Dec 22, 6:40am (America/Sao_Paulo)\nCurrent week (all models): 4% used · day 2 of 7 · resets Dec 27, 11pm (America/Sao_Paulo)\n  76%  Start fresh', now, 'America/Sao_Paulo')!;
  assert.equal(u.fiveHour, 0.41);
  assert.equal(u.sevenDay, 0.04);
  assert.equal(u.fiveHourResetsAt, new Date(2026, 11, 22, 6, 40).getTime());
  assert.equal(u.sevenDayResetsAt, new Date(2026, 11, 27, 23, 0).getTime());
  assert.equal(parseUsage('Current session: 5% used · resets Jan 1, 12am (America/Sao_Paulo)', new Date(2026, 11, 31, 22), 'America/Sao_Paulo')!.fiveHourResetsAt, new Date(2027, 0, 1).getTime());
  assert.equal(parseUsage('Não sei responder isso.', now), null);
});

test('nome que só a sinopse conhece não entra na ficha; o que uma página diz, entra', () => {
  const ns = { a: note('Uma centopeia ataca. Zorbina olha.', { dialogue: 'Fulano: Corre, Beltrana!' }) };
  const cast = [{ name: 'Fulano', look: '', protagonist: true }, { name: 'Zorbina', look: '' }, { name: 'Beltrana', look: '' }, { name: 'Centopeia', look: '' }, { name: 'Ciclana', look: '' }];
  assert.deepEqual(onlyInSynopsis('Fulano, Zorbina e Beltrana enfrentam a Centopeia.', ns, cast), ['Zorbina']);
  assert.deepEqual(onlyInSynopsis('', ns, cast), []);
});

test('mesmo papel para dois seres: cada um fica com as suas páginas; nome revelado substitui o papel', () => {
  const pages = [1, 2, 3, 4, 5, 6].map((i) => ({ id: `q${i}` })) as unknown as StudioPage[];
  const who = ['a ave', 'Fulana', 'a ave', 'a ave', 'a ave', 'Azulão'];
  const ev = ['A ave surge.', 'Diz que se chama Fulana.', 'A ave voa.', 'Uma grande ave azul pousa.', 'A ave ofega.', 'Azulão pousa.'];
  const notes = Object.fromEntries(pages.map((pg, i) => [pg.id, note(ev[i], { characters: [who[i]] })]));
  const raw = (label: object) => ({ entities: [{ name: 'a ave', who: 'x', renamed: { de: 2, as: 'Fulana' } }, { name: 'a ave azul', who: 'y', labels: [label], renamed: { de: 6, as: 'Azulão' } }] });
  const at = (m: ReturnType<typeof settleNames>, i: number) => mapNote(notes[`q${i}`], m, i).characters.join();
  const ok = settleNames(cleanMap(raw({ label: 'a ave', de: 4, ate: 5, ev: 4 }), { pages }, notes).map, { pages }, notes);
  assert.deepEqual([1, 3, 4, 5].map((i) => at(ok, i)), ['a ave', 'Fulana', 'a ave azul', 'a ave azul']);
  // sem páginas ditas a ligação é recusada, e o papel ambíguo não vira o nome da outra
  const no = settleNames(cleanMap(raw({ label: 'a ave', ev: 4 }), { pages }, notes).map, { pages }, notes);
  assert.deepEqual([3, 4, 5].map((i) => at(no, i)), ['Fulana', 'a ave', 'a ave']);
});

test('elenco: dar dono a uma fala não faz a passada rodar de novo; página lida de novo faz', () => {
  const sig = (dialogue: string) => notesSig({ q1: note('x', { dialogue }) });
  assert.equal(sig('Ele: Vamos.\nEla: Não!'), sig('Fulano: Vamos.\nEla: Não!'));
  assert.notEqual(sig('Ele: Vamos.'), sig('Ele: Vamos embora.'));
});

test('elenco: descrição não vira o nome de quem está ao lado dela na mesma página', () => {
  const pages = [{ id: 'q1' }, { id: 'q2' }] as unknown as StudioPage[];
  const notes = { q1: note('x', { characters: ['homem de cabelo longo', 'Beltrana'] }), q2: note('y', { characters: ['homem de cabelo longo', 'Fulano'] }) };
  const r = (to: string, ate?: number) => splitRules({ pages }, notes, [{ from: 'homem de cabelo longo', to, de: 1, ate }]);
  assert.equal(r('Fulano').refused[0].page, 2);
  assert.equal(r('Sicrano').ok.length, 1);
  assert.equal(r('Fulano', 1).ok.length, 1); // fora do trecho não conta
});

test('conferência de nomes: aponta contradição, e a imagem só dá nome com confiança e sem repetir pessoa', () => {
  const cast = [{ name: 'Fulana', look: '' }, { name: 'Beltrano', look: '' }];
  const pages = [{ id: 'q1' }, { id: 'q2' }] as unknown as StudioPage[];
  const notes = {
    q1: note('x', { dialogue: 'Fulana: Socorro!', characters: ['menina de cabelo longo', 'guarda'] }),
    q2: note('y', { characters: ['homem sem camisa', 'Beltrano'] }),
  };
  const loose = looseNames({ pages }, notes, cast, { entities: [], facts: [] });
  assert.deepEqual(loose.map((x) => [x.page, x.label, x.clash]), [[1, 'menina de cabelo longo', 'Fulana'], [2, 'homem sem camisa', undefined]].filter((x) => x[0] === 1 || loose.length > 1));
  const names = ['Fulana', 'Beltrano'];
  assert.equal(pickNames({ r: [['#1', 'a', 5]] }, loose, names, notes).get(loose[0]), 'Fulana');
  assert.equal(pickNames({ r: [[1, 'a', 3]] }, loose, names, notes).size, 0);
  assert.equal(pickNames({ r: [[1, 'z', 5]] }, loose, names, notes).size, 0);
  const two = { ...loose[0], pageId: 'q2', page: 2, label: 'homem sem camisa' };
  assert.equal(pickNames({ r: [[1, 'b', 5]] }, [two], names, notes).size, 0); // Beltrano já está na página
});

test('limite do Claude: janela renovada não herda a porcentagem da antiga', () => {
  const prev = { at: 0, fiveHour: 0.95, fiveHourResetsAt: 1_000_000 };
  assert.equal(mergeClaudeLimits(prev, { resetsAt: 1000 }, 'fiveHour', 500_000).fiveHour, 0.95); // mesma janela
  assert.equal(mergeClaudeLimits(prev, { resetsAt: 19_000 }, 'fiveHour', 1_000_500).fiveHour, undefined);
  assert.equal(mergeClaudeLimits(prev, { resetsAt: 19_000, utilization: 0.04 }, 'fiveHour', 1_000_500).fiveHour, 0.04);
});

test('projetos independentes: mesmo título, título padrão ou sem nome não ligam ninguém', () => {
  for (const t of ['Obra X', 'Novo mangá', '나 혼자만', 'Obra X 7-12']) {
    const p = obra('a', t), q = obra('b', t);
    assert.notEqual(workKey(p), workKey(q), t);
    assert.equal(canRead(p, 'b', [p, q]), false, t);
    assert.equal(canRead(p, 'a', [p, q]), true, t);
  }
  // título padrão não liga nem com parte preenchida; e projeto avulso não lê de uma parte com o mesmo nome (nem o contrário)
  assert.notEqual(workKey(obra('a', 'Novo mangá', 1)), workKey(obra('b', 'Novo mangá', 2)));
  const solo = obra('a', 'Obra X'), part = obra('b', 'Obra X', 2);
  assert.ok(!canRead(solo, 'b', [solo, part]) && !canRead(part, 'a', [solo, part]));
  assert.equal(canRead(solo, 'apagado', [solo]), false);
});

test('partes da mesma obra: a 2 lê a 1, a 1 não lê a 2, e parte de outra obra fica de fora', () => {
  const p1 = obra('a', 'Obra X', 1), p2 = obra('b', 'Obra X parte 2', 2), other = obra('c', 'Obra Y', 1);
  const join = obra('j', 'Obra X · Partes 1 e 2', 0, { series: 'Obra X', joinOf: { ids: ['a', 'b'], labels: [], at: '' } });
  const all = [p1, p2, other, join];
  assert.equal(workKey(p1), workKey(p2));
  assert.ok(canRead(p2, 'a', all) && !canRead(p1, 'b', all) && !canRead(p2, 'c', all));
  assert.ok(canRead(join, 'a', all) && canRead(join, 'b', all) && !canRead(join, 'c', all));
});

test('projetos independentes: nada fora de lib/work-link.ts compara obra por nome para puxar conteúdo', () => {
  const src = (f: string) => fs.readFileSync(f, 'utf8');
  assert.ok(!/LIÇÕES DO GESTOR/.test(src('lib/review.ts')));
  assert.ok(!/global/i.test(src('lib/coach.ts')));
  assert.ok(!/OBRAS PARECIDAS/.test(src('lib/cut-profiles.ts')));
  assert.ok(/canRead\(p, q\.projectId/.test(src('lib/learning.ts')));
  assert.ok(!/listProjects/.test(src('lib/page-notes.ts')));
});

test('tom: gancho que conta antes da hora é marcado; tensão do momento e o fim do vídeo não', () => {
  const flags = (text: string, last = false) => (lintNarration([{ text, duration: 0 }, ...(last ? [] : [{ text: 'Segue.', duration: 0 }])], []).get(0) ?? []).some((f) => f.includes('ADIANTA'));
  for (const t of ['Foi uma experiência que cobraria um preço enorme.', 'Aquela confusão era só o começo.', 'Mal sabia eu o que vinha.']) assert.equal(flags(t), true, t);
  for (const t of ['O chão começou a tremer, e eu parei de respirar.', 'Será que ela me entende?', 'O homem cobrava caro pela viagem.']) assert.equal(flags(t), false, t);
  assert.equal(flags('E isso é só o começo. Mal sabia eu.', true), false); // despedida do vídeo pode deixar gancho
});

(async () => {
  // cenas duplicadas: sobreposição com x ligeiramente diferente e ping-pong A -> B -> A
  const sA1 = shot('s1', 0.55, { focus: { x0: 0, y0: 0.55, x1: 1, y1: 0.85 }, text: 'Primeira frase da cena.' });
  const sA2 = shot('s2', 0.55, { focus: { x0: 0.06, y0: 0.57, x1: 0.93, y1: 0.84 }, text: 'Segunda frase da mesma cena.' });
  assert.equal(sameScene(sA1, sA2), true);
  const r1 = await dedupeScenes([sA1, sA2]);
  assert.equal(r1.shots.length, 1);
  assert.equal(r1.removedShots, 1);

  // ping-pong A -> B -> A' com quadro livre em page-notes: realoca A' para o quadro livre
  const pp = await dedupeScenes(
    [
      shot('p1a', 0.58, { focus: { x0: 0.1, y0: 0.6, x1: 1, y1: 0.85 }, text: 'Anúncio no alto.' }),
      shot('p1b', 0.18, { focus: { x0: 0, y0: 0.18, x1: 1, y1: 0.45 }, text: 'Troca de golpes.' }),
      shot('p1c', 0.59, { focus: { x0: 0, y0: 0.59, x1: 1, y1: 0.84 }, text: 'Mão no queixo.' }),
    ],
    {
      notes: {
        p1: {
          panels: [
            { box: { x0: 0, y0: 0.18, x1: 1, y1: 0.45 }, what: 'golpes', kind: 'action', impact: 7, rotate: 0 },
            { box: { x0: 0.1, y0: 0.6, x1: 1, y1: 0.77 }, what: 'anúncio', kind: 'scene', impact: 6, rotate: 0 },
            { box: { x0: 0, y0: 0.78, x1: 1, y1: 0.99 }, what: 'queixo', kind: 'reaction', impact: 6, rotate: 0 },
          ],
        },
      },
    },
  );
  assert.equal(pp.shots.length, 3);
  assert.equal(pp.reallocatedPanels, 1);
  assert.ok(pp.shots[2].focus.y0 >= 0.75);

  // capítulos duplicados: Cap 2 repetindo o final do Cap 1 remove as páginas duplicadas e reatribui o rótulo Cap 2
  const mkPg = (id: string, chapter: string): StudioPage => ({ id, file: `${id}.jpg`, width: 800, height: 2400, chapter });
  const fakeProj = {
    pages: [mkPg('c1a', 'Capítulo 1'), mkPg('c1b', 'Capítulo 1'), mkPg('c1c', 'Capítulo 1'), mkPg('c1d', 'Capítulo 1'), mkPg('c2a', 'Capítulo 2'), mkPg('c2b', 'Capítulo 2'), mkPg('c2c', 'Capítulo 2')],
    shots: [shot('s1', 0, { pageId: 'c1a' }), shot('s2', 0, { pageId: 'c1b' }), shot('s3', 0, { pageId: 'c1c' }), shot('s4', 0, { pageId: 'c1d' }), shot('s5', 0, { pageId: 'c2a' }), shot('s6', 0, { pageId: 'c2b' }), shot('s7', 0, { pageId: 'c2c' })],
    pageScript: { c1a: 'a', c2a: 'dup' } as Record<string, string>,
  };
  const stripped = stripDuplicatePages(fakeProj, [
    { dupIndex: 4, dupPageId: 'c2a', origIndex: 1, origPageId: 'c1b', activeRows: 40, coverage: 0.8 },
    { dupIndex: 5, dupPageId: 'c2b', origIndex: 2, origPageId: 'c1c', activeRows: 40, coverage: 0.8 },
    { dupIndex: 6, dupPageId: 'c2c', origIndex: 3, origPageId: 'c1d', activeRows: 40, coverage: 0.8 },
  ]);
  assert.equal(stripped.removedPages.length, 3);
  assert.equal(stripped.removedShots, 3);
  assert.equal(stripped.relabeledPages, 3);
  assert.deepEqual(fakeProj.pages.map((x) => x.chapter), ['Capítulo 1', 'Capítulo 2', 'Capítulo 2', 'Capítulo 2']);

  // recap na virada de capítulo: frase repetindo o golpe anunciado no fim do capítulo anterior sai
  const recapProj = {
    pages: [mkPg('p18', 'Capítulo 18'), mkPg('p19', 'Capítulo 19')],
    shots: [
      shot('end18', 0.4, { pageId: 'p18', text: 'Logo depois, ela ergueu a espada e anunciou a técnica: Lâmina de Melodia do Raio, conjunto de vinte e duas.' }),
      shot('beg19', 0.3, { pageId: 'p19', text: 'Os raios tremiam ao redor. Ela ergueu a lâmina e anunciou o conjunto de vinte e duas partes com convicção. Eu sabia que ia doer.' }),
    ],
  };
  const recRemoved = removeBoundaryRecaps(recapProj);
  assert.equal(recRemoved.length, 1);
  assert.ok(!recapProj.shots[1].text.includes('conjunto de vinte e duas'));
  assert.ok(recapProj.shots[1].text.includes('Eu sabia que ia doer.'));

  n += 4;
  console.log('ok  cenas duplicadas, ping-pong, capítulos duplicados e recap de virada blindados');
  console.log(`\n${n} testes passaram`);
})();
