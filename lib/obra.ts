// Resumo da obra (project.context): a sinopse que a IA recebe em todas as etapas que escrevem ou leem a história.
// Sem fs/servidor aqui, para a tela (client) poder importar os mesmos limites.

/** Teto do texto enviado à IA (~8 mil tokens). Sinopses longas de vários capítulos cabem inteiras. */
export const OBRA_MAX = 30_000;

/** Abaixo disso o resumo não serve de base para o roteiro: a etapa de roteiro não roda. */
export const OBRA_MIN = 300;

/** Texto do resumo para o prompt, cortado no teto. */
export function obraTexto(p: { context?: string }, max = OBRA_MAX): string {
  return (p.context ?? '').trim().slice(0, max);
}

/** Tem sinopse suficiente para gerar o roteiro? */
export function temSinopse(p: { context?: string }): boolean {
  return (p.context ?? '').trim().length >= OBRA_MIN;
}
