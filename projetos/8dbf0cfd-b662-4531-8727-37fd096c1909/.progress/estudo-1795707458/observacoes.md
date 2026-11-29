## Exemplo por exemplo

| Parte | O que o dono fez | Por quê |
|---|---|---|
| **5** | y0 0,775→0,773 e y1 0,996→0,998. | Só encostou nas bordas do quadro. Na prática, a IA já tinha acertado, e o balão acima continuou fora. |
| **8** | Manteve a imagem principal. Na extra, y0 0,481→**0,519** e y1 0,772→0,764. | Tirou o balão "What are you, sir?" e começou na arte da menina. Embaixo, sobrou o pedaço de balão sobreposto ao desenho. |
| **18** | y0 0,738→**0,843**. | Removeu o balão inteiro com o xingamento, mesmo sendo o texto narrado. Ficou só a menina batendo na Caveira, e o quadro aparece maior. |
| **29** | Aprovou 0–0,267. | O recorte já era o quadro inteiro e parava antes do balão "Wow! Really?!". A marca d'água e a sobra de balão no topo foram toleradas. |
| **32** | y0 0,526→**0,572** e y1 0,925→**0,802**, mantendo stretch 1,25. | Cortou a faixa branca em cima e o balão de pensamento embaixo. Aceitou perder um pouco de cenário sob o balão. |
| **36** | Principal: y1 0,203→0,197. Primeira extra: y0 0,414→0,402 e x1 0,993. | Tirou a sobra branca e deu folga acima do crânio. O x1 parece resíduo do arraste. |
| **46** | x0 0,4→**0** e y1 0,637→**0,677**. | A IA pegou quase só cabelo e pescoço e perdeu a boca aberta, citada na fala. O dono usou o quadro inteiro, mesmo entrando o topo do balão "Huh, aunty". |
| **58** | y0 0,731→**0,813**. | Removeu o balão "Five? Ten?" e ficou com a menina indo embora. Restou só a ponta inferior do balão. |
| **63** | Principal: rotate 0→**90** e y1 0,186. Extra: 0,379–0,695→**0,476–0,895**, mantendo -90. | A extra desceu para incluir a menina caída, que a IA deixava quase toda fora, e para largar o espaço perto do balão. O motivo do giro na principal não fica claro na imagem, pois a Caveira já parece em pé. |
| **69** | y1 1,0→**0,933**. | Cortou o balão "So... heh... I helped people" e manteve a figura com o dedo erguido. |

## Padrões do lote

1. **Balão na ponta do recorte:** quando um balão ocupa o topo ou a base, fora ou quase fora da arte, mova essa borda até o limite do desenho. Isso vale mesmo que o texto seja o da fala (18, 32, 58, 69) e também para imagens extras (8). Os cortes foram de cerca de 0,04 a 0,12 da altura da página.
2. **Balão sobreposto à arte:** se tirar o resto do balão exigir cortar rosto, cabelo ou corpo, deixe a sobra (8, 29, 46, 58). A prioridade é preservar o desenho.
3. **Margem branca:** quando houver faixa branca acima ou abaixo do quadro, encoste y0 e y1 na arte (32: 0,046 a menos no topo; 36: 0,006).
4. **Largura:** use x0=0 e x1=1 em quadros que ocupam a página toda. Não faça close lateral para destacar um detalhe (46). O 0,993 da parte 36 não indica regra.
5. **Elemento citado na fala:** o recorte precisa conter inteiro o rosto, a ação ou o personagem relevante, como a boca aberta (46). Em painéis altos sem separação clara, desloque a janela até o personagem (63 extra: cerca de 0,10 para baixo no y0 e 0,20 no y1).
6. **Formato:** mantenha fit "contain", zoom 1 e scroll null (todos os exemplos). Preserve o stretch 1,25 quando o recorte encurtar (32), e a rotação -90 em cena desenhada de lado (63 extra).
7. **Ajustes mínimos:** diferenças de até cerca de 0,006 (5, principal da 36, y1 da principal em 63) são acabamento de borda e não mudam a escolha do quadro.

**Sem regra por enquanto:** o rotate 90 da parte 63 é um caso único. Pode ser uma escolha para combinar com o ponto de vista da cena seguinte ou um clique acidental. Eu não o aplicaria automaticamente sem outros exemplos.

---

## Exemplo por exemplo

A proporção **h/l** é a altura do recorte dividida pela largura, em pixels.

| Parte | O que o dono fez | Por quê (pela imagem) |
|---|---|---|
| **78** | Trocou o recorte do meio (0.28–0.495, contain) por 0.004–0.482 em cover, scroll down, zoom 0.51 (h/l ≈ 2,3). A extra passou de 0.632–1 com scroll up para 0.707–0.96 em contain, parada. | A IA cortava a caveira e o corpo. A descida revela a "montanha" inteira, da caveira ao olho. A extra fica só com o quadro desenhado, sem o branco e os riscos de onomatopeia. |
| **79** | Aprovou 0.144–0.625, contain, stretch 1.35 (h/l ≈ 2,6). | O recorte começa na borda da arte e pega as criaturas e os soldados. Deixa de fora o close e a onomatopeia grande de baixo. |
| **82** | Desceu de 0.236–0.378 para 0.331–1, scroll down, zoom 0.35 (h/l ≈ 3,7). | Descartou os balões e o branco. Percorre a caveira e toda a pilha de cavaleiros e criaturas. |
| **85** | Subiu o topo de 0.282 para 0.209 e trocou cover/scroll por contain parado (h/l ≈ 1,5). | O quadro de ação cabe inteiro, com elmo e braço. Os balões com o texto da fala, abaixo, ficaram de fora. |
| **97** | Só subiu o fundo de 0.729 para 0.692. Manteve contain e stretch 1.4. | Tirou a marca d'água REZOSCAN e a borda branca. |
| **100** | Ampliou de 0.493–0.802 para 0.41–0.865 e girou 270, mantendo stretch 1.3 (h/l ≈ 2,6). | A composição é diagonal e alta. Com o giro, o penhasco da esquerda vira o chão e cabem mais lanceiros e quem se agarra à rocha. |
| **101** | Ajuste mínimo na extra: 0–0.429 virou 0.006–0.423. | É só limpeza de borda; na prática, aprovou. O texto ficou porque está integrado à arte. |
| **111** | Ampliou para 0.177–0.674 e trocou o giro de 90 para 270 (h/l ≈ 2,1). A extra ficou idêntica ao principal. | Com 270, a poeira da esquerda vai para baixo e os cavalos ficam em pé, mostrando três cavaleiros como "exército". |
| **113** | Recortou para 0.553–0.929, em contain parado (h/l ≈ 1,6). | Tirou a caixa "DOANRYU" e o branco, deixando o personagem inteiro com a katana. |
| **115** | Mudou para 0.024–0.463, em contain parado (h/l ≈ 1,9). | O guerreiro e as criaturas aparecem juntos. Um scroll separaria o que a fala descreve como uma cena só ("cercado"). |

