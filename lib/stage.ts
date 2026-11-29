// Etapa de uma obra: quantos dos 5 passos (roteiro, edição, validação, ajuste no computador, render) já estão prontos. Mesma
// regra dos botões verdes do estúdio: um passo só conta se os anteriores também estão prontos e são mais antigos. Puro (sem
// acesso a disco): serve ao servidor e à tela.
type JobLike = { kind: string; status: string; startedAt?: number; endedAt?: number };
export const STEPS = ['script', 'edit', 'check', 'model', 'render'];
/** O passo anterior que cada um exige. O render NÃO exige o ajuste no computador: ele é opcional. */
const NEEDS: Record<string, string | undefined> = { edit: 'script', check: 'edit', model: 'check', render: 'check' };

export function stepDone(jobs: JobLike[], k: string): boolean {
  // o que está rodando vale mais que um job antigo (cancelado/com erro) que calhou de estar depois na lista
  const last = (x: string) => jobs.filter((j) => j.kind === x).sort((a, b) => Number(a.status === 'running') - Number(b.status === 'running') || (a.startedAt ?? 0) - (b.startedAt ?? 0)).at(-1);
  const done = (x: string): boolean => {
    const prev = NEEDS[x];
    const j = last(x);
    const ok = j?.status === 'done' && (!prev || (done(prev) && (j.endedAt ?? 0) >= (last(prev)?.endedAt ?? 0)));
    // vídeo já renderizado depois da validação: o ajuste no computador (opcional) não fica pendente
    return ok || (x === 'model' && done('render'));
  };
  // o ajuste no computador pode ser rodado sozinho (obra validada há dias, sem o registro dos passos anteriores)
  if (k === 'model') {
    const j = last('model');
    if (j?.status === 'done' && (j.endedAt ?? 0) >= (last('check')?.endedAt ?? 0)) return true;
  }
  return done(k);
}

/** 0..5 passos concluídos, em ordem (o próximo a fazer é este número + 1). */
export function stepsDone(jobs: JobLike[]): number {
  const i = STEPS.findIndex((k) => !stepDone(jobs, k));
  return i < 0 ? STEPS.length : i;
}
