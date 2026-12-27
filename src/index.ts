#!/usr/bin/env node
/**
 * Jambavan — MCP server entrypoint.
 *
 * Jambavan is a Model Context Protocol server.
 * It provides index-aware code tools to any MCP host:
 *   • Claude Code  (claude mcp add)
 *   • Codex CLI    (MCP config)
 *   • Cursor       (.cursor/mcp.json)
 *   • Continue     (~/.continue/mcpServers/jambavan.json)
 *
 * Jambavan does NOT call any LLM itself.
 * The host model thinks. Jambavan acts.
 *
 * Usage:
 *   npx -y jambavan → starts MCP server over stdio
 *   npx -y jambavan --help    → show registration instructions
 *   npx -y jambavan doctor [--issue-report]  → health check or redacted issue report
 *   npx -y jambavan badges    → print local Benchmark/Rin Ledger/Failure Memory README badges
 *   npx -y jambavan evaluate --baseline <json> --jambavan <json> [--format json|markdown]  → compare supplied outcome evidence
 *   npx -y jambavan review-pack [--base <branch>] [--format json|markdown] [--include-worktree]  → review pack for the current branch
 *   npx -y jambavan html-handoff [--out <file>] [--scope <scope>] [--share-safe]  → write interactive HTML handoff report
 *   npx -y jambavan bridge    → convert memories to/from a MemPalace-shaped markdown tree
 *   npx -y jambavan handoff --write-pr-template  → inject the session handoff card into a local PR template
 *   npx -y jambavan gui [--port <n>] [--no-open]  → local dependency-free graph/rin/failure visualizer
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { startServer } from './mcp/server';
import { loadConfig } from './config/jambavan.config';
import { detectHost, doctorIssueReport, doctorReport } from './tools/doctor';
import { JambavanIndex } from './index/indexer';
import { harvestRin } from './tools/vibhishana-niti';
import { buildMemoryHandlers } from './tools/memory';
import { maxTranscriptBytes } from './memory/transcript';
import { MemoryArchive } from './memory/archive';
import { projectScope } from './tools/jambavan';
import type { BenchmarkReport } from './benchmark';
import { exportToMemPalace, importFromMemPalace } from './tools/memory-bridge';
import { buildSessionHandoffHandlers } from './tools/session-handoff';
import { injectHandoffBlock } from './tools/pr-handoff';
import { startGuiServer, openBrowser } from './tools/gui';
import { buildReviewPackJson } from './tools/review-pack-json';
import { buildHtmlHandoff } from './tools/html-handoff';
import { runEvaluationCommand } from './evaluation';
import { formatMigrationReport, migrateLegacyMemory } from './memory/migrate';
import pkg from '../package.json';

const args = process.argv.slice(2);

if (args[0] === '--version') {
  process.stdout.write(`${pkg.version}\n`);
  process.exit(0);
}

if (args[0] === 'evaluate') {
  try {
    process.stdout.write(runEvaluationCommand(args.slice(1)));
    process.exit(0);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
    process.exit(1);
  }
}

async function memoryCommand([action, value, label, flag, ...extra]: string[]): Promise<string> {
  const h = buildMemoryHandlers(loadConfig());
  if (action === 'search' && value?.trim() && (label === undefined || label === '--semantic') && flag === undefined && !extra.length) {
    return h.jambavan_memory_read({ query: value, semantic: label === '--semantic' });
  }
  if (action === 'get' && value && label === undefined) return h.jambavan_memory_read({ id: value });
  if (action === 'import' && value && label && (flag === undefined || flag === '--apply') && !extra.length) {
    if (process.stdin.isTTY) throw new Error('Pipe a JSONL transcript on stdin.');
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > maxTranscriptBytes) throw new Error('Transcript exceeds 8 MiB.');
      chunks.push(chunk);
    }
    if (!bytes || value === 'text' || label.startsWith('--')) throw new Error('Expected codex, claude or cursor JSONL on stdin.');
    return h.jambavan_memory_mine_session({
      format: value, source: label, text: Buffer.concat(chunks).toString('utf8'), apply: flag === '--apply',
    });
  }
  throw new Error('Usage: jambavan memory search "query" [--semantic] | get <id> | import <codex|claude|cursor> <label> [--apply] | migrate [--root <path>] [--apply]');
}

if (args[0] === 'memory' && args[1] !== 'migrate') {
  memoryCommand(args.slice(1)).then(text => console.log(text)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (args[0] === 'memory' && args[1] === 'migrate') {
  try {
    let root = process.cwd();
    let apply = false;
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--apply') {
        if (apply) throw new Error('--apply may be provided only once');
        apply = true;
      } else if (args[i] === '--root') {
        const value = args[++i];
        if (!value) throw new Error('--root requires a path');
        root = fs.realpathSync(path.resolve(value));
        if (!fs.statSync(root).isDirectory()) throw new Error('--root must be a directory');
      } else {
        throw new Error(`Unknown memory migrate option: ${args[i]}`);
      }
    }
    const config = loadConfig({
      projectRoot: root,
      indexDir: path.join(root, '.jambavan'),
      rootSource: 'tool-input',
    });
    const report = migrateLegacyMemory(config, apply);
    process.stdout.write(`${formatMigrationReport(report)}\n`);
    process.exit(report.conflicts.length ? 1 : 0);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
    process.exit(1);
  }
}

if (args[0] === 'review-pack') {
  const values = new Map<string, string>();
  let includeWorktree = false;
  try {
    const known = new Set(['--base', '--max-files', '--format', '--include-worktree']);
    for (let i = 1; i < args.length; i++) {
      const option = args[i];
      if (!known.has(option)) throw new Error(`Unknown review-pack option: ${option}`);
      if (values.has(option) || (option === '--include-worktree' && includeWorktree)) {
        throw new Error(`${option} may be provided only once`);
      }
      if (option === '--include-worktree') {
        includeWorktree = true;
        continue;
      }
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`${option} requires a value`);
      values.set(option, value);
    }
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
    process.exit(1);
  }

  const base = values.get('--base');
  const maxFilesValue = values.get('--max-files');
  const maxFiles = maxFilesValue === undefined ? undefined : Number(maxFilesValue);
  const format = values.get('--format') ?? 'markdown';
  if (format !== 'markdown' && format !== 'json') {
    process.stderr.write('--format must be markdown or json\n');
    process.exit(1);
  }
  if (maxFiles !== undefined && (!Number.isFinite(maxFiles) || maxFiles <= 0)) {
    process.stderr.write('--max-files must be a positive finite number\n');
    process.exit(1);
  }

  const config = loadConfig();
  const index = new JambavanIndex(config);
  void index.index().then(() => {
    if (format === 'json') {
      try {
        const pack = buildReviewPackJson(config, index, base, maxFiles, includeWorktree);
        process.stdout.write(JSON.stringify(pack, null, 2) + '\n');
      } catch (err) {
        process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
        process.exit(1);
      }
    } else {
      // markdown — reuse existing MCP handler
      const { buildReviewPackHandlers } = require('./tools/review-pack') as typeof import('./tools/review-pack');
      const handlers = buildReviewPackHandlers(config, () => index);
      const input: Record<string, unknown> = {};
      if (base)     input['base']      = base;
      if (maxFiles) input['max_files'] = maxFiles;
      if (includeWorktree) input['include_worktree'] = true;
      process.stdout.write(handlers.jambavan_review_pack(input) + '\n');
    }
    index.close();
    process.exit(0);
  });
}

if (args[0] === 'html-handoff') {
  const config = loadConfig();
  const flagVal = (name: string): string | undefined => {
    const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined;
  };
  const outFile = flagVal('--out') ?? path.join(config.projectRoot, 'jambavan-handoff.html');
  const scope   = flagVal('--scope');
  const shareSafe = args.includes('--share-safe');

  const index = new JambavanIndex(config);
  void index.index().then(() => {
    const html = buildHtmlHandoff(config, index, { scope, shareSafe });
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, html, 'utf-8');
    console.log(`Wrote interactive handoff to ${outFile}`);
    index.close();
    process.exit(0);
  });
}

if (args[0] === 'gui') {
  const config = loadConfig();
  const portFlagIdx = args.indexOf('--port');
  const port = portFlagIdx >= 0 ? Number(args[portFlagIdx + 1]) : 4173;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error(`Invalid --port value: ${args[portFlagIdx + 1]}`);
    process.exit(1);
  }

  const index = new JambavanIndex(config);
  void index.index().then((stats) => {
    console.log(`Indexed ${stats.indexedFiles}/${stats.totalFiles} files before starting the GUI.`);
    const server = startGuiServer(config, index, port);
    server.on('error', (err) => {
      console.error(`Failed to start GUI server: ${err.message}`);
      process.exit(1);
    });
    server.on('listening', () => {
      const url = `http://127.0.0.1:${port}`;
      console.log(`Jambavan GUI running at ${url} (Ctrl+C to stop)`);
      if (!args.includes('--no-open')) openBrowser(url);
    });
  });
}

if (args[0] === 'handoff') {
  const config = loadConfig();
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };

  if (!args.includes('--write-pr-template')) {
    console.error('Usage: jambavan handoff --write-pr-template [--scope <scope>] [--share-safe] [--post]');
    process.exit(1);
  }

  const handoffText = buildSessionHandoffHandlers(config).jambavan_session_export({
    scope: flag('--scope'),
    share_safe: args.includes('--share-safe'),
  });
  const templatePath = path.join(config.projectRoot, '.github', 'pull_request_template.md');
  const existing = fs.existsSync(templatePath) ? fs.readFileSync(templatePath, 'utf-8') : '';

  fs.mkdirSync(path.dirname(templatePath), { recursive: true });
  fs.writeFileSync(templatePath, injectHandoffBlock(existing, handoffText), 'utf-8');
  console.log(`Wrote handoff block to ${templatePath}`);

  if (!args.includes('--post')) process.exit(0);

  const tmp = path.join(os.tmpdir(), `jambavan-handoff-${Date.now()}.md`);
  fs.writeFileSync(tmp, handoffText, 'utf-8');
  let posted = true;
  try {
    execFileSync('gh', ['pr', 'comment', '--body-file', tmp], { cwd: config.projectRoot, stdio: 'inherit' });
    console.log('Posted handoff as a PR comment via gh.');
  } catch (err) {
    posted = false;
    console.error(`gh pr comment failed: ${err instanceof Error ? err.message : err}`);
    console.error('Is gh installed, authenticated, and is there an open PR for this branch?');
  }
  fs.rmSync(tmp, { force: true });
  process.exit(posted ? 0 : 1);
}

if (args[0] === 'bridge') {
  const config = loadConfig();
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const defaultDir = path.join(config.indexDir, 'bridge', 'mempalace');

  if (flag('--to') === 'mempalace') {
    const outDir = flag('--out') ?? defaultDir;
    const { files, wings } = exportToMemPalace(config, outDir, flag('--scope'));
    console.log(`Exported ${files} memor${files === 1 ? 'y' : 'ies'} to ${outDir}`);
    console.log(`Wings: ${wings.join(', ') || '(none)'}`);
    console.log(`\nJambavan makes no network calls itself — have your host model walk this tree`);
    console.log(`and call mempalace_add_drawer(wing, room, title, content) once per file.`);
    process.exit(0);
  }

  if (flag('--from') === 'mempalace') {
    const inDir = flag('--in') ?? defaultDir;
    const { imported, skipped } = importFromMemPalace(config, inDir);
    console.log(`Imported ${imported} memor${imported === 1 ? 'y' : 'ies'} from ${inDir}` +
      (skipped ? ` (${skipped} file(s) skipped — no parseable frontmatter)` : ''));
    process.exit(0);
  }

  console.error('Usage: jambavan bridge --to mempalace [--out <dir>] [--scope <scope>]');
  console.error('       jambavan bridge --from mempalace [--in <dir>]');
  process.exit(1);
}

if (args[0] === 'badges') {
  const config = loadConfig();

  let benchmarkCard = '📊 **Benchmark:** no local result available.';
  try {
    // stdio must be explicit: the benchmark spawns a real MCP server subprocess
    // whose "[jambavan] MCP server ready" stderr line otherwise inherits all
    // the way up through this process's own stderr, printing before the
    // copy-paste badge lines below. Piping still preserves err.stderr on failure.
    const raw = execFileSync(process.execPath, [path.join(__dirname, 'benchmark.js'), '--json'], {
      cwd: config.projectRoot, encoding: 'utf-8', timeout: 120_000, maxBuffer: 10 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const report = JSON.parse(raw) as BenchmarkReport;
    benchmarkCard = `📊 **Benchmark:** Jambavan saved ${report.context.savedPct}% context tokens on this repo vs. reading whole files.`;
  } catch (err) {
    process.stderr.write(`[jambavan badges] benchmark run failed, using placeholder card: ${err instanceof Error ? err.message : err}\n`);
  }

  const { markers } = harvestRin(config);
  const noTrigger = markers.filter(m => !m.hasUpgrade).length;
  const rinLedger = markers.length === 0
    ? '🪶 **Rin Ledger:** clean — no tracked debt.'
    : `🪶 **Rin Ledger:** ${markers.length} debt marker${markers.length === 1 ? '' : 's'} tracked, ${noTrigger} with no upgrade trigger.`;

  const failureCount = new MemoryArchive(config).list(projectScope(config))
    .filter(d => d.frontmatter.type === 'FailureRecord').length;
  const failureMemory = `🛡️ **Failure Memory:** ${failureCount} stored failure record${failureCount === 1 ? '' : 's'}.`;

  console.log([benchmarkCard, rinLedger, failureMemory].join('\n'));
  console.error('\n(Paste the lines above into your README. Prefer a rendered badge? Use a shields.io static-badge URL instead — that pulls from an external CDN when the README renders, so it is opt-in, not default.)');
  process.exit(0);
}

if (args[0] === 'doctor') {
  const config = loadConfig();
  const dbPath = path.join(config.indexDir, 'symbols.db');
  let indexStats: { files: number; symbols: number } | undefined;
  if (fs.existsSync(dbPath)) {
    const idx = new JambavanIndex(config);
    const stats = idx.stats();
    indexStats = { files: stats.files.totalFiles, symbols: stats.symbols };
    idx.close();
  }
  const context = {
    allowWrite: process.env.JAMBAVAN_ALLOW_WRITE === '1',
    allowBash: process.env.JAMBAVAN_ALLOW_BASH === '1',
    indexStats,
    host: detectHost(),
  };
  console.log(args.includes('--issue-report')
    ? doctorIssueReport(config, context)
    : doctorReport(config, context));
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
jambavan — local-first MCP server for Claude Code, Cursor, Codex, Continue, and any MCP client
=============================================================================================

No LLM calls, telemetry, or code upload. Source-file mutation and shell execution
are disabled by default; index and memory tools still write local .jambavan state.

Jambavan exposes these MCP tools to the host model:

  jambavan_doctor          Check project root, parsers, permissions and storage
  jambavan_context         Find code, related symbols, project evidence and tests
  jambavan_graph           Trace callers, callees, hotspots and paths
  jambavan_review_pack     Review a branch or trace impact with mode=impact
  jambavan_memory_store    Record or supersede a project decision
  jambavan_memory_read     Recall, filter or search notes and failures
  jambavan_memory_forget   Invalidate, restore or permanently delete a memory
  jambavan_failure_store   Record a failed approach and its resolution
  jambavan_session_handoff Transfer a Markdown handoff or import host JSONL

  Opt-in tools:
  write_file, patch_file, jambavan_compress_prompt  Require JAMBAVAN_ALLOW_WRITE=1
  bash                                              Requires JAMBAVAN_ALLOW_BASH=1

MCP prompts (discipline protocols — no repo access, so they cost no tool schema):

  root_cause       Root-cause investigation protocol (before debugging)
  verify_gate      Verification gate (before claiming completion)
  strategy_plan    Approach strategy protocol (before multi-step tasks)
  decompose_task   Parallel work decomposition (when units are independent)
  dev_rules        Efficient senior-dev mode (lite / full / ultra)

Set JAMBAVAN_LEGACY_TOOLS=1 for the previous catalog, including read_file, search, list_files,\njambavan_awaken, jambavan_index, jambavan_watch, jambavan_impact, jambavan_debt_ledger,\njambavan_memory_status, jambavan_memory_mine_session and jambavan_failure_search.

Direct CLI commands
-------------------
  jambavan doctor [--issue-report]
  jambavan review-pack [--base <branch>] [--format markdown|json] [--max-files <n>] [--include-worktree]
  jambavan html-handoff [--out <file>] [--scope <scope>] [--share-safe]
  jambavan gui [--port <n>] [--no-open]
  jambavan badges
  jambavan evaluate --baseline <json> --jambavan <json> [--format json|markdown]
  jambavan bridge --to mempalace [--out <dir>] [--scope <scope>]
  jambavan bridge --from mempalace [--in <dir>]
  jambavan memory search "query" [--semantic]
  jambavan memory get <id>
  jambavan memory import <codex|claude|cursor> <label> [--apply] < session.jsonl
  jambavan memory migrate [--root <path>] [--apply]
  jambavan handoff --write-pr-template [--scope <scope>] [--share-safe] [--post]
  jambavan --version

Typical workflow
----------------
  1. jambavan_doctor         Check the active root
  2. jambavan_memory_read    Find related decisions and failures
  3. jambavan_context        Get current code and tests (automatic indexing)
  4. jambavan_memory_store   Record the rationale for the next session

Registration
------------
Claude Code:
  claude mcp add jambavan -- npx -y jambavan

Cursor (.cursor/mcp.json):
  {
    "mcpServers": {
      "jambavan": { "command": "npx", "args": ["-y", "jambavan"] }
    }
  }

Codex:
  codex mcp add jambavan -- npx -y jambavan

Continue (~/.continue/config.yaml, Agent mode):
  mcpServers:
    - name: Jambavan
      command: npx
      args: [-y, jambavan]

Environment:
  JAMBAVAN_ROOT=<path>         Override project root (default: auto-detected)
  JAMBAVAN_SCOPE=<slug>        Clone-independent shared memory scope (lowercase letters, numbers, hyphens)
  JAMBAVAN_TOKEN_BUDGET=<n>    Max tokens in jambavan_context results (default: 8000)
  JAMBAVAN_EMBED_MODEL=<model>  Enable --semantic with the local Ollama service\n  JAMBAVAN_MEMORY_HOME=<path>  Root-independent memory archive (default: ~/.jambavan/memory)
  JAMBAVAN_DEV_MODE=<level>    Default Vibhishana Niti level: lite | full | ultra (default: full)
  JAMBAVAN_ALLOW_WRITE=1       Advertise write_file, patch_file, and jambavan_compress_prompt
  JAMBAVAN_ALLOW_BASH=1        Advertise bash
  JAMBAVAN_ALLOW_OUTSIDE_ROOT=1  Disable project-root sandbox for local trusted use only
  JAMBAVAN_ALLOW_SECRETS=1     Allow file tools to access secret-looking files
  JAMBAVAN_BASH_INHERIT_ENV=1  Pass the full host environment to bash
  JAMBAVAN_MAX_OUTPUT_CHARS=<n>  Max characters returned by a tool (default: 100000)
  JAMBAVAN_MAX_READ_BYTES=<n>  Max file size read_file loads (default: 5242880)
`);
  process.exit(0);
}

// All CLI sub-commands above schedule process.exit() before reaching here.
// The MCP server is launched with NO sub-command (hosts run `npx -y jambavan`).
// Any other first token is an unknown command and must be rejected — never
// silently fall through to the server (that hid the removed `daemon` command).
const CLI_COMMANDS = new Set(['gui', 'evaluate', 'review-pack', 'html-handoff', 'bridge', 'memory', 'badges', 'doctor', '--help', '-h', '--version']);
const command = args[0];
if (command !== undefined && !CLI_COMMANDS.has(command)) {
  if (command === 'daemon') {
    process.stderr.write(
      'The background daemon was removed in 1.0. Use the `jambavan_watch` tool ' +
      '(action=start) for a live index within an MCP session.\n' +
      'If a pre-1.0 daemon is still running, stop that process yourself and delete ' +
      '.jambavan/daemon.pid.\n',
    );
  } else {
    process.stderr.write(`[jambavan] Unknown command: ${command}\nRun \`jambavan --help\` for usage.\n`);
  }
  process.exit(2);
}

// Only the no-subcommand invocation (`npx -y jambavan`) starts the MCP server.
// Every CLI subcommand above owns its own lifecycle: the synchronous ones
// already called process.exit(), and the async ones (review-pack, gui,
// html-handoff) exit from inside their own promise. Falling through to
// startServer() unconditionally would boot the MCP server alongside a valid
// CLI command.
if (command === undefined) {
  startServer().catch(err => {
    process.stderr.write(`[jambavan] Fatal: ${err}\n`);
    process.exit(1);
  });
}
