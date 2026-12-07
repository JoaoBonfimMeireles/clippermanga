# Análise dos repositórios de exemplo para o clippermanga

Data: 07/12/2026. Escopo: 23 repositórios (o pedido dizia 24) em `J:\proprio\codigos de exemplo` + 19 ferramentas citadas e não baixadas.
Nenhum código foi alterado, nada foi instalado, baixado ou executado (fora leitura de arquivos, `git log` e consultas
públicas às APIs do GitHub, PyPI e Hugging Face para licença e data). Nenhuma chamada de IA paga foi feita.

**Legenda de confiança**
- **[lido]**: verifiquei lendo o código ou a documentação (local ou online).
- **[suposição]**: inferência minha, não confirmada. Precisa de teste antes de virar decisão.

---

## 1. O que o clippermanga já faz (para não sugerir o que existe)

Lido no código, por etapa:

| Etapa | Arquivos | Como funciona hoje [lido] |
|---|---|---|
| Leitura das páginas | `lib/page-notes.ts` | IA de visão vê cada página **uma vez** (mosaico de várias páginas, 768 px, P&B, tier `small`) e devolve eventos, falas traduzidas, personagens e **quadros com caixa** (`box`, `focus` raro, `kind`, `impact` 1–10, `rotate`). Cache em disco. Quem fala é decidido pela IA pelo rabicho do balão (prompt `NOTES_SYSTEM`). |
| Emenda de webtoon | `lib/stitch.ts`, `lib/snap-panels.ts` | Corta só em faixa lisa (pixels, sem IA); encosta bordas dos quadros da IA na faixa lisa mais próxima. |
| Edição | `lib/autoedit.ts`, `lib/restyle.ts` | Só texto: escolhe quadros pelo número, `motion` (zoom-in padrão, zoom-out, pan), `fit`, `impact` → duração (`durationForImpact`). |
| Encaixe e balões | `lib/panel-detect.ts`, `lib/frame-pass.ts`, `lib/crop-enforce.ts` | Faixas de quadro por "cor de papel" (tecla A/Z), `autoFrame`; `trimToArt2` tira balão/branco das bordas por pixels claros + morfologia; janela "mais forte" por `windowScore` (traço vs. balão). IA (tier small) confere o encaixe em lotes de 6. |
| Piso de recorte | `lib/crop-quality.ts`, `lib/crop-enforce.ts` | Altura cheia, ≥30% (meta 40%), esticar ≤1,4, nunca zoom <1. **Calculado para 16:9.** |
| Modelo local | `lib/local-model.ts` + `J:\proprio\modelo-recorte\{treinar,aplicar}.py` | ResNet34 de 5 canais (RGB + máscara da caixa da IA + coordenada y) que **regride a correção** da caixa da IA (saída = caixa + delta). Ajuste fino por projeto com ≥20 correções. Medido: 70% "perto" (IoU≥0,8) em obras conhecidas, 55% em obra nova; meta 80–90%. Depois, retoque com IA (`lib/crop-touch.ts`, 12 partes por chamada) só nos recortes alterados/estreitos/com dúvida. |
| Câmera | `lib/camera.ts`, `lib/render.ts` | Zoom leve de 7% (`PUSH`) **centrado na tela**, pan em "cover", continuidade de movimento quando a mesma imagem se repete (`continuityMap`), tela em 2× antes do `zoompan` (sem tremido). |
| Roteiro | `lib/script.ts`, `lib/narrator.ts`, `lib/condense.ts`, `lib/parts.ts` | 1ª pessoa do protagonista, contexto por capítulo (~35 palavras), lotes de 8 (14 no Claude), revisão de texto pelo gestor (`lib/review.ts`), condensação até +20% do alvo, ganchos de parte. |
| Voz | `lib/voice.ts`, `lib/voices.ts`, `lib/speech-polish.ts` | edge-tts (grátis, `rate`/`pitch` fixos por voz), Gemini TTS (com `style` em texto), OmniRoute. Volume parelho por EBU R128. |
| Trilha | `lib/bgm.ts` | Ducking com `sidechaincompress`, fades. |
| Shorts | `lib/shorts-director.ts`, `lib/shorts.ts`, `lib/vertical.ts`, `lib/visual-review.ts` | Uma chamada (Haiku) lê a linha do tempo inteira (`índice | segundos | impacto | fala`), planeja cut/narrated, `normalizePlan` descarta fora de 20–45 s ou sem fecho, até 3 tentativas; Opus revisa 6 quadros do short pronto. **Vertical = `toVertical`: o foco horizontal entra em `contain` com `autoFill` (esticar ≤1,15, zoom ≤1,15).** |
| Custo | `lib/llm.ts`, `lib/ai-meter.ts`, `lib/checkpoint.ts`, `AUDITORIA.md` | Grátis (OmniRoute) primeiro, Claude como reserva; checkpoint por etapa. A auditoria já mediu: validação gasta ~1.345 tokens de saída para ~40 úteis (raciocínio do Haiku). |

**Lacunas que os repositórios ajudam a fechar** [lido no código; efeito visual não renderizado por mim]:
1. **Shorts verticais não preenchem a altura com quadros largos.** `lib/vertical.ts:14-23` usa `autoFill` com aspecto 9:16; um quadro 16:9 em `contain` com zoom 1,15 ocupa ~36% da altura, o resto é fundo desfocado. O piso de `crop-enforce.ts` (linha 328: "recorte nunca mais largo que 16:9") é para a tela horizontal e não roda no `toVertical`. Isso contraria a regra "recortes preenchem a altura da tela" no formato dos Shorts.
2. **As caixas dos quadros vêm do LLM de visão** (mosaico, `page-notes.ts:983`) e depois são consertadas por pixels, IA de conferência e modelo local. Não há detector local de quadros/balões treinado.
3. **O zoom da câmera vai sempre para o centro** (`camera.ts:116-118`), não para o rosto/sujeito.
4. **O Diretor de Shorts escolhe às cegas de imagem**: recebe só impacto e fala; nada de tamanho do quadro, personagens, tipo (`kind`) ou fronteira de cena; os rejeitados custam nova chamada.
5. **A ficha de personagens é só texto** (`characters.json`, `inheritCast` em `page-notes.ts`), sem imagem de referência.

