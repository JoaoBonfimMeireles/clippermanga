/**
 * Segunda passada só de texto, depois do elenco da obra inteira: decide QUEM fala nas falas que ficaram sem nome
 * ("Ele", "Ela", "Figurante", "Voz-oculta", descrições como "Cavaleiro de elmo"), lendo a cena e as falas vizinhas.
 * A resposta só pode escolher uma letra da lista fechada do elenco (a..y) ou "z" (ninguém da lista): não inventa nome,
 * não cria grafia nova, não traz nome de outra obra. Só troca com confiança 4 ou 5 (escala 1..5).
 * Ideia adaptada do zeroshot-speaker-prediction (lista de candidatos, sobreposição entre blocos, confiança por fala).
 * Desliga com MANGA_FALANTES=0. Roda de novo só quando as notas mudam.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { LLMProvider } from '@clipper/ai-providers';
import { extractJson } from '@clipper/editing-planner';
import { keyOf, sameName } from './cast-sheet';
import { castShort, readCast, readNotes, writeNotes, type CharacterEntry, type PageNote } from './page-notes';
import { projectDir } from './store';
import type { JobCtx } from './jobs';
import type { StudioProject } from './types';

const NARRATION = /^(narra|legenda|sistema|caixa|texto|placa|letreiro|som|sfx|onomatop|pensamento do narrador|t[ií]tulo|aviso|notifica|janela|mensagem)/i;
/** Rótulo que não diz quem é: pronome, figurante, voz, descrição. */
const VAGUE = /^(ele|ela|eles|elas|voz|alguém|figurante|falante|n[aã]o ident|desconhecid|fora d|silhueta|figura|personagem|homem|mulher|rapaz|garot|menin|jovem|criatura|soldado|guarda|cavaleir|aluno|aluna|estudante|servo|serva|empregad|velho|velha|idos|outro|outra|um |uma )/i;

const CHUNK_LINES = 110;
const MAX_LINES = Number(process.env.MANGA_FALANTES_MAX) || 1600;
const fileOf = (id: string) => path.join(projectDir(id), '.progress', 'falantes.json');
const sigOf = (notes: Record<string, PageNote>) =>
  crypto.createHash('sha1').update(Object.entries(notes).filter(([, n]) => !n.empty).map(([k, n]) => `${k}:${n.dialogue}`).sort().join('|')).digest('hex').slice(0, 16);

const SYSTEM = `Você decide QUEM FALA em falas de um mangá/manhwa cujo falante ficou sem nome na leitura das páginas.
Recebe: a lista fechada de personagens (letra | nome | quem é), e as páginas em ordem, cada uma com a cena (o que acontece e quem está presente) e as falas. Falas com número (#12) são as que você decide; as outras (sem número) já têm falante certo e servem de contexto.
Para cada fala numerada, escolha a LETRA do personagem que fala, pelo contexto: quem está presente, com quem conversa, o que responde à fala anterior, quem foi chamado pelo nome, o jeito de falar. O rótulo atual dá o gênero (Ele = homem, Ela = mulher): se só UM presente da lista é desse gênero e não há figurante desse gênero presente, a resposta é essa pessoa, com confiança 4. Quem é chamado pelo nome na fala ("Fulano, venha!") NÃO é quem fala. Use "z" se for alguém fora da lista (figurante sem nome, multidão) ou se não der para saber.
Dê a confiança de 1 a 5: 5 = certeza (o texto diz quem é), 4 = muito provável (só uma pessoa presente encaixa), 3 = palpite, 2 ou 1 = chute. Não chute com 4 ou 5.
Responda SOMENTE JSON: {"r":[[número,"letra",confiança], ...]} com uma linha para CADA fala numerada.`;

interface Line {
  id: number;
  page: number;
  noteId: string;
  idx: number;
  label: string;
  text: string;
}

/** Quem fala em cada fala vaga, só com texto. Devolve quantas falas ganharam nome. */
interface Change { page: number; noteId: string; idx: number; from: string; to: string; conf: number }
/** Troca o dono das falas escolhidas (e põe a pessoa na lista da página). */
function applySpeakers(notes: Record<string, PageNote>, list: Change[]): void {
  for (const c of list) {
    const n = notes[c.noteId];
    const dl = n?.dialogue.split('\n') ?? [];
    const k = dl[c.idx]?.indexOf(':') ?? -1;
    if (k <= 0) continue;
    const paren = dl[c.idx].slice(0, k).match(/\s*\(.*?\)\s*/)?.[0] ?? '';
    dl[c.idx] = `${c.to}${paren ? ` ${paren.trim()}` : ''}:${dl[c.idx].slice(k + 1)}`;
    n.dialogue = dl.join('\n');
    if (!n.characters.some((x) => keyOf(x) === keyOf(c.to))) n.characters.push(c.to);
  }
}