## Regras deste lote

1. **Quadro com h/l entre 1,5 e 1,9:** use `contain`, sem scroll, rotate 0, zoom 1 (85, 113, 115). Na 97 (h/l ≈ 1,7) o mesmo vale, com o stretch 1.4 proposto pela IA mantido.
2. **Quadro alto cujo "chão" está na lateral esquerda** (poeira, parede, penhasco) e com figuras deitadas ou em diagonal, h/l entre 2,1 e 2,6: use `contain` com **rotate 270**, não 90, para a esquerda virar a base (100, 111). O stretch ficou entre 1 e 1.3.
3. **Revelação vertical** (cabeça no topo e corpo, massa ou olho abaixo), h/l a partir de 2,3: use `cover`, scroll **down**, com zoom reduzido: cerca de 0.5 para h/l 2,3 e 0.35 para h/l 3,7 (78, 82).
4. **Balão, caixa de nome ou narração fora da arte:** comece ou termine o recorte na borda do desenho (82: topo em 0.331; 113: topo em 0.553). Vale mesmo quando o balão contém a frase narrada (85). Texto desenhado sobre a arte pode ficar (78, 101, 115).
5. **Marca d'água ou faixa branca na ponta do recorte:** corte antes, se não perder o assunto (97: −0.037; 113). Quando a marca está sobre a arte, ela fica (85, 101).
6. **A fala descreve grupo, cerco ou criatura grande:** amplie o recorte até caber o conjunto. A altura passou de 0.22 para 0.48 (78), de 0.31 para 0.455 (100), de 0.26 para 0.50 (111) e de 0.39 para 0.44 (115).
7. **Imagem extra:** use `contain`, parada, justa nas bordas do quadro (78, 100, 101). Neste lote, nenhuma extra do dono usa scroll.

## Ressalvas

- **Altura sozinha não decide:** a 79 (h/l 2,6) ficou parada em contain com stretch, enquanto a 78 (h/l 2,3) ganhou scroll. A diferença provável é a composição: cena espalhada na 79, revelação de cima para baixo na 78.
- **Zoom no scroll:** a relação da regra 3 vem de apenas dois casos, então é uma hipótese.
- **Extra repetida na 111:** pode ser intencional ou um acidente de edição. Não transformei em regra.

---

## Exemplo a exemplo

- **128 (aprovado):** manteve 0,254–0,562 em contain com stretch 1,25. O recorte pega a explosão, o céu e os primeiros telhados, e deixa de fora o balão "Was that you?" e a longa cauda inferior borrada com os riscos pretos.
- **130 (ajuste mínimo):** moveu o topo de 0,608 para 0,613 e a base de 0,902 para 0,904. Encaixou nas bordas do quadro da praça, tirando a sobra branca. A onomatopeia sobre a arte ficou.
- **137 (mudança grande):** trocou dois recortes contain por um contínuo (0,345–0,907), com cover, zoom 0,39 e scroll para baixo. É uma arte única sobre os tijolos, que vai do espadachim agachado ao homem de cabelo volumoso, na ordem da fala. A imagem extra aparece com o mesmo recorte da principal; pode ser resíduo de edição, então não tiro regra disso.
- **142 (ajuste mínimo):** 0,303–0,514 virou 0,302–0,516. É o quadro da caveira nas bordas, sem os balões cujo texto a fala narra.
- **147:** descartou o scroll em 0,231–0,46, quase metade em branco, e usou contain em 0,351–0,855. Mostra o rosto inteiro com dentes e mão; o balão sobreposto à arte permaneceu.
- **154:** ampliou de 0,400–0,636 para 0,382–0,664. Vai de uma borda à outra do quadro, sem cortar cabelo, mão ou queixo do sorriso.
- **167:** trocou o scroll em 0,001–0,409 por contain em 0,002–0,231, só o quadro dos cavaleiros, sem onomatopeia nem branco. Na extra, o topo desceu de 0,629 para 0,672, tirando quase todo o balão e deixando o homem sorridente.
- **170 (ajuste mínimo):** 0,709–0,987 virou 0,708–0,989. É o quadro inteiro do homem sentado nas pedras; só a parte do balão "...?" acima da borda ficou fora.
- **171:** trocou o scroll sobre o balão (0,044–0,22) por contain na arte da caveira (0,124–0,396). Preferiu o desenho, embora a fala repita o texto do balão.
- **173 (aprovado):** 0–0,309 em contain, só a figura branca. Os balões com as frases narradas ficaram fora.

## Regras deste lote

| # | Quando | Faça | Evidência |
|---|---|---|---|
| 1 | Há um quadro ou bloco de arte definido | Use `contain`, `x` 0–1, zoom 1, sem scroll. As alturas aprovadas foram de 0,21 a 0,50 da página. | Todos menos 137 |
| 2 | O quadro tem borda visível (linha preta ou transição para branco) | Coloque `y0` e `y1` nessas bordas, mesmo que o recorte cresça (154: +0,018 no topo e +0,028 na base). Diferenças de até 0,005 são só acabamento. | 130, 142, 154, 170 |
| 3 | A fala repete o texto de um balão separado da arte | Enquadre a arte vizinha de quem fala ou é citado, não o balão. | 128, 142, 171, 173 |
| 4 | O balão está **dentro** da arte | Mantenha-o e não corte o desenho para escondê-lo. | 147 |
| 5 | O balão só invade a borda do quadro | Corte na borda, mesmo partindo o balão ou o texto. | 167 (extra), 170 |
| 6 | Há branco ou onomatopeia solta junto ao quadro | Pare na borda do quadro e não use scroll para percorrer essa sobra. | 167, também 147 |
| 7 | A arte é contínua e alta (cerca de 0,56 da página), com um personagem em cada ponta, ambos citados em sequência | Use um só recorte com `cover`, `scroll:"down"` e zoom cerca de 0,39. | 137 (um caso) |
| 8 | A fala cita dois sujeitos em quadros separados por um vão grande | Use principal e `extra`, cada uma em `contain`, na ordem da fala. | 167 (um caso) |
| 9 | Nenhuma condição especial | Use `rotate` 0 e `stretch` 1. | 8 dos 10 |