---

## 2. Repositórios locais

A pasta tem **23** subpastas, não 24 (contei com `ls`): a lista do pedido cita 23 nomes e todos estão lá. Se havia um 24º repositório, ele não foi baixado.

Utilidade: **Alta** = vale integrar ou portar; **Média** = vale aprender/copiar ideia ou prompt; **Baixa** = referência; **Nenhuma**.
Tipo do que reaproveitar: ideia · prompt · algoritmo · código · modelo · dataset.

| Repositório | O que faz [lido] | Licença [lido] | Manutenção (último commit local) | Qualidade | O que reaproveitar (tipo) | Utilidade |
|---|---|---|---|---|---|---|
| **magi** (v1/v2/v3) | Detecta quadros, balões, personagens; associa fala→personagem; OCR; v2 nomeia personagens no capítulo com banco de imagens (`do_chapter_wide_prediction` + `character_bank`) | Repo só tem README; **modelos e datasets "for academic research purposes only"** | 27/06/2025; pesos no HF (magiv2 atualizado 03/2025) | Paper sólido (CVPR/ACCV); README curto, código no HF (`trust_remote_code`) | Modelo (quadros + personagens + associação de falas); ideia de banco de personagens por imagem | **Alta** (com ressalva de licença) |
| **comic-text-detector** | Detecção de blocos de texto/balões (YOLOv5 + DBNet + segmentação) | GPL-3.0 | 13/08/2023 | Bom, `inference.py` direto; pesos no release do manga-image-translator | Modelo (máscara de texto) para "balão não é prioridade" | **Média** |
| **Manga-Panel-Extractor** (pvnieo) | Painéis por contorno OpenCV + apagar texto com CRAFT | Apache-2.0 | 04/04/2023 (upstream: push 12/2023) | Simples, pouco robusto | Algoritmo de contornos (já coberto por `panel-detect.ts`) | Baixa |
| **DeepPanel** | Segmentação de painéis (U-Net pequeno, Keras/TF) para mobile | Apache-2.0 | 29/09/2021, parado | Dataset privado; TF antigo | Ideia de máscara 3 classes (fundo/borda/conteúdo) | Baixa |
| **kumiko** | Painéis por contornos OpenCV, ordem de leitura, JSON por livro | **AGPL-3.0** | 22/12/2024 | Bom e testado em comics ocidentais; não faz quadro sem moldura | Algoritmo de ordem de leitura e junção de painéis | Baixa |
| **comics_ocr** | OCR fim a fim de balões (MMOCR: FCENet + MASTER) | MIT (código); checkpoints em comics_text_plus | 10/07/2023 | Dependência MMOCR pesada | Nada que o LLM já não faça | Nenhuma |
| **Re-Verse** | Benchmark de compreensão de mangá por VLM (ICCV 2025 workshop) | Sem LICENSE no repo; dataset sob pedido | 16/05/2026 | Código quase todo "TODO" | Ideia: tarefas "próxima página/página intermediária" para medir se o roteiro entende o enredo | Baixa |
| **ComicScene154** | Dataset de cenas + segmentação de cenas por LLM | Sem LICENSE; comics de domínio público | 18/02/2025 | Prompts claros (`Prompts/ScenePrompt.txt`) | **Prompt**: arcos com a gramática narrativa de Cohn (Establisher → Initial → Peak → Release) e hierarquia arco/sub-cena/arco maior | **Média** |
| **ManRad** | Lê mangá em voz alta: OCR, detecção de lacunas, TTS (Fish Speech etc.), vídeo | **CC BY-NC-SA 4.0** | 18/04/2025 | "spaghetti code" (palavras do autor) | Ideia de medir lacunas entre imagens; nada além do que `stitch.ts` faz | Baixa |
| **OpenManga** | Estúdio que *gera* quadrinho/vídeo com IA; Ken Burns, Shorts, Kokoro local | Apache-2.0 | 05/12/2026, muito ativo | Ótima documentação (`docs/VIDEO_EXPORT_REFERENCE.md`) | **Algoritmo**: zoom ancorado no foco (`focusInCrop`), alternar movimento quando o anterior foi igual (`resolveMotions`), supersample 3×; **ideia**: relatório de cobertura da história (partes omitidas/repetidas), dicionário de pronúncia no perfil do canal | **Média** |
| **zeroshot-speaker-prediction** | Identifica personagem e quem fala com LLM + classificador de imagem iterativo | MIT; usa Manga109 (só acadêmico) | 05/09/2024 | Código de paper, OpenAI | Ideia de iterar texto↔imagem para nomes; prompts em YAML | Baixa |
| **manga-reader** | Recap com GPT Vision + ElevenLabs; citações `[^i]` ligam frase→imagem | MIT | 22/05/2025 | Simples, prompts verbosos | Prompt "chain of density" (resumo corrido que incorpora capítulo novo sem crescer); citação frase→imagem | Baixa (o clippermanga já é bem mais completo) |
| **acmp** | Mangá → vídeo 9:16: painéis (OpenCV ou YOLOv8n), análise de cena por Claude, Ken Burns/parallax/Wan | MIT | 20/06/2026 | Bem organizado, testes, benchmark de detector | Algoritmo de painel em rolagem vertical (`detect_panels_vertical_scroll`); escolha de movimento por geometria (`engine.select_animation_type`); **o Ken Burns é centrado (0,5; 0,5)**, pior que o do clippermanga | Baixa |
| **smartcrop.js** (fork KeyTetra; upstream jwagner) | Melhor recorte de tamanho fixo: bordas (Laplace) + pele + saturação + janela deslizante + peso de centro | MIT | 16/03/2024 | Pequeno, ~100% de cobertura de testes, roda em Node | **Código/algoritmo** portável direto em TS para o recorte 9:16 dentro do quadro, com "boost" vindo de detector | **Alta** |
| **pyimgsaliency** | Saliência clássica (MBD, RBD, FT) | Apache-2.0 (MBD tem restrição de patente/uso citada no README) | 25/11/2019, parado | Pequeno, NumPy | Algoritmo (MBD/FT) — fácil de portar, mas feito para fotos | Baixa |
| **SAM-LSTM-RESNET** | Mapa de saliência (fixação do olhar, SALICON) + recorte "Descent from Hilltop" | MIT | 06/11/2023 | TF 2.9, só GPU, instalação lenta | Ideia do recorte a partir do mapa; modelo treinado em fotos | Baixa |
| **SMILER** | Coleção de ~30 modelos de saliência (Docker/Matlab) | "All rights reserved" no COPYRIGHT; código de cada modelo com licença própria | 25/11/2022 | Bancada de pesquisa, pesada | Só para comparar saliências em lote | Nenhuma |
| **Vertigo** | App PyQt6 de reframe 9:16 para vídeo: MediaPipe face + suavização por cena, PySceneDetect | MIT (deps opcionais AGPL/NC) | 13/09/2026 | Muito polido | Ideia: keyframes suavizados que nunca cruzam corte; zonas seguras de UI dos Shorts | Baixa |
| **comfyui-smart-portrait-crop** | Janela 9:16 que segue o sujeito em vídeo (YOLO, saliência por movimento/detalhe, máscara) | MIT (YOLO opcional AGPL) | 28/11/2026 | Script único (~8 KB no standalone) | Algoritmo de câmera com **zona morta + suavização** (`deadzone 0.12`, `smoothing 0.85`) e modo `use_mask` | Média (para pan entre dois sujeitos no mesmo quadro) |
| **PySceneDetect** | Limites de plano em vídeo | BSD-3-Clause | 05/12/2026, ativo | Excelente | Nada: o clippermanga já sabe onde cada imagem começa (`lastRender.segments`) | Nenhuma |
| **TransNetV2** | Limites de plano por rede neural | MIT | 28/07/2021 | Bom | Idem | Nenhuma |
| **openshorts** | Cortes 9:16 de vídeos longos (Gemini), tracking de rosto, hooks, punch-in | MIT | 06/12/2026, muito ativo | Código de produção com medições reais nos comentários | **Algoritmo**: seleção em 2 passes (janelas pontuadas → shortlist → passe detalhado, `clip_selection.py`); **punch-in** curto nos beats (`punch_in.py`: "rápido entra, segura, sai devagar", ≤15%); posição do texto do gancho evitando rostos (`hook_placement.py`) | **Média** |
| **Accessible-Manga-Reader** | Mangá → texto para leitor de tela; banco de personagens com **fotos de referência recortadas do próprio livro**; Kokoro local | **GPL-3.0** | 15/11/2026, ativo | Muito cuidadoso, testes | **Ideia + prompt** (`core/capture.py`): pedir uma vez as caixas dos personagens nomeados, recortar localmente e mandar 1 imagem por personagem nas próximas chamadas. O autor mediu **70% de falante certo com fotos contra 15–62% sem** [lido no docstring; não reproduzido] | **Média/Alta** |

