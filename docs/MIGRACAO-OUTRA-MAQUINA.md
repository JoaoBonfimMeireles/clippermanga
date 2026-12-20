# Rodar o Mangá em Vídeo em outra máquina

> Cole este arquivo para a IA da máquina nova. Gerado em 20/12/2026 na máquina original (Windows 11, disco J: exFAT).

## Contexto para a IA

Estou abrindo este projeto em **uma máquina diferente** da que usei até agora. O código vem do GitHub, mas **nem tudo está no Git**.
Antes de mexer em qualquer coisa:

1. Leia `AGENTS.md` (o Next.js desta versão tem mudanças: consulte `node_modules/next/dist/docs/`) e `README.md` (seção "Máquina nova").
2. **Não "conserte" o que parecer faltando** apagando ou recriando. Pergunte-me primeiro: pode ser só dado que ficou na máquina antiga.
3. Não rode `git clean`, `git reset --hard` nem `git checkout -- .` em `projetos/`.

## O que o GitHub traz (e o que não traz)

Repositório do app: `https://github.com/JoaoBonfimMeireles/clippermanga` (branch `main`, tudo enviado na máquina antiga).

**Vem pelo `git clone`:**
- Todo o código: `app/`, `components/`, `lib/`, `scripts/`, `config/app-settings.json`, `.env.example`, docs.
- Vozes: `amostras-voz/`, `voice-samples/`, `projetos/_voices/`.
- Memória e regras: `projetos/_aprendizado.json`, `_coach.json`, `_gestao.json`, `_revisoes.json`, `_perfis/`, `_skills/`, `_series/`.
- De cada projeto (são 57 pastas `projetos/<uuid>/`): só `project.json`, `characters.json`, `page-hashes.json`, `page-notes.json` e `.progress/` leve (`jobs.json`, editlog). Ou seja, **roteiro, notas de leitura, elenco e estado dos jobs vêm; imagens e vídeos não**.

**NÃO vem (está no `.gitignore`):**
- `projetos/<uuid>/pages/` (páginas baixadas), `limpas-v3/`, `videos/`, `backup-*` e qualquer `.mp4/.wav/.mp3`. Um projeto grande tem ~1,4 GB (ex.: `e5172dcf`: vídeos 977 MB, backup 921 MB, limpas 232 MB, páginas 163 MB). O total de todos os projetos é de vários GB.
- `.progress/tts/`, `.progress/segs/`, `.progress/thumbs/` (áudios e miniaturas, refeitos ao rodar de novo).
- `.env` (chaves), `.next/` (build), `node_modules`.
- `projetos/_musicas/`, `_exemplos/`, `_novos.json`, `_preferencias.json`, `_youtube.json` (token do YouTube), `_claude-usage.json`, `_antigravity-usage.json`: **só existem na máquina antiga**.

Consequência: na máquina nova os projetos aparecem na lista com roteiro e notas, mas **sem imagens**. Para editar ou renderizar um projeto, é preciso copiar a pasta dele (ou reimportar o mangá).

## Repositórios e pastas irmãs (precisam estar ao lado)

O app **não tem `npm install` próprio**: usa `node_modules` do monorepo `../videos`. Estrutura esperada:

```
<raiz>/
  clippermanga/     <- este repo  (nome da pasta pode ser outro, o código usa ../videos relativo)
  videos/           <- https://github.com/JoaoBonfimMeireles/Local-AI-Video-Clipper.git   (npm install aqui)
  modelo-recorte/   <- modelo local de recorte (NÃO está no Git)
  teste-limpeza/    <- ferramenta de balões (NÃO está no Git; só usada se for limpar balões)
```

Variáveis para apontar outros caminhos: `VIDEOS_DIR`, `CROP_MODEL_DIR`, `MANGA_BALOES_DIR`/`BALLOON_DIR`, `MANGA_PROJECTS_DIR`, `CLIPPER_ROOT`.

### ATENÇÃO: o repo `videos` tem mudanças não commitadas

Na máquina antiga, `J:\proprio\videos` está com alterações **que o app de mangá usa** e que **não foram para o GitHub**:
- modificados: `packages/ai-providers/src/llm.ts`, `packages/shared/src/index.ts`, `packages/shared/src/types.ts`, `package-lock.json`
- novos (untracked): `packages/ai-providers/src/antigravity-acp.ts`, `packages/shared/src/manga.ts`

