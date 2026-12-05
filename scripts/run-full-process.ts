import fs from 'node:fs';
import path from 'node:path';
import { AntigravityProvider } from '@clipper/ai-providers';
import { readProject, updateProject } from '../lib/store';
import { ensurePageNotes } from '../lib/page-notes';
import { generateChapterContexts, generateScript } from '../lib/script';
import { autoEdit } from '../lib/autoedit';
import { checkShots } from '../lib/shot-check';
import { auditProject } from '../lib/manager';

const PROGRESS_FILE = path.resolve('J:/proprio/clippermanga/execucao-progresso.json');

const OBRAS = [
  { id: '6e92eda2-c2d2-47ce-8ea9-84370629a1b6', name: 'The Regressionist and the Blind Saintess' },
  { id: '725f13da-b71a-4014-ade1-8e02880ffc2f', name: "The Chaebol's Youngest Son" },
  { id: '748234fe-fa1e-4f81-94aa-148273264b7e', name: 'The Ruined World Was Mistaken for a Game' },
  { id: '8d163edf-7cbd-4ed5-8cf5-88df4e0247a7', name: "The Regressed Sword Saint's Magic Theory" },
  { id: '8dbf0cfd-b662-4531-8727-37fd096c1909', name: 'The Tale of the Skeleton Messenger' },
  { id: '9a72452a-a766-4652-a9cc-bb7100dc2953', name: 'Surviving the Game as a Barbarian' },
  { id: 'a29645ed-d75a-4882-b646-22f4299ad88e', name: 'Earthen Keyboard Immortal' },
  { id: 'cc97a93d-57a8-4c06-906a-54d900b79fd2', name: 'Goblin Corporation' },
  { id: 'f43c3d0f-dd86-4cb1-9854-5fefc128a082', name: "Heavenly Grand Archive's Young Master" },
  { id: 'fe453a07-69f4-4d96-8ab9-db57064d3adb', name: 'SSS Grade Saint Knight' },
];

function readState() {
  try {
    if (fs.existsSync(PROGRESS_FILE)) {
      return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
    }
  } catch {}
  return { currentIndex: 0, currentStep: 'reading', results: {} };
}

function saveState(state: any) {
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function makeCtx(stepName: string, obraName: string) {
  return {
    progress: (x: number, m?: string) => {
      console.log(`[${obraName} | ${stepName}] ${(x * 100).toFixed(0)}% ${m ?? ''}`);
    },
    log: (m: string) => {
      console.log(`[${obraName} | ${stepName}] LOG: ${m}`);
    },
    signal: undefined,
  };
}

async function processObra(obra: { id: string; name: string }, targetStep?: string) {
  const p = readProject(obra.id);
  if (!p) throw new Error(`Projeto ${obra.id} não encontrado`);

  const model = process.env.MANGA_ANTIGRAVITY_MODEL || 'gemini-3.8-flash-medium';
  const effort = (process.env.MANGA_ANTIGRAVITY_EFFORT as any) || 'medium';
  const agy = new AntigravityProvider(model, effort);
  const summary: any = { id: obra.id, name: obra.name, startTime: Date.now() };

  // 1. RELEITURA DAS PÁGINAS
  if (!targetStep || targetStep === 'reading') {
    console.log(`\n========================================`);
    console.log(`>>> INICIANDO ETAPA 1: LEITURA DAS PÁGINAS (${obra.name})`);
    console.log(`========================================`);
    const ctx = makeCtx('Leitura', obra.name);
    await ensurePageNotes(p, p.pages, agy, ctx);
    saveState({ ...readState(), currentStep: 'script' });
  }

  // 2. ROTEIRO (contexto de capítulos + narração)
  if (!targetStep || targetStep === 'reading' || targetStep === 'script') {
    console.log(`\n========================================`);
    console.log(`>>> INICIANDO ETAPA 2: ROTEIRO (${obra.name})`);
    console.log(`========================================`);
    const ctx = makeCtx('Roteiro', obra.name);
    await generateChapterContexts(obra.id, ctx, { force: true, llm: agy });
    await generateScript(obra.id, ctx);
    saveState({ ...readState(), currentStep: 'autoedit' });
  }

  // 3. EDIÇÃO COM IA
  if (!targetStep || targetStep === 'reading' || targetStep === 'script' || targetStep === 'autoedit') {
    console.log(`\n========================================`);
    console.log(`>>> INICIANDO ETAPA 3: EDIÇÃO COM IA (${obra.name})`);
    console.log(`========================================`);
    const ctx = makeCtx('Edição', obra.name);
    await autoEdit(obra.id, ctx);
    saveState({ ...readState(), currentStep: 'validation' });
  }

  // 4. VALIDAÇÃO E AUDITORIA DO GESTOR (sem encadear render)
  if (!targetStep || targetStep === 'reading' || targetStep === 'script' || targetStep === 'autoedit' || targetStep === 'validation') {
    console.log(`\n========================================`);
    console.log(`>>> INICIANDO ETAPA 4: VALIDAÇÃO (${obra.name})`);
    console.log(`========================================`);
    const ctx = makeCtx('Validação', obra.name);
    await checkShots(obra.id, ctx);
    await auditProject(obra.id, ctx, undefined, 'check').catch((e) => console.log('Auditoria log:', e.message));
  }

  // Coleta resumo final da obra
  const pFinal = readProject(obra.id)!;
  const falas = pFinal.shots.filter((s) => s.text && s.text.trim().length > 0).length;
  const recortes = pFinal.shots.length;
  const duration = ((Date.now() - summary.startTime) / 1000 / 60).toFixed(1);

  return {
    obra: obra.name,
    id: obra.id,
    falas,
    recortes,
    falhas: pFinal.doubts?.length ?? 0,
    tempoMinutos: duration,
  };
}

async function main() {
  const obraIdx = Number(process.argv[2]);
  if (!Number.isFinite(obraIdx) || obraIdx < 0 || obraIdx >= OBRAS.length) {
    console.error(`Índice de obra inválido: ${process.argv[2]}. Deve ser entre 0 e ${OBRAS.length - 1}`);
    process.exit(1);
  }

  const obra = OBRAS[obraIdx];
  const state = readState();
  const step = state.currentIndex === obraIdx ? state.currentStep : 'reading';

  console.log(`Processando obra [${obraIdx + 1}/10]: ${obra.name} (etapa inicial: ${step})`);
  const result = await processObra(obra, step);

  state.currentIndex = obraIdx + 1;
  state.currentStep = 'reading';
  state.results[obra.id] = result;
  saveState(state);

  console.log(`\n=== RESUMO CONCLUÍDO DA OBRA ===`);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((e) => {
  console.error(`ERRO NA EXECUÇÃO:`, e);
  process.exit(1);
});