Observações de licença para **uso pessoal sem distribuição** (não é parecer jurídico):
- GPL-3.0 / AGPL-3.0 (comic-text-detector, kumiko, manga-image-translator, MangoTL, Accessible-Manga-Reader, Comic-Panel-Extractor do ehsanx): obrigações só aparecem ao **distribuir** (GPL) ou **oferecer como serviço de rede a terceiros** (AGPL). Rodar localmente para estudo é permitido. Copiar código delas para o clippermanga "contaminaria" o projeto só se um dia ele for distribuído; prefira chamar como processo separado.
- CC BY-NC / "academic research only" (ManRad, pesos do MAGI, Manga109, modelos treinados em Manga109): uso não comercial. Seu caso (estudo pessoal) se encaixa, **mas** os vídeos vão para um canal do YouTube ("Capy Manhwa", com envio real confirmado na memória). Se o canal for monetizado, usar modelos "research only" para produzir o vídeo é zona cinzenta. **Decisão sua.**
- Pesos de YOLO da Ultralytics: AGPL-3.0.

---

## 3. Ferramentas citadas e não baixadas (19)

Verificadas pelas APIs públicas do GitHub/PyPI/Hugging Face e README online em 07/12/2026 [lido], salvo indicação.

| Ferramenta | Repositório oficial confirmado | Licença | Última atualização | O que é | Faz sentido? |
|---|---|---|---|---|---|
| **pyautoflip** | github.com/AhmedHisham1/pyautoflip (PyPI 0.2.1) | MIT | push 15/11/2026 (PyPI 03/2026); 24★ | Reimplementação Python do AutoFlip: rosto/objeto + saliência (UNISAL), divide a tela quando 2 sujeitos estão longe | **Para vídeo**, não para imagem parada. A ideia de "split" (dois sujeitos empilhados no 9:16) serve para quadros largos de diálogo. Baixa–média. |
| **AutoFlip** (Google) | dentro de github.com/google-ai-edge/mediapipe | Apache-2.0 | O repo MediaPipe é ativo, mas o README do pyautoflip diz que **o AutoFlip não é mais suportado** [lido no README do pyautoflip; não confirmei no MediaPipe] | Grafo C++ de reframe por saliência | Não: build C++/Bazel no Windows, abandonado. Aprender só o conceito de "sinais obrigatórios vs. desejáveis". |
| **AutoCrop-Vertical** | github.com/kamilstanuch/Autocrop-vertical (SourceForge é espelho) | **Sem licença declarada** (API do GitHub: none) | push 15/02/2026; 482★ | YOLOv8 + PySceneDetect: por cena, decide recortar no sujeito ou letterbox | Ideia útil ("recortar ou letterbox por cena" = "janela 9:16 ou pan"); código sem licença e com YOLO AGPL. Baixa. |
| **comicvid** | github.com/chfr19820610-cell/comicvid (PyPI 0.1.0) | Apache-2.0 | 19/07/2026; 0★ | Ken Burns + ASS + sincronia de áudio | Nada além do que `render.ts` já faz. Nenhuma. |
| **burns** | github.com/thorwhalen/burns (redireciona para reeleehq/burns) | MIT | 30/11/2026 | Biblioteca de caminhos Ken Burns ("push", "drift"), backends Pillow/FFmpeg | Só referência de curvas; o clippermanga já tem `ease`/`panK`. Baixa. |
| **still-motion** | github.com/tomastimelock/still-motion (PyPI 0.1.2) | MIT (GitHub); PyPI sem licença | **Arquivado** (push 22/05/2026) | Ken Burns + overlays | Não. |
| **Comic Panel Extractor (ehsanx)** | github.com/ehsanx/Comic-Panel-Extractor | GPL-3.0 | 02/03/2026; 3★ | OpenCV clássico, reempacota CBZ | Não: mesma família do `panel-detect.ts`. |
| **panelizer** (hummat) | github.com/hummat/panelizer | MIT | 01/08/2026; 7★ | Leitor painel a painel com detecção + **correção humana** + PWA | Ideia do fluxo "detecção + override manual salvo"; o clippermanga já tem. Baixa. |
| **MangoTL** | github.com/gpdir16/MangoTL | AGPL-3.0 | 26/11/2026; 12★ | Extensão de navegador + servidor local de tradução | Não (tradução de imagem; o clippermanga traduz por texto). |
| **comic-translate** (ogkalu2) | github.com/ogkalu2/comic-translate | Apache-2.0 | 09/11/2026; 3.030★ | Tradutor; usa o detector **ogkalu/comic-text-and-bubble-detector** (RT-DETR-v2, 11 mil páginas de mangá/webtoon/ocidental) | **O detector é o valor**: Apache-2.0 no HF [lido], balões e texto, inclusive webtoon. Média–alta. |
| **manga-image-translator** (zyddnys) | github.com/zyddnys/manga-image-translator | GPL-3.0 | 18/11/2026; 10,7 mil★ | Tradutor completo; fonte dos pesos do comic-text-detector | Só como fonte de modelo de texto. Média. |
| **manga109api** | github.com/manga109/manga109api | MIT (API); **dataset Manga109 só acadêmico, mediante pedido** | 04/03/2022 | Leitor das anotações do Manga109 | Só se for treinar/medir detector. Baixa. |
| **comics_text_plus** | github.com/gsoykan/comics_text_plus | Sem licença declarada | 10/07/2023 | Dataset/benchmark de texto em comics ocidentais | Não. |
| **Tanosh** | Não existe com esse nome. O mais próximo é **Tanoshi**, leitor de mangá auto-hospedado em Rust (github.com/luigi311/tanoshi, MIT, ativo 07/12/2026) [lido via busca + API] | — | — | Leitor | Não tem relação com o pipeline. **Confirme se era outro projeto.** |
| **MangaTranslator** (meangrinch) | github.com/meangrinch/MangaTranslator | Apache-2.0 (app) | 07/12/2026; 388★ | Tradutor; usa **RF-DETR-Seg 2XL "Comic Layout"** (classes: `speech_bubble`, `narration_block`, `sfx_text`, **`frame`**), treinado em ~30 mil páginas de mangá, webtoon/manhwa, manhua e ocidental, com ONNX | **O modelo é o achado mais útil da lista**: quadros + balões + caixas de narração + SFX num único detector local. Licença do modelo no HF: **"other"**, treinado com dados derivados de Manga109 [lido no card] → tratar como não comercial. Alta. |
| **Mangaka** (Tomixbo) | github.com/Tomixbo/Mangaka | Sem licença | 20/01/2025; 2★ | App Django: extrai painéis, narra e gera vídeo | Não (protótipo). |
| **manga-panel-extractor** (pvnieo) | já está na pasta | Apache-2.0 | upstream 02/12/2023 | — | Ver tabela local. |
| **autocrop** (leblancfg) | github.com/leblancfg/autocrop (PyPI 2.0.0, 19/10/2026) | BSD-2-Clause (arquivo LICENSE; API mostra "NOASSERTION") | 19/10/2026; 679★ | Recorte centrado em rosto real (OpenCV/Haar), em lote | Rostos de foto; em arte de mangá, detecção Haar é fraca [suposição]. Baixa. |

