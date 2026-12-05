// Som de fundo (trilha) do vídeo: biblioteca de músicas baixadas do YouTube (Creative Commons) e a mistura no render final.
// A trilha não entra nas partes: é uma passada de áudio por cima do MP4 já montado (só o áudio é recodificado).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { runFfmpeg } from '@clipper/video-processing';
import { studioDir } from './store';
import { audioDuration } from './media';
import type { JobCtx } from './jobs';
import type { StudioProject } from './types';

/** Uma música da biblioteca (guardada uma vez e usada em qualquer projeto). */
export interface BgmTrack {
  id: string;
  title: string;
  url: string;
  uploader?: string;
  /** Licença que o YouTube mostra para o vídeo de origem (ex.: "Creative Commons Attribution license (reuse allowed)"). */
  license?: string;
  /** true = a licença traz "Creative Commons" (o que você quer). false = confira antes de publicar. */
  cc: boolean;
  duration: number;
  file: string; // nome dentro de _musicas/
  addedAt: string;
}

/** Como a trilha entra num projeto. Sem trackId (ou sem o campo) = sem som de fundo. */
export interface BgmSetup {
  trackId?: string;
  /** Volume em %, 0 a 100 (padrão 15). */
  volume: number;
  /** Segundo do vídeo em que a música começa. */
  start: number;
  /** Quanto tempo a música toca (s). Vazio = até o fim do vídeo. */
  length?: number;
  /** Repete a música quando ela acaba antes do fim do trecho. */
  loop: boolean;
  /** Baixa a música quando a narração fala (ducking). */
  duck: boolean;
  /** Fade out no fim do trecho (s). */
  fade: number;
}

export const BGM_DEFAULT: Omit<BgmSetup, 'trackId'> = { volume: 15, start: 0, loop: true, duck: true, fade: 3 };

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'music.youtube.com']);
const bin = () => process.env.YT_DLP_PATH || 'yt-dlp';
const dir = () => path.join(studioDir(), '_musicas');
const indexFile = () => path.join(dir(), 'index.json');

export function readTracks(): BgmTrack[] {
  try {
    return JSON.parse(fs.readFileSync(indexFile(), 'utf8')) as BgmTrack[];
  } catch {
    return [];
  }
}
function writeTracks(list: BgmTrack[]) {
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(indexFile(), JSON.stringify(list, null, 2), 'utf8');
}
export const trackPath = (t: BgmTrack) => path.join(dir(), path.basename(t.file));

/**
 * Cookies de um navegador logado no YouTube (ou um cookies.txt exportado). Sem isso, o YouTube costuma pedir
 * "confirme que você não é um robô" para o yt-dlp. Ex.: YT_DLP_COOKIES_BROWSER=firefox no .env.
 */
function cookieArgs(): string[] {
  const browser = process.env.YT_DLP_COOKIES_BROWSER?.trim();
  if (browser) return ['--cookies-from-browser', browser];
  const file = process.env.YT_DLP_COOKIES?.trim();
  if (file) return ['--cookies', file];
  return [];
}

function explain(stderr: string): string {
  const t = stderr.replace(/\s+/g, ' ').trim();
  if (/not a bot|cookies-from-browser|--cookies/i.test(t))
    return 'O YouTube pediu confirmação de robô. No .env, defina YT_DLP_COOKIES_BROWSER=firefox (ou chrome/edge) com você logado no YouTube nesse navegador e reinicie o app. Se o navegador for o Chrome, feche-o antes; se ainda falhar, exporte um cookies.txt e use YT_DLP_COOKIES=caminho/do/cookies.txt.';
  if (/video (is )?(not available|unavailable)|private video|removed by the uploader|not made this video available|blocked it in your country/i.test(t))
    return 'O YouTube não deixa baixar este vídeo: ele está indisponível, privado, removido ou bloqueado no seu país. Abra o link no navegador para conferir; se abrir por lá, o problema é do yt-dlp (atualize com yt-dlp -U).';
  if (/could not copy|cookie database|DPAPI|decrypt/i.test(t))
    return 'O yt-dlp não conseguiu ler os cookies do navegador. Feche o navegador e tente de novo, ou use Firefox, ou exporte um cookies.txt e use YT_DLP_COOKIES.';
  return t.slice(0, 400);
}

function run(args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin(), [...cookieArgs(), ...args], { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(missing ? 'yt-dlp não encontrado. Instale (winget install yt-dlp) ou defina YT_DLP_PATH no .env.' : explain(String(stderr || err.message))));
      } else resolve(stdout);
    });
  });
}

const videoId = (url: string) => url.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})/)?.[1];

/**
 * Baixa vários links (um por vez, com uma pausa entre eles para não parecer robô).
 * Um link que falha não derruba os outros: volta na lista de erros com o motivo.
 */