## Ressalvas

- **Stretch 1,25:** foi aceito só no 128 (altura 0,308). O 173 tem altura quase igual (0,309) e ficou em 1, então a altura sozinha não explica o esticamento.
- **Scroll da IA:** foi rejeitado em 147, 167 e 171, onde o recorte percorria balão ou vazio. O único scroll do dono (137) percorre arte do começo ao fim.
- **Regras 7 e 8:** têm um exemplo cada e precisam de confirmação em outros lotes.

---

## Por exemplo

| Parte | O que o dono fez | Por quê (pela imagem) |
|---|---|---|
| **182** | Trocou rotate 90 por **270** e abriu y de 0,277–0,75 para **0,21–0,902**. | O quadro está deitado, com o chão à esquerda e o alto à direita, então 90 deixava a cena de cabeça para baixo. Ele pegou o quadro inteiro, com mão e capuz em primeiro plano, mesmo levando junto o fim do balão e a marca d'água. |
| **187** | Subiu y0 de 0,629 para **0,61**, aparou x1 para 0,983 e y1 para 0,98. Na extra, y0 foi de 0 para **0,032** e y1 de 0,224 para 0,22. | Deu respiro acima da figura e tirou um pouco do balão de baixo. Na extra, removeu a faixa branca e a borda inclinada do topo. |
| **189** | Apertou y de 0,511–0,767 para **0,539–0,738**. | Cortou o rabicho do balão em cima e o branco embaixo. Aceitou perder parte das linhas de velocidade para a figura ficar maior. |
| **199** | Subiu y0 de 0,518 para **0,41**; y1 quase igual (0,72). | A IA pegou só a metade de baixo. O encapuzado e o clarão citados na fala estão em cima, no mesmo quadro. |
| **208** | Mesmo recorte, mas trocou cover com scroll por **contain sem scroll**. | A fala cita três elementos espalhados pela composição (quem salta, quem cai, quem observa), que precisam aparecer juntos. |
| **209** | Aprovou 0,594–0,925 em contain. | Os dois closes formam um bloco só, completo e sem sobra relevante. |
| **218** | Principal passou a 0,017–0,158. Na extra, y1 caiu de 0,593 para **0,576**. | Ajustou a principal às bordas do quadro e, na extra, parou antes do balão "He took down…". |
| **220** | y1 de 0,315 para **0,306**. | Terminou na borda do quadro, sem a faixa branca e o topo do balão "EEK". |
| **231** | y1 de 0,437 para **0,399**. | Cortou a faixa da marca d'água REZOSCAN. O rosto continua inteiro. |
| **243** | y0 de 0,801 para **0,763**. | Incluiu inteiro o balão vermelho "Because that… is war", que é a própria fala e faz parte da arte escura. |

## Regras do lote

1. **Quadro deitado:** quando a arte está de lado, ache o chão (pés, bases de mesa). Chão à **esquerda** pede **rotate 270**; chão à direita pede 90. Use contain e o quadro de borda a borda (aqui, 0,69 da altura da página). *(1 caso)*
2. **Quadro cortado pela metade:** se a fala cita um elemento que está fora do recorte, mas dentro do mesmo quadro, estenda até a borda do quadro (199: +0,108 para cima). *(1 caso)*
3. **Balão alheio ou branco na borda:** quando sobra faixa branca, rabicho ou pedaço de balão acima ou abaixo da arte, pare na borda da arte. Os ajustes foram de 0,009 a 0,029 por lado. *(189, 218, 220; 187 em parte)*
4. **Balão que é a fala:** se o balão está dentro da arte e seu texto corresponde à narração, inclua-o inteiro, mesmo aumentando o recorte (243: +0,038). *(1 caso)*
5. **Marca d'água na base:** se ela ocupa uma faixa inferior sem conteúdo essencial, corte logo acima (231: −0,038). A exceção é a 182, em que ele manteve a marca para preservar o quadro inteiro. *(1 a favor, 1 exceção)*
6. **Quadro alto com vários elementos:** com altura de cerca de 1,4× a largura e ação ou personagens distribuídos por ele, use **contain, scroll null**, em vez de cover com scroll. *(208; 209, com cerca de 1,3×, confirma o contain)*
7. **Respiro em figura sobre fundo branco:** quando a figura não tem moldura, deixe cerca de 0,02 a mais acima dela e mantenha stretch 1,25. *(1 caso; o stretch já vinha da IA)*
8. **Topo inclinado em imagem extra:** se a extra começa com branco ou borda diagonal, inicie dentro da arte (y0 de cerca de 0,03, não 0). *(1 caso)*

As regras com um único caso são hipóteses e precisam de mais lotes para confirmação. As diferenças de até 0,005 (187, 199, 208, 218) parecem só ajuste manual, e eu não criaria regra a partir delas.

---

## Exemplo por exemplo

- **245:** girou 270° e ampliou para o quadro inteiro (y 0,516–0,887; x 0,046–1). A arte está deitada e, em pé, mostra o homem e a Figura juntos num recorte de cerca de 1,9:1 já esticado, quase 16:9. A IA pegava só metade da cena, de lado.
- **246:** repetiu exatamente o enquadramento da 245. A fala é a resposta do mesmo diálogo, e o quadro contém os dois interlocutores.
- **252:** manteve o recorte (y 0,003–0,463), mas trocou "cover" com rolagem por "contain" parado. Assim a cena aparece inteira de uma vez, com o homem, a estante, a figura e os balões, mesmo sendo alta (cerca de 0,5:1).
- **257:** desceu o recorte de 0,419–0,663 para 0,459–0,889, incluindo o encapuzado-caveira **e** o garoto com binóculo, que representam o "nós" na neve. Aceitou cortar parte do balão no topo e parou antes da marca d'água.
- **258 (aprovado):** quadro exato do close da caveira com seu balão (y 0,039–0,233), em "contain", sem as margens brancas.
- **272:** aparou de 0,535–0,822 para 0,541–0,819, rente às bordas do quadro. Deixou de fora a ponta do "!" que vaza para a margem branca.
- **275:** trocou a rolagem por "contain" e cortou o topo (início de 0,002 para 0,143). Sobram a explosão e os soldados da fala, sacrificando as rochas e parte da onomatopeia.
- **283:** trocou a rolagem por "contain" e encurtou o fim de 0,516 para 0,49, tirando a marca d'água. Os três guerreiros e a criatura continuam visíveis.
- **285:** reduziu de 0,096–0,52 para 0,095–0,30, só o quadro do elmo rachado com o olho, mantendo o stretch 1,25 (cerca de 1,6:1). Ficou sem o título citado na fala, talvez porque ele apareça em outra parte, mas o lote não mostra isso.
- **295:** trocou a rolagem por "contain" em y 0,009–0,514, com a criatura grande e a horda, deixando de fora os soldados de baixo. A imagem extra tem as mesmas coordenadas da principal. Como o ID da página principal não foi informado, não dá para saber se é repetição ou outra página.