---

## 4. Enquadramento: saliência × detecção × rastreamento

O problema do clippermanga não é "achar o sujeito num vídeo" e sim "achar, numa **imagem parada**, a área da cena narrada e fazê-la caber na tela". Por isso:

| Abordagem | Repos | Roda local sem API? | Em TS dentro do app? | Serve para mangá? |
|---|---|---|---|---|
| Saliência clássica (bordas, cor, contraste) | smartcrop.js, pyimgsaliency (MBD/FT/RBD) | Sim, CPU | **smartcrop.js: sim, é JS/MIT**; MBD/FT: portável em ~200 linhas [suposição de tamanho] | Parcial: em P&B o canal de "pele" e "saturação" quase não ajuda; o sinal de bordas puxa para **balão e texto** (muito contraste). Só funciona bem com **penalidade de balão** e **boost de personagem** vindos de um detector. |
| Saliência aprendida (fixação do olhar) | SAM-LSTM-RESNET, SMILER, UNISAL (pyautoflip) | Sim, com GPU; TF/Matlab pesados | Não | Treinadas em fotos (SALICON). Tendem a marcar rostos e texto [suposição]. Não vale o peso. |
| Detecção de layout (quadro, balão, texto, SFX) | RF-DETR-Seg Comic Layout, comic-text-and-bubble-detector, MAGI, comic-text-detector | Sim (ONNX/PyTorch, GPU do dono já usada pelo modelo local) | ONNX poderia rodar em Node com `onnxruntime-node` [suposição; não testado], mas o caminho natural é o **venv do `modelo-recorte`**, que já é chamado por `spawn` | **Sim, é treinado em mangá/webtoon.** |
| Detecção de personagem/rosto | MAGI (personagens), detectores de rosto anime [não avaliados], YOLO genérico | Sim | Não | MAGI sim; YOLO COCO "person" em desenho é fraco [suposição]. |
| Rastreamento entre quadros | Vertigo, comfyui-smart-portrait-crop, AutoCrop-Vertical, pyautoflip | Sim | A **suavização** (zona morta + amortecimento) é porta trivial em TS | Só faz sentido dentro de **um** quadro largo com pan entre dois sujeitos, ou na continuidade da mesma imagem em partes seguidas (que `continuityMap` já resolve). Rastreamento de vídeo propriamente dito não se aplica. |
| Limites de plano | PySceneDetect, TransNetV2 | Sim | — | Não: os limites já são conhecidos (uma imagem por parte). |

