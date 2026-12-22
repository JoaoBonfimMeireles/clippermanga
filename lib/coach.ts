// O Opus ensina o Haiku DURANTE o trabalho: o que ele corrige em 10% vira regra no prompt do Haiku para os 90% seguintes.
// Fica guardado (projetos/_coach.json) POR OBRA: vale nos próximos jobs dela e das suas partes, nunca em outro projeto.
import path from 'node:path';
import { readJsonRetry, writeJsonAtomic } from './json-file';
import { studioDir } from './store';

export interface Coach {
  /** Registra os tipos de erro achados num marco (cada tipo conta 1 por marco) e as regras livres que o Opus escreveu. */
  record(kinds: string[], lessons: unknown[]): void;
  /** Texto para colocar no prompt do Haiku ('' enquanto não houve nada a corrigir). */
  prompt(): string;
  /** Resumo curto para o log. */
  summary(): string;
}

const EXPIRE_MS = 90 * 24 * 3600 * 1000;
/** Tudo guardado por obra (`workKey`): um projeto nunca vê o que o gestor corrigiu em outro. */
type Saved = Record<string, { byWork?: Record<string, { kinds: Record<string, number>; lessons: string[]; at: number }> }>;
const file = () => path.join(studioDir(), '_coach.json');
const readSaved = (): Saved => {
  try {
    return readJsonRetry<Saved>(file());
  } catch {
    return {};
  }
};

/** `store`: etapa ('roteiro' | 'edicao') e obra; com ele as regras passam de um job para o outro. */
export function makeCoach(rules: Record<string, string>, store?: { stage: string; work: string }): Coach {
  const hits = new Map<string, number>();
  let extra: string[] = []; // observações só desta obra (nomes, enredo)
  const persist = () => {
    if (!store) return;
    try {
      const all = readSaved();
      const st = (all[store.stage] ??= {});
      (st.byWork ??= {})[store.work] = { kinds: Object.fromEntries(hits), lessons: extra, at: Date.now() };
      writeJsonAtomic(file(), all);
    } catch {
      /* guardar a regra nunca derruba o job */
    }
  };
  if (store) {
    const w = readSaved()[store.stage]?.byWork?.[store.work];
    if (w && Date.now() - w.at < EXPIRE_MS) {
      for (const [k, n] of Object.entries(w.kinds)) if (rules[k]) hits.set(k, n);
      extra = w.lessons.slice(-5);
    }
  }
  return {
    record(kinds, lessons) {
      for (const k of new Set(kinds)) if (rules[k]) hits.set(k, (hits.get(k) ?? 0) + 1);
      for (const raw of lessons) {
        const o = typeof raw === 'object' && raw ? (raw as { rule?: unknown; text?: unknown }) : null;
        const l = String(o ? o.rule ?? o.text ?? '' : raw).replace(/\s+/g, ' ').trim().slice(0, 220);
        if (!l) continue;
        if (!extra.includes(l)) extra = [...extra, l].slice(-5);
      }
      persist();
    },
    prompt() {
      if (!hits.size && !extra.length) return '';
      // erro mais comum primeiro
      const lines = [...hits].sort((a, b) => b[1] - a[1]).map(([k]) => `- ${rules[k]}`);
      for (const l of extra) lines.push(`- Observação do gestor: ${l}`);
      return `ERROS QUE O GESTOR MAIS CORRIGE (lembretes; as regras da história mandam mais):\n${lines.join('\n')}\n`;
    },
    summary() {
      return [...hits].map(([k, n]) => `${k}×${n}`).join(', ');
    },
  };
}