## Regras do lote

1. **Quando o recorte é alto (largura/altura de 0,47 a 0,8)**, use "contain" com scroll null, não "cover" com rolagem. Isso vale para 252, 275, 283 e 295, as 4 rolagens propostas pela IA, todas rejeitadas.
2. **Em geral**, use "contain" e zoom 1. Aconteceu nos 9 casos.
3. **Quando a arte está deitada** (corpos e chão na vertical), aplique rotate 270 se as cabeças apontam para a direita. Recorte a cena inteira, mirando perto de 16:9 depois do giro (245 e 246).
4. **Quando falas consecutivas tratam do mesmo diálogo e quadro**, repita o mesmo enquadramento (245 e 246).
5. **Quando há quadro com bordas nítidas e margem branca**, cole y0 e y1 nas bordas, com ajustes de até 0,006. Onomatopeias ou sinais que vazam podem ser cortados (272, 285).
6. **Quando há marca d'água no rodapé do quadro**, termine o recorte logo acima dela, em cerca de 0,025–0,03 antes do fim do quadro (257, 283).
7. **Quando a fala fala de um grupo ou "nós"**, inclua todos os personagens relevantes, mesmo que a altura chegue a cerca de 0,43 e um balão fique cortado (257). O texto em inglês pesa menos que os personagens.
8. **Quando o recorte da IA atravessa dois quadros**, fique com um só, o do primeiro elemento descrito (285: altura de 0,42 para 0,205).
9. **Quando a parte alta do quadro é só cenário** e a ação está embaixo, suba y0 até a ação (275: cerca de 0,14 a menos de altura).
10. **Largura:** use x 0–1 sem rotação (7 recortes alterados ou aprovados sem giro). Só no recorte girado houve apara lateral (x0 0,046).
11. **Stretch:** mantenha o valor proposto (1, 1,05 ou 1,25). O dono não o alterou em nenhum caso.

As regras 3, 4, 7, 8 e 9 se apoiam em um único quadro ou cena cada, então trate-as como hipóteses até aparecerem mais exemplos.

---

## Exemplo a exemplo

| Parte | O que o dono fez | Por quê (pela imagem) |
|---|---|---|
| **298** (mudou) | Subiu a janela de 0,609–0,94 para **0,558–0,919** e manteve contain e stretch 1,25. | Ganhou mais do letreiro "GRAAAAH", que mostra o "rugindo com fúria", e cortou a sobra borrada embaixo. |
| **307** (mudou) | Trocou cover com scroll por **contain parado**, em 0,148–0,526. | O crânio em chamas, assunto da fala, começa em cerca de 0,15 e ficava fora do recorte da IA. Ele inclui a cabeça que estoura a borda do quadro e mostra a cena inteira de uma vez. |
| **309** (mudou) | Apertou de 0,001–0,298 para **0,026–0,279**. | Tirou a borda do topo e, embaixo, a marca REZOSCAN e a sobra da onomatopeia. O chute e o Guerreiro continuam inteiros. |
| **314** (aprovou) | Manteve 0,735–0,942. | O quadro do Guerreiro está completo, com o balão interno. O balão de cima fica cortado e a faixa preta de baixo fica fora. |
| **321** (mudou) | Reduziu de 0,143–0,422 para **0,357–0,453** (x0 0,013). | Deixou só a boca com os dentes (a "Criatura-dentes"), descartando o fundo escuro e os dois balões, inclusive o que corresponde à fala. |
| **335** (mudou só o extra) | Estreitou o extra de 0,215–0,495 para **0,266–0,424**. | Centrou na Caveira e na cara do monstro, tirando a maior parte dos balões acima e abaixo. O quadro principal ficou igual. |
| **349** (mudou) | Baixou o y1 de 0,919 para **0,796**. | Ficou só com o chute e os pés. Cortou o balão "Troops, assemble" e o branco, mesmo com a fala citando o grito. |
| **350** (mudou) | Passou para 0,431–0,945 com **rotate 90**. | A arte está deitada, e girada no sentido horário a figura fica em pé. O recorte pega a revelação inteira (figura, espada e olhos) e exclui o balão e a marca d'água. |
| **354** (aprovou) | Manteve 0,799–1,0. | O quadro da Caveira olhando o céu está completo. O balão cortado no pé foi tolerado. |
| **362** (mudou) | Baixou o y1 de 0,386 para **0,341**. | Ficou com o rosto de olhos fechados e cortou o preto e boa parte do balão, aceitando o texto pela metade. |

## Regras do lote

1. **Quando um balão está na ponta do recorte**, sobre fundo vazio ou fora do núcleo da arte, encurte a janela para tirá-lo, mesmo que o texto fique pela metade e mesmo que ele repita a fala (321, 335, 349, 350, 362). Os cortes em y1 foram de 0,045 em 362 e 0,12 em 349.
2. **Quando o balão está dentro do quadro, sobre o personagem ou o cenário**, e retirá-lo mutilaria a arte, mantenha (314, 354).
3. **Quando a fala nomeia um traço visual** ("dentes", "crânio em chamas", "rugindo"), garanta esse traço na janela:
   - Se ele estoura a borda do quadro, estenda o recorte até ele: y0 −0,11 em 307 e −0,05 em 298.
   - Se ele é o próprio nome do sujeito, feche nele, podendo chegar a uma faixa de cerca de 0,10 de altura (321).
