# PERFIL DE EDIÇÃO

Base: 699 partes. 563 foram alteradas (81%) e 136 mantidas (19%). A largura total aparece em 549, o recorte ficou mais baixo em 256 e mais alto em 203. Scroll aparece em 14 (2%), extras em 74 (11%), giro em 20 (3%).

Prioridade geral: **mostrar inteira e parada a arte do sujeito da fala, sem sobras.** Texto de balão é dispensável. Alturas em fração da página; h/l é altura sobre largura do recorte em pixels.

## 1. Padrão de saída
- Use `contain`, `scroll null`, `zoom 1`, `rotate 0`, `x0 0` e `x1 1`.
- h/l final sem scroll: mediana 1,05, metade central entre 0,85 e 1,48, quase sempre até 1,8.
- Apare laterais só se houver borda ou sobra visível. Não faça close lateral para destacar um detalhe.

## 2. Bordas do quadro (correção muito comum)
- Há linha de quadro ou transição para branco ou preto: coloque `y0` e `y1` exatamente nela.
- Faixa branca, preta, borrão ou onomatopeia solta na ponta: apare. Típico de 0,01 a 0,06; até 0,12.
- Marca d'água ou faixa de site na base: termine logo acima (0,02 a 0,05 antes). Se estiver sobre arte essencial, mantenha.
- Figura sem moldura sobre branco: deixe cerca de 0,02 de respiro acima.
- Efeito ou cabeça que estoura a borda e é citado na fala: estenda até incluí-lo.

## 3. Balões
- Balão ou legenda acima ou abaixo da arte, ou invadindo a ponta: **corte**, mesmo que contenha a frase narrada e mesmo partindo o texto. Mova a borda de 0,03 a 0,12.
- Pode perder uma faixa de arte secundária para isso.
- Balão dentro da composição, sobre rosto, corpo ou cena: **mantenha**. Nunca mutile rosto ou ação para escondê-lo.
- Sobra pequena de ponta de balão sobreposta ao desenho é tolerada.
- Fala igual ao balão: enquadre quem fala ou quem é citado na arte vizinha.
- Se o balão da fala está integrado a uma arte escura e é parte dela, inclua-o inteiro.

## 4. Escolha do quadro e altura
- Quadro continua além do recorte (cortado ao meio, cabeça ou pés fora): **estenda até as bordas da arte**, mesmo chegando a 0,50–0,58. Ganhos de 0,04 a 0,17.
- Recorte pega dois quadros ou muito vazio: fique com **um**, em geral de 0,19 a 0,30, o de rosto ou ação ligado à fala.
- Arte contínua dividida em duas imagens: una num recorte só.
- A fala nomeia sujeito ou traço (dentes, crânio em chamas, boca aberta): ele deve estar inteiro. Se for o próprio assunto, pode fechar nele (até cerca de 0,10, raro).
- A fala descreve grupo, cerco, "nós" ou dois lados (perseguidor e fugitivo, monstro e quem observa): inclua todos num só recorte, de 0,40 a 0,50.
- Quadro alto com cenário distante em cima: corte o cenário e fique com o personagem inteiro e a ação.
- Cena alta com ação: a janela é a que centraliza o sujeito, não a que tem mais efeitos.

## 5. Scroll (raro: cerca de 2%)
- **Padrão: remover o scroll proposto** e usar `contain` parado, ampliando ou deslocando o recorte. Vale para h/l de 0,7 a cerca de 1,9, e muitas vezes além.
- Nunca use scroll para percorrer balão, branco ou vazio. "Up" quase nunca.
- Use `cover` com `scroll "down"` só quando **tudo** isto valer:
  - arte única e contínua, h/l de pelo menos 2,3 (nos finais com scroll, mediana 3,16; a maioria entre 2,7 e 3,7);
  - revelação de cima para baixo: cabeça e depois corpo ou pilha, ou personagens nas pontas citados em sequência.
- Zoom inicial: cerca de 0,5 para h/l 2,3; 0,35 a 0,4 para h/l 3 a 3,7 (hipótese, poucos casos).
- Composição espalhada, para ver tudo junto, fica parada mesmo com h/l 2,6.

## 6. Girar (raro: cerca de 3%)
- Só quando a arte está claramente deitada: chão, pés, horizonte ou poeira numa lateral.
- Chão à **esquerda** (cabeças ou céu à direita): **270**. É o caso mais frequente, e o 90 proposto costuma estar invertido.
- Chão à **direita** (cabeça à esquerda): **90**.
- Recorte a cena inteira, com personagens e ambiente, em geral de 0,33 a 0,70 de altura, mirando resultado deitado, perto de 16:9. Cenário panorâmico pode ter h/l original de 2,3 a 3,5.
- `-90` equivale a 270. Mantenha a rotação proposta se a cena já ficar em pé.
- Nunca gire arte que já está em pé.

## 7. Esticar
- **Padrão: manter o valor proposto** (1 a 1,35), mesmo mudando o recorte.
- Mediana final 1; um quarto ou mais usa 1,25, que é o máximo observado nas estatísticas gerais.
- Quadro alto de personagens ou cenário (h/l 1,2 a 2,2): 1,25 é aceitável.
- Recorte largo (h/l até 1): prefira 1.
- Não há condição confiável para acrescentar ou retirar; na dúvida, não mexa.

## 8. Imagens extras (cerca de 11%)
- Use quando a fala cita dois sujeitos ou momentos em quadros separados por vão, balões ou branco. Ordem da fala.
- Cada uma em `contain`, parada, justa na arte, com as mesmas regras de balão e borda. Personagem seguido de balão: termine após o torso (cerca de 0,20).
- Se um quadro mostra a ação principal, um basta.
- Extra que é quase só balão ou fundo: retire.
- Não crie extra duplicando o foco. Casos assim existem, mas podem ser resíduo de edição.
- Falas seguidas sobre a mesma cena, quando o trecho seguinte é quase só balão: repita o enquadramento anterior (focus, rotate e stretch).

## 9. Quando NÃO mexer
- O recorte já é um quadro completo, sem sobra relevante: mantenha, mesmo com balão interno ou balão partido na borda.
- Diferença menor que 0,005: irrelevante.
- Não mude zoom, stretch ou rotação sem motivo visível.
- Não alargue o recorte só para completar texto de balão.

## Ordem de checagem
1. Qual quadro mostra o sujeito da fala?
2. Ele está inteiro?
3. Bordas sem branco, preto, marca ou balão externo?
4. `contain` parado serve? (quase sempre)
5. Está deitado?
6. Precisa de segundo momento (extra)?