'use client';
// Página Publicar (/p/<id>/publicar): conectar o canal e enviar ao YouTube o vídeo longo (3 opções de título e
// thumbnail para o teste A/B, legenda) e os shorts, agora ou agendados no mesmo dia.
import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import { jobEta, type JobInfo, type StudioProject } from '@/lib/types';
import { fullDescription, shortDescription } from '@/lib/youtube';
import { CoverBox } from './cover-box';
import { PublishedButton } from './published-button';
import { cleanTitle } from '@/lib/youtube';
import { PauseButton } from './pause-button';

interface Status { clientId: string; hasKeys: boolean; connected: boolean; channel: string; captions: boolean; connectedAt: string; redirectUri: string }
const CATEGORIES = [['1', 'Filmes e desenhos'], ['24', 'Entretenimento'], ['20', 'Jogos'], ['22', 'Pessoas e blogs']] as const;
const MODES = [['schedule', 'Agendar (vai ao ar público no dia e hora)'], ['public', 'Público agora'], ['unlisted', 'Não listado'], ['private', 'Privado']] as const;
const PRIVACY = { public: 'público', unlisted: 'não listado', private: 'privado' };
const LETTERS = ['A', 'B', 'C'] as const;
const SHORT_TIMES = ['08:00', '12:00', '15:00', '18:30', '21:30'];

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (day: string, time: string) => new Date(`${day}T${time}`);
/** Hora padrão do vídeo longo (dá para mudar na tela). */
const LONG_TIME = '10:00';
// clicar em qualquer ponto do campo abre o calendário / relógio do navegador
const openPicker = (e: MouseEvent<HTMLInputElement>) => {
  try {
    e.currentTarget.showPicker();
  } catch {
    /* navegador sem showPicker: o campo segue editável */
  }
};

interface ShortDraft { send?: boolean; title?: string; description?: string; tags?: string; date?: string; time?: string }
/** O que o dono mexeu nesta tela (fica guardado no navegador, por projeto). O dia não fica: começa sempre em hoje. */
interface Draft {
  titles?: string[];
  /** Títulos da publicação quando o dono mexeu: se um deles for gerado de novo, vale o novo. */
  titlesFrom?: string[];
  thumbs?: string[];
  pick?: number;
  description?: string;
  tags?: string;
  categoryId?: string;
  mode?: string;
  time?: string;
  kids?: boolean;
  synthetic?: boolean;
  shorts?: Record<string, ShortDraft>;
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn px-2 py-0.5 text-xs" onClick={() => void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}>
      {done ? 'Copiado ✔' : 'Copiar'}
    </button>
  );
}