4. **Quando há marca d'água, borda, branco, preto ou borrão nas pontas**, apare de 0,02 a 0,12 (298, 309, 349, 362).
5. **Quando a arte está desenhada de lado** (corpo ou rosto na horizontal dentro de um quadro alto), use rotate 90 se a cabeça aponta para a esquerda, com contain, e pegue o quadro até o fim da figura (cerca de 0,51 de altura em 350).
6. **Quando a IA propõe cover com scroll para uma cena única de ação** com cerca de 0,3 a 0,4 de altura, prefira contain sem scroll, ampliado para caber o sujeito inteiro (307).
7. **Stretch:** o dono não alterou o valor da IA em nenhum caso (1, 1,05 ou 1,25). Zoom ficou sempre em 1.
8. **Quando o recorte já coincide com um quadro completo** (cerca de 0,20 de altura em 314 e 354), não mexa.

**Grau de confiança:** as regras 1 e 4 têm vários exemplos. As regras 5 e 6 se apoiam em um caso cada, então são hipóteses. A fronteira entre as regras 1 e 2 é um julgamento visual que este lote não permite medir.

---

## Exemplos

- **366:** trocou o scroll por um quadro parado (0.731–0.95, contain). Tirou o balão e a névoa branca com as pernas, ficando com céu, caveira e montanhas, que ilustram "rumo às montanhas nevadas".
- **376:** escolheu o bloco inferior (0.58–0.994, 270°), onde estão os corpos caídos sobre a mesa, e não o meio do salão. A IA errou o assunto e girou o primeiro recorte para o lado errado (90°). O `extra` do dono é idêntico ao foco, então na prática parece ser uma imagem só.
- **379 (aprovado):** quadro desenhado inteiro, de borda a borda (0.473–0.661), com os dois alvos citados na fala e sem margem branca.
- **381:** ampliou de 0.785–1 para 0.376–0.985 e girou 270°. Mostra a figura caída **e** o salão vazio ("nesse silêncio"), com o assoalho embaixo. Deixou de fora o topo do quadro (cerca de 0.14–0.376).
- **386:** manteve o foco e apertou os dois extras (0.31–0.594 → 0.357–0.568; 0.596–0.905 → 0.687–0.907), eliminando os balões acima e abaixo da arte.
- **391:** manteve a cidade (0.645–1, stretch 1.3) e trocou o extra do balão com montanhas por uma cópia idêntica do foco. Na prática, removeu a segunda imagem e o texto.
- **401:** ajuste mínimo (0.821–1 → 0.824–0.998), aparando as bordas e a sobra do balão. É quase uma aprovação.
- **413:** encurtou a base de 0.296 para 0.22, cortando o balão mesmo com perda de parte dos soldados. A cavaleira montada fica em destaque.
- **416:** trocou o scroll, que pegava só o alto do quadro, pelo quadro inteiro (0.683–0.997, contain). Assim aparecem juntos o monstro, a corrente e o Sword nos arbustos.
- **425:** de dois quadros com balões (0.143–0.52), ficou só com o close da caveira (0.341–0.53), mantendo stretch 1.25. Preferiu um quadro limpo do Careca, embora a resposta do Garoto-espetado esteja no trecho descartado.

## Regras do lote

1. **Quando houver balão acima ou abaixo da arte,** comece ou termine o recorte onde o balão deixa de dominar, mesmo que a fala narre o conteúdo dele (366, 386, 391, 413, 425). Sobreposição pequena pode ficar (topo do foco em 386 e 425). Perder uma faixa de arte secundária é aceitável (366, 413).
2. **Quando o recorte for um quadro único** com altura de até cerca de 0.32 da página, use `contain` parado, não scroll (366, 416). Isso vale mesmo para recorte vertical, com proporção L/A de cerca de 0.64 em 416. Em 391, 0.355 da página também ficou parado.
3. **Quando a fala citar elementos em pontas opostas do quadro** (monstro no alto, Sword embaixo), inclua o quadro do primeiro ao último elemento (416, 379).
4. **Quando o recorte pegar dois quadros,** reduza a um só, com cerca de 0.19–0.22 da altura (425, 413, 386).
5. **Quando a arte estiver deitada com o chão na borda esquerda,** use `rotate` 270. Com 90 ela fica de cabeça para baixo (376, 381).
6. **Quando a arte deitada for um cenário panorâmico,** pegue um trecho longo, de 0.41 a 0.61 da altura (proporção girada de cerca de 2.3:1 a 3.5:1), com o personagem e o ambiente. Não isole só o personagem (381, 376).
7. **Quando a fala descrever um estado ou ação física** ("tombou no chão"), escolha o trecho em que isso aparece, não o centro da composição (376).
8. **Quando as bordas do recorte tiverem margem branca ou resto de balão,** apare até o limite do desenho. Diferenças de 0.002–0.003 são só acabamento (401, 379).
9. **Quando uma segunda imagem for principalmente balão ou fundo,** não a adicione (391). Nos extras que ficam, aplique o mesmo corte de balões do foco (386).
10. **Quando a IA já tiver escolhido o stretch** (1.25 ou 1.3), o dono o manteve, mesmo mudando o recorte (391, 425). Nos quadros em pé sem stretch, ele não acrescentou.

## Ressalvas
- Em 376 e 391, o `extra` repete o foco. Pode ser intencional (segurar a imagem) ou resíduo do editor, e estes exemplos não permitem decidir. Eu não reproduziria a duplicata como regra.
- As regras 5, 6, 7 e 10 se apoiam em um ou dois casos.
- Em 425, a escolha pode depender das partes vizinhas, por exemplo se o primeiro quadro já tiver aparecido antes. Não dá para saber por este lote.

---

## Exemplos