export async function addTracks(links: string[]): Promise<{ tracks: BgmTrack[]; erros: { link: string; motivo: string }[] }> {
  const tracks: BgmTrack[] = [];
  const erros: { link: string; motivo: string }[] = [];
  const unicos = [...new Set(links.map((l) => l.trim()).filter(Boolean))];
  for (let i = 0; i < unicos.length; i++) {
    const link = unicos[i];
    const id = videoId(link);
    if (id && readTracks().some((t) => videoId(t.url) === id)) {
      erros.push({ link, motivo: 'Esta música já está na biblioteca' });
      continue;
    }
    if (i > 0) await new Promise((r) => setTimeout(r, 3000));
    try {
      tracks.push(await addTrack(link));
    } catch (e) {
      erros.push({ link, motivo: (e as Error).message });
    }
  }
  return { tracks, erros };
}

/** Baixa só o áudio de um link do YouTube (sem playlist) e guarda na biblioteca. */
export async function addTrack(rawUrl: string): Promise<BgmTrack> {
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    throw new Error('Link inválido');
  }
  if (u.protocol !== 'https:' || !YT_HOSTS.has(u.hostname)) throw new Error('Só aceito links do YouTube');
  fs.mkdirSync(dir(), { recursive: true });
  const meta = JSON.parse(await run(['--no-playlist', '--no-warnings', '-J', u.href], 60_000)) as {
    title?: string; uploader?: string; channel?: string; duration?: number; license?: string;
  };
  const id = randomUUID().slice(0, 8);
  await run(['--no-playlist', '--no-warnings', '-x', '--audio-format', 'mp3', '--audio-quality', '0', '-o', path.join(dir(), `${id}.%(ext)s`), u.href], 10 * 60_000);
  const file = `${id}.mp3`;
  if (!fs.existsSync(path.join(dir(), file))) throw new Error('O download terminou mas o áudio não apareceu');
  const duration = await audioDuration(path.join(dir(), file)).catch(() => meta.duration ?? 0);
  const t: BgmTrack = {
    id,
    title: (meta.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 150) || 'Música sem título',
    url: u.href,
    uploader: meta.uploader ?? meta.channel,
    license: meta.license,
    cc: /creative commons/i.test(meta.license ?? ''),
    duration: Math.round(duration),
    file,
    addedAt: new Date().toISOString(),
  };
  writeTracks([...readTracks(), t]);
  return t;
}

export function removeTrack(id: string) {
  const list = readTracks();
  const t = list.find((x) => x.id === id);
  if (!t) throw new Error('Música não encontrada');
  try {
    fs.rmSync(trackPath(t), { force: true });
  } catch {
    /* arquivo já sumiu: só tira da lista */
  }
  writeTracks(list.filter((x) => x.id !== id));
}

/**
 * Mistura a trilha no MP4 já montado (áudio recodificado, vídeo copiado).
 * Sem trilha escolhida, ou com a trilha apagada, devolve o próprio arquivo.
 */
export async function mixBackground(p: StudioProject, video: string, ctx: JobCtx, signal?: AbortSignal): Promise<string> {
  const s = p.bgm;
  if (!s?.trackId) return video;
  const t = readTracks().find((x) => x.id === s.trackId);
  if (!t || !fs.existsSync(trackPath(t))) {
    ctx.log('Trilha de fundo: a música escolhida não está mais na biblioteca; vídeo sai sem som de fundo');
    return video;
  }
  const total = await audioDuration(video, signal);
  const start = Math.min(Math.max(0, s.start || 0), Math.max(0, total - 0.5));
  const maxLen = total - start;
  const L = Math.min(s.length && s.length > 0 ? s.length : maxLen, maxLen);
  const vol = Math.min(1, Math.max(0, (s.volume ?? BGM_DEFAULT.volume) / 100));
  const fade = Math.min(Math.max(0, s.fade ?? BGM_DEFAULT.fade), L / 2);
  const delayMs = Math.round(start * 1000);
  const loop = s.loop ?? BGM_DEFAULT.loop;
  // trilha: estéreo, recorta no trecho, fade in/out, volume, atrasa até o início escolhido
  const fadeOut = fade > 0 ? `,afade=t=out:st=${Math.max(0, L - fade).toFixed(3)}:d=${fade.toFixed(3)}` : '';
  let fc = `[1:a]aformat=channel_layouts=stereo,atrim=0:${L.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:d=0.8${fadeOut},volume=${vol.toFixed(3)},adelay=${delayMs}|${delayMs}[bg]`;
  // ducking: a música abaixa quando a narração (áudio do próprio vídeo) fala
  // o áudio do vídeo é usado duas vezes (controle do ducking e mistura), então divide antes
  if (s.duck ?? BGM_DEFAULT.duck) fc += `;[0:a]asplit=2[va][vs];[bg][vs]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=400[bgd];[va][bgd]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aud]`;
  else fc += `;[0:a][bg]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aud]`;
  const out = `${video}.bgm.mp4`;
  ctx.log(`Trilha de fundo: "${t.title}" em ${Math.round(vol * 100)}%${loop ? ', repetindo' : ''} (${start.toFixed(0)} s a ${(start + L).toFixed(0)} s)`);
  await runFfmpeg(
    ['-y', '-i', video, ...(loop ? ['-stream_loop', '-1'] : []), '-i', trackPath(t), '-filter_complex', fc, '-map', '0:v', '-map', '[aud]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out],
    { signal },
  );
  fs.renameSync(out, video);
  return video;
}
