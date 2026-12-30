# Jambavan

**Local project memory and code search for [Codex](#codex), [Claude Code](#claude-code), and [Cursor](#cursor).**

Save a decision in one coding agent and look it up in another. Jambavan gives your agents a shared notebook and an index of the current checkout through the Model Context Protocol (MCP). They can trace callers, find related tests, and check which fixes already failed.

[Get started](#get-started) · [Try a search](#try-a-search) · [Import a session](#import-a-session) · [Tool reference](#tool-reference) · [Upgrade from 2.x](#upgrade-from-2x)

> **How do we avoid billing someone twice after a timeout?**
>
> **First result** · `retry-demo/gateway`<br>
> Reuse the payment idempotency key to prevent a second charge on retry.
>
> **Second result** · `retry-demo/network`<br>
> Close the connection after a timeout.

Only the second note mentions a timeout. Jambavan ranks the payment decision first because it recognizes the connection between “billing someone twice” and “a second charge.” The [npm package](https://www.npmjs.com/package/jambavan) includes the model. Search works offline without an API key or a separate model server.

## Get started

We recommend **Node 24**. Jambavan supports `Node >=20 <27`. From your repository, check the published version and run the local health check.

```sh
npm view jambavan version
npx -y jambavan@3 doctor
```

Check **Project root** and **Retrieval** in the output. Then register Jambavan once in each client. The commands below select the latest 3.x release. Use `jambavan@3.0.1` to pin an exact version.

### Codex

```sh
codex mcp add jambavan -- npx -y jambavan@3
```

[Manual setup in `~/.codex/config.toml`](./examples/codex.md)

### Claude Code

```sh
claude mcp add jambavan -- npx -y jambavan@3
```

[Claude Code setup](./examples/claude-code.md) · [Claude Code plugin](https://github.com/beingmartinbmc/jambavan/tree/main/plugins/jambavan)

### Cursor

Add the `jambavan` entry to `.cursor/mcp.json` for this project or `~/.cursor/mcp.json` for all projects. Keep any other servers in the file.

```json
{
  "mcpServers": {
    "jambavan": {
      "command": "npx",
      "args": ["-y", "jambavan@3"]
    }
  }
}
```

[Cursor setup](./examples/cursor.md) · [Continue setup](./examples/continue.md)

Other MCP clients can launch `npx -y jambavan@3` over stdio.

### Check the connection

Restart the client and ask it to **call `jambavan_doctor` and report the project root, memory scope, and retrieval backend**. This checks the running server. The terminal command above checks a separate process.

The default catalog has nine tools. Clients using the same archive and project scope can recall each other's notes. Try this prompt with a feature from your repository.

> Use Jambavan to find the function that handles payment retries. Show me its callers and related tests. Cite the files and distinguish what you found in the code from what a saved note says.

## Try a search

To reproduce the opening example, ask your agent to make these three MCP calls in order. You can run the first two in one client and the last in another. The example writes two Markdown notes in a separate `retry-demo` scope. Repeating it replaces notes with those titles in that scope.

```text
jambavan_memory_store {"scope":"retry-demo","title":"Gateway","body":"Reuse the payment idempotency key to prevent a second charge on retry."}
jambavan_memory_store {"scope":"retry-demo","title":"Network","body":"Close the connection after a timeout."}
jambavan_memory_read {"scope":"retry-demo","query":"How do we avoid billing someone twice after a timeout?","limit":2}
```

Look for **Gateway** above **Network**. Each result includes an ID, the stored text, and a score. Fetch a note by ID with `jambavan_memory_read {"id":"retry-demo/gateway"}`. Omit `scope` in everyday use to search the current project.

### How ranking works

Jambavan filters notes by scope and any requested tags, type, collection, or source. It then combines BM25 keyword scores with embeddings from a [19.2 MB, 4-bit MiniLM model](./assets/MODEL.md). Exact titles get a boost. Generic notes that resemble much of the archive get less weight.

The first search computes vectors for matching notes. SQLite caches them for later searches. On Node builds without SQLite FTS5, Jambavan uses a portable file index for code and an in-process vector cache for memory. Both paths support offline search.

On a [sample of 100 public programming questions](https://github.com/beingmartinbmc/jambavan/blob/main/scripts/retrieval/README.md), the expected title appeared in the top three **86 times** with the built-in ranker and **59 times** with BM25 alone. The sample tests short English titles. Results on long transcripts and other languages may differ.

## Work across sessions

### Record why a change was made

Include the reason and a source someone can check. These are MCP calls, so pass them to your agent.

```text
jambavan_memory_store {"title":"Payment retries","type":"Decision","body":"Reuse the original key on retry. A fresh key can cause a second charge.","source":"PR-42","tags":["billing"]}
jambavan_memory_read {"query":"duplicate charges","tag":"billing"}
```

Saving the same title in the same scope updates the note. To preserve both versions, save a new title and pass the earlier ID in `supersedes`. The previous note leaves normal search results and stays available by ID.

### Record a failed attempt

```text
jambavan_failure_store {"command":"npm run test:billing","symptom":"Two charges after a retry","root_cause":"Each attempt created a new key","resolution":"Create the key once per payment","status":"resolved"}
jambavan_memory_read {"type":"FailureRecord","query":"retry charges"}
```

### Check a change against the code

Code queries refresh the index automatically. Replace `retryPayment` with a symbol in your checkout and `origin/main` with your target branch.

```text
jambavan_context {"query":"retryPayment","include_tests":true,"include_diff":true}
jambavan_graph {"action":"query","query":"retryPayment","direction":"inbound"}
jambavan_review_pack {"base":"origin/main","mode":"impact","max_depth":3}
```

Jambavan uses Tree-sitter for TypeScript, TSX, JavaScript, Python, Go, Rust, and Java, with a regex fallback. Dynamic calls can be missing from the graph. Use the suggested tests as a starting point and run them to verify the change.

You can also review a branch and export a handoff from the terminal.

```sh
npx -y jambavan@3 review-pack --base origin/main --include-worktree --format json
npx -y jambavan@3 html-handoff --out handoff.html --share-safe
```

Inspect the handoff before sharing it. For an interactive graph, run `npx -y jambavan@3 gui --no-open` and visit the printed URL. The [optional GitHub Actions workflow](./examples/review-pack.md) writes a job summary without posting a PR comment.

## Import a session

Jambavan only imports conversations you provide. Preview a JSONL export first, then add `--apply` to save the turns.

```sh
npx -y jambavan@3 memory import codex billing-42 < session.jsonl
npx -y jambavan@3 memory import codex billing-42 --apply < session.jsonl
npx -y jambavan@3 memory search "duplicate charges"
```

Use `codex`, `claude`, or `cursor` for the export format. Keep the same label when importing an updated copy of a session. Unchanged turns at the same positions are skipped. Keep each input under 8 MiB.

Imported turns can appear in code context. They stay out of generated handoff summaries. Inspect transcripts for sensitive data before importing, since automatic masking can miss secrets.

## Tool reference

| MCP tool | Use it to |
| --- | --- |
| `jambavan_doctor` | Check the root, scope, parsers, search backend, and permissions. |
| `jambavan_context` | Find code, project notes, related symbols, tests, and recent changes. |
| `jambavan_graph` | Trace callers, callees, or a path between symbols. |
| `jambavan_review_pack` | Summarize a diff or trace the impact of a change. |
| `jambavan_memory_store` | Save a note or supersede an earlier decision. |
| `jambavan_memory_read` | Search, fetch by ID, recall recent notes, or inspect counts. |
| `jambavan_memory_forget` | Retire a note, restore it, or explicitly delete it. |
| `jambavan_failure_store` | Record a failed attempt, its cause, and what to try next. |
| `jambavan_session_handoff` | Exchange Markdown handoffs or import selected JSONL turns. |

Clients that support MCP prompts also expose `root_cause`, `verify_gate`, `strategy_plan`, `decompose_task`, and `dev_rules`.

## Storage and permissions

| Data | Default location |
| --- | --- |
| Code index | `<repo>/.jambavan/` |
| Notes, decisions, and failures | `~/.jambavan/memory/<scope>/` as Markdown |
| Persistent vector cache | `~/.jambavan/memory/.vectors.db` when SQLite is available |

Jambavan writes its own index and memory files. Source editing and shell access start disabled. Jambavan makes no LLM calls and sends no telemetry. Your MCP client controls which tool results reach its model. Scopes organize notes within an archive. For isolation, give each server a separate `JAMBAVAN_MEMORY_HOME`.

<details>
<summary>Server settings and optional integrations</summary>

Set variables in the client's MCP environment. Jambavan does not load `.env` automatically.

| Setting | Effect |
| --- | --- |
| `JAMBAVAN_ROOT` | Pin the server to an absolute project path. |
| `JAMBAVAN_SCOPE` | Choose a shared scope across checkouts. Use lowercase letters, digits, and hyphens. |
| `JAMBAVAN_MEMORY_HOME` | Move the archive and its vector cache. |
| `JAMBAVAN_TOKEN_BUDGET` | Limit code context to an estimated token count. The default is 8,000. |
| `JAMBAVAN_EMBED_MODEL` | Add Ollama scoring to explicit searches. This sends the query and note excerpts to `127.0.0.1:11434`. |
| `JAMBAVAN_ALLOW_WRITE=1` | Enable `write_file`, `patch_file`, and `jambavan_compress_prompt`. |
| `JAMBAVAN_ALLOW_BASH=1` | Enable shell commands with the server user's privileges. |

File guards cannot sandbox a shell. Keep secret access, access outside the project, and shell environment inheritance disabled unless needed. See the [security policy](https://github.com/beingmartinbmc/jambavan/blob/main/SECURITY.md).

For an existing MemPalace installation, pass `provider` as `"mempalace"` or `"all"` to `jambavan_memory_read`. Only an explicit request starts the adapter. [Memory and interchange guide](https://github.com/beingmartinbmc/jambavan/blob/main/docs/memory.md)

</details>

## Upgrade from 2.x

1. Update the server command to use `jambavan@3` in every client, including project overrides. Restart the clients and check the running server with `jambavan_doctor`.
2. Check the project scope. Search and recent notes now default to the active project, or `global` without a root. Use `{"scope":"*"}` for an intentional cross-project read.
3. Check calls that use `supersedes`. They now retire the older note. To reactivate it, pass its ID and `{"mode":"restore"}` to `jambavan_memory_forget`.
4. Preview older repository-local notes with `npx -y jambavan@3 memory migrate`. Add `--apply` to copy them into the archive. The original files remain in place.

<details>
<summary>Restore the 20-tool catalog for older clients</summary>

Set `JAMBAVAN_LEGACY_TOOLS=1` in the server environment and reconnect. This restores discovery of `read_file`, `search`, `list_files`, `jambavan_awaken`, `jambavan_index`, `jambavan_watch`, `jambavan_impact`, `jambavan_debt_ledger`, `jambavan_memory_mine_session`, `jambavan_memory_status`, and `jambavan_failure_search`. Source edits and shell access still require their own permissions.

</details>

## Troubleshooting

- **Wrong repository.** If the doctor reports `cwd-fallback`, call `jambavan_doctor {"root":"/absolute/path/to/repo"}` inside the original fallback directory. For a root fixed by the client, working directory, or environment, configure a project-specific `JAMBAVAN_ROOT` and reconnect.
- **Missing memories.** Compare the scope and archive path in both clients. Call `jambavan_memory_read {"status":true}` to inspect counts. Retired records remain accessible by ID.
- **Editor cannot find Node.** Set an explicit `PATH` with the Node bin directory, or use the absolute path to Node as the command and the installed `jambavan/dist/index.js` path as its argument.

[More troubleshooting](https://github.com/beingmartinbmc/jambavan/blob/main/docs/troubleshooting.md) · [CLI reference](https://github.com/beingmartinbmc/jambavan/blob/main/docs/cli.md)

## Run this checkout

```sh
npm ci
npm run build
node dist/index.js doctor
npm test
```

The first source build downloads and verifies two pinned model files. The [model guide](./assets/MODEL.md) explains how to prepare them offline. Run `npm run smoke:pack` to test the installed package or `npm run smoke:clients` to check local MCP clients in disposable profiles.

[Architecture](./ARCHITECTURE.md) · [Contributing](https://github.com/beingmartinbmc/jambavan/blob/main/CONTRIBUTING.md) · [MIT license](./LICENSE)
