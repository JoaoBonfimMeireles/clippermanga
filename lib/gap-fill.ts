/**
 * Costura do roteiro onde o dono APAGOU partes: ao salvar, o buraco é anotado (noteGaps); antes da voz no próximo
 * render, a IA relê 10 falas antes e 10 depois de cada buraco e ajusta só o necessário para a história não pular
 * (smoothGaps). A fala mudada ganha voz nova pelo fluxo normal.
 * Não respeita as páginas travadas pelo render (lib/lock.ts): apagar uma parte é pedido do dono para refazer o trecho.
 * Desfazer (Ctrl+Z) antes do render cancela a costura.
 */
import type { LLMProvider } from '@clipper/ai-providers';
import { STORY_RULES } from './narrator';
import { readNotes } from './page-notes';
import { storyContext } from './story-map';
import { readProject, updateProject } from './store';
import type { JobCtx } from './jobs';
import type { ScriptGap, Shot, StudioProject } from './types';

export const GAP_WINDOW = 10;
/** acima disso num salvamento só não é o dono tirando um trecho (é recriação da linha do tempo) */
const BULK = 30;

const norm = (t: string) => t.replace(/\s+/g, ' ').trim();

/** Chamado dentro do salvamento do editor, com a linha do tempo de antes e a de depois. */
export function noteGaps(cur: StudioProject, before: Shot[], after: Shot[]): void {
  const alive = new Set(after.map((s) => s.id));
  // voltou (desfazer): deixa de ser buraco
  const gaps = (cur.gaps ?? []).map((g) => ({ ...g, removed: g.removed.filter((r) => !alive.has(r.id)) })).filter((g) => g.removed.length);

  // "juntar partes" tira uma parte mas a fala continua na vizinha: não é buraco
  const kept = after.map((s) => norm(s.text));
  const gone = before.filter((s) => !alive.has(s.id) && !s.hook && norm(s.text) && !kept.some((t) => t.includes(norm(s.text))));

  if (gone.length && gone.length <= BULK) {
    const goneIds = new Set(gone.map((s) => s.id));
    const at = new Date().toISOString();
    for (let i = 0; i < before.length; i++) {
      if (!goneIds.has(before[i].id)) continue;
      let j = i;
      while (j + 1 < before.length && !alive.has(before[j + 1].id)) j++;
      gaps.push({
        at,
        removed: before.slice(i, j + 1).filter((s) => goneIds.has(s.id)).map((s) => ({ id: s.id, text: s.text.slice(0, 300) })),
        prev: before.slice(0, i).filter((s) => alive.has(s.id)).slice(-GAP_WINDOW).reverse().map((s) => s.id),
        next: before.slice(j + 1).filter((s) => alive.has(s.id)).slice(0, GAP_WINDOW).map((s) => s.id),
      });
      i = j;
    }
  }
  cur.gaps = gaps.length ? gaps : undefined;
}

/** Posição atual do buraco: índice da primeira parte DEPOIS dele. */
function seamOf(shots: Shot[], g: ScriptGap): number | null {
  const at = new Map(shots.map((s, i) => [s.id, i] as const));
  for (const id of g.prev) if (at.has(id)) return at.get(id)! + 1;
  for (const id of g.next) if (at.has(id)) return at.get(id)!;
  return null;
}

const SYSTEM = `Você revisa a narração (português do Brasil) de um vídeo de resumo de mangá. O dono APAGOU partes do meio da história, porque não pertenciam a ela. Recebe as falas em volta do buraco e, só para você saber o que saiu, o texto apagado.
Ajuste as falas para a história continuar fluida, como se o trecho apagado nunca tivesse existido:
- mude o MÍNIMO: ligação ("então", "foi por isso"), referência a algo que só o trecho apagado apresentava, pronome ou sujeito que ficou sem dono.
- NUNCA traga de volta o conteúdo apagado, não invente fatos, nomes nem falas, e não repita o que outra fala já diz.
- não mude a ordem, o ponto de vista, o tom nem o tamanho (no máximo +20%).
- se já está fluido, não mude nada: {"r":[]}.
${STORY_RULES}
Responda SOMENTE JSON: {"r":[{"id":"...","text":"fala nova completa"}]} só com as partes que mudaram, usando os ids da lista AJUSTÁVEIS.`;

