// Exercise actual client binaries in disposable profiles. No model turns.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jambavan-host-')));
const cwd = path.join(home, 'project');
const entry = path.resolve(__dirname, '../dist/index.js');
const env = {
  PATH: process.env.PATH, HOME: home, CODEX_HOME: path.join(home, '.codex'),
  CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  JAMBAVAN_MEMORY_HOME: path.join(home, 'memory'),
};
const config = path.join(home, '.cursor', 'mcp.json');
const tools = ['context', 'doctor', 'failure_store', 'graph', 'memory_forget', 'memory_read',
  'memory_store', 'review_pack', 'session_handoff'].map(name => 'jambavan_' + name);

async function check(command, args, test) {
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  const receive = async predicate => {
    for (;;) {
      const { value, done } = await lines.next();
      assert.ok(!done, command + ' closed before replying');
      const message = JSON.parse(value);
      if (predicate(message)) return message;
    }
  };
  const timeout = setTimeout(() => child.kill(), 30000);
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  try {
    await Promise.race([test(send, receive), closed.then(() => { throw new Error(command + ' exited early'); })]);
  } finally {
    clearTimeout(timeout);
    child.kill();
    await closed;
  }
  console.log(command + ' passed');
}

async function codex() {
  await check('codex', ['app-server', '--stdio',
    '-c', 'mcp_servers.jambavan.command=' + JSON.stringify(process.execPath),
    '-c', 'mcp_servers.jambavan.args=' + JSON.stringify([entry]),
    '-c', 'mcp_servers.jambavan.env.JAMBAVAN_MEMORY_HOME=' + JSON.stringify(env.JAMBAVAN_MEMORY_HOME),
  ], async (send, receive) => {
    let id = 0;
    const call = async (method, params) => {
      send({ id: ++id, method, params });
      const msg = await receive(m => m.id === id);
      assert.ok(!msg.error, msg.error?.message);
      return msg.result;
    };
    await call('initialize', { clientInfo: { name: 'jambavan_check', version: '1' }, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
    const { thread } = await call('thread/start', { cwd, ephemeral: true });
    const threadId = thread.id;
    const { data } = await call('mcpServerStatus/list', { threadId });
    assert.deepEqual(Object.keys(data.find(s => s.name === 'jambavan').tools).sort(), tools);
    const invoke = async (tool, args = {}) => {
      const response = await call('mcpServer/tool/call', { threadId, server: 'jambavan', tool, arguments: args });
      assert.ok(!response.isError);
      return response.content[0].text;
    };
    assert.ok((await invoke('jambavan_doctor')).includes(cwd));
    assert.match(await invoke('jambavan_context', { query: 'invoice total' }), /computeInvoiceTotal/);
    await invoke('jambavan_memory_store', { title: 'Note', body: 'automobile' });
    assert.match(await invoke('jambavan_memory_read', { query: 'car' }), /automobile/);
    const query = 'How do we avoid billing someone twice after a timeout?';
    await invoke('jambavan_memory_store', { title: 'Gateway', body: 'Reuse the payment idempotency key to prevent a second charge on retry.' });
    await invoke('jambavan_memory_store', { title: 'Network', body: 'Close the connection after a timeout.' });
    assert.match(await invoke('jambavan_memory_read', { query, limit: 1 }), /^## Gateway/);
    assert.match(await invoke('jambavan_context', { query }), /### Gateway/);
  });
}

async function claude() {
  await check('claude', ['--print', '--verbose', '--no-session-persistence', '--strict-mcp-config',
    '--mcp-config', config, '--input-format', 'stream-json', '--output-format', 'stream-json'],
  async (send, receive) => {
    let id = 0;
    const request = async subtype => {
      const request_id = String(++id);
      send({ type: 'control_request', request_id, request: { subtype } });
      const { response } = await receive(m => m.type === 'control_response' && m.response.request_id === request_id);
      assert.equal(response.subtype, 'success');
      return response.response;
    };
    await request('initialize');
    for (let i = 0; i < 20; i++) {
      const { mcpServers } = await request('mcp_status');
      const server = mcpServers.find(s => s.name === 'jambavan');
      if (server?.status === 'connected' && server.tools?.length) {
        assert.deepEqual(server.tools.map(t => t.name).sort(), tools);
        return;
      }
      await delay(250);
    }
    assert.fail('Claude Code did not connect to Jambavan');
  });
}

function cursor() {
  const mcp = verb => execFileSync('cursor-agent', ['mcp', verb, 'jambavan'], { env, cwd, timeout: 30000, encoding: 'utf8' });
  const help = execFileSync('cursor-agent', ['mcp', '--help'], { env, cwd, timeout: 30000, encoding: 'utf8' });
  assert.match(help, /^\s+enable\b/m, 'The isolated Cursor check needs a CLI with mcp enable support');
  mcp('enable');
  const output = mcp('list-tools');
  assert.deepEqual([...output.matchAll(/- (jambavan_\w+) \(/g)].map(m => m[1]).sort(), tools);
  console.log('cursor-agent passed');
}

async function main() {
  for (const dir of [cwd, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR, path.dirname(config)]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(cwd, 'package.json'), '{}');
  fs.writeFileSync(path.join(cwd, 'example.ts'), 'export function computeInvoiceTotal() { return 42; }');
  fs.writeFileSync(config, JSON.stringify({ mcpServers: { jambavan: { command: process.execPath, args: [entry] } } }));
  const clients = { codex, claude, cursor };
  const requested = process.argv.slice(2);
  for (const name of requested.length ? requested : Object.keys(clients)) {
    assert.ok(Object.hasOwn(clients, name));
    await clients[name]();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(home, { recursive: true, force: true }));
