import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkTempConfig, withEnv } from '../test-support/config';
import { countTokens } from '../src/context/token-counter';

test('default MCP needs no setup sequence and does not give agents generic file or shell tools', async t => {
  const { root, config, cleanup } = mkTempConfig();
  t.after(cleanup);
  await withEnv({
    JAMBAVAN_ROOT: root, JAMBAVAN_MEMORY_HOME: config.memoryDir, JAMBAVAN_LEGACY_TOOLS: undefined,
    JAMBAVAN_ALLOW_BASH: undefined, JAMBAVAN_ALLOW_WRITE: undefined,
  }, async () => {
    const { startServer } = await import('../src/mcp/server');
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'core-test', version: '1' });
    await startServer(b);
    await client.connect(a);
    t.after(() => client.close());
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), [
      'jambavan_context', 'jambavan_doctor', 'jambavan_failure_store', 'jambavan_graph',
      'jambavan_memory_forget', 'jambavan_memory_read', 'jambavan_memory_store',
      'jambavan_review_pack', 'jambavan_session_handoff',
    ]);
    const size = countTokens(JSON.stringify(tools));
    t.diagnostic(`Default tools/list: ${size} cl100k_base tokens`);
    assert.ok(size < 2500);
    const call = async (name: string, args = {}, error = false) => {
      const res = await client.callTool({ name, arguments: args });
      const text = (res.content as Array<{ text: string }>)[0].text;
      assert.equal(Boolean(res.isError), error, text);
      return text;
    };
    for (const name of ['read_file', 'search', 'list_files', 'write_file', 'patch_file', 'bash']) {
      await call(name, {}, true);
    }
    const file = path.join(root, 'billing.ts');
    fs.writeFileSync(file, 'export function calculateInvoiceTotal() {}');
    fs.writeFileSync(path.join(root, '.gitignore'), 'skip/\n');
    fs.mkdirSync(path.join(root, 'skip'));
    fs.writeFileSync(path.join(root, 'skip', 'secret.ts'), 'export function secretInvoiceTotal() {}');
    const context = await call('jambavan_context', { query: 'invoice total' });
    assert.match(context, /calculateInvoiceTotal/);
    assert.doesNotMatch(context, /secretInvoiceTotal/);
    fs.writeFileSync(file, 'export function revisedInvoiceTotal() { return 1; }');
    assert.match(await call('jambavan_context', { query: 'invoice total' }), /revisedInvoiceTotal/);
    fs.unlinkSync(file);
    assert.doesNotMatch(await call('jambavan_context', { query: 'invoice total' }), /revisedInvoiceTotal/);
    assert.match(await call('jambavan_doctor', { root }), /Tools available:\s+9/);
    const input = { format: 'claude', source: 'review', text: JSON.stringify({ message: { role: 'user', content: 'Round lines first' } }) };
    assert.match(await call('jambavan_session_handoff', input), /Preview/);
    assert.match(await call('jambavan_session_handoff', { ...input, apply: true }), /Stored 1/);
    assert.match(await call('jambavan_memory_read', { status: true }), /sessions/);
    assert.match(await call('jambavan_session_handoff', { ...input, text: '{' }, true), /line 1/);
    assert.match(await call('jambavan_review_pack', { mode: 'bad' }, true), /mode/);
  });
});
