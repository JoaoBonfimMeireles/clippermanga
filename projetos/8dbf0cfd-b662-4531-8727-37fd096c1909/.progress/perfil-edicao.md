# PERFIL DE EDIÇÃO

**Base:** 875 partes revisadas. O dono alterou 701 (80%) e aprovou 174 (20%). A maior parte dos ajustes é de altura e de borda, não de técnica.

**Frequência das ações (sobre 875):**
- Largura total (x0=0, x1=1): 78%
- Repetir a imagem da fala anterior: 15%
- Extra: 10,5%
- Girar: 3%
- Scroll: 2,4%

Ações raras (girar, scroll, mudança de stretch) só devem ser usadas quando a condição aparecer de forma clara.

---

## Regras, em ordem de importância

**1. Largura padrão: x0=0, x1=1.**
Use largura total em quase todas as partes. Reduza a largura só para tirar um elemento lateral que a fala não cita. Se x1 < 1 cortar fumaça, traço, bolha ou efeito na borda, leve x1 para 1.

**2. Altura do recorte: escolha pelo que a fala descreve.**
- *Sujeito, expressão ou gesto único:* altura de 0,13 a 0,25. Expressão ou detalhe (suor, olhar, mão): 0,13 a 0,16. Personagem com ação: 0,20 a 0,25.
- *Grupo, formação, ambiente ou chegada:* altura de 0,50 a 0,75, até a base do grupo. Não corte só nas pontas das lanças.
- *Recorte da IA com cartão, legenda ou vazio além da ação, e altura acima de 0,30:* reduza de 13% a 23%.
- Se a fala e a imagem não coincidirem, a fala manda. Prefira mostrar o que é descrito.

**3. Bordas de painel e marca d'água.**
- Alinhe as bordas à sarjeta (a linha que separa os painéis). Corte de 0,02 a 0,06 de margem vazia, na borda do painel.
- Marca REZOSCAN.ORG, HIVETOON ou similar dentro do recorte: recue o y1 (ou suba o y0) de 0,005 a 0,04 para ficar fora dela. Exceção: se a IA já acertou e o logo está só no canto, mantenha.
- Ajuste abaixo de 0,01 a 0,02 em todas as bordas não conta como mudança. Aprove.

**4. Balões.**
- *Balão citado pela fala:* deve entrar inteiro. Se estiver cortado, ajuste de ±0,01 a 0,05. Se estiver fora, desloque o recorte de 0,09 a 0,22 verticalmente.
- *Balão que a narração já reproduz* (grito, exclamação, onomatopeia): deixe fora.
- *Balão que traz informação-chave* (frase de regra, nome, ordem): mantenha.
- *Balão de provocação, quando a fala fala de uma resposta:* exclua e enquadre quem responde.
- *Balão de outra fala no topo ou na base, sem relação:* corte até a borda dele.

**5. Fit padrão: contain, scroll null, zoom 1.**
Use para uma cena ou um momento. É o que a grande maioria das partes usa. Se a IA sugerir cover com scroll para um instante de ação, troque para contain sem scroll, mantendo o focus.

**6. Repetir a imagem entre falas da mesma cena (~15%).**
Se as falas seguintes citam personagens que cabem no mesmo recorte, repita o focus e o fit. Não recorte de novo só para variar o enquadramento. Mudança de focus entre falas só se a fala citar algo fora do recorte.

**7. Extra (~10,5%).**
Use quando a fala cita outro momento da cena ou outro personagem fora do recorte principal. O extra herda fit, rotate e scroll do principal quando mostra a mesma cena. Altura do extra: de 0,20 a 0,30. Comece de 0,02 a 0,04 abaixo do título ou da legenda que estiver acima dele.
Se o extra ficar idêntico ao principal, remova-o. Isso quase sempre é erro de cópia.

**8. Scroll (~2,4%, raro).**
Use só quando a fala tem duas ações ou falas em ordem vertical (A no topo, B na base). Configuração: fit cover, scroll down (ou up se a ordem for de baixo para cima), zoom entre 0,21 ÷ altura do focus, com a altura entre 0,55 e 0,85. Exemplo: altura 0,56 com zoom 0,39; altura 0,69 com zoom 0,30.
Nunca use scroll para um único instante, golpe, ataque, expressão ou fala de um sujeito. Nessas partes o dono sempre trocou para contain sem scroll. Também não use scroll quando a figura cabe num quadro de altura até 0,4 ou 0,5.

**9. Girar (~3%, raro).**
Use rotate 270 quando figuras, lanças ou linhas estão deitadas ou em diagonal e o topo da cena fica à direita. Use rotate 90 quando o topo fica à esquerda. Confirme antes de aprovar que o topo fica para cima e que chão, mesas e figuras ficam em pé.
Não gire por analogia. Há casos em que a IA sugeriu 90 e o dono trocou por 270, mas em outros casos o giro não foi necessário. Sem leitura clara da orientação, mantenha rotate 0.
Se girar, confira o stretch (ver item 10).

**10. Stretch: normalmente 1.**
- Padrão: stretch 1.
- 1,25 aparece em recortes contain, upright e estreitos, e em grupos largos (cerca de 10% dos casos). Mantenha o 1,25 da IA nesses casos.
- Em cover, recorte rotacionado ou largo, use 1.
- Não altere o stretch da IA sem um motivo visual claro, como distorção evidente ou necessidade de encaixar a figura. Nas partes revisadas, a maioria dos ajustes não mudou o stretch.

**11. Zoom: normalmente 1.**
Zoom menor que 1 só aparece em scroll. Fora dele, mantenha o zoom sugerido.

---

## Quando NÃO mexer

- **Recorte que já mostra o sujeito da fala, os balões citados e nenhuma bolha estranha:** aprove sem mudança (cerca de 20% das partes são assim).
- **Diferença de até 0,01 a 0,02 em todas as bordas:** não é mudança de conteúdo. Ex.: 0,001 de diferença deve ser tratado como aprovado.
- **Fala que descreve instante ou golpe com fit cover e scroll:** troque para contain, não deixe o scroll.
- **Partes com cover sem motivo de scroll:** não troque para contain só por hábito. Essa troca é a mudança mais frequente nos ajustes de scroll.
- **Stretch e zoom da IA sem problema visível:** deixe como estão.
- **Ampliar "por precaução":** não aumente a altura se a fala descreve um personagem só.

---

## Verificações antes de entregar

1. Largura: x1 = 1, salvo motivo para reduzir.
2. Altura: compatível com o que a fala descreve (sujeito ou grupo).
3. Marca d'água fora do recorte.
4. Balões citados inteiros; balões de grito ou fora de contexto fora do recorte.
5. Extra existe só se traz algo novo; não repete o principal.
6. Rotação: topo para cima, figuras em pé.
7. Scroll só com duas ações em ordem; caso contrário, contain sem scroll.

---

## Limites e conflitos conhecidos

- As regras saem de cerca de 10 exemplos por lote, e as bordas foram lidas visualmente. Trate os números como aproximados.
- Os lotes têm regras contraditórias sobre girar (90 ou 270) e sobre quando usar scroll com cover. Nessas situações, prefira a condição observável (orientação do topo, ordem vertical da fala) e não a regra de lote.
- Alguns motivos são inferências. Quando a fala e a imagem não batem, sinalize para revisão, em vez de corrigir por palpite.
- Casos isolados com extra idêntico ao principal ou balão cortado devem ser verificados antes de virarem padrão.