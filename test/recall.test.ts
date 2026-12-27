import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { mkTempConfig } from '../test-support/config';
import { MemoryStore } from '../src/memory/store';
import { buildMemoryHandlers } from '../src/tools/memory';
import { buildFailureHandlers } from '../src/tools/failure-memory';

test('rank identifier words, normalized Unicode and source labels without unrelated matches', () => {
  const { config, cleanup } = mkTempConfig();
  try {
    const store = new MemoryStore(config.memoryDir);
    store.store({ title: 'False positive', body: 'What is the cause?' });
    const id = store.store({ title: 'rotateAPIKey', body: 'क्रेडेंशियल café 東京', source: 'incident-483' });
    for (const q of ['how do we rotate the api key?', 'क्रेडेंशियल', 'cafe\u0301', '東京', 'incident-483', 'rotateapikey']) {
      assert.deepEqual(store.search(q).map(r => r.doc.id), [id], q);
    }
    assert.deepEqual(store.search('大阪'), []);
    const unicode = store.store({ title: '設定', body: '内容' });
    assert.equal(store.store({ title: '設定', body: '新版' }), unicode);
    const reserved = store.store({ title: 'Index', body: 'Keep this' });
    assert.match(store.get(reserved)!.body, /Keep this/);
  } finally { cleanup(); }
});

test('project recall is isolated by default, explicit cross-project and filtered reads still work', async () => {
  const { config, cleanup } = mkTempConfig();
  try {
    const h = buildMemoryHandlers(config);
    h.jambavan_memory_store({ title: 'Foreign', body: 'sync', scope: 'elsewhere' });
    h.jambavan_memory_store({ title: 'Primary', body: 'sync', source: 'PR-7', tags: ['api'], type: 'Decision' });
    h.jambavan_memory_store({ title: 'Unrelated', body: 'sync', tags: ['db'] });
    for (const query of [undefined, 'sync']) {
      const read = (opts: object) => h.jambavan_memory_read({ query, ...opts });
      assert.doesNotMatch(await read({}), /Foreign/);
      assert.match(await read({ scope: '*' }), /Foreign/);
      assert.match(await read({ scope: 'elsewhere' }), /Foreign/);
      for (const filter of [{ tag: 'api' }, { type: 'Decision' }, { source: 'PR-7' }]) {
        const found = await read({ ...filter, limit: 1 });
        assert.match(found, /Primary/);
        assert.match(found, /PR-7/);
        assert.doesNotMatch(found, /Unrelated/);
      }
    }
  } finally { cleanup(); }
});

test('replacing a decision keeps history, preserves status on get and refuses cross-project retirement', async () => {
  const { config, cleanup } = mkTempConfig();
  try {
    const h = buildMemoryHandlers(config);
    const old = h.jambavan_memory_store({ title: 'Old', body: 'Postgres' }).split('ID: ')[1];
    assert.throws(() => h.jambavan_memory_store({ scope: 'elsewhere', title: 'Bad', body: 'x', supersedes: old }), /scope/);
    assert.throws(() => h.jambavan_memory_store({ title: 'Old', body: 'x', supersedes: old }), /itself/);
    h.jambavan_memory_store({ title: 'New', body: 'SQLite', supersedes: old });
    assert.doesNotMatch(await h.jambavan_memory_read({}), /Postgres/);
    assert.match(await h.jambavan_memory_read({ id: old }), /INVALIDATED/);
    assert.match(await h.jambavan_memory_read({ query: 'Postgres', include_invalidated: true }), /INVALIDATED/);
    assert.match(h.jambavan_memory_forget({ id: old, mode: 'restore' }), /Restored/);
    assert.match(await h.jambavan_memory_read({}), /Postgres/);
  } finally { cleanup(); }
});

test('failure search filters before ranking even with many matching ordinary memories', () => {
  const { config, cleanup } = mkTempConfig();
  try {
    const h = buildMemoryHandlers(config);
    for (let i = 0; i < 8; i++) h.jambavan_memory_store({ title: 'timeout ' + i, body: 'timeout' });
    const f = buildFailureHandlers(config);
    f.jambavan_failure_store({ command: 'build', symptom: 'timeout' });
    assert.match(f.jambavan_failure_search({ query: 'timeout', limit: 1 }), /Failure: build/);
  } finally { cleanup(); }
});

test('scope links, unsafe IDs, reserved files and wildcard writes cannot escape the selected archive', () => {
  const { root, config, cleanup } = mkTempConfig();
  try {
    const store = new MemoryStore(config.memoryDir);
    const outside = path.join(root, 'elsewhere');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(config.memoryDir, 'linked'), 'junction');
    const record = { title: 'note', body: 'untrusted' };
    assert.throws(() => store.store({ ...record, scope: 'linked' }), /symbolic link/);
    assert.throws(() => store.store({ ...record, scope: '*' }), /single scope/);
    assert.throws(() => store.store({ ...record, type: 'note\nscope: other' }), /single line/);
    assert.equal(store.get('../elsewhere/note'), null);
    assert.equal(store.delete('demo/index'), false);
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally { cleanup(); }
});

test('a long memory shows the relevant excerpt with a bounded preview', async () => {
  const { config, cleanup } = mkTempConfig();
  try {
    const h = buildMemoryHandlers(config);
    h.jambavan_memory_store({ title: 'Investigation', body: 'details\n'.repeat(150) + 'needle' + ' text'.repeat(200) });
    const result = await h.jambavan_memory_read({ query: 'needle' });
    assert.match(result, /needle/);
    assert.ok(result.length < 1000);
  } finally { cleanup(); }
});