**Conclusão**: a peça que falta é um **detector de layout local** (quadro + balão + texto). Com ele, a escolha do recorte vira geometria em TS (smartcrop-like com boost/penalidade), sem novo serviço: o detector roda uma vez por página no mesmo processo Python do modelo local e grava as caixas em cache (como `page-notes.json`).

---

## 5. Melhorias priorizadas

Esforço: B/M/A. Impacto no custo de API: ↓ reduz, = neutro, ↑ aumenta.

### 1. Detector local de layout por página (quadros, balões, narração, SFX)
- **Problema**: caixas de quadro vêm do LLM no mosaico e precisam de 3 consertos depois (snap por pixels, conferência por IA, modelo local); a remoção de balão é heurística de pixels claros (`trimToArt2`, calibrada a IoU 0,74).
- **Evidência**: `lib/page-notes.ts:70-81, 983-989` (prompt pede `box` por quadro, até 8 por página), `lib/frame-pass.ts` (IA tier small em lotes de 6 conferindo encaixe), `lib/crop-enforce.ts:33-40, 135-200`, `lib/local-model.ts` (55% "perto" em obra nova).
- **O que usar**: RF-DETR-Seg Comic Layout (meangrinch, HF, ONNX, classes `frame`/`speech_bubble`/`narration_block`/`sfx_text`) como primeira opção; comic-text-and-bubble-detector (ogkalu, **Apache-2.0**) como alternativa com licença limpa para balões; MAGI v2 se quiser também personagens.
- **Como entra**: um `detectar.py` no venv do `modelo-recorte` (mesmo padrão de `aplicar.py`: entrada/saída JSON, linhas `PROGRESSO`), resultado em `<projeto>/layout.json` por hash de página (`page-hashes.json` já existe). Usos: (a) `snapPanelEdges`/`autoFrame` encostam na caixa `frame` mais próxima; (b) `trimToArt` passa a usar a máscara de balão real; (c) **2 canais extras de entrada** no modelo local (máscara de balão, máscara de quadro), o que deve ajudar a generalizar para obra nova [suposição, medir].
- **Esforço**: M (inferência + cache + 3 pontos de uso). **Risco**: médio — modelo 2XL pode ser lento em GPU modesta [suposição]; licença "other". Mitigação: começar só como sinal auxiliar, nunca substituindo a caixa da IA sem medição.
- **Custo de API**: ↓ moderado. Com quadros detectados localmente dá para (fase 2) desenhar os números dos quadros no mosaico e pedir ao LLM só "qual quadro" + `what/kind/impact`, sem coordenadas: menos tokens de saída e sem erro de coordenada. Menos dúvidas → menos chamadas no `frame-pass` e no `crop-touch`.
- **Como medir**: `scripts/crop-report.ts` e o `comparar.py` do modelo-recorte: % de recortes "perto" (IoU≥0,8) dos ajustes do dono em obra **nova**, antes e depois; nº de chamadas de `frame-pass` + `crop-touch` por capítulo; nº de dúvidas geradas.

