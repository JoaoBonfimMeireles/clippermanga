// Blindagem e reparo completo de duplicações em um projeto existente:
//  1) remove páginas/capítulos duplicados visualmente (mesmo se fatiados em alturas diferentes) e reatribui capítulos;
//  2) funde partes consecutivas da mesma cena, realoca ping-pongs (A -> B -> A) para quadros livres e encurta narrações de >2 partes;
//  3) remove recaps repetidos na virada de capítulos, falas duplicadas e recontagens distantes.
// Faz cópia de segurança completa em .progress/ antes de alterar.
// Uso: CLIPPER_ROOT=../videos node ../videos/node_modules/tsx/dist/cli.mjs scripts/dedupe-project.ts <projectId> [--apply] [--no-llm]
import fs from 'node:fs';
import path from 'node:path';
import { jobLLM } from '../lib/ai-meter';
import { lockedSet } from '../lib/lock';
import { findDuplicatePages, stripDuplicatePages } from '../lib/page-dedupe';
import { readNotes } from '../lib/page-notes';
import { removeRepeats } from '../lib/repeats';
import { removeBoundaryRecaps, removeRetold } from '../lib/retell';
import { dedupeScenes } from '../lib/scene-dedupe';
import { cleanSpeechText } from '../lib/speech-text';
import { projectDir, readProject, updateProject } from '../lib/store';
import type { JobCtx } from '../lib/jobs';

const id = process.argv[2];
const apply = process.argv.includes('--apply');
const noLlm = process.argv.includes('--no-llm');
if (!id) throw new Error('Informe o id do projeto');

(async () => {
  const p = readProject(id);
  if (!p) throw new Error(`Projeto ${id} não encontrado`);

  const dir = projectDir(id);
  const notes = readNotes(id);
  const locked = lockedSet(p);

  const beforePages = p.pages.length;
  const beforeShots = p.shots.length;
  const beforeDur = p.shots.reduce((a, s) => a + s.duration, 0);

  // Clone para simulação
  const work = {
    pages: JSON.parse(JSON.stringify(p.pages)) as typeof p.pages,
    shots: JSON.parse(JSON.stringify(p.shots)) as typeof p.shots,
    pageScript: JSON.parse(JSON.stringify(p.pageScript ?? {})) as Record<string, string>,
    part: p.part ? { ...p.part } : undefined,
  };

  // 1. Páginas/capítulos duplicados
  const dupPages = await findDuplicatePages(dir, work.pages);
  const pageRes = stripDuplicatePages(work, dupPages, locked);

  // 2. Cenas duplicadas e ping-pong na mesma página
  let llm: ReturnType<typeof jobLLM> | null = null;
  if (!noLlm) {
    try {
      const dummyCtx: JobCtx = {
        log: (m) => console.log('[llm]', m),
        progress: () => {},
        signal: new AbortController().signal,
      };
      llm = jobLLM(dummyCtx);
    } catch {
      llm = null;
    }
  }

  const sceneRes = await dedupeScenes(work.shots, {
    locked,
    notes,
    shorten: llm
      ? async (text, count, maxWords) => {
          const raw = await llm!.complete({
            system:
              'Você resume a narração de um vídeo de mangá em português do Brasil, em primeira pessoa. Mantenha o fato principal, os nomes e a continuidade sem inventar nada. Responda só o texto final, sem aspas.',
            prompt: `Esta mesma cena estava dividida em ${count} partes seguidas. Encurte a narração abaixo para no máximo ${maxWords} palavras, mantendo o essencial e o tom de narrador:\n\n${text}`,
            tier: 'small',
            maxTokens: 250,
            temperature: 0.3,
          });
          return cleanSpeechText(raw).trim();
        }
      : undefined,
  });
  work.shots = sceneRes.shots;

  // 3. Recaps de virada de capítulo, falas repetidas e recontagens
  const recaps = removeBoundaryRecaps(work, locked);
  const repeats = removeRepeats(work);
  const retold = removeRetold(work, locked);

  const afterPages = work.pages.length;
  const afterShots = work.shots.length;
  const afterDur = work.shots.reduce((a, s) => a + s.duration, 0);

  console.log(`Projeto: ${p.title} (${id})`);
  console.log(`Páginas: ${beforePages} -> ${afterPages} (-${pageRes.removedPages.length} duplicadas, ${pageRes.relabeledPages} reatribuídas ao capítulo correto)`);
  console.log(`Partes das páginas duplicadas removidas: ${pageRes.removedShots}`);
  console.log(`Cenas da mesma página fundidas: -${sceneRes.removedShots} (${sceneRes.mergedRuns} grupos, ${sceneRes.reallocatedPanels} quadros realocados, ${sceneRes.condensedRuns} narrações >2 partes encurtadas)`);
  console.log(`Recaps de virada de capítulo removidos: ${recaps.length}`);
  console.log(`Falas repetidas removidas: ${repeats.length} · Recontagens distantes removidas: ${retold.length}`);
  console.log(`Total de partes: ${beforeShots} -> ${afterShots}`);
  console.log(`Duração estimada: ${(beforeDur / 60).toFixed(1)} min -> ${(afterDur / 60).toFixed(1)} min`);

  if (apply) {
    const bk = path.join(dir, '.progress', `backup-project-${Date.now()}.json`);
    fs.mkdirSync(path.dirname(bk), { recursive: true });
    fs.writeFileSync(bk, JSON.stringify(p));
    updateProject(id, (cur) => {
      cur.pages = work.pages;
      cur.shots = work.shots;
      cur.part = work.part;
      const byPage: Record<string, string> = {};
      for (const s of cur.shots) {
        if (s.text) byPage[s.pageId] = byPage[s.pageId] ? `${byPage[s.pageId]} ${s.text}` : s.text;
      }
      cur.pageScript = byPage;
    });
    console.log(`\nAplicado! Backup completo salvo em ${bk}`);
  } else {
    console.log('\n(Modo simulação; passe --apply para gravar no project.json)');
  }
})();