/** Antes do render: ajusta as falas em volta de cada buraco anotado. Devolve quantas mudaram. */
export async function smoothGaps(projectId: string, llm: LLMProvider, ctx: Pick<JobCtx, 'log' | 'signal'>): Promise<number> {
  const p = readProject(projectId);
  if (!p?.gaps?.length) return 0;
  const seams = p.gaps
    .map((g) => ({ g, seam: seamOf(p.shots, g) }))
    .filter((x): x is { g: ScriptGap; seam: number } => x.seam !== null)
    .sort((a, b) => a.seam - b.seam);
  // buracos próximos viram um trecho só
  const windows: { from: number; to: number; seams: typeof seams }[] = [];
  for (const x of seams) {
    const from = Math.max(0, x.seam - GAP_WINDOW), to = Math.min(p.shots.length, x.seam + GAP_WINDOW);
    const last = windows[windows.length - 1];
    if (last && from <= last.to) {
      last.to = Math.max(last.to, to);
      last.seams.push(x);
    } else windows.push({ from, to, seams: [x] });
  }

  const done = new Set<ScriptGap>(p.gaps.filter((g) => seamOf(p.shots, g) === null));
  const changed = new Map<string, { old: string; text: string }>();
  const notes = readNotes(projectId);
  for (const w of windows) {
    const editable = p.shots.slice(w.from, w.to).filter((s) => !s.hook && s.text.trim());
    const ok = new Set(editable.map((s) => s.id));
    const lines: string[] = [];
    const around = (a: number, b: number) => p.shots.slice(Math.max(0, a), b).filter((s) => s.text.trim()).map((s) => `- ${s.text}`).join('\n');
    for (let i = w.from; i <= w.to; i++) {
      for (const x of w.seams) if (x.seam === i) lines.push(`<<< AQUI FOI APAGADO: ${x.g.removed.map((r) => `"${r.text}"`).join(' ')} >>>`);
      const s = i < w.to ? p.shots[i] : undefined;
      if (s?.text.trim()) lines.push(ok.has(s.id) ? `[${s.id}] ${s.text}` : `(fixa) ${s.text}`);
    }
    const prompt = `${storyContext(p, notes, editable.map((s) => s.pageId))}ANTES (só contexto):\n${around(w.from - 3, w.from)}\n\nAJUSTÁVEIS:\n${lines.join('\n')}\n\nDEPOIS (só contexto):\n${around(w.to, w.to + 3)}`;
    try {
      const raw = await llm.complete({ system: SYSTEM, prompt, maxTokens: 600 + editable.reduce((a, s) => a + s.text.length / 2, 0), temperature: 0.2, tier: 'small', signal: ctx.signal });
      const m = raw.match(/\{[\s\S]*\}/);
      if (!m) throw new Error('resposta sem JSON');
      for (const r of (JSON.parse(m[0]) as { r?: { id?: string; text?: string }[] }).r ?? []) {
        const s = editable.find((x) => x.id === r.id);
        const t = (r.text ?? '').trim();
        if (s && t && t !== s.text && t.length <= s.text.length * 1.3 + 20) changed.set(s.id, { old: s.text, text: t });
      }
      w.seams.forEach((x) => done.add(x.g));
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      ctx.log(`Costura do roteiro: um trecho não saiu (${(e as Error).message.slice(0, 100)}); tenta de novo no próximo render`);
    }
  }

  const key = (g: ScriptGap) => g.removed.map((r) => r.id).join();
  const doneKeys = new Set([...done].map(key));
  updateProject(projectId, (cur) => {
    // só troca a fala que ninguém mexeu enquanto a IA respondia
    for (const s of cur.shots) {
      const c = changed.get(s.id);
      if (!c || s.text !== c.old) continue;
      s.text = c.text;
      s.audioCuts = undefined;
    }
    const left = (cur.gaps ?? []).filter((g) => !doneKeys.has(key(g)));
    cur.gaps = left.length ? left : undefined;
  });
  ctx.log(`Costura do roteiro: ${seams.length} trecho(s) apagado(s) conferido(s), ${changed.size} fala(s) ajustada(s)`);
  return changed.size;
}