/**
 * `over`: segunda rodada, depois do mapa da obra. Trabalha nas CÓPIAS recebidas (não grava page-notes.json) e só pergunta pelas
 * páginas de `only`, onde o mapa revelou alguém: nas outras a resposta seria a mesma. Guarda em falantes-mapa.json.
 */
export async function resolveSpeakers(p: StudioProject, llm: LLMProvider, ctx: JobCtx, over?: { notes: Record<string, PageNote>; only: ReadonlySet<string> }): Promise<number> {
  if (process.env.MANGA_FALANTES === '0') return 0;
  const notes = over?.notes ?? readNotes(p.id);
  const sig = sigOf(notes) + (over ? crypto.createHash('sha1').update([...over.only].sort().join()).digest('hex').slice(0, 8) : '');
  const outFile = over ? fileOf(p.id).replace('falantes.json', 'falantes-mapa.json') : fileOf(p.id);
  let prev: { sig?: string; changed?: Change[] } = {};
  try {
    prev = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  } catch {
    /* primeira vez */
  }
  if (prev.sig === sig) {
    if (over) applySpeakers(notes, prev.changed ?? []);
    return over ? prev.changed?.length ?? 0 : 0;
  }
  const cast = readCast(p.id).filter((c) => c.name).slice(0, 25);
  if (cast.length < 2) return 0;
  const letters = 'abcdefghijklmnopqrstuvwxy';
  const shortOf = new Map(cast.map((c) => [c, castShort(c)] as const));
  const known = (label: string) => cast.find((c) => [c.name, shortOf.get(c)!, ...(c.aliases ?? [])].some((n) => keyOf(n) === keyOf(label) || sameName(n, label)));
  // falas vagas, página a página
  const lines: Line[] = [];
  const pageOf = new Map<string, number>();
  // alguém da ficha nesta página ou numa vizinha (sem ninguém da ficha por perto, a fala é de figurante: não vale perguntar)
  const castNear = p.pages.map((pg) => (notes[pg.id]?.characters ?? []).some((c) => known(c)));
  p.pages.forEach((pg, i) => {
    const n = notes[pg.id];
    if (!n || n.empty || (over && !over.only.has(pg.id))) return;
    pageOf.set(pg.id, i + 1);
    const near = castNear[i] || castNear[i - 1] || castNear[i + 1];
    n.dialogue.split('\n').forEach((l, idx) => {
      const k = l.indexOf(':');
      if (k <= 0 || k > 40) return;
      const label = l.slice(0, k).replace(/\s*\(.*?\)\s*/g, '').trim();
      const text = l.slice(k + 1).trim();
      if (!label || NARRATION.test(label) || known(label)) return;
      if (!VAGUE.test(label) && /^\p{Lu}/u.test(label) && label.split(/\s+/).length <= 2 && !/-/.test(label)) return; // parece nome próprio fora da ficha: não mexe
      // a leitura já disse que é figurante; efeito sonoro/grito sem palavra; ninguém da ficha por perto (a não ser voz de fora)
      if (/^figurante/i.test(label) || (text.replace(/[^\p{L}]/gu, '').length < 4 && !/\p{L}{2,}\s\p{L}{2,}/u.test(text)) || /[぀-ヿ一-鿿가-힯]/.test(text.split('(')[0])) return;
      if (!near && !/^(voz|fora)/i.test(label)) return;
      lines.push({ id: lines.length + 1, page: i + 1, noteId: pg.id, idx, label, text });
    });
  });
  if (!lines.length) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify({ sig, at: new Date().toISOString(), changed: [] }, null, 1));
    return 0;
  }
  const work = lines.slice(0, MAX_LINES);
  const table = cast
    .map((c, i) => `${letters[i]} | ${shortOf.get(c)}${c.name !== shortOf.get(c) ? ` (${c.name})` : ''}${c.protagonist ? ' [PROTAGONISTA]' : ''} | ${(c.look ?? '').slice(0, 90)}`)
    .join('\n');
  // blocos de páginas seguidas; cada bloco mostra também 2 páginas antes como contexto (sobreposição); páginas a até 15 de distância ficam no mesmo bloco (menos chamadas)
  const chunks: Line[][] = [];
  for (const l of work) {
    const cur = chunks.at(-1);
    if (cur && cur.length < CHUNK_LINES && l.page - cur.at(-1)!.page <= 15) cur.push(l);
    else chunks.push([l]);
  }
  ctx.log(`Falantes sem nome: ${lines.length} fala(s) vagas${lines.length > work.length ? ` (${work.length} conferidas)` : ''}; ${chunks.length} bloco(s) de texto para o modelo pequeno`);
  const pick = new Map<number, { letter: string; conf: number }>();
  let failed = 0;
  const ids = p.pages.map((pg) => pg.id);
  const pageBlock = (n: number, ask: Map<string, Line[]>) => {
    const id = ids[n - 1];
    const note = notes[id];
    if (!note || note.empty) return '';
    const mine = ask.get(id) ?? [];
    const dl = note.dialogue
      .split('\n')
      .map((l, idx) => {
        const hit = mine.find((x) => x.idx === idx);
        return hit ? `  #${hit.id} [${hit.label}]: ${hit.text.slice(0, 200)}` : l.trim() ? `  ${l.slice(0, 200)}` : '';
      })
      .filter(Boolean)
      .join('\n');
    // presentes da lista já com a letra: é o que mais ajuda o modelo pequeno a sair do "z"
    const present = note.characters.map((c) => {
      const i = cast.findIndex((x) => [x.name, shortOf.get(x)!, ...(x.aliases ?? [])].some((a) => keyOf(a) === keyOf(c) || sameName(a, c)));
      return i >= 0 ? `${letters[i]}=${shortOf.get(cast[i])}` : `${c} (fora da lista)`;
    });
    return `Página ${n} — cena: ${note.events.slice(0, 260)} | presentes: ${present.join(', ') || '?'}\n${dl}`;
  };
  const run = async (chunk: Line[]) => {
    const ask = new Map<string, Line[]>();
    for (const l of chunk) ask.set(l.noteId, [...(ask.get(l.noteId) ?? []), l]);
    const first = Math.max(1, chunk[0].page - 2);
    const last = chunk.at(-1)!.page;
    const pages: string[] = [];
    for (let n = first; n <= last; n++) {
      const b = pageBlock(n, ask);
      if (b) pages.push(b);
    }
    const prompt = `${p.context ? `Obra: ${p.context.slice(0, 1500)}\n` : ''}Personagens (letra | nome | quem é):\n${table}\nz | alguém fora da lista / não dá para saber\n\n${pages.join('\n')}`;
    try {
      const raw = await llm.complete({ system: SYSTEM, prompt: prompt.slice(0, 40_000), maxTokens: 60 + chunk.length * 14, temperature: 0, tier: 'small', signal: ctx.signal });
      const out = extractJson(raw) as { r?: unknown[] };
      for (const row of Array.isArray(out.r) ? out.r : []) {
        if (!Array.isArray(row)) continue;
        const [id, letter, conf] = row as [unknown, unknown, unknown];
        const l = chunk.find((x) => x.id === Number(String(id).replace(/\D/g, "")));
        if (l && typeof letter === 'string') pick.set(l.id, { letter: letter.trim().toLowerCase(), conf: Number(conf) || 0 });
      }
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      failed++;
      ctx.log(`Falantes: um bloco não saiu (${(e as Error).message.slice(0, 120)}); fica como estava`);
    }
  };
  // poucas chamadas ao mesmo tempo
  for (let i = 0; i < chunks.length; i += 3) await Promise.all(chunks.slice(i, i + 3).map(run));
  // aplica só o que tem confiança alta e aponta para alguém da lista
  const changed: Change[] = [];
  for (const l of work) {
    const r = pick.get(l.id);
    if (!r || r.conf < 4 || r.letter === 'z') continue;
    const c: CharacterEntry | undefined = cast[letters.indexOf(r.letter)];
    if (!c) continue;
    changed.push({ page: l.page, noteId: l.noteId, idx: l.idx, from: l.label, to: shortOf.get(c)!, conf: r.conf });
  }
  applySpeakers(notes, changed);
  if (changed.length && !over) writeNotes(p.id, notes);
  // falas em que o modelo ficou em dúvida (confiança < 4 ou "z"): nunca viram nome por palpite; vão para o painel de nomes do editor
  const unsure: { page: number; label: string; text: string; candidates: string[] }[] = [];
  for (const l of work) {
    const r = pick.get(l.id);
    if (r && r.conf >= 4 && r.letter !== 'z') continue;
    const c = r && r.letter !== 'z' ? cast[letters.indexOf(r.letter)] : undefined;
    unsure.push({ page: l.page, label: l.label, text: l.text.slice(0, 160), candidates: c ? [shortOf.get(c)!] : [] });
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify({ sig: failed ? '' : over ? sig : sigOf(notes), at: new Date().toISOString(), vagas: lines.length, changed, unsure }, null, 1));
  ctx.log(`Falantes sem nome${over ? ' (depois do mapa)' : ''}: ${changed.length} de ${work.length} fala(s) ganharam nome (confiança 4-5); o resto ficou como estava`);
  return changed.length;
}
