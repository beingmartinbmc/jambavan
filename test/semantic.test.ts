import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { SQLite } from '../src/index/sqlite';
import { mkTempConfig, withEnv } from '../test-support/config';
import { buildMemoryHandlers } from '../src/tools/memory';
import { MemoryStore } from '../src/memory/store';
import { projectMemoryContext } from '../src/mcp/server';

const defaultModel = process.env.JAMBAVAN_EMBED_MODEL;
test.beforeEach(() => { delete process.env.JAMBAVAN_EMBED_MODEL; });
test.afterEach(() => { if (defaultModel !== undefined) process.env.JAMBAVAN_EMBED_MODEL = defaultModel; });

test('default recall and context find paraphrases offline', async t => {
  const { config, cleanup } = mkTempConfig();
  t.after(cleanup);
  const h = buildMemoryHandlers(config);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network'); });
  h.jambavan_memory_store({ title: 'Note', body: 'automobile' });
  h.jambavan_memory_store({ title: 'Holiday', body: 'beach' });
  h.jambavan_memory_store({ title: 'Private', body: 'car', scope: 'elsewhere' });
  const read = () => h.jambavan_memory_read({ query: 'car' });
  assert.match(await read(), /Note/);
  assert.doesNotMatch(await read(), /Holiday|Private/);
  assert.match(projectMemoryContext(config, 'car', 500), /Note/);
  h.jambavan_memory_store({ title: 'Note', body: 'cabbage' });
  assert.doesNotMatch(await read(), /Note/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('exact terms beat related results, and filters and retirement precede ranking', async t => {
  const { config, cleanup } = mkTempConfig();
  t.after(cleanup);
  const h = buildMemoryHandlers(config);
  h.jambavan_memory_store({ title: 'Car', body: 'electric', tags: ['sales'] });
  const id = h.jambavan_memory_store({ title: 'Note', body: 'automobile', tags: ['support'] }).split(' ').pop()!;
  assert.match(await h.jambavan_memory_read({ query: 'car', limit: 1 }), /^## Car\n/);
  const read = () => h.jambavan_memory_read({ query: 'car', tag: 'support' });
  assert.match(await read(), /Note/);
  h.jambavan_memory_forget({ id });
  assert.match(await read(), /No memories/);
  h.jambavan_memory_forget({ id, mode: 'restore' });
  assert.match(await read(), /Note/);
  h.jambavan_memory_forget({ id, mode: 'delete' });
  assert.match(await read(), /No memories/);
});

test('a broken SQLite vector cache never prevents offline semantic recall', async t => {
  const { config, cleanup } = mkTempConfig();
  t.after(cleanup);
  const h = buildMemoryHandlers(config);
  h.jambavan_memory_store({ title: 'Note', body: 'automobile' });
  fs.writeFileSync(path.join(config.memoryDir, '.vectors.db'), 'broken');
  assert.match(await h.jambavan_memory_read({ query: 'car' }), /Note/);
});

test('semantic matches are not limited to the 512 newest records', t => {
  const { config, cleanup } = mkTempConfig();
  t.after(cleanup);
  const store = new MemoryStore(config.memoryDir);
  store.storeMany([{ scope: 'test', title: 'Note', body: 'automobile', timestamp: '2001-01-01T00:00:00Z' },
    ...Array.from({ length: 513 }, (_, i) => ({ scope: 'test', title: 'Wave ' + i, body: 'beach' }))]);
  assert.equal(store.search('car', { limit: 1 })[0]?.doc.id, 'test/note');
});

test('the SQLite cache reuses unchanged rows and removes deleted IDs and scopes', { skip: !SQLite }, t => {
  const { config, cleanup } = mkTempConfig();
  t.after(cleanup);
  const store = new MemoryStore(config.memoryDir);
  const input = { scope: 'test', title: 'Note', body: 'automobile' };
  const id = store.store(input);
  store.store({ ...input, title: 'Second' });
  store.store({ ...input, scope: 'another' });
  const search = () => store.search('car', { scope: 'test' });
  search();
  const db = new SQLite!(path.join(config.memoryDir, '.vectors.db'));
  try {
    const rows = () => db.prepare('SELECT rowid, id, digest FROM vectors ORDER BY id').all();
    const first = rows();
    assert.equal(first.length, 2);
    search();
    assert.deepEqual(rows(), first);
    store.store({ ...input, body: 'submarine' });
    search();
    assert.notEqual(rows()[0].digest, first[0].digest);
    store.delete(id);
    assert.equal(rows().length, 1);
    store.deleteByScope('test');
    assert.equal(rows().length, 0);
  } finally { db.close(); }
});

test('a configured local model automatically filters before embedding and reuses unchanged vectors', async t => {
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
  const read = () => h.jambavan_memory_read({ query: 'car' });
  await withEnv({ JAMBAVAN_EMBED_MODEL: 'local-test' }, async () => {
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
      const result = await h.jambavan_memory_read({ query: 'backoff' });
      assert.match(result, /Warning:.*built-in semantic search/);
      assert.match(result, /Retry/);
      assert.doesNotMatch(result, /service-private/);
      stub.mock.restore();
    }
  });
});