- **432** (aprovado): manteve o quadro inteiro (0.049–0.293) em contain. Monstros, chão rachado e personagens já cabem, e o balão cortado no topo não incomodou.
- **436**: mudou só o y0 da extra (0.508→0.507). Na prática é uma aprovação, com ajuste à borda do quadro.
- **447**: y1 0.652→0.654. Também é microajuste, para alcançar a borda inferior do desenho.
- **458**: trocou cover com scroll (0.48–0.998) por contain em 0.423–0.783, stretch 1.25. Subiu até incluir céu e cabeça com folga, cortou os balões e o branco de baixo e alargou o recorte em pé.
- **461**: mesmo recorte (0.572–1), mas contain sem scroll. A criatura em cima e quem foge embaixo precisam aparecer juntos.
- **465**: trocou a fatia 0.363–0.481 a 90° por 0.619–0.949 a 270°. Assim o céu fica em cima, o trecho inclui a criatura em primeiro plano e o recorte girado fica perto de 1,5:1 (o da IA ficava em cerca de 0,55:1).
- **472**: y1 da extra 0.665→0.642. Tirou a faixa "HIVETOON" e o texto abaixo do desenho.
- **474**: y1 0.192→0.436. A IA parava no meio do corpo; o dono pegou a figura até o pé, com espada e soldados. A flor citada na fala ficou de fora.
- **478**: extra 0.403–0.659→0.427–0.914. Cortou o topo do tentáculo e desceu para incluir o rosto e o corpo de quem corre, além da figura com a espada.
- **484**: trocou cover com scroll por contain em 0.215–0.525, e a extra passou a terminar em 0.928 (antes 0.983). Fechou no rosto invertido e tirou onomatopeia do topo, marca d'água e balões de baixo.

## Regras do lote

1. **Quando o recorte for alto (largura/altura de 0,4 a 0,8, em pixels)**, use `contain` com `scroll: null`. A IA propôs scroll em 458, 461 e 484, e o dono removeu nos três.

2. **Quando o quadro tiver dois pontos de interesse em alturas diferentes** (perseguidor e perseguido, figura e arma ou pé), inclua os dois num só recorte, mesmo com 0,43 a 0,49 da altura da página (461, 474, 478). Não limite a cerca de 0,25.

3. **Quando houver balão, marca d'água ou faixa de site na borda do quadro**, termine o recorte antes deles, se isso não cortar rosto nem ação (458, 472, 484: o y1 recuou de 0,02 a 0,2). Exceção: balão sobreposto ao desenho pode ficar parcialmente (432, 478).

4. **Quando houver branco ou onomatopeia solta acima ou abaixo da arte**, deixe de fora. Em 484, o y0 passou de 0.192 para 0.215.

5. **Quando a arte estiver deitada** (horizonte na vertical), gire para o céu ficar em cima: céu à direita pede `rotate 270`; céu à esquerda, por simetria, pediria 90 (não observado). Recorte o trecho que contém o assunto da cena, com cerca de 0,33 da altura, para o resultado girado ficar deitado (465).

6. **Quando o recorte alto tiver figura grande e folga para alargar sem deformar visivelmente**, considere `stretch 1.25` (458). É um único caso: 461, 474 e 478 são ainda mais estreitos e ficaram em 1. Não dá para aplicar só pela proporção.

7. **Quando o recorte da IA já coincidir com as bordas do quadro**, não mexa. Diferenças de até 0,002 (436, 447) são irrelevantes.

8. **Quando a fala cobrir dois quadros**, mantenha a sequência principal + `extra` e aplique as regras acima a cada imagem separadamente (436, 472, 478, 484).

**Confiança:** as regras 1 a 4 têm mais de um exemplo de apoio. As regras 5 e 6 vêm de um caso cada e são hipóteses.

---

## Por exemplo

- **486** (MUDOU): subiu o topo de y0 0,072 para 0,181 e manteve o resto. Tirou o branco e o balão gigante "MR. SKULL!!", começando quase no cabelo do personagem, mesmo com a fala citando o grito. A extra ficou igual.
- **490** (APROVOU): o quadro vai de 0,698 a 0,99, só a arte, com os dois lutadores e os balões internos. Os balões soltos acima e abaixo ficam de fora.
- **491** (MUDOU): trocou cover com scroll por contain e aparou de 0,162–0,751 para 0,187–0,742. A criatura e o guerreiro precisam aparecer juntos, e as bordas brancas e o borrão final sobravam.
- **505** (MUDOU): apertou de 0,565–0,839 para 0,575–0,832, deixando só o interior do quadro preto. Aceitou cortar parte do balão "BUT!" e as pontas dos dedos.
- **515** (MUDOU): desceu y1 de 0,579 para 0,605 para pegar a arte até o fim (figura pequena e roupa do personagem), mesmo entrando o topo do balão seguinte.
- **521** (MUDOU): manteve a altura (0,381), mas deslocou de 0,064–0,445 para 0,229–0,610 e tirou o scroll. O sujeito da fala é o "vulto de sorriso afiado lá do alto" (a ruiva), não o monstro de cima. O exército citado fica no quadro de baixo, que ele não incluiu.
- **528** (MUDOU): subiu y0 de 0,403 para 0,267, pegando o quadro inteiro (céu, onomatopeia, feixe e criatura). Manteve contain e stretch 1,25, apesar de o recorte ficar alto.
- **532** (MUDOU): trocou o scroll por contain e moveu de 0,359–0,618 para 0,439–0,853. Saiu o balão de cima e entrou a caveira, porque a zombaria é dos dois. A extra encurtou de 0,007–0,255 para 0–0,201, ficando na personagem e cortando o balão.
- **540** (MUDOU): baixou y1 de 0,519 para 0,500 para cortar a faixa com a marca HIVETOON. O mapa continua inteiro no que importa.
- **545** (MUDOU): apertou de 0,597–1,0 para 0,648–0,885, removendo branco e marcas d'água e cortando o fim do balão. A extra também encurtou, de 0,010–0,317 para 0,019–0,204 (essa página não aparece na imagem, então não dá para dizer o motivo).

## Regras do lote