### 2. Reenquadramento vertical dos Shorts (preencher a altura 9:16)
- **Problema**: quadro largo vira faixa no meio do short com fundo desfocado; contraria "recorte preenche a altura".
- **Evidência**: `lib/vertical.ts:14-23` (`autoFill(…, 9/16)`, esticar ≤1,15, `fit: 'contain'`); `crop-enforce.ts:328` mede o piso para 16:9; `lib/shorts.ts:96-97` aplica `toVertical` sem nenhum piso vertical.
- **O que usar**: algoritmo do **smartcrop.js** (MIT, JS) portado/adaptado para `lib/vertical.ts`: janela com proporção 9:16 (ou até 9:16×1,4 com o esticar permitido) dentro do quadro, pontuada por **detalhe/traço** (Laplace), **boost** dos personagens/rostos (do detector da melhoria 1 ou, sem ele, do `focus` que a leitura já devolve em quadros 8+) e **penalidade de balão/texto**. Quando dois sujeitos ficam longe (diálogo): **pan** de um a outro com zona morta e suavização (comfyui-smart-portrait-crop) ou empilhar os dois (ideia do pyautoflip "split"). Regras do dono continuam: esticar ≤1,4, nunca zoom <1, nunca rodapé de scan (`avoidAds`).
- **Esforço**: M (TS puro, reaproveita `grayRows`/`windowScore`). **Risco**: baixo–médio — cortar a "cena inteira" que o dono queria; por isso o recorte vertical deve ser **proposta editável** no modal de short (`renderOneShort` já aceita `frames` por parte).
- **Custo de API**: = (tudo local). Pode **reduzir re-renders** pedidos pela revisão visual do Opus (`visual-review.ts`).
- **Como medir**: novo relatório no estilo `crop-report.ts` para o formato vertical: % de partes do short com altura cheia (meta 100% ou pan); % de partes reprovadas pelo Opus por "recorte ruim"; quantas vezes você mexe no enquadramento do short no modal.

### 3. Pré-seleção local de janelas para os Shorts + arco Cohn
- **Problema**: o Diretor recebe a linha do tempo inteira só com impacto e fala; os planos fora de 20–45 s ou sem fecho são descartados e custam novas chamadas (até 3); o modelo não vê tamanho do quadro, tipo nem personagem.
- **Evidência**: `lib/shorts-director.ts:165` (linha = `índice | segundos | impacto | fala`), `:179-215` (laço de até 3 tentativas, 8000×t tokens), `normalizePlan` descarta por duração/fecho.
- **O que usar**: o passe duplo do **openshorts** (`clip_selection.py`: janelas pontuadas → shortlist → passe detalhado) e a gramática de **Cohn** do **ComicScene154** (Establisher/Initial/Peak/Release). Em TS: gerar todas as janelas contíguas de 20–40 s (já se sabe a duração real de cada parte por `durationsOf`), pontuar com `impacto` máximo e médio, densidade de fala (palavras/s), `kind` action/reaction, área do quadro, presença do protagonista (nomes da leitura), e **não cruzar mudança de capítulo/cena** sem ponte; mandar ao LLM só as ~10–15 melhores, já com a duração somada, e pedir que marque E-I-P-R em cada short (o "Peak" vira a abertura com impacto).
- **Esforço**: B–M. **Risco**: baixo; a regra "replanejar em vez de cortar" continua (janelas já nascem dentro de 20–40 s, então o descarte fica raro).
- **Custo de API**: ↓ prompt menor (shortlist em vez da história inteira) e menos tentativas.
- **Como medir**: log do job: nº de shorts recusados por plano e nº de chamadas por lote de 5 (hoje até 3); tokens de entrada da chamada; nota do Opus (`reviewShortVisual`) aprovado/reprovado; e sua nota de 1–5 por short.

### 4. Zoom ancorado no sujeito e variação de movimento
- **Problema**: o zoom leve aproxima sempre do centro do recorte; vários zoom-in seguidos ficam iguais.
- **Evidência**: `lib/camera.ts:116-118` (câmera centrada), `autoedit.ts:68` ("zoom-in o padrão"); OpenManga `docs/VIDEO_EXPORT_REFERENCE.md` linhas 256-272 (`focusInCrop`, `resolveMotions`).
- **O que usar**: ponto focal = centro do `focus` da leitura, do personagem detectado ou do pico do score smartcrop; `frameAt` desloca a janela da câmera para ele, limitado à sobra. Se a parte anterior teve o mesmo movimento, alternar (pan curto em direção ao foco). Nos Shorts, **punch-in** rápido nos picos (openshorts `punch_in.py`, ≤15%, entra rápido/segura/sai devagar).
- **Esforço**: B (TS, `camera.ts` é compartilhado entre prévia e render: a prévia acompanha sozinha). **Risco**: baixo; nunca zoom <1 continua valendo.
- **Custo de API**: =.
- **Como medir**: avaliação cega sua em 20 partes (antes × depois, 1–5); nenhuma regressão no `selftest.ts`.

### 5. Ficha de personagens com imagem de referência
- **Problema**: nomes trocados ("Noivo", "homem de capa branca") viram canon; a ficha só tem texto.
- **Evidência**: memória `parts-cast-inheritance.md`; `page-notes.ts:109` (`characters.json`), `inheritCast`. Accessible-Manga-Reader `core/capture.py` (mediu 70% vs 15–62%).
- **O que usar**: uma chamada por obra pedindo caixa dos personagens nomeados com rosto grande e sem balão; recorte local; até 1 imagem pequena por personagem ativo no lote de leitura. Com MAGI v2 dá para fazer localmente (`character_bank`), com a ressalva de licença.
- **Esforço**: M. **Risco**: médio (imagens a mais no prompt). **Custo**: ↑ pequeno (+1 imagem pequena por personagem por lote) e ↓ retrabalho de redo de partes.
- **Como medir**: em 1 capítulo com elenco conhecido (Solo Swordmaster: Limon/Qingwei), % de falas e eventos com o nome certo na leitura, contado à mão em 30 falas.

### 6. Relatório de cobertura do enredo (checagem humana barata)
- **Problema**: garantir que a narração cobre os eventos principais e não repete.
- **Evidência**: `script.ts` + `condense.ts` não medem cobertura; OpenManga tem "Story coverage" (partes omitidas/repetidas).
- **O que usar**: lista local dos quadros de impacto ≥8 de `page-notes.json` × partes da linha do tempo que mostram esses quadros (`panelsIn`, `page-notes.ts:1269`). Mostra na tela os eventos 8+ **sem imagem nem fala**. Opcional: 1 chamada de texto barata para confirmar se a fala menciona o evento.
- **Esforço**: B. **Risco**: baixo (só aviso, nunca reescreve texto — respeita "validação não reescreve"). **Custo**: = ou ↑ mínimo.
- **Como medir**: nº de eventos 8+ sem cobertura por vídeo; quantos você julga realmente importantes.

