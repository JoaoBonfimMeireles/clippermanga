// Testa o cliente do Antigravity (packages/ai-providers/src/antigravity-acp.ts) contra um servidor ACP de mentira.
// Sem rede, sem conta e sem gastar cota. Uso: npx tsx scripts/test-antigravity.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CLIPPER_ROOT ??= process.cwd();
const { AntigravityProvider, antigravityRecords } = await import('@clipper/ai-providers');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-acp-test-'));
const fake = path.join(dir, 'fake.mjs');
fs.writeFileSync(fake, `
import readline from 'node:readline';
const mode = process.argv[2];
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let model = '', denied = false, promptId, pics = 0;
const answer = () => {
  const text = JSON.stringify({ model, denied, pics });
  for (const t of [text.slice(0, 5), text.slice(5)]) send({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } } } });
  send({ id: promptId, result: { stopReason: 'end_turn', ...(mode === 'usage' ? { usage: { inputTokens: 100, outputTokens: 7 } } : {}) } });
};
console.log('aviso solto');
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === 'session/new') send({ id: m.id, result: { sessionId: 's', ...(mode === 'config' ? { configOptions: [{ id: 'mdl', category: 'model' }] } : {}) } });
  else if (m.method === 'session/set_config_option') { model = 'config:' + m.params.value; send({ id: m.id, result: {} }); }
  else if (m.method === 'session/set_model') {
    if (mode === 'badmodel') return send({ id: m.id, error: { code: -32602, message: 'Invalid model selection' } });
    model = m.params.modelId; send({ id: m.id, result: {} });
  } else if (m.method === 'session/prompt') {
    if (mode === 'die') { console.error('quota exhausted'); process.exit(3); }
    if (mode === 'hang') return;
    promptId = m.id; pics = m.params.prompt.filter((p) => p.type === 'image').length;
    send({ id: 'perm', method: 'session/request_permission', params: {} });
  } else if (m.id === 'perm') { denied = m.result.outcome.outcome === 'cancelled'; answer(); }
});
`);
const provider = (mode: string) => new AntigravityProvider('modelo-x', 'low', { cli: process.execPath, args: [fake, mode] });
const req = { system: 'sistema', prompt: 'pedido', images: [{ mimeType: 'image/png' as const, base64: 'AA==' }] };

const abort = new AbortController();
setTimeout(() => abort.abort(), 700);
const usage = provider('usage');
await Promise.all([
  usage.complete(req).then((out) => {
    assert.deepEqual(JSON.parse(out), { model: 'modelo-x', denied: true, pics: 1 });
    assert.deepEqual(usage.usage, { calls: 1, inputTokens: 100, outputTokens: 7 });
  }),
  provider('config').complete(req).then((out) => assert.equal(JSON.parse(out).model, 'config:modelo-x')),
  assert.rejects(provider('badmodel').complete(req), /invalid model selection/i),
  assert.rejects(provider('die').complete(req), /código 3.*quota exhausted/s),
  assert.rejects(provider('hang').complete({ ...req, signal: abort.signal }), /Cancelado/),
]);
assert.equal(antigravityRecords().length, 2);
assert.equal(antigravityRecords().filter((r) => r.estimated).length, 1);
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('Antigravity (ACP): 5 cenários OK');
