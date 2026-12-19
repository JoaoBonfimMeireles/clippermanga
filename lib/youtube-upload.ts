// Envio do vídeo para o YouTube pela API oficial (YouTube Data API v3): conta do dono (OAuth), envio retomável em
// pedaços, agendamento e thumbnail. As chaves ficam em projetos/_youtube.json (fora do git) e nunca voltam para a tela.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runFfmpeg } from './ffmpeg';
import { readJsonRetry, writeJsonAtomic } from './json-file';
import { projectDir, peekProject, studioDir, updateProject } from './store';
import { originalOf } from './covers';
import { srtPt } from './subs';
import { shortDescription } from './youtube';
import type { StudioProject } from './types';
import type { JobCtx } from './jobs';
import { pauseGate } from './pause';

// endereços trocáveis só para os testes locais
const API = () => process.env.YOUTUBE_API_BASE || 'https://www.googleapis.com';
const TOKEN_URL = () => process.env.YOUTUBE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
// force-ssl: exigido para enviar legenda e corrigir declarações de um vídeo já enviado
const MANAGE = 'https://www.googleapis.com/auth/youtube.force-ssl';
export const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly', MANAGE];
const CHUNK = 16 * 1024 * 1024; // múltiplo de 256 KB, exigido pelo protocolo

interface Config { clientId?: string; clientSecret?: string; refreshToken?: string; channel?: string; connectedAt?: string; state?: string; scope?: string }
const configFile = () => path.join(studioDir(), '_youtube.json');
const readConfig = (): Config => (fs.existsSync(configFile()) ? readJsonRetry<Config>(configFile()) : {});
const writeConfig = (c: Config) => writeJsonAtomic(configFile(), c);

export const redirectUri = () => `http://localhost:${process.env.PORT || '3100'}/api/youtube/callback`;

/** O que a tela pode saber: nunca devolve a chave secreta nem o token. */
export function youtubeStatus() {
  const c = readConfig();
  return {
    clientId: c.clientId ? `${c.clientId.slice(0, 12)}…` : '',
    hasKeys: !!(c.clientId && c.clientSecret),
    connected: !!c.refreshToken,
    channel: c.channel ?? '',
    /** a conexão atual permite legenda? (conexões antigas não: precisa conectar de novo) */
    captions: !!c.scope?.split(' ').includes(MANAGE),
    connectedAt: c.connectedAt ?? '',
    redirectUri: redirectUri(),
  };
}

