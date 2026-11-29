// Etapa da edição depois que a IA escolheu os recortes: encaixa cada um no quadro (a mesma lógica da tecla Z, só pixels,
// sem IA) e uma IA olha o resultado com as regras do dono (corpo, personagem, arma e poder inteiros). Reprovado: tenta
// uma vez mais aberto; se não passar, o recorte original fica, sem perguntar. Só vai para o modal de dúvidas quando o
// original também é muito estranho.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { extractJson } from '@clipper/editing-planner';
import { runFfmpeg } from '@clipper/video-processing';
import { jobLLM } from './ai-meter';
import { enforceProject } from './crop-enforce';
import { learningPrompt } from './learning';
import { cutsPrompt } from './cut-profiles';
import { skillsPrompt } from './skills';
import { lockedSet } from './lock';
import { autoFrame, panelBands } from './panel-detect';
import { concurrency, pool } from './pool';
import { avoidAds, findPromo } from './promo';
import { cropImage } from './shot-check';
import { widenFocus } from './snap-panels';
import { projectDir, readProject, updateProject } from './store';
import type { JobCtx } from './jobs';
import type { Doubt, Rect, Shot, StudioPage } from './types';

const BATCH = 6;
const SYSTEM = `Você confere o enquadramento dos recortes de um vídeo de resumo de manhwa/webtoon, seguindo as regras do dono do canal.
Recebe imagens numeradas (cada uma é o recorte mostrado na tela) com a frase narrada enquanto ela aparece. Para cada uma:
- "ok": cabeça, corpo, arma/espada e poder/efeito de quem está em cena aparecem inteiros, a aparência do personagem se entende e a imagem faz sentido sozinha;
- "cut": algo disso está cortado na borda. Diga em "grow" onde falta imagem: "top", "bottom", "sides" ou "both" (em cima e embaixo);
- "weird": o enquadramento não faz sentido (pedaço solto, quase só balão ou fundo, personagem irreconhecível, cenas diferentes espremidas).
Responda SOMENTE JSON compacto: {"r":[{"i":1,"v":"ok"},{"i":2,"v":"cut","grow":"top"},{"i":3,"v":"weird"}]}`;

type Verdict = { v: string; grow?: string };
type Group = { shot: Shot; page: StudioPage; ids: Set<string>; from: Rect; snapped: Rect; wider?: Rect };

const SW = 400; // mesma largura usada pela tecla Z no editor
async function pixels(img: string, page: StudioPage) {
  const h = Math.max(1, Math.round((SW * page.height) / page.width));
  const raw = path.join(os.tmpdir(), `manga-frame-${randomUUID().slice(0, 8)}.rgba`);
  try {
    await runFfmpeg(['-y', '-i', img, '-vf', `scale=${SW}:${h},format=rgba`, '-f', 'rawvideo', '-frames:v', '1', raw]);
    const px = fs.readFileSync(raw);
    return px.length >= SW * h * 4 ? { px, w: SW, h } : null;
  } finally {
    fs.rmSync(raw, { force: true });
  }
}