### 7. Narração: ritmo e entusiasmo por trecho
- **Problema**: edge-tts usa `rate`/`pitch` fixos por voz; o tom não muda entre ação e explicação.
- **Evidência**: `lib/voice.ts:32` (`--rate`/`--pitch` por voz), `:52` (Gemini usa `style` fixo da voz).
- **O que usar**: (a) estilo por bloco a partir de `kind`/`impact` (action 8+ → "empolgado, mais rápido"; dialogue → neutro) no Gemini TTS; no edge, `rate` +5% a +15% em blocos de ação, sem passar o teto de duração (+20%). (b) dicionário de pronúncia de nomes por série (OpenManga, "channel profile"), aplicado antes do TTS. (c) Kokoro-82M (Apache-2.0, local, usado por OpenManga e Accessible-Manga-Reader) **só como teste**: tem vozes em português, mas a qualidade em pt-BR não foi verificada [suposição].
- **Esforço**: B–M. **Risco**: médio (voz pode soar artificial com mudança de ritmo). **Custo**: = (Gemini dentro da cota grátis).
- **Como medir**: duração real vs. alvo (manter ≤+20%); teste A/B ouvido por você em 3 trechos de 30 s.

### 8. Custo: menos raciocínio e menos coordenadas
- Já está na AUDITORIA (item 22, Haiku gastando ~1.345 tokens de saída para ~40 úteis). Os repositórios só acrescentam: (a) tirar coordenadas da saída do LLM quando houver detector (melhoria 1); (b) pré-seleção local dos Shorts (melhoria 3); (c) openshorts mantém tabela de preço por modelo e calcula custo por job (`clip_selection.py:8-27`) — o `ai-meter.ts` pode mostrar custo estimado em R$ por etapa. Esforço B, impacto ↓ indireto (visibilidade).

---

## 6. O que não vale a pena (e por quê)

- **PySceneDetect / TransNetV2**: detectam cortes em vídeo; o clippermanga já sabe exatamente onde cada imagem começa.
- **SAM-LSTM-RESNET, SMILER, saliência UNISAL**: treinadas em fotos, pesadas (TF 2.9 só GPU, Docker/Matlab), e no mangá o "olhar" cai em texto. A saliência útil é a barata + detector de layout.
- **AutoFlip (MediaPipe)**: C++/Bazel, não suportado; pyautoflip cobre a ideia.
- **Vertigo, AutoCrop-Vertical, comfyui-smart-portrait-crop como ferramentas**: são para vídeo com movimento; só a suavização de câmera interessa.
- **acmp, comicvid, burns, still-motion, Mangaka, manga-reader** como base: o render e a câmera do clippermanga já são mais completos (continuidade, 2×, scroll, cover/contain). still-motion está arquivado.
- **Animação gerada (Wan VACE no acmp, parallax com profundidade)**: cara, lenta e foge do estilo do canal.
- **Tradutores (MangoTL, comic-translate, manga-image-translator, MangaTranslator)** como aplicativos: o clippermanga traduz pelo texto da leitura; só os **modelos de detecção** deles interessam.
- **comics_ocr, comics_text_plus, Manga109/manga109api, Re-Verse, zeroshot-speaker-prediction**: OCR/benchmarks/datasets acadêmicos sem ganho direto; o LLM já faz OCR+tradução na mesma passada.
- **kumiko, DeepPanel, Manga-Panel-Extractor, Comic-Panel-Extractor (ehsanx)**: contornos OpenCV ou modelos antigos; inferiores ao `panel-detect.ts` + detector moderno, e kumiko é AGPL.
- **Tanosh/Tanoshi, panelizer**: leitores, não pipeline.
- **leblancfg/autocrop**: rosto real com Haar; ruim para desenho [suposição].

---

## 7. Testes pequenos das 3 melhorias de maior retorno

Usar o modo teste já existente (1–2 capítulos). Nada aqui apaga trabalho aprovado: rodar em **cópia** do projeto ou guardar `antes-*.json` como o app já faz.

### Teste A — Detector de layout (melhoria 1)
- **Amostra**: 1 capítulo de obra **nova** para o modelo local (onde ele está em 55%) + 1 capítulo de webtoon sem molduras.
- **Passos**: rodar só a inferência do detector nas páginas (sem mexer no projeto) e gravar `layout.json`; comparar, nas partes que você já corrigiu à mão, a caixa `frame` detectada mais próxima × sua caixa final; idem para a caixa da IA (`aiFocus`).
- **Sucesso**: IoU≥0,8 com sua caixa em **≥ +15 pontos** acima da caixa da IA, e balões detectados com ≥90% de acerto numa conferência visual de 30 balões; tempo ≤2 s por página na sua GPU.

### Teste B — Reenquadramento vertical (melhoria 2)
- **Amostra**: os 5 shorts de 1 capítulo já renderizado.
- **Passos**: gerar só as propostas de recorte 9:16 por parte (sem render) e uma folha de contato antes × depois.
- **Sucesso**: 100% das partes com altura cheia (ou pan) e você aprovando **≥80%** sem retoque; nenhuma parte com rosto/cabeça cortada ou rodapé de scan; esticar sempre ≤1,4.

### Teste C — Pré-seleção dos Shorts (melhoria 3)
- **Amostra**: 2 capítulos (o mesmo vídeo), plano de 5 shorts com o checkpoint atual × com shortlist.
- **Sucesso**: **≤1 chamada** de planejamento por lote (hoje até 3), **0 descartes** por duração, tokens de entrada da chamada ≥40% menores, e na sua avaliação cega pelo menos tão bons (média ≥ a atual, nota 1–5).

