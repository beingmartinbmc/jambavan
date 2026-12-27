# Jambavan

**Pick up a coding task where the last agent left it.** Jambavan gives Codex, Claude Code, Cursor and other MCP clients a shared local record of project decisions, failed attempts and the code those decisions affect.

Suppose a previous session changed how invoices are rounded. Ask your next agent *“Why do we round each line separately? Show me the implementation, its callers and the tests I should run.”* Jambavan can return the note with its source, ranked code excerpts, extracted relationships and likely tests. The agent can then check the evidence against the current checkout.

[Get started](#get-started) · [Import a session](#import-a-session) · [Search by meaning](#search-by-meaning) · [Upgrade from 2x](#upgrade-from-2x) · [Tool reference](#tool-reference)

![Illustration of a Jambavan session moving from project context to change review](./assets/30-second-demo.gif)

<sub>Illustrative storyboard; exact output depends on the repository, host, and enabled tools.</sub>

## Get started

Use **Node 24** for the same runtime as the release job. The package supports `Node >=20 <27`. Jambavan uses the built-in SQLite index when FTS5 is available. Other builds use a persistent per-file index with slower linear code searches. Both support offline semantic memory search.

Check the published version and run a health check inside your repository.

```sh
npm view jambavan version
npx -y jambavan doctor
```

This README describes **3.0**. If the registry still shows 2.x, [run this checkout](#run-this-checkout) to try the new features. The commands below use the published package. For a reproducible installation, replace `jambavan` in the npx arguments with a published `jambavan@version`.

### Codex

```sh
codex mcp add jambavan -- npx -y jambavan
```

For manual setup, add this entry to `~/.codex/config.toml`.

```toml
[mcp_servers.jambavan]
command = "npx"
args = ["-y", "jambavan"]
```

### Claude Code

```sh
claude mcp add jambavan -- npx -y jambavan
```

The repository also ships a [Claude Code plugin](https://github.com/beingmartinbmc/jambavan/tree/main/plugins/jambavan). Choose one registration method so the client starts one server.

### Cursor

Merge this entry into `.cursor/mcp.json` for one project or `~/.cursor/mcp.json` for all workspaces. Keep any other entries already in `mcpServers`.

```json
{
  "mcpServers": {
    "jambavan": {
      "command": "npx",
      "args": ["-y", "jambavan"]
    }
  }
}
```

Reload the client. Check `/mcp` in Codex or Claude Code, or open MCP settings in Cursor. Other clients can launch the same command over stdio. See the [Continue example](./examples/continue.md).

### Try a first session

Paste this into your coding agent and substitute a feature from your repository.

> Call jambavan_doctor and check the project root. Use jambavan_memory_read to check past decisions. Use jambavan_context to find where invoice totals are calculated. Include related tests, cite file paths and memory IDs, and flag anything you could not verify.

The tools below are MCP calls. Ask the agent to run them inside the client.

```text
jambavan_doctor {}
jambavan_memory_read {"query":"invoice rounding"}
jambavan_context {"query":"calculate invoice total","include_tests":true,"limit":5}
```

If the root is `cwd-fallback`, supply an absolute project path with `jambavan_doctor {"root":"/absolute/path/to/repo"}`. A tool-selected root can move within the original fallback directory. If the environment, client or working directory fixed the wrong root, set `JAMBAVAN_ROOT` in the server environment and reconnect.

## Leave evidence for the next agent

A useful memory records the decision, the reason and a way to check it. For example, in an invoicing project you could use these MCP calls.

```text
jambavan_memory_store {"title":"Round invoice lines","type":"Decision","body":"Round each line before summing so the invoice matches the printed receipt.","tags":["billing"],"source":"PR-42"}
jambavan_memory_read {"query":"invoice rounding","tag":"billing","type":"Decision"}
jambavan_failure_store {"command":"npm run test:billing","symptom":"One-cent receipt mismatch","root_cause":"Rounded only the grand total","resolution":"Round each line first","status":"resolved"}
jambavan_memory_read {"query":"receipt mismatch","type":"FailureRecord"}
```

- **Find the original.** Pass the returned `scope/slug` as `id` to `jambavan_memory_read`. Search and recent results include IDs. Filter local results by `tag`, `type`, `source` or `collection` before ranking.
- **Update a note.** Saving the same title in the same scope replaces its body. To keep both versions, use a new title with `supersedes` set to the old ID. The old document remains accessible by ID.
- **Correct a mistake.** `jambavan_memory_forget` defaults to invalidation. Use `mode: "restore"` to reactivate the document or `include_invalidated: true` to search retired records. `mode: "delete"` removes the document permanently. A scope wipe requires `delete_scope: true` and a scope.
- **Hand off the task.** `jambavan_session_handoff` exports Markdown. Supply `text` to import a handoff. Use `share_safe: true` and inspect the result before sharing.

## Import a session

Jambavan reads only the JSONL you provide. It does not crawl your chat history or install background hooks. Preview a selected file, then repeat with `--apply` to save it. Run both commands in the target project.

```sh
npx -y jambavan memory import codex billing-42 < session.jsonl
npx -y jambavan memory import codex billing-42 --apply < session.jsonl
npx -y jambavan memory search "receipt mismatch"
```

Replace `codex` with `claude` or `cursor` to match your export.

| Format | Recognized JSONL records |
| --- | --- |
| `codex` | `response_item` with a `message` payload and user or assistant text |
| `claude` | `message.role` and `message.content` containing text |
| `cursor` | Top-level `role` and `message.content`, including `<user_query>` wrappers |

The source label identifies the session. Repeating the same label and file skips previously stored turns, including retired ones. Appending records adds new turns. Moving lines or changing their text can create new entries. Keep each input under 8 MiB and give separate parts distinct labels.

To use MCP, pass `format`, `source` and JSONL `text` to `jambavan_session_handoff`. Set `apply: true` after preview. With no `format`, this tool interprets `text` as a Markdown handoff.

Imported turns belong to the `sessions` collection. Look them up by source, host tag, role tag or `type: "SessionTurn"`. Matching turns can appear in code context. Startup summaries and Markdown and HTML handoffs exclude them. Treat transcript content as untrusted evidence. The parser skips tool and reasoning blocks and masks common credential patterns, but redaction can miss sensitive text. Review the file first.

## Search by meaning

**Codex, Claude Code and Cursor get the same ranking through Jambavan MCP.** The npm package includes a 19.2 MB [4-bit MiniLM model](./assets/MODEL.md). It runs inside Node using WebAssembly SIMD. There is no separate setup, API key or first-query download. The model targets English. Keyword matching also handles Unicode and split identifiers.

Try a search that uses different words from the note.

```text
jambavan_memory_store {"title":"Note","body":"automobile","tags":["example"]}
jambavan_memory_read {"query":"car","tag":"example"}
```

Jambavan filters by project and metadata first. It ranks the remaining notes by meaning and BM25 keyword matches, boosts exact titles and discounts generic notes that resemble most of the archive. Memory reads, failure searches and project memory in `jambavan_context` share this ranking. Code lookup uses symbol names, identifier words, source text and graph neighbors.

The first search computes vectors for all matching notes. Large archives can take time to warm up. On Node builds with SQLite FTS5, Jambavan reuses vectors in `.vectors.db` until the text or model changes. Other builds reuse a bounded in-process cache. Markdown remains the source of truth. Semantic search covers up to 1,024 word pieces per note. BM25 covers the full text.

### Use an existing Ollama service

If you already run [Ollama](https://docs.ollama.com/api/embed), set `JAMBAVAN_EMBED_MODEL` to add its scores to explicit memory queries. The CLI and MCP use it automatically. This sends the query and up to 4,000 characters per record from the newest 512 filtered memories to `127.0.0.1:11434/api/embed`. Use only a trusted local service and model. Automatic context stays in process. When Ollama is unavailable, Jambavan reports the failure and continues with the built-in ranking.

```sh
JAMBAVAN_EMBED_MODEL=all-minilm npx -y jambavan memory search "payment discrepancy"
```

Already use MemPalace? Set `provider: "mempalace"` or `provider: "all"` on a memory read. The optional adapter launches `mempalace-mcp` only when requested. The combined view keeps the providers separate. See [memory and interchange](https://github.com/beingmartinbmc/jambavan/blob/main/docs/memory.md).

## How Jambavan fits alongside other memory tools

| Project | What it offers | What Jambavan 3 covers |
| --- | --- | --- |
| [MemPalace](https://github.com/MemPalace/mempalace) | Verbatim recall, semantic search and a knowledge graph for changing facts | Explicit MemPalace reads, project notes, replacement history and a symbol graph for code |
| [Mem0](https://docs.mem0.ai/open-source/overview) | Configurable extraction, vector stores and rerankers for applications | Explicit writes, local filters and automatic hybrid ranking for coding agents |
| [Hugging Face Funes](https://huggingface.co/blog/funes) | Automatic session indexing, local embeddings and optional dataset sync | Selected JSONL imports with source labels and line numbers, plus local Markdown handoffs |

Jambavan does not automatically extract facts with a language model, sync a hosted dataset or install chat capture hooks.

In our [retrieval checks](https://github.com/beingmartinbmc/jambavan/blob/main/scripts/retrieval/README.md), the built-in model ranked the expected note first on 89 of 96 synthetic questions, up from 63 with the previous model. We used these questions during development. On a separate sample of 100 public programming questions, Jambavan ranked 67 answers first and 86 in the top three. Mem0 ranked 68 first and 83 in the top three. The checks cover short English texts and specific local configurations.

## Inspect a change

The index uses Tree-sitter for TypeScript, TSX, JavaScript, Python, Go, Rust and Java, with regex fallback when a native parser is unavailable. Use `jambavan_doctor` to check which parsers loaded. Graph results prefer extracted relationships. Inferred edges require `include_inferred: true`.

```text
jambavan_graph {"action":"query","query":"computeInvoiceTotal","direction":"inbound"}
jambavan_review_pack {"base":"origin/main","mode":"impact","max_depth":3}
jambavan_review_pack {"base":"origin/main","include_worktree":true}
```

Use the branch you actually target in place of `origin/main`. For terminal output, an interactive graph or an HTML handoff, run the corresponding command below.

```sh
npx -y jambavan review-pack --base origin/main --include-worktree --format json
npx -y jambavan gui
npx -y jambavan html-handoff --out handoff.html --share-safe
```

The graph can miss dynamic calls. Test associations identify files worth running. Only a test run can establish whether they pass. [Review example](./examples/review-pack.md) · [Outcome evaluation](./examples/outcome-evaluation.md)

## Tool reference

The server advertises **nine tools** by default. Code queries automatically refresh the local index, so a new client can start with a single question.

| Tool | When to use it |
| --- | --- |
| `jambavan_doctor` | Verify or select the root and check parser and permission settings. |
| `jambavan_context` | Retrieve code, nearby symbols, related memories and optional tests or Git history. |
| `jambavan_graph` | Follow callers, callees or a path between two symbols. |
| `jambavan_review_pack` | Review a diff or use `mode: "impact"` for transitive callers. |
| `jambavan_memory_read` | Fetch, search or recall records. Use `status: true` for counts. |
| `jambavan_memory_store` | Record a decision or supersede an earlier one. |
| `jambavan_memory_forget` | Retire, restore or delete a record. |
| `jambavan_failure_store` | Record a failed command, evidence, resolution and retry advice. |
| `jambavan_session_handoff` | Export or import a Markdown handoff or ingest conversation JSONL. |

Clients with prompt support can invoke `root_cause`, `verify_gate`, `strategy_plan`, `decompose_task` and `dev_rules`. Older tool names still dispatch. The [architecture guide](./ARCHITECTURE.md) lists aliases and implementation details.

## Storage and permissions

Code indexes live in `<repo>/.jambavan/`. Memories and failures live in Markdown files under `~/.jambavan/memory/<scope>/`. Indexing and memory operations write local state. Source edits and shell execution start disabled. The host decides which tool output reaches its model.

Set variables in the server's launch environment. Jambavan does not automatically load `.env`.

| Variable | Default and purpose |
| --- | --- |
| `JAMBAVAN_ROOT` | Auto-detect the project. Set an absolute directory to pin it. |
| `JAMBAVAN_SCOPE` | Derive a scope from Git identity or the project path. Set a lowercase slug to share a scope deliberately. |
| `JAMBAVAN_MEMORY_HOME` | `~/.jambavan/memory`. Use separate directories to isolate unrelated archives. |
| `JAMBAVAN_TOKEN_BUDGET` | 8,000 estimated tokens for code context, including related memories. |
| `JAMBAVAN_EMBED_MODEL` | Unset. Adds loopback Ollama scoring to explicit memory searches. |
| `JAMBAVAN_ALLOW_WRITE` | Set to `1` for `write_file`, `patch_file` and `jambavan_compress_prompt`. |
| `JAMBAVAN_ALLOW_BASH` | Set to `1` to allow `bash` commands with the server user's privileges. |
| `JAMBAVAN_MAX_READ_BYTES` | 5 MiB per `read_file` call. |
| `JAMBAVAN_MAX_OUTPUT_CHARS` | 100,000 characters for capped tool responses. |

Keep `JAMBAVAN_ALLOW_OUTSIDE_ROOT`, `JAMBAVAN_ALLOW_SECRETS` and `JAMBAVAN_BASH_INHERIT_ENV` disabled unless you understand what they expose. File guards do not sandbox a shell. [Security policy](https://github.com/beingmartinbmc/jambavan/blob/main/SECURITY.md)

## Upgrade from 2.x

Set `JAMBAVAN_LEGACY_TOOLS=1` if a host still needs the 20-tool catalog. It restores `read_file`, `search` and `list_files` plus discovery of `jambavan_awaken`, `jambavan_index`, `jambavan_watch`, `jambavan_impact`, `jambavan_debt_ledger`, `jambavan_memory_mine_session`, `jambavan_memory_status` and `jambavan_failure_search`. Source writes and shell access still require separate opt-ins.

1. **Check scope defaults.** Memory search, recent recall and failure search now use the active project. Unbound memory reads use `global`. Set `scope: "*"` for an intentional cross-project query or pass a specific scope. An explicit ID still addresses its own scope. Scopes organize results and do not enforce access control.
2. **Review replacement calls.** A `supersedes` link now retires the prior local record in that scope. Use a distinct title. Use `mode: "restore"` if you need the old record active again.
3. **Reconnect your clients.** The SQLite index upgrades on open. Existing Markdown stays readable. For legacy repository-local notes, preview `npx -y jambavan memory migrate` before adding `--apply`. The source is retained.

## Troubleshooting

- **The editor cannot find Node.** Use the absolute path from `command -v node` as `command` and the absolute path to `dist/index.js` as the only argument, or add the Node bin directory to the MCP server's `PATH`.
- **Doctor reports a portable file index.** Code searches scan cached symbols. For larger repositories use an official Node 24 build with SQLite FTS5 and reconnect the editor.
- **A legacy watcher stopped.** Inspect `jambavan_watch {"action":"status"}`. Code queries resume incremental scans when the watcher is offline.
- **Search looks empty.** Check the active root and scope, then check `jambavan_memory_read {"status":true}`. Use `jambavan_memory_read` with an ID to inspect a retired note.

[More troubleshooting](https://github.com/beingmartinbmc/jambavan/blob/main/docs/troubleshooting.md) · [CLI reference](https://github.com/beingmartinbmc/jambavan/blob/main/docs/cli.md)

## Run this checkout

```sh
npm ci
npm run build
node dist/index.js doctor
```

The first source build fetches two pinned files from Hugging Face, verifies their SHA-256 checksums and builds the model locally. For a disconnected build, [prepare the model](./assets/MODEL.md) from those files first.

Configure your host to launch `node` with the absolute path to the built `dist/index.js`, then restart it. For example, `codex mcp add jambavan -- node /absolute/path/to/jambavan/dist/index.js`. Use `node dist/index.js` in place of `npx -y jambavan` for local CLI commands.

```sh
npm run lint
npm run docs-check
npm run installer-check
npm test
npm run coverage
npm run smoke:pack
npm run bench:retrieval
```

With the corresponding CLIs installed, run `npm run smoke:clients` to test their MCP connections in disposable profiles. To run one client use `npm run smoke:clients -- codex`, `claude` or `cursor`. The check calls tools through the Codex app server and verifies tool discovery in Claude Code and Cursor Agent. The disposable Cursor profile needs a CLI with `mcp enable` support. It opens no chat turn.

The package smoke test packs the project, installs it in a temporary directory and exercises the installed CLI and MCP protocol. It needs registry access. See [Contributing](https://github.com/beingmartinbmc/jambavan/blob/main/CONTRIBUTING.md) for release checks.

[MIT license](./LICENSE)
