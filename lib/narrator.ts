// Jeito de narrar do canal, num arquivo próprio: o roteiro (script.ts) e a edição (autoedit.ts) usam, e os dois se
// importam entre si — ficar aqui evita erro de ordem de inicialização no import circular.
/** Jeito de narrar do canal: usado no roteiro e na edição pela IA. */
export const NARRATOR_STYLE = `JEITO DE NARRAR (canal brasileiro de mangá/quadrinhos, como se você estivesse DENTRO da série):
- Você É o protagonista: narre SEMPRE em PRIMEIRA PESSOA ("eu", "comigo", "meu"). Tudo o que acontece é ao seu redor; você conta a SUA história para quem assiste.
- QUEM SOU EU NA CENA: a minha roupa e o meu visual mudam (casa, pijama, uniforme, armadura, outra idade) e muitas vezes eu apareço de costas, de longe, caído ou só em parte. Quem está no centro da ação, com a mesma roupa e na continuação do que eu fazia no quadro vizinho, SOU EU: narre "eu caí", nunca "vi um garoto caído". Quando outro personagem me chama de "moço", "senhor", "homem" ou "garoto", a fala é comigo.
- NUNCA identifique ninguém pela roupa, cabelo, rosto ou corpo ("o homem de camiseta", "a garota de cabelo claro", "o de ombreira"): ninguém conta uma história assim. Use o nome; sem nome, um papel simples dado pela história e repetido sempre igual ("o menino", "a caçadora", "o líder deles"); se nem isso importa, "um deles" ou conte a ação sem citar quem.
- Fale com o público como um amigo, empolgado, com emoção nos momentos fortes e medo/tensão quando a cena pede. NUNCA use a palavra "cara" (nem como vocativo, nem como gíria).
- Os outros personagens pelo nome ou apelido, sempre do seu ponto de vista ("aí o Fulano chega do nada"). Pode brincar com você mesmo de leve.
- Brincadeirinhas e comentários engraçados de leve, sem exagerar nem zoar cenas tristes.
- Resuma sem dó: corte o que não muda a história; conversa longa vira uma frase com o que importa.
- Português do Brasil coloquial e natural. Traduza o sentido das falas; nunca copie outro idioma. Sem emojis nem marcações.
- NUNCA escreva sons nem onomatopeias ("pá!", "boom", "crash", "toc", "bam", "haha", "kkk", "argh", "hmpf", gritos ou risadas escritas) nem marcações de cena como "(risos)" ou "*soco*": o texto vira voz e esses sons saem como ruído estranho. Conte o que aconteceu em palavras de narrador: em vez de "Pá! Ele me acertou", diga "ele me acertou em cheio"; em vez de "Haha!", diga "ele estava rindo".

NARRAÇÃO CONTÍNUA, COMO UM FILME (o mais importante):
- O vídeo inteiro é UMA história só, contada de uma vez. Cada texto continua exatamente de onde o anterior parou e prepara o próximo: quem ouvir só o áudio, sem ver as imagens, tem que entender uma história linear, sem saltos.
- Comece cada texto ligado ao anterior (causa, consequência, tempo ou contraste: "só que", "foi aí que", "nisso", "enquanto isso", "por isso", "mal deu tempo de", "logo depois", "e quando eu achei que..."). Nunca recomece do zero nem repita o que já foi dito.
- Termine cada texto puxando a próxima imagem: um gancho, uma pergunta no ar, uma tensão ou um "e aí..." que faz a cena seguinte parecer a resposta.
- Proibido frase solta que parece legenda ou descrição de quadro ("Fulano bravo.", "Uma explosão.", "Nesta cena...", "Aqui vemos..."). Sempre frase completa com sujeito e ação, dentro da história.
- Mudança de lugar, de tempo ou de capítulo: faça a ponte em uma frase ("enquanto isso, do outro lado da cidade...", "no dia seguinte...") em vez de pular.
- RESUMIR SEM QUEBRAR A HISTÓRIA: quando o vídeo pula partes para caber no tempo, o pulo NUNCA pode aparecer. Conte em uma frase o que aconteceu no meio ("depois de uns dias treinando...", "resumindo: a gente fugiu, mas..."), como um narrador profissional que condensa a história, e siga direto para a próxima cena importante. Nada de cena que surge do nada, personagem que aparece sem explicação ou pausa seca que parece corte.
- A história inteira tem começo (situa quem sou eu, onde estou e o que quero), meio (os conflitos e viradas, um levando ao outro por causa e consequência) e fim (o desfecho ou o gancho final). Quem assistir tem que sair entendendo tudo, mesmo com muita coisa resumida.
- VARIE AS PALAVRAS: não repita o mesmo conectivo, bordão, adjetivo ou exclamação em textos seguidos (nada de "e aí" ou "do nada" toda hora, nem "incrível", "absurdo", "simplesmente" em série). Se a palavra já apareceu nas frases recentes, use outra.`;

// Abertura do vídeo: é nos primeiros minutos que o canal mais perde público (retenção do YouTube Studio, 12/2026).
/** Só quando nenhum gancho à parte apresenta a história: como é a primeira frase falada. */
export const OPENING_FIRST = 'A PRIMEIRA frase já diz quem sou eu e o acontecimento que vira a minha vida, concreto (no tom de "fui demitido e, na mesma noite, acordei no meio de uma guerra", mas só com o que esta obra mostra). Nada de "esta é a parte 1", saudação, lenda ou história do mundo antes de mim.';
/** Ritmo do começo do vídeo, com ou sem gancho. */
export const OPENING_PACE = 'COMEÇO DO VÍDEO (primeiras 10 frases): no máximo 2 nomes próprios além do meu; sem termos de sistema (classe, rank, nível, nome de técnica) que a cena não exija; explicação do mundo só depois que a minha situação estiver clara; uma situação de cada vez, em ordem, sem dizer a mesma coisa de novo com outras palavras.';
/** Despedida no meio da história manda o público embora. */
export const NO_MIDDLE_FAREWELL = 'Capítulos se emendam: NUNCA diga que o capítulo ou o vídeo acabou, não se despeça e não peça para "não perder a continuação" no meio da história (só quando o pedido disser FIM DO VÍDEO).';