---

## 8. Sequência de sessões (uma melhoria por sessão)

1. **Pré-seleção local dos Shorts + arco Cohn** (B–M, só TS, sem dependência nova). Teste C.
2. **Zoom ancorado no foco + alternância de movimento** (B, `camera.ts`). Avaliação cega de 20 partes.
3. **Reenquadramento vertical v1 sem detector** (M): score smartcrop-like em `vertical.ts` com o `focus` da leitura e penalidade de balão por `grayRows`. Teste B.
4. **Detector de layout: só inferência e cache** (M, precisa da sua autorização para baixar o modelo e instalar dependências no venv do `modelo-recorte`). Teste A, sem mudar o fluxo.
5. **Detector ligado ao encaixe e à limpeza de balão** (M): `autoFrame`/`trimToArt` usam as caixas; medir dúvidas e chamadas.
6. **Detector como entrada do modelo local** (M–A): +2 canais, retreino (manual, botão "Retreinar"); medir obra nova.
7. **Reenquadramento vertical v2 com personagens detectados e pan entre sujeitos** (M).
8. **Relatório de cobertura do enredo** (B), com checagem humana na tela.
9. **Ficha de personagens com imagem** (M).
10. **Ritmo da narração por bloco + dicionário de pronúncia** (B–M); Kokoro só como experimento separado.

---

## 9. O que eu verifiquei e o que é suposição

- **Lido**: todo o código citado do clippermanga (`camera.ts`, `crop-quality.ts`, `panel-detect.ts`, `snap-panels.ts`, `frame-pass.ts`, `crop-touch.ts`, `local-model.ts`, `shorts.ts`, `shorts-director.ts`, `vertical.ts`, trechos de `page-notes.ts`, `script.ts`, `autoedit.ts`, `crop-enforce.ts`, `render.ts`, `voice.ts`, `bgm.ts`), `aplicar.py`/`treinar.py` do modelo local, README/licença/último commit dos 24 repositórios, trechos de código de acmp, OpenManga, openshorts, Accessible-Manga-Reader, ComicScene154, manga-reader; metadados públicos (GitHub/PyPI/HF) das ferramentas externas.
- **Não li em profundidade**: `components/video-editor.tsx` (2.137 linhas) além do que `camera.ts`/`panel-detect.ts` explicam (teclas A/Z); `lib/join-timeline.ts`, `lib/parts.ts`, `lib/bgm.ts` só cabeçalho e trechos — não encontrei neles ponto que os repositórios melhorem.
- **Suposições a testar**: velocidade e precisão do RF-DETR-Seg na sua GPU; ganho de generalização do modelo local com máscaras; qualidade do Kokoro em pt-BR; fraqueza de detectores de rosto real e de saliência de fotos em arte de mangá; rodar ONNX em Node. A lacuna do Short vertical foi deduzida do código (`vertical.ts`), **não** de um short renderizado.
- **Não confirmado**: "Tanosh" (não existe com esse nome; achei Tanoshi); repositório original do AutoCrop-Vertical (confirmado via API como kamilstanuch/Autocrop-vertical, SourceForge é espelho); a descontinuação do AutoFlip vem do README do pyautoflip.

## 10. Precisa da sua decisão

1. **Licença dos modelos "research only / other"** (MAGI, RF-DETR-Seg Comic Layout) para vídeos publicados no seu canal. Alternativa de licença limpa para balões: ogkalu/comic-text-and-bubble-detector (Apache-2.0), mas ele não detecta quadros.
2. **Autorizar baixar e instalar** (sessão 4): modelo de detecção (centenas de MB [suposição]) e pacotes no venv do `modelo-recorte`.
3. **Shorts verticais**: preferir janela 9:16 no sujeito (corta laterais) ou pan entre sujeitos quando houver dois? Ou manter o `contain` atual em quadros de diálogo?
4. O que era "Tanosh".

## Fontes externas

- [MangaTranslator (meangrinch)](https://github.com/meangrinch/MangaTranslator) · [RF-DETR-Seg Comic Layout](https://huggingface.co/meangrinch/rfdetr-seg-2xlarge-comic-layout)
- [comic-translate](https://github.com/ogkalu2/comic-translate) · [comic-text-and-bubble-detector](https://huggingface.co/ogkalu/comic-text-and-bubble-detector)
- [manga-image-translator](https://github.com/zyddnys/manga-image-translator) · [manga109api](https://github.com/manga109/manga109api) · [comics_text_plus](https://github.com/gsoykan/comics_text_plus)
- [pyautoflip](https://github.com/AhmedHisham1/pyautoflip) · [MediaPipe](https://github.com/google-ai-edge/mediapipe) · [Autocrop-vertical](https://github.com/kamilstanuch/Autocrop-vertical) · [espelho SourceForge](https://sourceforge.net/projects/autocrop-vertical.mirror/)
- [comicvid](https://github.com/chfr19820610-cell/comicvid) · [burns](https://github.com/thorwhalen/burns) · [still-motion](https://github.com/tomastimelock/still-motion)
- [Comic-Panel-Extractor (ehsanx)](https://ehsanx.github.io/Comic-Panel-Extractor) · [panelizer](https://github.com/hummat/panelizer) · [MangoTL](https://github.com/gpdir16/MangoTL) · [Tanoshi](https://github.com/luigi311/tanoshi)
- [Mangaka](https://github.com/Tomixbo/Mangaka) · [autocrop](https://github.com/leblancfg/autocrop) · [smartcrop.js upstream](https://github.com/jwagner/smartcrop.js) · [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) · [magiv2](https://huggingface.co/ragavsachdeva/magiv2)
