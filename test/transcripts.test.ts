import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { mkTempConfig } from '../test-support/config';
import { MemoryStore } from '../src/memory/store';
import { buildMemoryHandlers } from '../src/tools/memory';
import { awakenReport } from '../src/tools/jambavan';
import { buildSessionHandoffHandlers } from '../src/tools/session-handoff';

const message = { role: 'assistant', content: [{ type: 'text', text: 'Use exponential backoff.' }] };
const rows = (...items: unknown[]) => items.map(item => JSON.stringify(item)).join('\r\n');

for (const [format, record] of Object.entries({
  codex: { type: 'response_item', payload: { type: 'message', ...message, content: [{ type: 'output_text', text: 'Use exponential backoff.' }] } },
  claude: { type: 'assistant', message },
  cursor: { role: 'assistant', message },
})) {
  test(`${format} JSONL previews, preserves evidence, skips repeats, imports appended turns and respects retirement`, async () => {
    const { config, cleanup } = mkTempConfig();
    try {
      const h = buildMemoryHandlers(config);
      const timestamp = '2026-01-12T10:00:00.000Z';
      const input = { format, source: 'retry-investigation', text: rows({ ...record, timestamp }) };
      assert.match(h.jambavan_memory_mine_session(input), /Preview.*1 new/);
      assert.ok(!fs.existsSync(config.memoryDir));
      const save = (text = input.text) => h.jambavan_memory_mine_session({ ...input, text, apply: true });
      assert.match(save(), /Stored 1/);
      const store = new MemoryStore(config.memoryDir);
      const [doc] = store.list();
      assert.equal(doc.frontmatter.timestamp, timestamp);
      assert.equal(doc.frontmatter.source, input.source);
      assert.match(await h.jambavan_memory_read({ query: 'backoff', tag: format }), /retry-investigation/);
      assert.doesNotMatch(awakenReport(config), /exponential backoff/);
      assert.doesNotMatch(buildSessionHandoffHandlers(config).jambavan_session_export({}), /exponential backoff/);
      assert.match(save(), /Stored 0/);
      store.invalidate(doc.id);
      assert.match(save(rows({ ...record, timestamp }, record)), /Stored 1/);
      assert.equal(store.list().length, 1);
      assert.equal(store.get(doc.id)?.frontmatter.invalidated, true);
    } finally { cleanup(); }
  });
}

test('only message text is persisted, with credential redaction before title, index and log generation', () => {
  const { config, cleanup } = mkTempConfig();
  try {
    const text = rows(
      { role: 'system', message: { content: 'excluded' } },
      { role: 'user', message: { content: '<user_query>rotate password=hunter2 {"api_key":"invisible"}</user_query>excluded' } },
      { role: 'assistant', message: { content: [
        { type: 'thinking', text: 'excluded' }, { type: 'tool_result', text: 'excluded' },
        { type: 'text', text: 'Authorization: Bearer abcxyz' },
      ] } },
    );
    buildMemoryHandlers(config).jambavan_memory_mine_session({ format: 'cursor', source: 'demo', text, apply: true });
    const store = new MemoryStore(config.memoryDir);
    assert.equal(store.list().length, 2);
    for (const file of fs.readdirSync(config.memoryDir, { recursive: true, encoding: 'utf8' })) {
      if (file.endsWith('.md')) assert.doesNotMatch(fs.readFileSync(config.memoryDir + '/' + file, 'utf8'), /hunter2|invisible|excluded|abcxyz/);
    }
  } finally { cleanup(); }
});

test('reject malformed or oversized transcripts before writing, and skip Codex non-message events', () => {
  const { config, cleanup } = mkTempConfig();
  try {
    const mine = buildMemoryHandlers(config).jambavan_memory_mine_session;
    const input = { source: 'demo', format: 'codex', apply: true };
    const row = { type: 'response_item', payload: { type: 'message', role: 'user', content: 'question' } };
    assert.throws(() => mine({ ...input, text: rows(row) + '\n{' }), /line 2/);
    assert.throws(() => mine({ ...input, text: 'a'.repeat(8 * 1024 * 1024 + 1) }), /8 MiB/);
    assert.throws(() => mine({ ...input, text: rows(row), source: '' }), /source/);
    assert.throws(() => mine({ ...input, text: rows(row), format: 'unknown' }), /format/);
    assert.match(mine({ ...input, text: rows({ type: 'event_msg' }, { ...row, payload: { ...row.payload, content: '# AGENTS.md instructions' } }) }), /0/);
    assert.ok(!fs.existsSync(config.memoryDir));
  } finally { cleanup(); }
});