Sem isso o app **não compila** na máquina nova. **Faça commit e push do `videos` na máquina antiga antes de clonar** (ou copie esses arquivos à mão). Também no `videos` ficam ignorados `data/` (banco `database.db` com as configurações) e `tools/` (binários).

## Passo a passo na máquina nova

Pré-requisitos: Node 20+ (confirme a versão que o `videos` pede), Git, **FFmpeg** no PATH, **yt-dlp** (músicas; caminho em `YT_DLP_PATH`), Python só se quiser parallax/limpeza de balões (`opencv`, `numpy`, `pillow`, `rembg`). Se o disco novo for NTFS (não exFAT), `npm install` normal funciona.

```powershell
git clone https://github.com/JoaoBonfimMeireles/Local-AI-Video-Clipper.git videos
cd videos; npm install; cd ..
git clone https://github.com/JoaoBonfimMeireles/clippermanga.git clippermanga
cd clippermanga
copy .env.example .env     # preencher chaves (ver abaixo)
npm run settings           # grava config/app-settings.json em ../videos/data/database.db
npm run typecheck
npm run app                # build (pode passar de 10 min) + http://localhost:3100
```

Para desenvolver: `npm run dev` (porta 3100). Feche o servidor antes de `build` (porta 3100 ocupada trava o build).

## O que preencher em `.env`

- `OMNIROUTE_BASE_URL=http://localhost:20128/v1`, `OMNIROUTE_API_KEY`, `OMNIROUTE_MANAGEMENT_KEY`: o **OmniRoute** (gateway de IA, com os modelos grátis) precisa estar instalado e rodando nesta máquina também.
- **Claude como reserva paga** (regra do dono: quando a OmniRoute esgotar, usar Claude automaticamente, sem perguntar): o `claude` CLI precisa estar logado **na conta certa**. Na máquina antiga o token do CLI era da conta `joao.bonfim44`, não da `manhwacapy`: confirme com o dono qual conta usar. `CLAUDE_CONFIG_DIR` / `MANGA_CLAUDE_CONFIG_DIRS` apontam as pastas de config.
- Modelos Antigravity (`MANGA_GEMINI_VISION_MODEL`, `MANGA_CLAUDE_TEXT_MODEL`, `MANGA_OPUS_MODEL`): se não usar Antigravity, os padrões do `.env.example` servem.
- `YT_DLP_PATH`, `YT_DLP_COOKIES_BROWSER` (músicas de fundo).
- YouTube (publicação): `_youtube.json` tem o token e não vem no Git. Reautorize na tela do app se for publicar daqui.

## O que copiar à mão da máquina antiga (pendrive/nuvem)

Marque o que precisar; nada disso está no GitHub:

