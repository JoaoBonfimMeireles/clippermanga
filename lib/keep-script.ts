// REGRA: a edição reparte o roteiro nos recortes, nunca o encurta (quem decide a duração é a IA do roteiro).
// Página cuja narração saiu bem menor que o roteiro tem o roteiro inteiro repartido de novo entre as partes dela.
import type { Shot, ShotView } from './types';

/** Abaixo desta fração das palavras do roteiro, a página é repartida de novo. */
const KEEP = 0.9;
const WPS = 3.7;

const words = (t: string) => t.split(/\s+/).filter(Boolean).length;

/** Reparte o texto em n pedaços equilibrados em palavras, sem cortar frase. Pedaço pode sair vazio. */
function spread(text: string, n: number): string[] {
  const sentences = text.match(/[^.!?…]+[.!?…]*["”')]*\s*/g)?.map((x) => x.trim()).filter(Boolean) ?? [text];
  const total = words(text) || 1;
  const out: string[] = Array.from({ length: n }, () => '');
  let seen = 0;
  for (const s of sentences) {
    const k = Math.min(n - 1, Math.floor(((seen + words(s) / 2) / total) * n));
    out[k] = out[k] ? `${out[k]} ${s}` : s;
    seen += words(s);
  }
  return out;
}

export function keepScript(shots: Shot[], script: Record<string, string>, locked: Set<string>, view: (s: Shot) => ShotView): { shots: Shot[]; pages: number; words: number } {
  const groups = new Map<string, Shot[]>();
  for (const s of shots) if (!s.hook) groups.set(s.pageId, [...(groups.get(s.pageId) ?? []), s]);
  const redo = new Map<string, Shot[]>();
  let back = 0;
  for (const [pageId, group] of groups) {
    const want = script[pageId] ?? '';
    const have = group.reduce((n, s) => n + words(s.text), 0);
    if (locked.has(pageId) || !want || want.startsWith('(sem roteiro') || have >= words(want) * KEEP) continue;
    const texts = spread(want, group.length);
    const next: Shot[] = [];
    let lead: ShotView[] = []; // partes sem frase viram imagem extra da parte com fala vizinha
    group.forEach((s, k) => {
      const images = [view(s), ...(s.extra ?? [])];
      if (!texts[k]) {
        const prev = next.at(-1);
        if (prev) prev.extra = [...(prev.extra ?? []), ...images];
        else lead.push(...images);
        return;
      }
      const all = [...lead, ...images];
      lead = [];
      next.push({ ...s, ...all[0], extra: all.length > 1 ? all.slice(1) : undefined, text: texts[k], audioCuts: undefined, duration: Math.max(1.5, Math.round((words(texts[k]) / WPS) * 10) / 10) });
    });
    back += next.reduce((n, s) => n + words(s.text), 0) - have;
    redo.set(pageId, next);
  }
  if (!redo.size) return { shots, pages: 0, words: 0 };
  const done = new Set<string>();
  const out: Shot[] = [];
  for (const s of shots) {
    const group = s.hook ? undefined : redo.get(s.pageId);
    if (!group) out.push(s);
    else if (!done.has(s.pageId)) {
      done.add(s.pageId);
      out.push(...group);
    }
  }
  return { shots: out, pages: redo.size, words: back };
}
