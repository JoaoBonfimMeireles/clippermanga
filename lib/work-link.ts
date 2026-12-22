// Ligação entre projetos. REGRA DO DONO: cada projeto é 100% independente. A única ligação que existe é entre PARTES da mesma obra
// (campo "Parte" preenchido nos dois) e da junção com as partes dela. Tudo o que um projeto lê de fora dele (memória da série, ficha,
// retratos, lições do gestor, respostas, perfil de cortes) passa por aqui.
import { listProjects } from './store';
import type { StudioProject } from './types';

export type LinkRef = Pick<StudioProject, 'title' | 'series'> & Partial<Pick<StudioProject, 'id' | 'part' | 'joinOf'>>;

const GENERIC_NAME = new Set(['sem-nome', 'novo-manga', 'novo-projeto', 'manga', 'projeto', 'teste']);
const partNo = (p: LinkRef) => (p.part && Number(p.part.number) > 0 ? Math.floor(Number(p.part.number)) : 0);

/** Nome da obra sem números de capítulo. NÃO liga projetos sozinho: para isso, `workKey`. */
export function nameKey(p: Pick<StudioProject, 'title' | 'series'>): string {
  return (p.series?.trim() || p.title)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\(c[oó]pia\)/g, '')
    .replace(/\b(cap(itulo)?s?|chapters?|ch|parte|part|ep(isodio)?|vol(ume)?)\b\.?/g, ' ')
    .replace(/\d+(\.\d+)?(\s*(-|a|ao|até|to)\s*\d+(\.\d+)?)?/g, ' ')
    .replace(/[^a-z]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 80) || 'sem-nome';
}

/** Tem ligação com outros projetos? Só parte numerada (ou junção) de obra com nome de verdade. */
const linkable = (p: LinkRef) => (partNo(p) > 0 || !!p.joinOf) && !GENERIC_NAME.has(nameKey(p));

/** Onde fica o que é desta obra: partes da mesma obra dividem; qualquer outro projeto tem a sua, só dele. */
export const workKey = (p: LinkRef) => (linkable(p) || !p.id ? nameKey(p) : `${nameKey(p).slice(0, 60)}--${p.id}`);

/** Pode o projeto `p` ler o que veio do projeto `id`? `all` = projetos que existem hoje. */
export function canRead(p: LinkRef, id: string, all: LinkRef[]): boolean {
  const base = id.split(':')[0]; // etapa de projeto continuado: "<id>:<n>"
  if (base === p.id) return true;
  if (!linkable(p)) return false;
  if (p.joinOf) return p.joinOf.ids.includes(base);
  const o = all.find((x) => x.id === base);
  // parte já apagada: só pode ter vindo do arquivo desta obra, e a parte 1 não tem nada antes dela
  if (!o) return partNo(p) > 1;
  return partNo(o) > 0 && partNo(o) < partNo(p) && nameKey(o) === nameKey(p);
}

/** Outros projetos de onde `p` pode herdar: as partes anteriores da mesma obra, em ordem. */
export function linkedProjects(p: StudioProject): StudioProject[] {
  if (!linkable(p)) return [];
  const all = listProjects();
  return all.filter((o) => o.id !== p.id && canRead(p, o.id, all)).sort((a, b) => partNo(a) - partNo(b));
}