export function saveKeys(clientId: string, clientSecret: string): void {
  if (!/\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error('O ID do cliente termina em .apps.googleusercontent.com: confira o que foi colado');
  if (!clientSecret) throw new Error('Cole também a chave secreta do cliente');
  const old = readConfig();
  // trocar de cliente invalida a conexão anterior
  writeConfig(old.clientId === clientId ? { ...old, clientSecret } : { clientId, clientSecret });
}

export function disconnect(): void {
  const c = readConfig();
  writeConfig({ clientId: c.clientId, clientSecret: c.clientSecret });
}

export function authUrl(): string {
  const c = readConfig();
  if (!c.clientId || !c.clientSecret) throw new Error('Salve o ID e a chave secreta do cliente antes de conectar');
  const state = randomUUID();
  writeConfig({ ...c, state });
  return `${AUTH_URL}?${new URLSearchParams({ client_id: c.clientId, redirect_uri: redirectUri(), response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state })}`;
}

async function tokenCall(params: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; scope?: string }> {
  const r = await fetch(TOKEN_URL(), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string };
  if (!r.ok || !j.access_token) {
    if (j.error === 'invalid_grant') throw new Error('A conexão com o YouTube venceu ou foi revogada: clique em "Conectar canal" de novo (app em "Teste" no Google vence a cada 7 dias).');
    throw new Error(`Google recusou: ${j.error_description || j.error || r.status}`);
  }
  return j as { access_token: string; refresh_token?: string; scope?: string };
}

/** Volta do Google com o código: troca pelo token que fica guardado. */
export async function finishAuth(code: string, state: string): Promise<void> {
  const c = readConfig();
  if (!c.state || state !== c.state) throw new Error('Pedido de conexão inválido ou antigo: clique em "Conectar canal" de novo');
  const t = await tokenCall({ code, client_id: c.clientId!, client_secret: c.clientSecret!, redirect_uri: redirectUri(), grant_type: 'authorization_code' });
  if (!t.refresh_token) throw new Error('O Google não devolveu o token permanente: remova o acesso do app na sua conta Google e conecte de novo');
  const ch = await fetch(`${API()}/youtube/v3/channels?part=snippet&mine=true`, { headers: { authorization: `Bearer ${t.access_token}` } });
  const channel = ((await ch.json().catch(() => ({}))) as { items?: { snippet?: { title?: string } }[] }).items?.[0]?.snippet?.title;
  writeConfig({ clientId: c.clientId, clientSecret: c.clientSecret, refreshToken: t.refresh_token, channel: channel ?? '', connectedAt: new Date().toISOString(), scope: t.scope ?? '' });
}

async function accessToken(): Promise<string> {
  const c = readConfig();
  if (!c.refreshToken) throw new Error('Canal não conectado: abra a página Publicar e clique em "Conectar canal"');
  return (await tokenCall({ client_id: c.clientId!, client_secret: c.clientSecret!, refresh_token: c.refreshToken, grant_type: 'refresh_token' })).access_token;
}

type Mode = 'public' | 'unlisted' | 'private' | 'schedule';

export interface ShortRequest {
  id: string;
  title: string;
  description: string;
  tags: string[];
  publishAt?: string;
}

export interface UploadRequest {
  /** enviar o vídeo longo (desligado = só shorts e/ou legenda do que já foi enviado). */
  main: boolean;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  /** schedule = vai ao ar como público em `publishAt` (vale para o longo e para os shorts). */
  mode: Mode;
  publishAt?: string;
  madeForKids: boolean;
  synthetic: boolean;
  /** arquivo da thumbnail, relativo à pasta do projeto. */
  thumb?: string;
  /** legenda pt-BR do vídeo longo. */
  captions: boolean;
  shorts: ShortRequest[];
  /** link do vídeo completo para os shorts, quando o longo não vai neste envio. */
  link?: string;
  /** enviar de novo um render que já foi enviado. */
  again?: boolean;
}

/** Título, descrição e tags dentro do que o YouTube aceita. `extra` = bytes que o app ainda vai somar à descrição. */
function checkText(what: string, raw: { title?: unknown; description?: unknown; tags?: unknown }, extra = 0) {
  const title = String(raw.title ?? '').trim(), description = String(raw.description ?? '').trim();
  const tags = (Array.isArray(raw.tags) ? raw.tags : []).map((t) => String(t).trim()).filter(Boolean);
  if (!title || [...title].length > 100) throw new Error(`${what}: o título precisa ter de 1 a 100 caracteres`);
  if (Buffer.byteLength(description, 'utf8') + extra > 5000) throw new Error(`${what}: a descrição passou de 5000 bytes`);
  if (/[<>]/.test(title + description)) throw new Error(`${what}: o YouTube não aceita < nem > no título e na descrição`);
  // o YouTube conta as vírgulas e 2 aspas nas tags com espaço
  if (tags.reduce((n, t) => n + t.length + (t.includes(' ') ? 2 : 0) + 1, -1) > 500) throw new Error(`${what}: as tags passaram de 500 caracteres`);
  return { title, description, tags };
}

function checkDate(what: string, raw: unknown): string {
  const d = new Date(String(raw ?? ''));
  if (Number.isNaN(d.getTime()) || d.getTime() < Date.now() + 15 * 60_000) throw new Error(`${what}: agende para pelo menos 15 minutos à frente (o envio precisa terminar antes)`);
  return d.toISOString();
}

const shortSent = (p: StudioProject, id: string) => {
  const s = p.shorts?.find((x) => x.id === id);
  return !!s?.youtube && s.youtube.file === s.file;
};

/** Confere tudo o que o YouTube recusaria, antes de gastar horas de envio. Devolve o pedido limpo. */
export function checkUpload(projectId: string, raw: Partial<UploadRequest>): UploadRequest {
  const p = peekProject(projectId);
  if (!p) throw new Error('Projeto não encontrado');
  const main = raw.main !== false;
  const mode = (['public', 'unlisted', 'private', 'schedule'] as const).find((m) => m === raw.mode);
  if (!mode) throw new Error('Escolha como o vídeo vai ao ar');
  if (typeof raw.madeForKids !== 'boolean') throw new Error('Informe se o vídeo é para crianças');
  const sameRender = !!p.youtube && p.youtube.renderAt === p.lastRender?.at;
  const captions = !!raw.captions;
  if (main) {
    if (!p.lastRender?.file || !fs.existsSync(p.lastRender.file)) throw new Error('Não achei o vídeo renderizado: renderize antes de publicar');
    if (sameRender && !raw.again) throw new Error('Este render já foi enviado ao YouTube: marque "enviar de novo" para criar outro vídeo');
  }
  if (captions) {
    if (!youtubeStatus().captions) throw new Error('Para enviar a legenda, clique em "Conectar de novo" e aceite a nova permissão');
    if (!main && !sameRender) throw new Error('A legenda é do último render: envie o vídeo longo junto, ou desmarque a legenda');
    if (!p.lastRender?.segments?.length) throw new Error('Este render não tem os tempos para a legenda: renderize de novo ou desmarque a legenda');
  }
  const text = main ? checkText('Vídeo longo', raw) : { title: '', description: '', tags: [] };
  const publishAt = main && mode === 'schedule' ? checkDate('Vídeo longo', raw.publishAt) : undefined;
  const link = String(raw.link ?? '').trim();
  const wanted = Array.isArray(raw.shorts) ? raw.shorts : [];
  const shorts = wanted.filter((r) => !shortSent(p, String(r.id))).map((r, i): ShortRequest => {
    const s = p.shorts?.find((x) => x.id === r.id);
    const what = `Short ${i + 1}${s ? ` ("${s.title}")` : ''}`;
    if (!s || !fs.existsSync(path.join(projectDir(projectId), s.file))) throw new Error(`${what}: não achei o vídeo, renderize o short de novo`);
    return { id: s.id, ...checkText(what, r, 200), publishAt: mode === 'schedule' ? checkDate(what, r.publishAt) : undefined };
  });
  if (shorts.length && !main && !/^https:\/\/(youtu\.be\/|(www\.)?youtube\.com\/)\S+$/.test(link)) throw new Error('Os shorts levam o link do vídeo completo: envie o longo junto ou cole o link dele');
  if (!main && !shorts.length && !captions) throw new Error('Não há nada para enviar');
  const thumb = main && raw.thumb ? String(raw.thumb) : undefined;
  if (thumb && !(p.publish?.thumbs.some((t) => t.file === thumb) || /^preview\/[a-z0-9-]+\.jpg$/.test(thumb))) throw new Error('Thumbnail inválida');
  return { main, ...text, categoryId: /^\d{1,3}$/.test(String(raw.categoryId)) ? String(raw.categoryId) : '1', mode, publishAt, madeForKids: raw.madeForKids, synthetic: !!raw.synthetic, thumb, captions, shorts, link, again: !!raw.again };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((ok, err) => {
    const t = setTimeout(ok, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), err(new Error('Cancelado'))), { once: true });
  });

