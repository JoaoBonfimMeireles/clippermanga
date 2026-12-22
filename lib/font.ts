import fs from 'node:fs';

/** Trecho `fontfile=...:` do drawtext do FFmpeg com a Arial negrito do Windows; vazio = fonte padrão do sistema. */
export function boldFontArg(): string {
  if (process.platform !== 'win32') return '';
  // turbopackIgnore: o empacotador não pode tentar incluir um arquivo de fora do projeto
  return fs.existsSync(/* turbopackIgnore: true */ 'C:/Windows/Fonts/arialbd.ttf') ? "fontfile='C\\:/Windows/Fonts/arialbd.ttf':" : '';
}
