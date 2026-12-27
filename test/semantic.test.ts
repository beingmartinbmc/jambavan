import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkTempConfig, withEnv } from '../test-support/config';
import { buildMemoryHandlers } from '../src/tools/memory';

test('hybrid recall requires explicit opt-in, filters before embedding and reuses unchanged vectors', async t => {
  const { config, cleanup } = mkTempConfig();
  t.after(cleanup);
  const h = buildMemoryHandlers(config);
  const write = (title: string, body: string, scope?: string) => h.jambavan_memory_store({ title, body, scope });
  write('Vacation', 'ocean');
  write('Vehicle', 'automobile');
  write('Foreign', 'private', 'elsewhere');
  const batches: string[][] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, req: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/embed');
    assert.equal(req.redirect, 'error');
    const { model, input } = JSON.parse(String(req.body));
    assert.equal(model, 'local-test');
    batches.push(input);
    return Response.json({ embeddings: input.map((x: string) => /automobile|car/.test(x) ? [1, 0] : [0, 1]) });
  });
  const read = (semantic = true) => h.jambavan_memory_read({ query: 'car', semantic });
  await withEnv({ JAMBAVAN_EMBED_MODEL: undefined }, async () => {
    assert.match(await read(), /Set JAMBAVAN_EMBED_MODEL/);
  });
  await withEnv({ JAMBAVAN_EMBED_MODEL: 'local-test' }, async () => {
    assert.match(await read(false), /No memories/);
    assert.equal(batches.length, 0);
    assert.match(await read(), /Vehicle/);
    assert.doesNotMatch(await read(), /Vacation|Foreign/);
    assert.deepEqual(batches.map(b => b.length), [1, 2, 1]);
    assert.doesNotMatch(batches.flat().join(' '), /private/);
    write('Vehicle', 'plane');
    assert.match(await read(), /No memories/);
    assert.match(batches.at(-1)![0], /plane/);
  });
});

test('embedding errors preserve lexical evidence and never expose service details', async t => {
  const { config, cleanup } = mkTempConfig();
  t.after(cleanup);
  const h = buildMemoryHandlers(config);
  h.jambavan_memory_store({ title: 'Retry', body: 'backoff' });
  await withEnv({ JAMBAVAN_EMBED_MODEL: 'test-errors' }, async () => {
    for (const embeddings of [null, [], [[0]], [['x']], [[1, 0]], 'offline']) {
      let calls = 0;
      const stub = t.mock.method(globalThis, 'fetch', async () => {
        if (embeddings === 'offline') throw new Error('service-private');
        return Response.json({ embeddings: calls++ ? [[1]] : embeddings });
      });
      const result = await h.jambavan_memory_read({ query: 'backoff', semantic: true });
      assert.match(result, /Warning:.*keyword matches/);
      assert.match(result, /Retry/);
      assert.doesNotMatch(result, /service-private/);
      stub.mock.restore();
    }
  });
});
