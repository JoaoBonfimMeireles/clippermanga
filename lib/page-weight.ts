// Quanto cada página "vale" no tempo do vídeo. REGRA: o tempo segue o CONTEÚDO (imagens originais do mangá), não o número
// de páginas do app. A emenda (lib/stitch.ts) junta as imagens de um capítulo em poucas tiras altas para baratear a leitura
// com IA; se o orçamento contasse tiras, um capítulo de 11 imagens ganharia 4 "páginas" e encolheria para um terço do tempo.
// Por isso o peso de uma página é a altura dela em imagens originais (altura / (largura × 1,5), a proporção comum de um
// mangá). Uma imagem original vale 1; uma tira emendada vale quantas imagens originais couber. Funciona também em projetos
// antigos, sem reimportar: a medida vem da própria página.
import type { StudioPage } from './types';

/** Proporção altura/largura de uma página original de mangá (ex.: 1000×1526). */
export const ORIGINAL_RATIO = 1.5;
/** Palavras por segundo da voz do narrador, medidas nos vídeos renderizados. Usar menos que isso encurta o vídeo final. */
export const SPEECH_WPS = 3.7;
/** Duração média ideal por cena (segundos), limite estendido quando necessário e teto máximo absoluto. */
export const SCENE_TARGET_SEC = 6.5;
export const SCENE_EXTENDED_SEC = 10;
export const SCENE_MAX_SEC = 15;
export const sceneMaxWords = (sec = SCENE_MAX_SEC) => Math.round(sec * SPEECH_WPS);
/** Piso: página muito pequena (banner, quadro solto) ainda conta um pouco. */
const MIN_WEIGHT = 0.5;

type Sized = Pick<StudioPage, 'width' | 'height'>;

/** Peso de uma página em "imagens originais" (1 = uma página de mangá comum). */
export function pageWeight(pg: Sized): number {
  if (!pg.width || !pg.height) return 1;
  return Math.max(MIN_WEIGHT, pg.height / (pg.width * ORIGINAL_RATIO));
}

/** Soma dos pesos: quantas imagens originais há no conjunto. */
export function totalWeight(pages: Sized[]): number {
  return pages.reduce((n, pg) => n + pageWeight(pg), 0);
}

/** Relação entre páginas do app e imagens originais (1 = nada emendado; 2,5 = cada página tem 2,5 imagens). */
export function stitchRatio(pages: Sized[]): number {
  return pages.length ? totalWeight(pages) / pages.length : 1;
}

/**
 * Resumo do tempo estimado por capítulo (segundos), para o log e para o aviso: `secPerUnit` é o tempo de uma imagem original
 * do capítulo (já com o estiramento de duração mínima, se houver).
 */
export function chapterSeconds(pages: (Sized & { id: string; chapter: string })[], secPerUnit: (chapter: string) => number): Map<string, number> {
  const out = new Map<string, number>();
  for (const pg of pages) out.set(pg.chapter, (out.get(pg.chapter) ?? 0) + secPerUnit(pg.chapter) * pageWeight(pg));
  return out;
}

/**
 * Aviso de blindagem: capítulo com muitas imagens originais e pouco tempo estimado indica que o orçamento ficou curto
 * (texto encolhido). Devolve as linhas a mostrar no log (vazio = nada a dizer).
 */
export function durationWarnings(pages: (Sized & { id: string; chapter: string })[], secPerUnit: (chapter: string) => number): string[] {
  const secs = chapterSeconds(pages, secPerUnit);
  const units = new Map<string, number>();
  for (const pg of pages) units.set(pg.chapter, (units.get(pg.chapter) ?? 0) + pageWeight(pg));
  const short = [...secs.entries()].filter(([ch, s]) => (units.get(ch) ?? 0) >= 4 && s < 30).map(([ch]) => ch);
  const out: string[] = [];
  if (short.length) out.push(`Atenção: ${short.length} capítulo(s) com muitas imagens ficaram com menos de 30 s (${short.slice(0, 6).join(', ')}${short.length > 6 ? '…' : ''}). Confira a duração mínima ou a relevância.`);
  return out;
}