export async function framePass(projectId: string, ctx: JobCtx): Promise<string> {
  const p = readProject(projectId);
  if (!p) throw new Error('Projeto não encontrado');
  const llm = jobLLM(ctx);
  const locked = lockedSet(p);
  const pageOf = new Map(p.pages.map((pg) => [pg.id, pg]));
  const asked = new Set((p.doubts ?? []).map((d) => d.shotId)); // quem já tem dúvida fica como está
  // 1) encaixe por pixels; falas com a mesma imagem andam juntas (uma conferência só)
  const byPage = new Map<string, Shot[]>();
  for (const s of p.shots) {
    if (locked.has(s.pageId) || s.newImage || s.scroll || s.rotate || asked.has(s.id) || !pageOf.has(s.pageId)) continue;
    if (p.narration !== 'mic' && !s.text.trim()) continue;
    byPage.set(s.pageId, [...(byPage.get(s.pageId) ?? []), s]);
  }
  const groups: Group[] = [];
  let seen = 0;
  await pool([...byPage], concurrency('MANGA_FRAME_CONCURRENCY', 4), async ([pageId, shots]) => {
    const page = pageOf.get(pageId)!;
    const img = path.join(projectDir(projectId), page.file);
    try {
      const d = await pixels(img, page);
      if (!d) return;
      const papers: number[][] = [];
      const bands = panelBands(d.px, d.w, d.h, papers);
      const ads = await findPromo(img, page);
      const mine = new Map<string, Group | null>();
      for (const s of shots) {
        const key = JSON.stringify(s.focus);
        let g = mine.get(key);
        if (g === undefined) {
          let r = autoFrame(d.px, d.w, d.h, bands, papers, s.focus);
          if (r && ads.length) r = avoidAds(r, ads);
          g = r ? { shot: s, page, ids: new Set(), from: s.focus, snapped: r } : null;
          mine.set(key, g);
          if (g) groups.push(g);
        }
        g?.ids.add(s.id);
      }
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      ctx.log(`Encaixe: uma página falhou (${(e as Error).message.slice(0, 120)}); mantida`);
    }
    ctx.progress((++seen / byPage.size) * 0.3, `Encaixando nos quadros: página ${seen} de ${byPage.size}`);
  }, ctx.signal);
  if (!groups.length) return 'Encaixe nos quadros: nenhum recorte precisou mudar';

  // 2) a IA olha o recorte encaixado
  const system = `${SYSTEM}${skillsPrompt('montador')}\n${learningPrompt()}${cutsPrompt(p)}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-framecheck-'));
  const judge = async (list: Group[], rectOf: (g: Group) => Rect, base: number, span: number) => {
    const out = new Map<Group, Verdict>();
    const batches = Array.from({ length: Math.ceil(list.length / BATCH) }, (_, k) => list.slice(k * BATCH, (k + 1) * BATCH));
    let done = 0;
    await pool(batches, concurrency('MANGA_CHECK_CONCURRENCY', 4), async (batch) => {
      try {
        const images = [];
        for (const g of batch) images.push(await cropImage(p, { ...g.shot, focus: rectOf(g) }, g.page, dir));
        const raw = await llm.complete({
          system,
          prompt: batch.map((g, k) => `Imagem ${k + 1} — frase: "${(g.shot.text || '(sem texto)').slice(0, 220)}"`).join('\n'),
          images,
          tier: 'small',
          maxTokens: 600,
          temperature: 0.1,
          signal: ctx.signal,
        });
        for (const r of (extractJson(raw) as { r?: { i?: number; v?: string; grow?: string }[] }).r ?? []) {
          const g = batch[(Number(r.i) || 0) - 1];
          if (g && r.v) out.set(g, { v: r.v, grow: r.grow });
        }
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        ctx.log(`Conferência de ${batch.length} recorte(s) falhou (${(e as Error).message.slice(0, 120)}); mantidos`);
      }
      done += batch.length;
      ctx.progress(base + (done / list.length) * span, `Conferindo o enquadramento: ${done} de ${list.length}`);
    }, ctx.signal);
    return out;
  };

  try {
    const first = await judge(groups, (g) => g.snapped, 0.3, 0.5);
    const accepted = new Map<Group, Rect>();
    const rejected: Group[] = [];
    for (const g of groups) {
      const r = first.get(g);
      if (!r) continue; // sem resposta: fica o original
      if (r.v === 'ok') {
        accepted.set(g, g.snapped);
        continue;
      }
      rejected.push(g);
      if (r.v !== 'cut') continue;
      const img = path.join(projectDir(projectId), g.page.file);
      let w: Rect | null = r.grow === 'sides' ? { ...g.snapped, x0: 0, x1: 1 } : await widenFocus(img, g.page, g.snapped, r.grow === 'top' || r.grow === 'bottom' ? r.grow : 'both');
      if (w) w = avoidAds(w, await findPromo(img, g.page));
      if (w && JSON.stringify(w) !== JSON.stringify(g.snapped)) g.wider = w;
    }
    // 3) segunda olhada nos que deu para abrir
    const second = await judge(rejected.filter((g) => g.wider), (g) => g.wider!, 0.8, 0.1);
    const kept: Group[] = [];
    for (const g of rejected) {
      if (second.get(g)?.v === 'ok') accepted.set(g, g.wider!);
      else kept.push(g);
    }
    // 4) só pergunta quando o recorte que fica (o original) também é muito estranho; corte leve na borda não é pergunta
    const third = await judge(kept, (g) => g.from, 0.9, 0.1);
    const doubtful = kept.filter((g) => third.get(g)?.v === 'weird');
    let changed = 0, doubts = 0;
    updateProject(projectId, (cur) => {
      const byId = new Map(cur.shots.map((s) => [s.id, s]));
      const same = (s: Shot, g: Group) => s.pageId === g.page.id && JSON.stringify(s.focus) === JSON.stringify(g.from);
      for (const [g, focus] of accepted) {
        for (const id of g.ids) {
          const s = byId.get(id);
          if (s && same(s, g)) {
            s.focus = focus;
            s.stretch = 1; // o esticar antigo valia para o recorte antigo (a conferência viu a imagem sem esticar)
            changed++;
          }
        }
      }
      const add: Doubt[] = [];
      for (const g of doubtful) {
        const i = cur.shots.findIndex((s) => g.ids.has(s.id) && same(s, g));
        if (i < 0) continue;
        const options: Doubt['options'] = [
          { label: 'Manter o recorte da IA', pageId: g.page.id, focus: g.from },
          { label: 'Encaixado no quadro', pageId: g.page.id, focus: g.snapped },
          ...(g.wider ? [{ label: 'Mais aberto', pageId: g.page.id, focus: g.wider }] : []),
        ];
        add.push({ id: randomUUID().slice(0, 8), shotId: cur.shots[i].id, part: i + 1, text: cur.shots[i].text, question: 'O enquadramento ficou estranho na conferência. Qual usar?', options });
      }
      doubts = add.length;
      cur.doubts = [...(cur.doubts ?? []), ...add].sort((a, b) => a.part - b.part);
    });
    ctx.log(llm.report());
    // tamanho na tela recalculado para os recortes novos, dentro do teto do esticar
    await enforceProject(projectId, ctx).catch((e) => ctx.log(`Piso de tamanho falhou: ${(e as Error).message.slice(0, 160)}`));
    return `Encaixe nos quadros: ${changed} recorte(s) ajustados, ${doubts} para você decidir no modal`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
