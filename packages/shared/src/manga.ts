// Tipos e tamanhos de tela do app de mangá.
// Recriado a partir do que o app usa (o arquivo original ficou só na máquina antiga).

export type MangaFormat = 'horizontal' | 'vertical';

/** Tamanho do vídeo de cada formato, em pixels. */
export const MANGA_SIZES: Record<MangaFormat, { w: number; h: number; label: string }> = {
  horizontal: { w: 1920, h: 1080, label: 'Horizontal (16:9)' },
  vertical: { w: 1080, h: 1920, label: 'Vertical (9:16)' },
};

/** Retângulo dentro da página, pelos cantos, em frações (0..1). */
export interface MangaPanel {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
