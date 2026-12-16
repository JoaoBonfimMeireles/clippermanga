'use client';
// "Baixar MP4": baixa o vídeo final e, junto, a legenda pt-BR (.srt) com o mesmo nome.
import type { StudioProject } from '@/lib/types';

export function DownloadMp4({ project: p, className, title }: { project: StudioProject; className: string; title?: string }) {
  const subs = () => {
    // render antigo sem os tempos das partes: só o vídeo
    if (!p.lastRender?.segments?.length) return;
    // um instante depois, para o navegador não descartar o download do vídeo
    setTimeout(() => {
      const a = document.createElement('a');
      a.href = `/api/projects/${p.id}/subs?f=pt&video=1&v=${encodeURIComponent(p.lastRender!.at)}`;
      a.download = '';
      a.click();
    }, 500);
  };
  return (
    <a className={className} href={`/api/file?project=${p.id}&video=1&download=1`} title={title ?? 'Baixa o vídeo e a legenda pt-BR (.srt)'} onClick={subs}>
      Baixar MP4
    </a>
  );
}
