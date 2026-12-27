// Exercise the installed CLI and stdio server from outside the checkout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { ListRootsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const { version } = require('../package.json');

async function main() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jambavan-package-')));
  const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { encoding: 'utf8' });
  const out = process.argv[2] || temp;
  try {
    const archive = path.join(out, npm('pack', '--silent', '--pack-destination', out).trim().split('\n').pop());
    npm('install', '--registry=https://registry.npmjs.org', '--no-audit', '--no-fund', '--prefix', temp, archive);
    const cli = path.join(temp, 'node_modules', '.bin', 'jambavan');
    const root = path.join(temp, 'repo');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    fs.writeFileSync(path.join(root, 'example.ts'), 'export function computeInvoiceTotal() { return 42; }\n');
    const env = { PATH: process.env.PATH, HOME: temp, JAMBAVAN_MEMORY_HOME: path.join(temp, 'memory') };
    const run = (args, input) => execFileSync(cli, args, { cwd: root, env, encoding: 'utf8', input, timeout: 15000 });
    assert.equal(run(['--version']).trim(), version);
    const input = JSON.stringify({ role: 'user', message: { content: 'Remember the invoice rounding rule' } });
    const args = ['memory', 'import', 'cursor', 'checkout'];
    assert.match(run(args, input), /Preview: 1 new/);
    assert.match(run([...args, '--apply'], input), /Stored 1/);
    const found = run(['memory', 'search', 'rounding']);
    assert.match(found, /invoice rounding/);
    assert.match(run(['memory', 'get', found.match(/ID: (\S+)/)[1]]), /invoice rounding/);

    for (const mode of ['cwd-project', 'env', 'client-roots']) {
      const roots = mode === 'client-roots';
      const client = new Client({ name: 'package-check', version }, { capabilities: roots ? { roots: {} } : {} });
      if (roots) client.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [{ uri: pathToFileURL(root).href }] }));
      const transport = new StdioClientTransport({
        command: cli, cwd: mode === 'cwd-project' ? root : temp,
        env: mode === 'env' ? { ...env, JAMBAVAN_ROOT: root } : env,
      });
      try {
        await client.connect(transport);
        assert.equal(client.getServerVersion().version, version);
        const tools = (await client.listTools()).tools;
        assert.equal(tools.length, 9);
        assert.ok((await client.callTool({ name: 'read_file', arguments: { path: 'example.ts' } })).isError);
        assert.ok(!tools.some(t => ['bash', 'write_file', 'patch_file'].includes(t.name)));
        assert.equal((await client.listPrompts()).prompts.length, 5);
        const call = async (name, args = {}) => {
          const res = await client.callTool({ name, arguments: args });
          assert.ok(!res.isError, res.content[0].text);
          return res.content[0].text;
        };
        assert.ok((await call('jambavan_doctor')).includes(root + ' (source: ' + mode + ')'));

        await call('jambavan_memory_store', { title: 'Note', body: 'automobile' });
        assert.match(await call('jambavan_memory_read', { query: 'car' }), /automobile/);
        const context = await call('jambavan_context', { query: 'invoice total' });
        assert.match(context, /computeInvoiceTotal/);
        assert.match(context, /invoice rounding/);
        console.log(mode + ' passed');
      } finally { await client.close(); }
    }
    console.log('Verified jambavan@' + version);
    if (process.argv[2] && process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'package=' + archive + '\n');
  } finally { fs.rmSync(temp, { force: true, recursive: true }); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