async function apiError(r: Response): Promise<Error> {
  const j = (await r.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
  const reason = j.error?.errors?.[0]?.reason ?? '';
  const known: Record<string, string> = {
    quotaExceeded: 'a cota diária da API acabou (renova à meia-noite do horário do Pacífico)',
    uploadLimitExceeded: 'o canal atingiu o limite de envios do dia',
    youtubeSignupRequired: 'essa conta Google não tem um canal no YouTube',
    invalidPublishAt: 'data de agendamento inválida',
  };
  return new Error(`YouTube recusou (${r.status}): ${known[reason] ?? j.error?.message?.replace(/<[^>]+>/g, '') ?? reason}`);
}

interface Session { url: string; key: string }
type Auth = () => Promise<string>;

/** Dados de um vídeo no formato da API. Promoção paga, IA e público infantil vão sempre declarados (nunca em branco). */
const videoBody = (req: UploadRequest, text: { title: string; description: string; tags: string[] }, publishAt?: string) => ({
  snippet: { ...text, categoryId: req.categoryId, defaultLanguage: 'pt-BR', defaultAudioLanguage: 'pt-BR' },
  status: {
    privacyStatus: req.mode === 'schedule' ? 'private' : req.mode,
    ...(publishAt ? { publishAt } : {}),
    selfDeclaredMadeForKids: req.madeForKids,
    containsSyntheticMedia: req.synthetic,
  },
  paidProductPlacementDetails: { hasPaidProductPlacement: false },
});

/** Envia um arquivo em pedaços e devolve o id do vídeo. Repetir com os mesmos dados continua de onde parou. */
async function sendVideo(file: string, body: object, sessionFile: string, auth: Auth, expire: () => void, ctx: JobCtx, onProgress: (sent: number, size: number) => void): Promise<string> {
  const st = fs.statSync(file);
  const size = st.size;
  // só retoma se for o mesmo arquivo com os mesmos dados
  const key = `${file}|${size}|${st.mtimeMs}|${JSON.stringify(body)}`;
  const start = async (): Promise<Session> => {
    const r = await fetch(`${API()}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status,paidProductPlacementDetails`, {
      method: 'POST',
      signal: ctx.signal,
      headers: { authorization: await auth(), 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size), 'x-upload-content-type': 'video/mp4' },
      body: JSON.stringify(body),
    });
    const url = r.headers.get('location');
    if (!r.ok || !url) throw await apiError(r);
    const s = { url, key };
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    writeJsonAtomic(sessionFile, s);
    return s;
  };
  let session: Session | null = null;
  try {
    const old = readJsonRetry<Session>(sessionFile);
    if (old.key === key) session = old;
  } catch {
    /* sem envio pela metade */
  }
  let ask = !!session; // antes de continuar, pergunta ao YouTube até onde ele recebeu
  session ??= await start();
  let offset = 0;
  let videoId = '';
  let failures = 0;
  const fd = fs.openSync(file, 'r');
  try {
    while (!videoId) {
      await pauseGate(); // entre um pedaço e outro do envio
      if (ctx.signal?.aborted) throw new Error('Cancelado');
      let r: Response;
      try {
        const headers: Record<string, string> = { authorization: await auth() };
        let chunk: Buffer | undefined;
        if (ask) headers['content-range'] = `bytes */${size}`;
        else {
          const n = Math.min(CHUNK, size - offset);
          chunk = Buffer.alloc(n);
          fs.readSync(fd, chunk, 0, n, offset);
          headers['content-type'] = 'video/mp4';
          headers['content-range'] = `bytes ${offset}-${offset + n - 1}/${size}`;
        }
        // redirect manual: o 308 do protocolo quer dizer "continue", não é um redirecionamento
        r = await fetch(session.url, { method: 'PUT', signal: ctx.signal, redirect: 'manual', headers, body: chunk ? new Uint8Array(chunk) : undefined });
      } catch (e) {
        if (ctx.signal?.aborted) throw new Error('Cancelado');
        if (++failures > 8) throw new Error(`A conexão caiu várias vezes: ${(e as Error).message}. Clique em enviar de novo para continuar de onde parou.`);
        ctx.log(`Conexão caiu, tentando de novo (${failures})`);
        await sleep(Math.min(60_000, 2 ** failures * 1000), ctx.signal);
        ask = true;
        continue;
      }
      if (r.status === 200 || r.status === 201) {
        videoId = ((await r.json()) as { id: string }).id;
      } else if (r.status === 308) {
        const m = /bytes=0-(\d+)/.exec(r.headers.get('range') ?? '');
        const next = m ? Number(m[1]) + 1 : 0;
        if (next > offset) failures = 0;
        offset = next;
        ask = false;
        onProgress(offset, size);
      } else if (r.status === 404) {
        if (++failures > 3) throw new Error('O YouTube não reconhece mais o envio: tente de novo mais tarde');
        session = await start();
        offset = 0;
        ask = false;
      } else if ([500, 502, 503, 504].includes(r.status)) {
        if (++failures > 8) throw new Error(`YouTube indisponível (${r.status}). Clique em enviar de novo para continuar de onde parou.`);
        await sleep(Math.min(60_000, 2 ** failures * 1000), ctx.signal);
        ask = true;
      } else if (r.status === 401) {
        if (++failures > 3) throw await apiError(r);
        expire();
        ask = true;
      } else {
        fs.rmSync(sessionFile, { force: true });
        throw await apiError(r);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return videoId;
}

async function sendThumb(projectId: string, thumb: string, videoId: string, auth: Auth): Promise<void> {
  const tmp = path.join(os.tmpdir(), `yt-thumb-${randomUUID().slice(0, 8)}.jpg`);
  // das capas, vai o arquivo original (a cópia da tela inicial é reduzida)
  const original = thumb.startsWith('preview/') ? originalOf(projectId, thumb.slice('preview/'.length)) : null;
  try {
    // limite do YouTube: 2 MB; 1280 px de largura basta
    await runFfmpeg(['-y', '-i', original ?? path.join(projectDir(projectId), thumb), '-vf', "scale='min(1280,iw)':-2", '-frames:v', '1', '-q:v', '3', tmp]);
    const r = await fetch(`${API()}/upload/youtube/v3/thumbnails/set?videoId=${videoId}&uploadType=media`, { method: 'POST', headers: { authorization: await auth(), 'content-type': 'image/jpeg' }, body: new Uint8Array(fs.readFileSync(tmp)) });
    if (!r.ok) throw await apiError(r);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

async function sendCaptions(srt: string, videoId: string, auth: Auth): Promise<void> {
  const boundary = `legenda-${randomUUID()}`;
  const meta = JSON.stringify({ snippet: { videoId, language: 'pt-BR', name: '', isDraft: false } });
  const body = `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: application/octet-stream\r\n\r\n${srt}\r\n--${boundary}--\r\n`;
  const r = await fetch(`${API()}/upload/youtube/v3/captions?uploadType=multipart&part=snippet`, { method: 'POST', headers: { authorization: await auth(), 'content-type': `multipart/related; boundary=${boundary}` }, body });
  if (!r.ok && r.status !== 409) throw await apiError(r); // 409 = essa legenda já está lá
}

/** Envia o vídeo longo (com thumbnail e legenda) e depois os shorts, que levam o link dele. Pedir de novo pula o que já foi. */
export async function uploadToYoutube(projectId: string, req: UploadRequest, ctx: JobCtx): Promise<string> {
  const p = peekProject(projectId);
  if (!p) throw new Error('Projeto não encontrado');
  let token = await accessToken();
  let tokenAt = Date.now();
  const auth: Auth = async () => {
    if (Date.now() - tokenAt > 40 * 60_000) (token = await accessToken()), (tokenAt = Date.now());
    return `Bearer ${token}`;
  };
  const expire = () => void (tokenAt = 0);
  const sizeOf = (file: string) => fs.statSync(file).size;
  const files = req.shorts.map((r) => path.join(projectDir(projectId), p.shorts!.find((s) => s.id === r.id)!.file));
  const total = (req.main ? sizeOf(p.lastRender!.file) : 0) + files.reduce((n, f) => n + sizeOf(f), 0) || 1;
  let done = 0;
  const track = (label: string) => (sent: number, size: number) => ctx.progress(((done + sent) / total) * 0.97, `${label}: ${Math.round(sent / 1048576)} de ${Math.round(size / 1048576)} MB`);
  const progress = path.join(projectDir(projectId), '.progress');
  const notes: string[] = [];
  const results: string[] = [];
  const note = (text: string) => {
    notes.push(text);
    ctx.log(text);
    updateProject(projectId, (cur) => { if (cur.youtube) cur.youtube.note = notes.join(' · '); });
  };
  let link = req.link ?? '';
  let videoId = p.youtube?.videoId ?? '';

  if (req.main) {
    const render = p.lastRender!;
    const sessionFile = path.join(progress, 'youtube-envio.json');
    videoId = await sendVideo(render.file, videoBody(req, { title: req.title, description: req.description, tags: req.tags }, req.publishAt), sessionFile, auth, expire, ctx, track('Enviando o vídeo longo'));
    done += sizeOf(render.file);
    link = `https://youtu.be/${videoId}`;
    // grava logo: se algo falhar depois, o vídeo já está lá e não pode ser enviado em dobro
    updateProject(projectId, (cur) => {
      cur.youtube = { videoId, privacy: req.mode === 'schedule' ? 'private' : req.mode, publishAt: req.publishAt, at: new Date().toISOString(), renderAt: render.at };
      cur.fullVideoUrl = link; // o campo dos shorts na página final passa a apontar para este vídeo
      if (req.mode === 'public') {
        cur.prevPublishedAt = cur.publishedAt;
        cur.publishedAt = new Date().toISOString();
      }
    });
    fs.rmSync(sessionFile, { force: true });
    results.push(`vídeo longo: ${link}`);
    if (req.thumb) {
      ctx.progress((done / total) * 0.97, 'Enviando a thumbnail');
      try {
        await sendThumb(projectId, req.thumb, videoId, auth);
      } catch (e) {
        note(`A thumbnail não foi aceita no vídeo longo de "${p.title}" (https://studio.youtube.com/video/${videoId}/edit) (${(e as Error).message.slice(0, 200)}). Canal sem verificação por telefone não pode usar thumbnail própria; dá para colocar pelo YouTube Studio.`);
      }
    }
  }

  if (req.captions) {
    ctx.progress((done / total) * 0.97, 'Enviando a legenda');
    try {
      await sendCaptions(srtPt(projectId), videoId, auth);
      updateProject(projectId, (cur) => { if (cur.youtube?.videoId === videoId) cur.youtube.captions = true; });
      results.push('legenda enviada');
    } catch (e) {
      note(`A legenda não foi aceita no vídeo longo de "${p.title}" (https://studio.youtube.com/video/${videoId}/edit): ${(e as Error).message.slice(0, 200)}`);
    }
  }

  for (const [i, r] of req.shorts.entries()) {
    const file = files[i];
    const rel = path.relative(projectDir(projectId), file).replace(/\\/g, '/');
    const sessionFile = path.join(progress, `youtube-envio-${r.id.replace(/[^\w-]/g, '')}.json`);
    let id: string;
    try {
      id = await sendVideo(file, videoBody(req, { title: r.title, description: shortDescription(r.description, link), tags: r.tags }, r.publishAt), sessionFile, auth, expire, ctx, track(`Enviando o short ${i + 1} de ${req.shorts.length}`));
    } catch (e) {
      throw new Error(`Short ${i + 1} de ${req.shorts.length} ("${r.title}", projeto "${p.title}", arquivo ${rel}) parou: ${(e as Error).message} (já enviado: ${results.join(', ') || 'nada'}; enviar de novo continua daqui)`);
    }
    done += sizeOf(file);
    updateProject(projectId, (cur) => {
      const s = cur.shorts?.find((x) => x.id === r.id);
      if (s) s.youtube = { videoId: id, publishAt: r.publishAt, at: new Date().toISOString(), file: rel };
    });
    fs.rmSync(sessionFile, { force: true });
    results.push(`short ${i + 1}: https://youtu.be/${id}`);
    // faixa de legenda do short: vai sempre que o short tem .srt e a conexão permite; falha não para o envio
    const srt = p.shorts!.find((s) => s.id === r.id)!.srt;
    const why = !srt ? 'o short é de antes das legendas (renderize de novo antes de enviar)' : !youtubeStatus().captions ? 'conecte o canal de novo para liberar a legenda' : '';
    if (why) note(`O short ${i + 1} (https://studio.youtube.com/video/${id}/edit) foi sem faixa de legenda: ${why}`);
    else {
      try {
        await sendCaptions(srt!, id, auth);
      } catch (e) {
        note(`A legenda não foi aceita no short ${i + 1} (https://studio.youtube.com/video/${id}/edit): ${(e as Error).message.slice(0, 200)}`);
      }
    }
  }
  return `Enviado ao YouTube: ${results.join(' · ') || 'nada novo'}${notes.length ? ` · atenção: ${notes[0]}` : ''}`;
}
