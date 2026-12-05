// Arquivo como corpo de resposta. Substitui Readable.toWeb, que lançava "Controller is already closed" (uncaughtException)
// quando o navegador cancelava o download no meio (pular no player, trocar de página): aqui só lê quando pedem e fecha no cancelamento.
import fs from 'node:fs';

export function fileStream(file: string, range?: { start: number; end: number }): ReadableStream<Uint8Array> {
  const source = fs.createReadStream(file, range);
  const chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await chunks.next();
        if (cancelled) return;
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (e) {
        if (!cancelled) controller.error(e);
      }
    },
    cancel() {
      cancelled = true;
      source.destroy();
    },
  });
}
