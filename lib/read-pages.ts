// Só a leitura das páginas (sem roteiro nem edição), pela cota do Antigravity: nada vai para o Claude.
import type { LLMProvider, LLMRequest } from '@clipper/ai-providers';
import { antigravityUsage } from './antigravity-usage';
import type { JobCtx } from './jobs';
import { createAntigravityVisionProvider } from './llm';
import { ensurePageNotes, readNotes } from './page-notes';
import { supervise } from './review';
import { readProject } from './store';
import { pauseGate } from './pause';

export async function readPagesOnly(projectId: string, ctx: JobCtx): Promise<string> {
  const p = readProject(projectId);
  if (!p) throw new Error('Projeto não encontrado');
  const vision = createAntigravityVisionProvider();
  if (!vision) throw new Error('Antigravity indisponível: confira o login do agy');
  vision.onNotice = ctx.log;
  const reader: LLMProvider = {
    name: vision.name,
    get model() { return vision.model; },
    supportsImages: true,
    maxPromptChars: vision.maxPromptChars,
    free: true,
    usage: vision.usage,
    async complete(req: LLMRequest) {
      // a revisão de nomes (só texto) fica para o passo do roteiro, que usa o Claude
      if (!req.images?.length) throw new Error('esta etapa só lê imagens');
      const before = { input: vision.usage.inputTokens, output: vision.usage.outputTokens };
      await pauseGate();
      const out = await vision.complete(req);
      ctx.log(`${vision.model}: ${vision.usage.inputTokens - before.input} tokens de entrada, ${vision.usage.outputTokens - before.output} de saída`);
      antigravityUsage(); // grava o consumo no medidor
      return out;
    },
  };
  await ensurePageNotes(p, p.pages, supervise(reader, () => null), ctx);
  const notes = readNotes(projectId);
  const done = p.pages.filter((pg) => notes[pg.id]?.file === pg.file).length;
  return `Leitura pronta: ${done} de ${p.pages.length} páginas · ${vision.usage.inputTokens + vision.usage.outputTokens} tokens`;
}