| Item | Caminho antigo | Para quê |
|---|---|---|
| Pasta de cada projeto que quiser editar/renderizar | `clippermanga\projetos\<uuid>\` (pages, limpas-v3, videos) | imagens e vídeos; sem elas o projeto só tem texto |
| Modelo local de recorte | `J:\proprio\modelo-recorte\` (`modelo.pt`, `modelo-v2.pt`, `base.jsonl`...) | recorte automático; sem ele o app usa a IA (menos preciso) |
| Ferramenta de balões | `J:\proprio\teste-limpeza\` | limpeza/corte de balões |
| Músicas e arquivos soltos | `projetos\_musicas\`, `_exemplos\`, `_preferencias.json`, `_novos.json`, `_youtube.json` | músicas de fundo, preferências, login YouTube |
| `.env` | `clippermanga\.env` | chaves (copie por canal seguro; **nunca** para o Git) |
| Banco do `videos` | `videos\data\database.db` | ou apenas rode `npm run settings` |

Dica: dá para usar `robocopy` com `/E` só nas pastas dos projetos que importam. Os vídeos já renderizados (`projetos\<uuid>\videos\`) só precisam ir se quiser reaproveitá-los.

## Os 57 projetos (pastas `projetos/<uuid>/`)

O prefixo é o início do UUID. Todos têm `project.json` no Git; **imagens/vídeos só na máquina antiga**.

0093d2fd I Became A Married Man in Another World · 089ffff3 solo-swordmaster · 0e6cf0bf My Wife is a Demon Queen · 14b3606a The Painter Who Paints Dungeons (Partes 1 e 2) · 2ac134bb Infinite Evolution Starting from Zero · 2f068130 The Crazy Villain Regains His Sanity · 30de34f5 Return of the First Patriarch · 3377b43c One Day, I Became a Hatchling · 34747798 The Legendary Hero is an Academy Honors Student · 3ec3b102 The Newbie Civil Servant Hunts Villains Before Going Home · 42493e99 Tomb Raider King · 43d6d2f0 Since he is a corrupt immune system... · 44ac87bd Mr. Kim Strikes It Rich with Auto-Hunting · 50440d11 The Painter Who Paints Dungeons parte 2 · 57723357 Solo Swordmaster · 5df5f704 Tomb Raider King (Partes 1 e 2) · 60ab2fd1 The Painter Who Paints Dungeons · 634bee8c Regressing as the Reincarnated Bastard of the Sword Clan · 6e92eda2 The Regressionist and the Blind Saintess · 708c052a Copy Skills with Affinity · 725f13da The Chaebeol's Youngest Son · 748234fe The Ruined World Was Mistaken for a Game · 74d937da Kim Ohjin's Adventures with Strange Animals parte 2 · 7e6e0ab0 Solo Leveling · 80994d98 I have a Golden Palace in the last days · 88ae29f4 Kim Ohjin's Adventures with Strange Animals · 8d163edf The Regressed Sword Saint's Magic Theory · 8dbf0cfd The Tale Of The Skeleton Messenger · 8fbd5362 Tomb Raider King parte 2 · 94871ddc Is It Bad That the Main Character's a Roleplayer? · 951ad47c BACKUP Mansion · 98d95a4d Warden of the Demonesses · 9a72452a Surviving the Game as a Barbarian · a29645ed Earthen Keyboard Immortal · a4825d22 Diamond Indestructible Stronghold Master · a4997582 Lord of Summons! Sudden Mutation · a7d84f77 Barbarian's Adventure in a Fantasy World · a82d326d I Became the Master of the Weakest Demon King · ab03726c The Investor Who Sees the Future · b2cc07a2 Contract Killer Enrollment · b6efa0fa Full-Time Awakening · b8f14fc1 The God of Ad-Libs · c9325181 Kidnapped Dragons · cc97a93d Goblin Corporation · cca8d30f World-Saving is a Skill · d71847a9 Release That Witch · dbee699f Sovereign of a Hundred Blades · dc709f65 Global Game: I Can Amplify Everything by a Hundred Times · dfa7ca2a The Regressed Son of a Duke is an Assassin · e0aa473f BACKUP Mansion parte 2 · **e5172dcf I have a Mansion in the Post-Apocalyptic World (principal)** · f43c3d0f Heavenly Grand Archive's Young Master · f5b26a41 My Relaxing Academy Convenience Store · f9a36216 I'm Really Not A Supervillain · fbd4a5ba The Demon King Overrun by Heroes · fdf69341 The Genius Wants to be Ordinary · fe453a07 SSS Grade Saint Knight

Observações:
- `951ad47c` e `e0aa473f` são backups do Mansion; o principal é o `e5172dcf`.
- Mr. Kim (`44ac87bd`) e Duke (`dfa7ca2a`) estavam travados antes do retreino/edit (ver notas do dono).
- Há pastas irmãs de backup na máquina antiga (`clippermanga-backup-*`, `backups_manga_*`): não são necessárias.

## Regras do dono que a IA deve respeitar (resumo)

- Crops preenchem a altura da tela, nunca <30% da largura (meta 40%), esticar ≤1,4, nunca zoom <1.
- Rodapés/créditos/anúncios de scan nunca viram recorte. Capa de capítulo nunca vira cena nem narração.
- Nenhum conteúdo se repete na narração. Shorts de 20-40 s (máx. 45), nunca cortados abruptamente.
- Validação não reescreve texto, só imagens/cortes.
- Exemplos de prompt nunca usam nomes reais de obras.
- Se a OmniRoute esgotar, usar Claude automaticamente (sem perguntar).

## Checagem final

1. `npm run typecheck` passa.
2. `node ../videos/node_modules/tsx/dist/cli.mjs scripts/selftest.ts` passa (testes locais, sem IA).
3. http://localhost:3100 abre e lista os 57 projetos.
4. Abra um projeto cuja pasta foi copiada e confira que as páginas aparecem.
