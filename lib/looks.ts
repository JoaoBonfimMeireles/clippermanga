// Narração que identifica gente pela roupa, cabelo ou corpo ("o homem de camiseta"): sinal de que a IA não reconheceu quem é.
const WHO = '(?:homem|mulher|rapaz|jovem|garoto|garota|menino|menina|sujeito|moç[oa]|pessoa|figura)';
const LOOK = '(?:camis\\p{L}*|roupa\\p{L}*|casaco|jaqueta|terno|capuz|capa|short\\p{L}*|calça\\p{L}*|uniforme|óculos|cabelos?|cicatriz|piercings?|armadura|ombreira|manto|colete|regata|moletom|blusa|bermuda|gola|cinto|boné|kimono|pintas?|olhos?|rosto|barba|franja|expressão)';
const BY_LOOKS = new RegExp(`(?<!\\p{L})(?:${WHO}\\s+(?:\\p{L}+\\s+)?(?:de|com|do|da)\\s+(?:\\p{L}+\\s+)?${LOOK}|(?:o|a)\\s+(?:de|da|do)\\s+${LOOK})(?!\\p{L})`, 'iu');

export const labelsByLooks = (text: string): boolean => BY_LOOKS.test(text);