1. **Recorte alto com uma única cena:** use `contain` com `scroll: null`, mesmo com altura de 0,4 a 0,6 da página. O dono removeu o scroll nos 3 casos propostos (491, 521, 532), e em 528 manteve contain num recorte de 0,58.
2. **Fala descreve um personagem ou ação específica:** centre no quadro onde o sujeito da frase aparece, mesmo que outro quadro mostre o objeto citado (521). O deslocamento pode chegar a 0,17 da página.
3. **Fala envolve duas partes ("X contra Y", "eu também"):** estenda até as duas aparecerem juntas (491, 532; em 532, y1 +0,235).
4. **Quadro desenhado continua além do recorte:** estenda até a borda da arte, mesmo entrando um pedaço de balão (515: y1 +0,026) ou ficando bem mais alto (528: y0 −0,136).
5. **Balão grande ou branco antes da arte:** comece o recorte onde a arte útil começa, logo acima da cabeça (486: y0 +0,11; 532: y0 +0,08). Isso vale mesmo se o texto do balão tiver relação com a fala.
6. **Balão invadindo a borda inferior ou superior:** pode cortar o texto no meio, sem alargar o recorte para salvá-lo (505, 532 extra, 545).
7. **Marca d'água ou logo na borda:** deixe fora do recorte (540: y1 −0,019; 545: y0 +0,05 e y1 −0,115).
8. **Margem branca, preta ou borrão sem informação:** apare, mesmo que o ganho seja de só 0,007 a 0,025 (491, 505) ou maior (545).
9. **Extra com personagem seguida de balão:** termine logo após o torso, com altura de cerca de 0,19 a 0,20, em vez de 0,25 a 0,31 (532, 545; só 2 casos).
10. **`stretch`, `rotate`, `zoom` e a escolha das extras:** mantenha o que a IA propôs. Nenhum foi alterado neste lote (stretch de 1 a 1,3; extra de 486 intacta). As correções foram em `focus` e `scroll`/`fit`.

**Resumo:** a prioridade é mostrar inteira a arte do sujeito da fala em quadro parado. Texto de balão é dispensável. As regras 2, 4 e 9 se apoiam em poucos exemplos, então vale confirmar em outros lotes.

---

## Exemplo por exemplo

- **549 (mudou):** trocou a rotação de 90 para 270, deixando os pés e as sombras embaixo e as árvores em cima. Ampliou o topo de 0,288 para 0,159 para incluir os corredores de cima e parou em 0,712, antes do "RUN!!!". A extra passou a usar o mesmo recorte e rotação, mas aponta para a página `90d7d0ae` e não dá para confirmar o conteúdo dela pela imagem.
- **552 (aprovou):** manteve 0,534–0,909 com stretch 1,25. É um quadro único com o grupo e o orador, e o balão do pedido está dentro da arte. O balão de cima fica de fora.
- **554 (mudou):** ajuste mínimo, de 0,062–0,321 para 0,064–0,319, aparando até as bordas do quadro da cela. É praticamente uma aprovação.
- **555 (mudou):** reduziu de 0–0,288 para 0,03–0,241, cortando os balões de cima e de baixo, embora a fala repita o texto deles. Na extra, o fim subiu de 0,624 para 0,596, tirando a sobra do efeito sonoro e a marca-d'água.
- **562 (mudou):** girou 270 para pôr o chão embaixo e estendeu para 0,22–0,714. Assim mostra o grupo inteiro (a IA cortava os personagens de baixo) e exclui o balão final.
- **563 (mudou):** repetiu exatamente o enquadramento da 562. Preferiu segurar a cena do grupo a mostrar o balão com a pergunta narrada.
- **564 (mudou):** trocou o scroll por um quadro parado em 0,171–0,628, centrado no chefe no trono. Saem o crânio e o balão do topo, e fica o texto do cartão com o nome.
- **568 (mudou):** reduziu de 0,001–0,409 para 0,216–0,407, só o rosto do encapuzado. Cortou os dois balões, apesar de a fala citá-los.
- **570 (mudou):** a principal ficou só nos punhos e no tronco (0,017–0,223), sem balões. A extra deixou de ser cover com scroll "up" e virou contain parado em 0,347–0,747, centrado na explosão e terminando antes do balão.
- **579 (mudou):** ficou só com o quadro das mãos e do rosto surpreso (0,339–0,475). Descartou o quadro do grito, mesmo citado primeiro na fala.

## Padrões do lote

1. **Balão fora da arte ou na borda:** quando um balão de diálogo está acima ou abaixo do desenho, ou invade a borda, termine o recorte onde ele começa, mesmo que a fala o narre (555, 562, 563, 568, 570, 579). Aceita-se perder uma faixa de arte sob o balão (568 começa em 0,216).
2. **Balão ou cartão dentro da composição:** se está no meio do quadro e cortá-lo mutilaria a arte, mantenha-o (552, 564).
3. **Um quadro por imagem:** se o recorte pega dois quadros ou grandes áreas brancas, escolha o de maior expressão ou ação ligado à fala (rosto, mãos, punhos). Em geral ele ocupa de 0,14 a 0,26 da página (554, 555, 568, 570, 579).
4. **Cena alta única:** se o desenho contínuo ocupa de 0,40 a 0,55 da página, enquadre-o inteiro com contain (549, 562, 564, 570 extra).
5. **Cena desenhada de lado:** se os personagens aparecem deitados na tira, gire de modo que pés, sombras e chão fiquem embaixo. Com os pés à esquerda, use **270**; com os pés à direita, seria 90 (inferência, sem exemplo no lote). Inclua todos os personagens (549, 562).
6. **Scroll:** prefira `scroll: null` com contain. As duas propostas com cover e scroll foram trocadas (564 "down", 570 extra "up"), recentrando no personagem ou no impacto.
7. **Falas seguidas sobre a mesma cena:** se o próximo trecho do desenho é quase só balão, repita o enquadramento anterior, com os mesmos focus, rotate e stretch (562 → 563).
8. **Bordas:** encoste o recorte nas linhas do quadro, sem margem branca nem efeito sonoro vazando. Os ajustes vão de 0,002 (554) a cerca de 0,03–0,05 (555, 570).
9. **Stretch:** o dono não corrigiu o stretch em nenhum caso em que a IA já propunha 1, 1,25 ou 1,3 para o mesmo trecho (552, 554, 555, 568, 579). Usou 1,25–1,3 em quadros com personagens, inclusive girados, e 1 em 549, 554, 555, 564 e 570. Este lote não mostra uma condição confiável para decidir entre eles.

As regras 5 e 7 se apoiam em poucos casos (dois e um), então trate-as como hipóteses até aparecerem mais exemplos.

---

## Exemplo a exemplo

