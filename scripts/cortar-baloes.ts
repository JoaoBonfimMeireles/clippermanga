// Tira os balões das bordas dos recortes (ver lib/balloon-trim.ts).
// Uso: tsx scripts/cortar-baloes.ts <id> <baloes.json> [--aplicar] [--incluir-ajustados] [--partes=95,96]
import { trimBalloons } from '../lib/balloon-trim';

const [id, boxesFile] = process.argv.slice(2);
trimBalloons(id, boxesFile, {
  apply: process.argv.includes('--aplicar'),
  all: process.argv.includes('--incluir-ajustados'), // pedido do dono: passar também no que ele ajustou
  only: process.argv.find((a) => a.startsWith('--partes='))?.slice(9).split(',').map(Number),
  log: (m) => console.log(m),
}).then((m) => console.log(m));