export function YoutubePanel({ id }: { id: string }) {
  const [p, setP] = useState<StudioProject | null>(null);
  const [st, setSt] = useState<Status | null>(null);
  const [jobs, setJobs] = useState<JobInfo[]>([]);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  const [keys, setKeys] = useState({ clientId: '', clientSecret: '' });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [day, setDay] = useState('');
  const [covers, setCovers] = useState<string[]>([]);
  const [sendMain, setSendMain] = useState<boolean | null>(null);
  const [captions, setCaptions] = useState(true);
  const [link, setLink] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/projects/${id}`);
    if (r.ok) setP((await r.json()) as StudioProject);
  }, [id]);
  const loadJobs = useCallback(() => fetch(`/api/projects/${id}/jobs`).then(async (r) => { if (r.ok) setJobs((await r.json()) as JobInfo[]); }).catch(() => {}), [id]);
  const loadCovers = useCallback(() => fetch(`/api/projects/${id}/preview`).then(async (r) => { if (r.ok) setCovers((await r.json()) as string[]); }).catch(() => {}), [id]);
  const loadStatus = () => fetch('/api/youtube').then(async (r) => { if (r.ok) setSt((await r.json()) as Status); }).catch(() => {});
  useEffect(() => {
    void load();
    void loadJobs();
    void loadCovers();
    void loadStatus();
    setDay(dayOf(new Date()));
    try {
      const saved = JSON.parse(localStorage.getItem(`yt-draft-${id}`) ?? '{}') as Draft;
      setDraft(saved.titles ? { ...saved, titles: saved.titles.map(cleanTitle) } : saved);
    } catch {
      setDraft({});
    }
    const back = new URLSearchParams(location.search).get('youtube');
    if (back) setNotice(back === 'ok' ? 'Canal conectado.' : back);
  }, [id, load, loadJobs, loadCovers]);
  useEffect(() => {
    if (draft) localStorage.setItem(`yt-draft-${id}`, JSON.stringify(draft));
  }, [draft, id]);
  const running = jobs.some((j) => j.status === 'running' && j.kind === 'youtube');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(async () => {
      await loadJobs();
      await load();
    }, 2000);
    return () => clearInterval(t);
  }, [running, load, loadJobs]);

  if (!p || !draft) return <p className="text-muted-foreground">Carregando…</p>;
  const job = jobs.filter((j) => j.kind === 'youtube').at(-1);
  const sent = p.youtube;
  const sameRender = !!sent && sent.renderAt === p.lastRender?.at;
  const main = sendMain ?? (!!p.lastRender && !sameRender);
  const set = (patch: Partial<Draft>) => setDraft((c) => ({ ...c, ...patch }));

  // vídeo longo: três opções de título + thumbnail
  const images = [...covers.map((c) => `preview/${c}`), ...(p.publish?.thumbs.map((t) => t.file) ?? [])];
  const generated = LETTERS.map((_, i) => cleanTitle(p.publish?.titles?.[i] ?? (i === 0 ? (p.publish?.title ?? p.title) : '')));
  const titles = LETTERS.map((_, i) => (!draft.titlesFrom || draft.titlesFrom[i] === generated[i] ? (draft.titles?.[i] ?? generated[i]) : generated[i]));
  const thumbs = LETTERS.map((_, i) => {
    const v = draft.thumbs?.[i];
    return v === '' || (v && images.includes(v)) ? v : (images[i] ?? '');
  });
  const pick = draft.pick ?? 0;
  const description = draft.description ?? fullDescription(p);
  const tags = draft.tags ?? p.publish?.tags.join(', ') ?? '';
  const mode = draft.mode ?? 'schedule';
  const time = draft.time ?? LONG_TIME;
  const videoLink = link ?? (sent ? `https://youtu.be/${sent.videoId}` : (p.fullVideoUrl ?? ''));
  const canCaption = !!st?.captions && (main || (sameRender && !sent?.captions)) && !!p.lastRender?.segments?.length;
  const longAt = at(day, time);

  const shorts = (p.shorts ?? []).map((s, i) => {
    const d = draft.shorts?.[s.id] ?? {};
    const done = !!s.youtube && s.youtube.file === s.file;
    return {
      s,
      done,
      send: !done && (d.send ?? true),
      title: d.title ?? s.title,
      description: d.description ?? s.description,
      tags: d.tags ?? s.tags.join(', '),
      date: d.date || day,
      time: d.time ?? SHORT_TIMES[i] ?? '23:00',
      moved: !!d.date && d.date !== day,
    };
  });
  const setShort = (sid: string, patch: ShortDraft) => setDraft((c) => ({ ...c, shorts: { ...c?.shorts, [sid]: { ...c?.shorts?.[sid], ...patch } } }));
  const chosen = shorts.filter((x) => x.send);
  const tooSoon = (d: Date) => mode === 'schedule' && !(d.getTime() >= Date.now() + 15 * 60_000);
  const nothing = !main && !chosen.length && !(captions && canCaption);

  const saveKeys = async () => {
    setErr('');
    const r = await fetch('/api/youtube', { method: 'POST', body: JSON.stringify(keys), headers: { 'content-type': 'application/json' } });
    if (!r.ok) return setErr(await r.text());
    setKeys({ clientId: '', clientSecret: '' });
    setSt((await r.json()) as Status);
  };
  const send = async () => {
    setErr('');
    if (main && tooSoon(longAt)) return setErr('O horário do vídeo longo já passou ou está a menos de 15 minutos.');
    const late = chosen.find((x) => tooSoon(at(x.date, x.time)));
    if (late) return setErr(`O horário do short "${late.title}" já passou ou está a menos de 15 minutos: mude a hora ou o dia, ou desmarque o short.`);
    const when = (d: Date) => (mode === 'schedule' ? d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : MODES.find((m) => m[0] === mode)![1].toLowerCase());
    const lines = [
      ...(main ? [`Vídeo longo (${when(longAt)}), título ${LETTERS[pick]}: ${titles[pick]}`] : []),
      ...(captions && canCaption ? ['Legenda pt-BR do vídeo longo'] : []),
      ...chosen.map((x) => `Short (${when(at(x.date, x.time))}${x.s.srt && st?.captions ? ', com legenda pt-BR' : ', SEM faixa de legenda'}): ${x.title}`),
    ];
    if (!confirm(`Enviar para o canal ${st?.channel || 'conectado'}?\n\n${lines.join('\n')}`)) return;
    const upload = {
      main,
      title: titles[pick],
      description,
      tags: tags.split(','),
      categoryId: draft.categoryId ?? '1',
      mode,
      publishAt: main && mode === 'schedule' ? longAt.toISOString() : undefined,
      madeForKids: !!draft.kids,
      synthetic: !!draft.synthetic,
      thumb: main ? thumbs[pick] || undefined : undefined,
      captions: captions && canCaption,
      shorts: chosen.map((x) => ({ id: x.s.id, title: x.title, description: x.description, tags: x.tags.split(','), publishAt: mode === 'schedule' ? at(x.date, x.time).toISOString() : undefined })),
      link: videoLink,
      again: main && sameRender,
    };
    const r = await fetch(`/api/projects/${id}/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'youtube', upload }) });
    if (!r.ok) return setErr(await r.text());
    await loadJobs();
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <a href={`/p/${id}/final`} className="btn">← Voltar ao vídeo final</a>
        <h1 className="flex-1 text-lg font-semibold">{p.title} · 4 · Publicar no YouTube</h1>
        <PublishedButton id={id} p={p} onChanged={load} />
      </div>
      {notice && <p className="rounded border border-sky-500/60 bg-sky-500/10 p-2 text-sm">{notice}</p>}

      <section className="space-y-2 rounded-lg border p-3 text-sm">
        <p className="font-medium">Canal {st?.connected ? `conectado: ${st.channel || '(sem nome)'}` : 'não conectado'}</p>
        {st?.connected ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">Desde {new Date(st.connectedAt).toLocaleString('pt-BR')}</span>
            <a className="btn" href={`/api/youtube/auth?de=${id}`}>Conectar de novo</a>
            <button className="btn" onClick={async () => { if (!confirm('Desconectar o canal deste app?')) return; await fetch('/api/youtube', { method: 'DELETE' }); void loadStatus(); }}>Desconectar</button>
          </div>
        ) : (
          <>
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>Em <a className="underline" href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">console.cloud.google.com</a>, crie um projeto.</li>
              <li><a className="underline" href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noreferrer">Ative a “YouTube Data API v3”</a> nesse projeto.</li>
              <li>Em <a className="underline" href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a>, preencha o nome do app e o seu e-mail, com público “Externo”.</li>
              <li>Em “Público-alvo”, clique em <b>Publicar app</b> (status “Em produção”). Em “Teste” a conexão vence a cada 7 dias.</li>
              <li>Em “Clientes”, crie um cliente do tipo <b>Aplicativo da Web</b> e, em “URIs de redirecionamento autorizados”, cole exatamente: <code className="select-all rounded bg-muted px-1">{st?.redirectUri}</code></li>
              <li>Copie o ID do cliente e a chave secreta para os campos abaixo, salve e clique em Conectar canal.</li>
              <li>Na tela do Google, escolha a conta do canal. Se aparecer “O Google não verificou este app”, use Avançado e depois Acessar (o app é seu).</li>
            </ol>
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <input className="field" placeholder="ID do cliente (…apps.googleusercontent.com)" value={keys.clientId} onChange={(e) => setKeys({ ...keys, clientId: e.target.value })} autoComplete="off" />
              <input className="field" type="password" placeholder="Chave secreta do cliente" value={keys.clientSecret} onChange={(e) => setKeys({ ...keys, clientSecret: e.target.value })} autoComplete="off" />
              <button className="btn" disabled={!keys.clientId || !keys.clientSecret} onClick={saveKeys}>Salvar chaves</button>
            </div>
            {st?.hasKeys && (
              <p className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">Chaves salvas ({st.clientId}). Conecte pelo navegador deste computador, em localhost.</span>
                <a className="btn-primary" href={`/api/youtube/auth?de=${id}`}>Conectar canal</a>
              </p>
            )}
          </>
        )}
      </section>

      {st?.connected && !st.captions && (
        <p className="rounded-lg border border-amber-500/60 bg-amber-500/10 p-3 text-sm">
          Para enviar a legenda, o Google precisa de uma permissão a mais: <a className="underline" href={`/api/youtube/auth?de=${id}`}>conecte o canal de novo</a> e aceite.
        </p>
      )}
      {sent && (
        <p className="rounded-lg border border-green-500/60 bg-green-600/10 p-3 text-sm">
          ✔ Vídeo longo enviado em {new Date(sent.at).toLocaleString('pt-BR')} · {sent.publishAt ? `agendado para ${new Date(sent.publishAt).toLocaleString('pt-BR')}` : PRIVACY[sent.privacy]}{sent.captions ? ' · com legenda' : ''} ·{' '}
          <a className="underline" href={`https://studio.youtube.com/video/${sent.videoId}/edit`} target="_blank" rel="noreferrer">abrir no YouTube Studio</a>
          {!sameRender && ' · (o vídeo foi renderizado de novo depois desse envio)'}
          {sent.note && <span className="mt-1 block text-amber-300">{sent.note}</span>}
        </p>
      )}

      <section className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
        <label className="flex items-center gap-2">
          Como vai ao ar
          <select className="field w-auto" value={mode} onChange={(e) => set({ mode: e.target.value })}>
            {MODES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </label>
        {mode === 'schedule' && (
          <label className="flex items-center gap-2">
            Dia (longo e shorts)
            <input type="date" className="field w-auto cursor-pointer" min={dayOf(new Date())} value={day} onClick={openPicker} onChange={(e) => e.target.value && setDay(e.target.value)} />
          </label>
        )}
        {mode === 'schedule' && main && (
          <label className="flex items-center gap-2">
            Hora do vídeo longo
            <input type="time" className="field w-auto cursor-pointer" value={time} onClick={openPicker} onChange={(e) => set({ time: e.target.value })} />
          </label>
        )}
        <label className="flex items-center gap-2">
          Categoria
          <select className="field w-auto" value={draft.categoryId ?? '1'} onChange={(e) => set({ categoryId: e.target.value })}>
            {CATEGORIES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </label>
        <p className="w-full text-xs text-muted-foreground">Sempre enviado como “não inclui promoção paga”. Restrição de idade não é enviada (o vídeo entra sem restrição).</p>
        <label className="flex items-center gap-2"><input type="checkbox" checked={!!draft.kids} onChange={(e) => set({ kids: e.target.checked })} /> É conteúdo para crianças (desmarcado = “não é para crianças”)</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={!!draft.synthetic} onChange={(e) => set({ synthetic: e.target.checked })} /> Usa IA / conteúdo sintético que parece real (desmarcado = “não”)</label>
      </section>

      <section className="space-y-3 rounded-lg border p-3 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex-1 font-semibold">Vídeo longo</h2>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={main} disabled={!p.lastRender} onChange={(e) => setSendMain(e.target.checked)} />
            {sameRender ? 'Enviar de novo (cria um segundo vídeo no canal)' : 'Enviar o vídeo longo'}
          </label>
        </div>
        {!p.lastRender && <p className="text-amber-300">Renderize o vídeo antes de publicar.</p>}
        {main && tooSoon(longAt) && <p className="text-xs text-destructive">Esse horário já passou ou está a menos de 15 minutos.</p>}

        <div className="space-y-1">
          <span className="text-muted-foreground">Suas 3 imagens (as mesmas da tela inicial)</span>
          <CoverBox id={id} covers={covers} onChange={() => void loadCovers()} />
        </div>
        {LETTERS.map((letter, i) => (
          <div key={letter} className={`flex flex-col gap-3 rounded-lg border-2 p-2 sm:flex-row ${pick === i ? 'border-primary' : 'border-border'}`}>
            <div className="w-full shrink-0 space-y-1 sm:w-64">
              {thumbs[i] ? (
                <img src={`/api/file?project=${id}&f=${encodeURIComponent(thumbs[i])}`} alt={`Thumbnail ${letter}`} className="aspect-video w-full rounded bg-muted object-contain" />
              ) : (
                <div className="flex aspect-video w-full items-center justify-center rounded bg-muted text-xs text-muted-foreground">sem thumbnail</div>
              )}
              <select className="field" aria-label={`Imagem da opção ${letter}`} value={thumbs[i]} onChange={(e) => set({ thumbs: thumbs.map((t, k) => (k === i ? e.target.value : t)) })}>
                <option value="">Nenhuma</option>
                {images.map((f, k) => <option key={f} value={f}>Imagem {k + 1}</option>)}
              </select>
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <label className="flex items-center gap-2 font-medium">
                <input type="radio" name="opcao" checked={pick === i} onChange={() => set({ pick: i })} />
                Opção {letter}{pick === i ? ' · vai no envio' : ' · para o teste A/B no Studio'}
              </label>
              <textarea className="field h-16" aria-label={`Título ${letter}`} value={titles[i]} onChange={(e) => set({ titles: titles.map((t, k) => (k === i ? e.target.value : t)), titlesFrom: generated })} />
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className={[...titles[i]].length > 100 ? 'text-destructive' : ''}>{[...titles[i]].length}/100</span>
                <CopyButton text={titles[i]} />
                {thumbs[i].startsWith('preview/') && <a className="btn px-2 py-0.5 text-xs" href={`/api/projects/${id}/preview?download=${encodeURIComponent(thumbs[i].slice(8))}`}>⬇ Baixar imagem</a>}
              </div>
            </div>
          </div>
        ))}
        <p className="rounded border border-amber-500/50 bg-amber-500/10 p-2 text-xs">
          A API do YouTube não cria o teste A/B: o app envia a opção marcada. Depois, no YouTube Studio, abra o vídeo, use “Testar e comparar” e coloque as outras duas (copie o título e baixe a imagem aqui).
        </p>
        {(main || sameRender) && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={captions && canCaption} disabled={!canCaption} onChange={(e) => setCaptions(e.target.checked)} />
            Enviar a legenda em português
            <span className="text-xs text-muted-foreground">
              {sent?.captions && !main ? '(já enviada)' : !st?.captions ? '(conecte o canal de novo para liberar)' : !main ? '(no vídeo já enviado)' : ''}
            </span>
            {p.lastRender?.segments?.length ? <a className="underline" href={`/api/projects/${id}/subs?f=pt`}>baixar .srt</a> : null}
          </label>
        )}
        {main && (
          <>
            <label className="block space-y-1">
              <span className="text-muted-foreground">Descrição</span>
              <textarea className="field h-40" value={description} onChange={(e) => set({ description: e.target.value })} />
            </label>
            <label className="block space-y-1">
              <span className="text-muted-foreground">Tags separadas por vírgula ({tags.length}/500)</span>
              <textarea className="field h-20" value={tags} onChange={(e) => set({ tags: e.target.value })} />
            </label>
          </>
        )}
      </section>

      <section className="space-y-3 rounded-lg border p-3 text-sm">
        <h2 className="font-semibold">Shorts ({chosen.length} de {shorts.length} neste envio)</h2>
        {!shorts.length && <p className="text-muted-foreground">Ainda não há shorts: crie na página do vídeo final.</p>}
        {!main && chosen.length > 0 && (
          <label className="block space-y-1">
            <span className="text-muted-foreground">Link do vídeo completo (entra na descrição de cada short)</span>
            <input className="field" value={videoLink} onChange={(e) => setLink(e.target.value)} />
          </label>
        )}
        {shorts.length > 0 && <p className="text-xs text-muted-foreground">{main ? 'O vídeo longo sobe primeiro, e o link dele entra sozinho no fim da descrição de cada short. ' : ''}Cada short vai com a legenda pt-BR (na imagem e como faixa de legenda). O campo “vídeo relacionado” do short só dá para escolher no YouTube Studio.</p>}
        {shorts.map((x, i) => (
          <div key={x.s.id} className={`flex flex-col gap-3 rounded-lg border p-2 sm:flex-row ${x.send || x.done ? '' : 'opacity-60'}`}>
            <video src={`/api/file?project=${id}&f=${encodeURIComponent(x.s.file)}`} controls preload="metadata" className="aspect-[9/16] w-36 shrink-0 self-center rounded bg-black sm:self-start" />
            <div className="min-w-0 flex-1 space-y-2">
              {!x.done && !x.s.srt && <p className="text-xs text-amber-300">Short feito antes das legendas: renderize de novo na página do vídeo final para ele ir com legenda.</p>}
              <div className="flex flex-wrap items-center gap-3">
                {x.done ? (
                  <span className="text-green-500">✔ Short {i + 1} enviado{x.s.youtube!.publishAt ? ` para ${new Date(x.s.youtube!.publishAt).toLocaleString('pt-BR')}` : ''} · <a className="underline" href={`https://studio.youtube.com/video/${x.s.youtube!.videoId}/edit`} target="_blank" rel="noreferrer">abrir no Studio</a></span>
                ) : (
                  <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={x.send} onChange={(e) => setShort(x.s.id, { send: e.target.checked })} /> Enviar o short {i + 1} ({Math.round(x.s.duration)} s)</label>
                )}
                {!x.done && mode === 'schedule' && (
                  <span className="ml-auto flex items-center gap-2">
                    <input type="date" aria-label={`Dia do short ${i + 1}`} className="field w-auto cursor-pointer" min={dayOf(new Date())} value={x.date} onClick={openPicker} onChange={(e) => setShort(x.s.id, { date: e.target.value })} />
                    <input type="time" aria-label={`Hora do short ${i + 1}`} className="field w-auto cursor-pointer" value={x.time} onClick={openPicker} onChange={(e) => setShort(x.s.id, { time: e.target.value })} />
                    {x.moved && <button className="underline" onClick={() => setShort(x.s.id, { date: '' })}>mesmo dia</button>}
                  </span>
                )}
              </div>
              {x.send && tooSoon(at(x.date, x.time)) && <p className="text-xs text-destructive">Esse horário já passou ou está a menos de 15 minutos.</p>}
              {x.send && main && mode === 'schedule' && at(x.date, x.time) < longAt && <p className="text-xs text-amber-300">Sai antes do vídeo longo: o link só abre quando o longo for ao ar.</p>}
              {!x.done && (
                <>
                  <input className="field" aria-label={`Título do short ${i + 1}`} value={x.title} onChange={(e) => setShort(x.s.id, { title: e.target.value })} />
                  <textarea className="field h-20" aria-label={`Descrição do short ${i + 1}`} value={x.description} onChange={(e) => setShort(x.s.id, { description: e.target.value })} />
                  <input className="field" aria-label={`Tags do short ${i + 1}`} value={x.tags} onChange={(e) => setShort(x.s.id, { tags: e.target.value })} />
                  <p className="break-all text-[11px] text-muted-foreground">No fim entra: {shortDescription('', main ? 'link do vídeo longo deste envio' : videoLink) || '(sem link)'}</p>
                </>
              )}
            </div>
          </div>
        ))}
      </section>

      {err && <p className="text-sm text-destructive">{err}</p>}
      <button className="btn-primary w-full justify-center" disabled={running || !st?.connected || nothing || (main && !titles[pick].trim())} onClick={send}>
        {running ? 'Enviando…' : st?.connected ? `⬆ Enviar ao YouTube${main ? ' o vídeo longo' : ''}${chosen.length ? `${main ? ' +' : ''} ${chosen.length} short(s)` : ''}` : 'Conecte o canal para enviar'}
      </button>
      {job && (
        <div className="space-y-1 text-sm">
          <p className={`break-words ${job.status === 'error' ? 'text-destructive' : ''}`}>{job.pausedAt ? '⏸ Pausado · ' : ''}{job.message} · {Math.round(job.progress * 100)}% {jobEta(job)}</p>
          <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary" style={{ width: `${Math.max(2, job.progress * 100)}%` }} /></div>
          <PauseButton projectId={id} job={job} className="btn mr-2" />
          {running && <button className="btn" onClick={() => fetch(`/api/projects/${id}/jobs?job=${job.id}`, { method: 'DELETE' })}>Cancelar envio</button>}
        </div>
      )}
    </div>
  );
}
