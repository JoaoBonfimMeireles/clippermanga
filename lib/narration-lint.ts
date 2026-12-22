import { SPEECH_WPS } from './page-weight';
/**
 * Conferência automática do roteiro, sem IA: olha TODAS as partes escritas e marca as que têm um problema objetivo.
 * O gestor (Opus) recebe só as marcadas (mais uma amostra pequena), em vez de só as 40 últimas de cada marco.
 * Ideia adaptada do linter de narração do OpenManga (aberturas repetidas, quase duplicatas, nome demais, texto denso).
 */
import { labelsByLooks } from './looks';
import { protagonistIn3rdPerson } from './cast-sheet';
import type { CharacterEntry } from './page-notes';

export interface LintRow {
  text: string;
  /** segundos da parte */
  duration: number;
}

/** Rótulos crus da leitura que nunca podem ir para a narração. */
const RAW_LABEL = /\b(figurante|falante[- ]n[aã]o[- ]identificad[oa]|voz[- ]oculta|n[aã]o identificad[oa]|fora do quadro|voz[- ]de[- ]fora|personagem desconhecid[oa])\b/i;
/** Gancho que conta antes da hora o que ainda vem. */
const AHEAD = /(mal (sabia|imaginava|podia imaginar)|(era|seria|foi) (só|somente|apenas) o (começo|início)|cobraria (um|o seu|seu|caro)|(ainda )?(ia|iria) (me |nos |lhe )?(custar|cobrar|pagar) (muito )?caro|(ainda )?(ia|iria) (me )?mostrar o (seu )?pior|(eu )?(ainda )?não sabia que (isso|aquilo) (ia|iria|mudaria))/iu;
const NAME_WORD = /\b\p{Lu}[\p{L}'-]{2,}\b/gu;
const STOP_OPEN = /^(e|mas|só|então|aí|foi|quando|depois|agora|o|a|os|as|um|uma|eu|ele|ela)$/i;

const words = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
const bigrams = (t: string) => {
  const w = words(t);
  const s = new Set<string>();
  for (let i = 0; i < w.length - 1; i++) s.add(`${w[i]} ${w[i + 1]}`);
  return s;
};
const dice = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return (2 * n) / (a.size + b.size);
};

/**
 * Marca problemas por parte (índice → lista de avisos curtos, no formato "⚠ ..." que o gestor já entende).
 * `banned` = nomes que não são desta obra (vazados de exemplo).
 */
export function lintNarration(rows: LintRow[], cast: CharacterEntry[], banned: string[] = []): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const flag = (i: number, f: string) => out.set(i, [...new Set([...(out.get(i) ?? []), f])]);
  const bannedRe = banned.length ? new RegExp(`\\b(${banned.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i') : null;
  const opens = rows.map((r) => words(r.text).slice(0, 2).join(' '));
  const grams = rows.map((r) => bigrams(r.text));
  const names = rows.map((r) => new Set(r.text.match(NAME_WORD) ?? []));
  rows.forEach((r, i) => {
    const t = r.text.trim();
    if (!t) return;
    if (protagonistIn3rdPerson(t, cast)) flag(i, '⚠ EU EM 3ª PESSOA');
    if (labelsByLooks(t)) flag(i, '⚠ ROUPA');
    if (AHEAD.test(t) && i < rows.length - 1) flag(i, '⚠ ADIANTA A HISTÓRIA (termine no que já aconteceu)');
    if (RAW_LABEL.test(t)) flag(i, '⚠ RÓTULO DE LEITURA (troque pelo nome ou papel simples)');
    if (bannedRe?.test(t)) flag(i, '⚠ NOME DE OUTRA OBRA');
    // 3+ partes numa janela de 5 abrindo com as mesmas 2 palavras ("Só que", "Foi aí")
    const op = opens[i];
    if (op.includes(' ') && !op.split(' ').every((w) => STOP_OPEN.test(w) && w.length <= 2)) {
      const same = opens.slice(Math.max(0, i - 4), i).filter((o) => o === op).length;
      if (same >= 2) flag(i, '⚠ ABERTURA REPETIDA');
    }
    // quase igual a uma parte próxima (repete a mesma informação)
    for (let j = Math.max(0, i - 6); j < i; j++) {
      if (grams[i].size >= 6 && dice(grams[i], grams[j]) >= 0.7) {
        flag(i, `⚠ QUASE IGUAL À PARTE ${j + 1}`);
        break;
      }
    }
    // mesmo nome próprio em 5 de 6 partes seguidas: troque alguns por "ele/ela" ou papel
    if (i >= 5) {
      for (const n of names[i]) {
        const hits = names.slice(i - 5, i + 1).filter((s) => s.has(n)).length;
        if (hits >= 5 && !/^(Eu|Mas|Só|Foi|Quando|Então|Depois|Agora)$/.test(n)) {
          flag(i, `⚠ NOME REPETIDO (${n})`);
          break;
        }
      }
    }
    // fala atropelada: bem acima do ritmo da voz
    if (r.duration > 0 && words(t).length / r.duration > SPEECH_WPS * 1.25) flag(i, '⚠ DENSO DEMAIS (encurte)');
  });
  return out;
}