| Parte | O que o dono fez | Por quê (leitura da imagem) |
|---|---|---|
| **590** | Desceu o recorte de 0.308–0.732 para **0.545–0.941** e tirou o stretch (1.3 → 1). | Na versão da IA, o Skull ficava na borda inferior, sob muitas explosões. A do dono o centraliza entre os estilhaços e mostra o Careca em primeiro plano. |
| **602** | Subiu o topo (0.179 → **0.139**) e aparou a base (0.341 → 0.335). | Pega o quadro desde o começo, com o fundo e os destroços, e corta um pouco do balão "!?". |
| **608** | Trocou cover com scroll por **contain parado** e aparou para **0.505–0.818**. | O quadro cabe inteiro, com a pose e a arma visíveis de uma vez. O corte reduz a sobra dos balões. |
| **613** | Subiu o topo de 0.83 para **0.776**. | A IA cortava o começo do quadro, na região da arma e acima da cabeça do Skull. O dono usa o quadro inteiro. |
| **623** | Apertou de 0.118–0.477 para **0.159–0.436** e manteve stretch 1.25. | Tira quase toda a legenda e a fala "Let's go in", deixando só a mansão e os personagens. |
| **637** | Subiu a base do topo de 0.049 para **0.102** e manteve stretch 1.35. | Elimina a faixa branca acima do quadro. A fala parece corresponder aos quadros de baixo, mas o dono não trocou de quadro. |
| **641** | Aprovou **0.63–1.0**, stretch 1.25. | É um quadro alto e completo, com o Son e os balões dentro da arte. |
| **650** | Encurtou a base de 0.718 para **0.655**. | Remove o balão "Hmmm" e a faixa preta, ficando um close do rosto com cicatrizes. |
| **651** | Juntou as duas metades num recorte **0–0.497**, stretch 1.25. A imagem extra é idêntica à principal. | O Riman, o leão e o trono formam um só quadro, e a divisão o quebrava. A legenda com o nome ficou de fora. A repetição no extra pode ser intencional ou sobra de edição; não dá para saber. |
| **661** | Expandiu de 0.158–0.533 para **0.121–0.585**, stretch 1.25. | Mostra o quadro quase inteiro, com os dois garotos. Aceita o balão do topo cortado e para antes da marca d'água. |

## Padrões do lote

1. **Quando o recorte começa ou termina no meio de um quadro**, leve y0/y1 até a borda da arte, mesmo que fique alto (altura de até ~0.50 da página). Casos: 602, 613, 651, 661. Os ajustes foram de 0.04 a 0.16.
2. **Quando há margem lisa (branca ou preta) acima ou abaixo da arte**, corte na borda do quadro. Casos: 637 (+0.053 no y0) e 650 (−0.063 no y1).
3. **Quando um balão ou legenda fica na borda e avança para fora da arte principal**, aceite cortá-lo para fechar na arte. Casos: 623, 650, 661 e, em parte, 602 e 608. Balões dentro da arte ficam (613, 641, 661).
4. **Quando um único quadro alto mostra um personagem ou uma composição**, use um recorte só, sem dividir em principal + extra (651).
5. **Quando o quadro tem altura de até ~0.31 da página (largura/altura ≈ 0.75 em pixels)**, use contain parado em vez de cover com scroll. Há só um caso (608).
6. **Quando a tira de ação é mais alta que o trecho escolhido**, escolha a janela (~0.40 de altura) em que o sujeito da fala fica no meio, junto do adversário, e não a que tem mais efeitos (590). Há só um caso.
7. **Stretch:**
   - Em quadros altos (largura/altura de ~0.45 a 0.85) de cenário ou personagens, mantenha **1.25–1.35** (623, 637, 641, 651, 661).
   - Em quadros com largura/altura ≥ 1.0, use **1.0** (602, 613, 650).
   - A exceção é o 590 (≈0.61), em que o dono voltou a 1.0. Talvez seja por ser cena de ação, mas um caso não basta para virar regra.
8. **Zoom 1, rotate 0 e fit contain** em todos os 10 recortes do dono.

As regras 1 a 3 e a 8 têm mais apoio. As regras 5 e 6 e a exceção do stretch são hipóteses a confirmar em outros lotes.

---

## Exemplo por exemplo

**668 (mudou):** trocou as duas metades (0.003–0.284 e 0.284–0.575) pelo painel inteiro (0.002–0.574) nas duas entradas, mantendo `rotate -90`. O corte em 0.284 atravessava uma arte única e separava o grupo de personagens. A extra ficou idêntica à principal, então na prática é a mesma imagem durante toda a fala (não dá para saber se a duplicata foi intencional).

**680 (mudou):** manteve o topo (0.027) e subiu a base de 0.489 para 0.377, onde a arte termina. Tirou a faixa preta e quase todo o segundo balão, mesmo cortando o texto dele; `stretch 1.25` ficou.

**684 (aprovou):** o recorte 0.17–0.376 pega exatamente o painel do ruivo na corda, sem o balão de cima nem o preto de baixo. A fala também cita "use a cabeça" (painel do xadrez), mas ele não acrescentou imagem extra.

**691 (mudou):** passou de 0.664–0.868 para 0.475–0.821. Incluiu a cabeça do personagem, o livro e as pilhas (a IA começava na altura da mesa), parou no fim da arte e deixou de fora o topo menos informativo (estantes ao fundo e céu, cerca de 0.33–0.475).

## Padrões do lote

1. **Quando a arte termina em fundo preto e um balão invade o preto**, encerre `y1` na borda da arte, mesmo que o balão fique cortado. Em 680, `y1` foi de 0.489 para 0.377; em 691, de 0.868 para 0.821. O 684 já seguia isso (0.376).

2. **Quando há balão acima ou abaixo do painel**, não amplie o recorte para mostrar o texto inteiro. A narração substitui o balão. Em 684, o balão de cima ficou praticamente todo fora.

3. **Quando um painel contínuo é deitado (precisa de `rotate -90`)**, não o divida ao meio. Use a altura inteira dele (aqui 0.572 da página), com `contain`, sem `scroll`.

4. **Quando o painel é mais alto que o necessário**, escolha a janela que contém o personagem inteiro, da cabeça aos pés, e os objetos ao redor. Corte primeiro o cenário distante. Em 691, a janela teve 0.346 de altura, de um painel de cerca de 0.49.

5. **Quando a fala cobre mais de um momento, mas um painel mostra a ação principal**, um único recorte basta (684: `extra` ausente, aprovado).

6. **Formato mantido nos quatro casos:** `contain`, `zoom 1`, `scroll null`, largura total (`x0 0`, `x1 1`). O dono não alterou `rotate` nem `stretch` propostos pela IA; as mudanças foram de limites verticais.

**Confiança:** a regra 1 tem dois casos de correção e um de aprovação. As regras 3 e 4 têm só um caso cada e ainda são hipóteses. Este lote não permite definir quando usar `stretch` 1.25 em vez de 1.