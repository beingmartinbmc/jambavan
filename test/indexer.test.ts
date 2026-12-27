import { SQLite } from '../src/index/sqlite';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { JambavanIndex } from '../src/index/indexer';
import { mkTempConfig } from '../test-support/config';

function writeSrc(root: string, relPath: string, content: string): void {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf-8');
}

test('JambavanIndex: reports per-run and persistent symbols and self-ignores generated state', async () => {
  const { config, root, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  try {
    writeSrc(root, 'a.ts', 'export function indexedOnce() { return 1; }');
    const cold = await idx.index();
    const warm = await idx.index();

    assert.ok(cold.indexedSymbols > 0);
    assert.equal(cold.totalSymbols, cold.indexedSymbols);
    assert.equal(warm.indexedSymbols, 0);
    assert.equal(warm.totalSymbols, cold.totalSymbols);
    assert.equal(fs.readFileSync(path.join(config.indexDir, '.gitignore'), 'utf8'), '*\n');
  } finally { idx.close(); cleanup(); }
});

test('JambavanIndex.indexFile: forced watcher reindex catches preserved-metadata edits', async () => {
  const { config, root, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  try {
    const filePath = path.join(root, 'same-metadata.ts');
    writeSrc(root, 'same-metadata.ts', 'export function beforeName() { return 1; }');
    await idx.index();
    const original = fs.statSync(filePath);
    const fixedMtimeMs = Math.floor(original.mtimeMs / 1000) * 1000;
    fs.utimesSync(filePath, original.atimeMs / 1000, fixedMtimeMs / 1000);
    idx.indexFile(filePath, true);

    fs.writeFileSync(filePath, 'export function after_Name() { return 1; }', 'utf-8');
    fs.utimesSync(filePath, original.atimeMs / 1000, fixedMtimeMs / 1000);

    assert.equal(idx.indexFile(filePath), 0, 'metadata fast path skips the explicit scan');
    assert.ok(idx.search('beforeName', 10).length > 0);

    assert.ok(idx.indexFile(filePath, true) > 0, 'watcher force path reparses the file');
    assert.equal(idx.search('beforeName', 10).length, 0);
    assert.ok(idx.search('after_Name', 10).length > 0);
  } finally { idx.close(); cleanup(); }
});

test('JambavanIndex.search: exact name match ranks above prefix and content-only matches', async () => {
  const { config, root, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  try {
    writeSrc(root, 'a.ts', 'export function handler() { return 1; }');
    writeSrc(root, 'b.ts', 'export function handlerFactory() { return handler; }');
    writeSrc(root, 'c.ts', 'export function unrelated() { return "mentions handler in a string"; }');
    await idx.index();

    const results = idx.search('handler', 10);
    assert.ok(results.length >= 2);
    assert.equal(results[0].symbol.name, 'handler', 'exact name match must rank first');
    assert.ok(results[0].score > results[results.length - 1].score);
  } finally { idx.close(); cleanup(); }
});

test('JambavanIndex.search: natural-language stop words are ignored and sparse terms fall back to OR', async () => {
  const { config, root, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  try {
    writeSrc(root, 'auth.ts', 'export function checkAuth() { /* auth middleware for session */ }');
    writeSrc(root, 'other.ts', 'export function otherThing() { /* unrelated */ }');
    await idx.index();

    const both = idx.search('where is the auth middleware?', 10);
    assert.ok(both.some(r => r.symbol.name === 'checkAuth'));

    const sparse = idx.search('auth nonexistentterm12345', 10);
    assert.ok(sparse.some(r => r.symbol.name === 'checkAuth'));
  } finally { idx.close(); cleanup(); }
});

test('JambavanIndex.search: content-only substring match is found via FTS token match', async () => {
  const { config, root, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  try {
    writeSrc(root, 'calc.ts', 'export function total() { return computeSubtotal() + tax; }');
    await idx.index();
    const results = idx.search('computeSubtotal', 10);
    assert.ok(results.some(r => r.symbol.name === 'total'));
  } finally { idx.close(); cleanup(); }
});

test('JambavanIndex.search: never throws on FTS5-special characters in the query', async () => {
  const { config, root, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  try {
    writeSrc(root, 'a.ts', 'export function handler() { return 1; }');
    await idx.index();
    for (const query of ['handler()', 'a:b', '"quoted"', '***', '(((', 'a-b-c']) {
      assert.doesNotThrow(() => idx.search(query, 5), `query "${query}" should not throw`);
    }
  } finally { idx.close(); cleanup(); }
});

test('JambavanIndex.search: deleted files are removed from both symbols and the FTS index', async () => {
  const { config, root, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  try {
    const filePath = path.join(root, 'gone.ts');
    writeSrc(root, 'gone.ts', 'export function vanishingSymbol() { return 1; }');
    await idx.index();
    assert.ok(idx.search('vanishingSymbol', 10).length > 0);

    fs.unlinkSync(filePath);
    await idx.index();
    assert.equal(idx.search('vanishingSymbol', 10).length, 0);
  } finally { idx.close(); cleanup(); }
});

test('JambavanIndex: a parse failure preserves the valid index and explicit indexing retries it', async () => {
  const { config, root, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  try {
    writeSrc(root, 'retry.ts', 'export function validBeforeFailure() { return 1; }');
    await idx.index();
    writeSrc(root, 'retry.ts', 'export function validAfterRetry() { return 2; }\n');

    const internals = idx as unknown as { parser: { parseFile(filePath: string): unknown } };
    const parseFile = internals.parser.parseFile.bind(internals.parser);
    internals.parser.parseFile = () => { throw new Error('synthetic parse failure'); };

    const failed = await idx.index();
    assert.equal(failed.failedFiles, 1);
    assert.ok(idx.search('validBeforeFailure', 10).length > 0);
    assert.equal(idx.search('validAfterRetry', 10).length, 0);
    assert.match(idx.stats().failures[0]?.error ?? '', /synthetic parse failure/);

    internals.parser.parseFile = parseFile;
    const retried = await idx.index();
    assert.equal(retried.failedFiles, 0);
    assert.equal(idx.search('validBeforeFailure', 10).length, 0);
    assert.ok(idx.search('validAfterRetry', 10).length > 0);
  } finally { idx.close(); cleanup(); }
});

test('JambavanIndex: a failed replacement rolls back partial symbol writes', async () => {
  const { config, root, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  try {
    const file = path.join(root, 'transaction.ts');
    writeSrc(root, 'transaction.ts', 'export function stableSymbol() { return 1; }');
    await idx.index();
    writeSrc(root, 'transaction.ts', 'export function replacementSymbol() { return 2; }\n');

    const internals = idx as unknown as {
      parser: { parseFile(filePath: string): {
        filePath: string;
        language: string;
        reExports: never[];
        symbols: Array<Record<string, unknown>>;
      } };
    };
    internals.parser.parseFile = () => ({
      filePath: file,
      language: 'typescript',
      reExports: [],
      symbols: [
        { filePath: file, name: 'partialWrite', type: 'function', startLine: 1, endLine: 1, content: 'ok' },
        { filePath: file, name: 'invalidWrite', type: 'function', startLine: 1, endLine: 1, content: null },
      ],
    });

    const failed = await idx.index();
    assert.equal(failed.failedFiles, 1);
    assert.ok(idx.search('stableSymbol', 10).length > 0);
    assert.equal(idx.search('partialWrite', 10).length, 0);
  } finally { idx.close(); cleanup(); }
});

test('JambavanIndex: reopening an existing DB back-fills the FTS index (migration path)', { skip: !SQLite }, async () => {
  const { config, root, cleanup } = mkTempConfig();
  try {
    writeSrc(root, 'a.ts', 'export function preExisting() { return 1; }');
    const idx1 = new JambavanIndex(config);
    await idx1.index();
    idx1.close();

    // Simulate a pre-FTS5 database: drop the fts table/triggers, leaving plain symbols rows.
    const raw = new SQLite!(path.join(config.indexDir, 'symbols.db'));
    raw.exec('DROP TRIGGER IF EXISTS symbols_ai; DROP TRIGGER IF EXISTS symbols_ad; DROP TRIGGER IF EXISTS symbols_au; DROP TABLE IF EXISTS symbols_fts;');
    raw.close();

    const idx2 = new JambavanIndex(config); // constructor runs initFts() -> should back-fill
    try {
      const results = idx2.search('preExisting', 10);
      assert.ok(results.some(r => r.symbol.name === 'preExisting'), 'FTS index should be back-filled from existing symbols rows');
    } finally { idx2.close(); }
  } finally { cleanup(); }
});

test('identifier words rank before prose, survive reopening and follow incremental edits', async () => {
  const { config, root, cleanup } = mkTempConfig();
  let idx = new JambavanIndex(config);
  try {
    const file = path.join(root, 'a.ts');
    writeSrc(root, 'a.ts', 'export function buildHTTPResponse() { return 200; }');
    writeSrc(root, 'b.ts', 'export function build() { return "how do we build the http response"; }');
    await idx.index();
    idx.close();
    idx = new JambavanIndex(config);
    for (const query of ['how do we build the http response?', 'http response', 'response', 'buildHTTPResponse']) {
      assert.equal(idx.search(query, 1)[0]?.symbol.name, 'buildHTTPResponse', query);
    }
    writeSrc(root, 'a.ts', 'export function readAccountBalance() { return 0; }');
    idx.indexFile(file, true);
    assert.equal(idx.search('balance')[0]?.symbol.name, 'readAccountBalance');
    assert.ok(!idx.search('response').some(r => r.symbol.name === 'buildHTTPResponse'));
    idx.deleteFile(file);
    assert.deepEqual(idx.search('account balance'), []);
  } finally { idx.close(); cleanup(); }
});

test('migrates the pre-v3 symbols table and backfills identifier words without a rescan', { skip: !SQLite }, async () => {
  const { config, root, cleanup } = mkTempConfig();
  let idx = new JambavanIndex(config);
  try {
    writeSrc(root, 'a.ts', 'export function handleBillingDispute() {}');
    await idx.index();
    idx.close();
    const db = new SQLite!(path.join(config.indexDir, 'symbols.db'));
    db.exec('DROP TRIGGER symbols_ai; DROP TRIGGER symbols_ad; DROP TRIGGER symbols_au; DROP TABLE symbols_fts; ALTER TABLE symbols DROP COLUMN words;');
    db.close();
    idx = new JambavanIndex(config);
    assert.equal(idx.search('billing dispute')[0]?.symbol.name, 'handleBillingDispute');
    assert.equal((await idx.index()).indexedFiles, 0);
  } finally { idx.close(); cleanup(); }
});

test('a watcher error stops live updates without terminating the host and permits restart', async () => {
  const { FileWatcher } = await import('../src/index/watcher');
  const { config, cleanup } = mkTempConfig();
  const idx = new JambavanIndex(config);
  const watcher = new FileWatcher(idx, config);
  try {
    watcher.start();
    watcher['watcher']!.emit('error', new Error('EMFILE'));
    assert.equal(watcher.getStatus().running, false);
    assert.match(watcher.getStatus().error!, /EMFILE/);
    watcher.start();
    assert.equal(watcher.getStatus().error, undefined);
    assert.ok(watcher.getStatus().running);
  } finally { watcher.stop(); idx.close(); cleanup(); }
});

test('portable cache supports warm scans, search, removal and recovery from interrupted writes', async t => {
  const { PortableIndex, portableDir } = await import('../src/index/portable');
  const { config, root, cleanup } = mkTempConfig();
  t.after(cleanup);
  const filePath = path.join(root, 'retry.ts');
  const content = 'export function handleHTTPRetry() {}';
  writeSrc(root, 'retry.ts', content);
  const idx = new PortableIndex(config.indexDir);
  assert.ok(idx.isStale(filePath));
  const parsed = { filePath, language: 'typescript', reExports: [], symbols: [
    { type: 'function' as const, name: 'handleHTTPRetry', startLine: 1, endLine: 1, content, filePath },
  ] };
  idx.replace(parsed);
  assert.equal(idx.isStale(filePath), false);
  const dir = path.join(config.indexDir, portableDir);
  fs.writeFileSync(path.join(dir, 'bad.json'), 'truncated');
  const warm = new PortableIndex(config.indexDir);
  assert.equal(warm.stats().totalFiles, 1);
  assert.deepEqual(warm.getAll()[0].symbols, parsed.symbols);
  assert.deepEqual(warm.symbols(filePath), parsed.symbols);
  assert.equal(warm.search(['http', 'retry'], 1, () => 50)[0]?.symbol.name, 'handleHTTPRetry');
  fs.appendFileSync(filePath, '\n');
  assert.ok(warm.isStale(filePath));
  warm.markDeleted(filePath);
  assert.equal(new PortableIndex(config.indexDir).stats().totalFiles, 0);
});
