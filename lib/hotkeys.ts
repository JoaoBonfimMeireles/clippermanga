// Atalhos do teclado que o usuário pode trocar na tela /comandos. Guardados neste navegador (localStorage) e lidos a cada
// tecla apertada: a troca vale na hora, em todos os editores. Roda no navegador; nada aqui depende do servidor.
export const COMMANDS = [
  { id: 'undo', group: 'Edição', key: 'Ctrl+KeyZ', label: 'Desfazer ajuste', help: 'Desfaz o último ajuste. Pode ser uma tecla sozinha (ex.: T ou Q) ou Ctrl + tecla.' },
  { id: 'neighbourPrev', group: 'Imagem', key: 'ArrowLeft', label: 'Usar a imagem anterior', help: 'Troca a imagem que está passando pela de antes. Apertar de novo desvincula.' },
  { id: 'neighbourNext', group: 'Imagem', key: 'ArrowRight', label: 'Usar a imagem posterior', help: 'Troca a imagem que está passando pela de depois. Apertar de novo desvincula.' },
  { id: 'scroll', group: 'Imagem', key: 'KeyS', label: 'Ligar/desligar o scroll', help: 'Efeito de rolagem na imagem atual e nas partes seguidas ligadas a ela. Só você liga: a IA e o editor nunca ligam sozinhos.' },
  { id: 'rotate90', group: 'Imagem', key: 'NumpadAdd', label: 'Girar a imagem 90°', help: 'Gira a imagem que está passando 90° a cada toque (0 → 90 → 180 → 270).' },
  { id: 'leftShrink', group: 'Recorte', key: 'Numpad7', label: 'Diminuir pela esquerda', help: 'Sobe a borda da esquerda do recorte, um passo por toque.' },
  { id: 'rightShrink', group: 'Recorte', key: 'Numpad8', label: 'Diminuir pela direita', help: 'Puxa a borda da direita do recorte para dentro, um passo por toque.' },
  { id: 'snapWide', group: 'Recorte', key: 'KeyA', label: 'Encaixar no quadro (largura toda)', help: 'Cola o topo e a base do recorte nas bordas do quadro. Sai sem scroll.' },
  { id: 'snapTight', group: 'Recorte', key: 'KeyZ', label: 'Encaixar justo no desenho', help: 'Cola os quatro lados do recorte no desenho. Sai sem scroll.' },
  { id: 'bottomGrow', group: 'Recorte', key: 'Numpad1', label: 'Crescer a base', help: 'Aumenta o recorte para baixo, um passo por toque (segurar repete).' },
  { id: 'bottomShrink', group: 'Recorte', key: 'Numpad2', label: 'Diminuir a base', help: 'Sobe a borda de baixo, um passo por toque.' },
  { id: 'topGrow', group: 'Recorte', key: 'Numpad4', label: 'Crescer o topo', help: 'Aumenta o recorte para cima, um passo por toque.' },
  { id: 'topShrink', group: 'Recorte', key: 'Numpad5', label: 'Diminuir o topo', help: 'Desce a borda de cima, um passo por toque.' },
  { id: 'play', group: 'Navegação', key: 'Space', label: 'Tocar / pausar', help: 'Toca ou pausa o vídeo renderizado no editor.' },
  { id: 'nextImage', group: 'Navegação', key: 'Alt', label: 'Ir para a próxima imagem', help: 'Próxima imagem da fala ou a primeira da parte seguinte.' },
  { id: 'prevImage', group: 'Navegação', key: 'Shift', label: 'Voltar para a imagem anterior', help: 'Imagem anterior da fala ou a última da parte de antes.' },
  { id: 'jumpOther', group: 'Navegação', key: 'CapsLock', label: 'Ir até "Usar outra imagem aqui"', help: 'Rola o painel até as imagens vizinhas (ou as cenas marcadas).' },
  { id: 'deletePart', group: 'Navegação', key: 'Delete', label: 'Apagar a parte selecionada', help: 'Remove a parte selecionada da linha do tempo.' },
] as const;

export type CommandId = (typeof COMMANDS)[number]['id'];
const STORE = 'app-keys';

/** Tecla apertada, pela posição física; os dois Shift e os dois Alt contam como um só. */
export const codeOf = (e: { code: string }) => e.code.replace(/^(Shift|Alt)(Left|Right)$/, '$1');
/** Teclas que não podem virar atalho. */
export const RESERVED = /^(Escape|Tab|Enter|NumpadEnter|F\d+|(Control|Meta)(Left|Right)|NumLock)$/;

export function readKeys(): Record<CommandId, string> {
  const keys = Object.fromEntries(COMMANDS.map((c) => [c.id, c.key])) as Record<CommandId, string>;
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, unknown>;
    for (const c of COMMANDS) if (typeof saved[c.id] === 'string') keys[c.id] = saved[c.id] as string;
  } catch {
    /* sem storage: valem os padrões */
  }
  return keys;
}

export function saveKeys(keys: Record<CommandId, string> | null): void {
  try {
    if (keys) localStorage.setItem(STORE, JSON.stringify(keys));
    else localStorage.removeItem(STORE);
  } catch {
    /* sem storage */
  }
}

/** A tecla apertada como é guardada: com "Ctrl+" na frente quando o Ctrl (ou ⌘) está junto. */
export const comboOf = (e: { code: string; ctrlKey?: boolean; metaKey?: boolean }) => (e.ctrlKey || e.metaKey ? `Ctrl+${codeOf(e)}` : codeOf(e));

/** Comando ligado à tecla apertada, se houver. */
export function commandOf(e: { code: string; ctrlKey?: boolean; metaKey?: boolean }): CommandId | undefined {
  const code = comboOf(e), keys = readKeys();
  return COMMANDS.find((c) => keys[c.id] === code)?.id;
}

const NAMES: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: 'Espaço', CapsLock: 'Caps Lock', Delete: 'Delete', NumpadAdd: 'Num +', NumpadSubtract: 'Num −', NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadDecimal: 'Num ,' };
export const keyName = (code: string): string =>
  code.startsWith('Ctrl+') ? `Ctrl + ${keyName(code.slice(5))}` : NAMES[code] ?? code.replace(/^Key|^Digit/, '').replace(/^Numpad/, 'Num ');
export const keyOf = (id: CommandId) => keyName(readKeys()[id]);
