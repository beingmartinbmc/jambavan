# Jambavan architecture

> Jambavan is **local codebase memory for coding agents**, delivered as a Model Context Protocol (MCP) server.
> It does not call any LLM. It provides index-aware tools and
> persistent memory — to whichever host model registers it.

The project name comes from Jambavan in the Ramayana, who reminds Hanuman of strength he already has. Retained Sanskrit terms are descriptive: **mool kaaran** means root cause, **praman** means evidence, **yukti** means strategy, **vibhaajan** means decomposition, **Vibhishana Niti** means disciplined counsel or rules, **rin mochan** means debt release, and **sankshipta** means concise or compressed.

---

## What Jambavan is

```
 ┌─────────────────────┐           MCP (stdio)          ┌──────────────────────────────────┐
 │  Host model /        │ ──────────────────────────────▶ │   Jambavan MCP Server            │
 │  agent runtime       │                                 │                                  │
 │                      │ ◀────────── tool results ─────  │  ── Code index ──                │
 │  • Claude Code       │                                 │  jambavan_index                  │
 │  • Codex CLI         │                                 │  jambavan_context                │
 │  • Cursor            │                                 │  jambavan_watch                  │
 │  • Continue          │                                 │  jambavan_doctor                 │
 └─────────────────────┘                                  │                                  │
                                                          │  ── Graph & impact ──            │
                                                          │  jambavan_graph                  │
                                                          │  jambavan_impact                 │
                                                          │                                  │
                                                          │  ── Memory ──                    │
                                                          │  jambavan_memory_store           │
                                                          │  jambavan_memory_read            │
                                                          │  jambavan_memory_forget          │
                                                          │  jambavan_memory_mine_session    │
                                                          │  jambavan_memory_status          │
                                                          │                                  │
                                                          │  ── Session continuity ──        │
                                                          │  jambavan_failure_store          │
                                                          │  jambavan_failure_search         │
                                                          │  jambavan_session_handoff        │
                                                          │  jambavan_review_pack            │
                                                          │                                  │
                                                          │  ── Dev workflow ──              │
                                                          │  jambavan_awaken                 │
                                                          │  jambavan_debt_ledger            │
                                                          │                                  │
                                                          │  ── Prompts (no schema cost) ──  │
                                                          │  root_cause / verify_gate        │
                                                          │  strategy_plan / decompose_task  │
                                                          │  dev_rules                       │
                                                          │                                  │
                                                          │  ── File system & shell ──       │
                                                          │  read_file                       │
                                                          │  search / list_files             │
                                                          │  write_file   (opt-in)           │
                                                          │  patch_file   (opt-in)           │
                                                          │  bash         (opt-in)           │
                                                          │  jambavan_compress_prompt        │
                                                          │               (opt-in)           │
                                                          └──────────────────────────────────┘
```

The host model decides *what* to do.
Jambavan provides the *capability* to do it, with codebase awareness and persistent memory baked in.

---

## Tools exposed via MCP

The default catalog has nine tools. `jambavan_doctor` verifies the root and accepts an absolute `root` for an unresolved workspace. `jambavan_context`, `jambavan_graph` and `jambavan_review_pack` refresh the code index automatically. The other five tools cover memory reads, stores and retirement, failure records and session handoff.

The reference below includes compatibility tools. `JAMBAVAN_LEGACY_TOOLS=1` restores the 20-tool catalog, including the generic file tools. Older native calls remain dispatchable by name. Write and shell permissions are independent of catalog choice.

The index supports TypeScript/TSX, JavaScript/JSX, Python, Go, Rust, and Java through `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.py`, `.go`, `.rs`, and `.java` files.

### Code index

| Tool | Purpose |
|---|---|
| `jambavan_index` | Optionally bind an existing absolute directory inside an unresolved fallback root, then build / refresh the AST-aware codebase index |
| `jambavan_context` | Return lexical symbols plus bounded extracted callers/callees and top project-memory matches. Optional diff/test enrichments; everything shares one token budget |
| `jambavan_watch` | Start / stop the active watcher backend and report persistent index totals (incremental per-file re-index) |
| `jambavan_doctor` | One-shot environment health check: root source, tree-sitter vs regex parser backends, write/bash gates, token budget, memory dir, `.gitignore`/CI, and index/watcher status |

### Knowledge graph & compression

| Tool | Purpose |
|---|---|
| `jambavan_graph` | One tool, three actions. `report` summarizes the lightweight inferred code graph (symbols, edges, hotspots); `query` builds a query-focused neighborhood and traverses callers, callees, or both (BFS, token-budgeted); `path` finds the shortest relationship path between two symbols. Action is inferred from the arguments when omitted |
| `jambavan_impact` | Map diff-hunk symbols to bounded inbound callers and heuristic test-file associations, with explicit completeness metadata |
| `jambavan_compress_prompt` | Compress prose/prompts while protecting fenced/inline code, URLs, paths, versions, and environment-variable tokens |

> **Graph scope.** This is a **lightweight inferred graph**, not full resolver-backed
> program analysis. The AST extracts references (`call` / `import` / `implements`)
> per symbol; when a reference name matches exactly one symbol, that edge is
> unambiguous. When it matches several (e.g. two files each export a same-named
> function), a `call`/`implements` reference whose enclosing symbol has a
> module-level `import` for that name is resolved to the file the import
> specifier actually points to — everything else still fans out to *all*
> same-named symbols as `INFERRED`, since there is no full scope/type resolution.
> Body-token mentions do not create edges. Reports, queries, and paths use only
> `EXTRACTED` edges by default; `include_inferred=true` explicitly opts into
> ambiguous candidates. Treat inferred edges as navigation hints, not ground truth.

### Deprecated names (pre-2.0)

2.0 replaced the Sanskrit tool names with English ones and merged near-duplicate
tools, taking the advertised surface from 38 tools to 20. Retired names are still
resolved by `src/mcp/tool-aliases.ts` and dispatch normally — they are simply not
returned from `tools/list`, so they cost the host no schema tokens. Where a merged
tool cannot infer the caller's intent from arguments alone, the alias pins it:
`jambavan_memory_invalidate` carries `mode: 'invalidate'` so it can never
silently degrade into a delete.

| Retired name | Handled by |
|---|---|
| `jambavan_mool_kaaran`, `root_cause` | `root_cause` prompt |
| `jambavan_praman`, `verify_gate` | `verify_gate` prompt |
| `jambavan_yukti`, `strategy_plan` | `strategy_plan` prompt |
| `jambavan_vibhaajan`, `decompose_task` | `decompose_task` prompt |
| `jambavan_vibhishana_niti`, `dev_rules` | `dev_rules` prompt |
| `jambavan_rin_mochan`, `debt_ledger` | `jambavan_debt_ledger` |
| `jambavan_compress_prompt`, `compress_prompt` | `jambavan_compress_prompt` |
| `jambavan_graph_report`, `jambavan_graph_query`, `jambavan_graph_path` | `jambavan_graph` |
| `jambavan_diagnostics` | `jambavan_doctor` |
| `jambavan_memory_get`, `jambavan_memory_search`, `jambavan_memory_recall` | `jambavan_memory_read` |
| `jambavan_memory_invalidate`, `jambavan_memory_delete` | `jambavan_memory_forget` |
| `jambavan_session_export`, `jambavan_session_import` | `jambavan_session_handoff` |

### Memory

| Tool | Purpose |
|---|---|
| `jambavan_memory_store` | Persist an OKF Markdown document in the global archive; accepts optional scope and collection |
| `jambavan_memory_read` | One read path: `id` fetches one document, `query` runs hybrid search, neither recalls the most recent. Local by default; optional explicit `mempalace` or sectioned `all` provider |
| `jambavan_memory_mine_session` | Deterministically mine durable items from required `text` |
| `jambavan_memory_forget` | `mode: invalidate` (default) marks a memory superseded and keeps history; `mode: delete` permanently removes it, or wipes a scope with `delete_scope`. The default is deliberately the reversible one, so a caller that omits `mode` cannot destroy a document |
| `jambavan_memory_status` | Local scope/collection counts by default; optional explicit MemPalace taxonomy/status |

All core memory tools are rootless. Repository-bound index, graph, impact, file, shell, failure-record, and handoff operations remain blocked while root resolution is an unsafe fallback. MemPalace never participates in automatic awakening or context enrichment: `provider` defaults to `jambavan` on every federated read.

### Failure memory & session handoff

Session-continuity tools let a fresh session (or a different host model) consult prior dead ends and previously stored context.

| Tool | Purpose |
|---|---|
| `jambavan_failure_store` | Record a structured failure (command, symptom, attempted fix, root cause, resolution, status, do-not-retry advice) in the memory store |
| `jambavan_failure_search` | Search past failure records before retrying a failing command or approach |
| `jambavan_session_handoff` | Without `text`, produces a single portable markdown handoff document: recent memories, `rin:` debt markers, and git status. With `text`, parses that handoff back into memories in the target scope; tolerant of light rewording of the memory heading, idempotent on exact re-import |

Both are built on the writable side of `MemoryArchive` — a failure record is a memory with `type: 'FailureRecord'`, collection `failures`, and a title that includes a short content hash of `command + symptom`, which distinguishes ordinary same-command/different-symptom records without claiming collision-proof identity.

### Review pack

| Tool | Purpose |
|---|---|
| `jambavan_review_pack` | Diff the current branch vs a base ref, intersect added/changed line ranges with indexed symbols, then report callers, heuristic path/name-based test references, debt, and failure risk. Optional `include_worktree` adds staged, unstaged, and untracked changes. |

Pure composition — no new subsystem. The MCP entry point refreshes the index before review. Use `mode="impact"` for caller traversal. The CLI wrapper `jambavan review-pack --format json` reuses the same primitives and emits `{ base, touchedCount, analyzedCount, truncated, files, rinMarkers, failures }` for the optional Actions summary; `rinMarkers` is filtered to touched files only.

### Awaken

| Tool | Purpose |
|---|---|
| `jambavan_awaken` | Reminds the host model of every power above and the session protocol |

### Dev workflow

| Tool | Purpose |
|---|---|
| `jambavan_debt_ledger` | Harvest `rin:` comments into a tracked debt ledger |

### Counsel (discipline protocols)

These five are **MCP prompts**, not tools (`src/mcp/prompts.ts`). They render static
text from a handful of enum arguments and never touch the repository, so advertising
them as tools charged every request for schema the model rarely needed. As prompts they
cost nothing until invoked, and hosts that support the prompts capability surface them
as slash commands. `PROMPT_TOOL_HANDLERS` keeps them callable as hidden tools so
pre-2.0 callers and hosts without prompt support still work.

| Prompt | Purpose |
|---|---|
| `root_cause` | Root-cause investigation protocol — observe/compare/hypothesize/fix. Recommends reassessment at 3+ failed attempts |
| `verify_gate` | Verification gate — asks for fresh evidence appropriate to a completion claim (tests/build/fix/requirements/general) |
| `strategy_plan` | Approach strategy — phased instructions scaled to task size (small/medium/large) |
| `decompose_task` | Parallel work decomposition — boundary identification, independence verification, contracts, merge sequencing |
| `dev_rules` | The Vibhishana Niti efficient-dev ruleset (lite / full / ultra) |

### File system & shell

Generic source-reading tools require the legacy catalog. Source-mutating and shell tools are **opt-in** (see [Safety](#safety)) — when disabled they are not registered, so the host never sees them. Other MCP tools may still write Jambavan's own local state.

| Tool | Default | Purpose |
|---|---|---|
| `read_file` | legacy | Read a file, optionally a line range (refuses files > `JAMBAVAN_MAX_READ_BYTES`) |
| `search` | legacy | Ripgrep-powered regex search across the codebase |
| `list_files` | legacy | Explore directory structure |
| `write_file` | `JAMBAVAN_ALLOW_WRITE=1` | Write or overwrite a file |
| `patch_file` | `JAMBAVAN_ALLOW_WRITE=1` | Surgical find-and-replace (token-efficient) |
| `jambavan_compress_prompt` | `JAMBAVAN_ALLOW_WRITE=1` | Compress prose in place (writes the file — hence gated) |
| `bash` | `JAMBAVAN_ALLOW_BASH=1` | Run shell commands; block exact unresolved failures unless deliberately overridden, and auto-record redacted failures |

---

## CLI subcommands

Local, no-server helpers run as `npx jambavan <subcommand>`. None call an LLM. Commands are local-only except the explicit `handoff --post`, which invokes the caller's authenticated `gh pr comment`.

| Subcommand | Purpose |
|---|---|
| `jambavan doctor` | Standalone CLI diagnostic using a new short-lived process. It reports that process's root source, parsers, and gates, but cannot inspect an already-running MCP server's in-memory index/watcher; use MCP `jambavan_doctor` for active-server health |
| `jambavan badges` | Print three local markdown lines for a README: benchmark card (context-token estimate, via `node dist/benchmark.js --json`), Rin Ledger, Failure Memory count |
| `jambavan memory migrate [--root <path>] [--apply]` | Dry-run by default; preflight and non-destructively copy the repository's legacy `.jambavan/memory` documents into the global archive, preserving IDs, metadata, timestamps, and invalidated history |
| `jambavan bridge --to mempalace` / `--from mempalace` | Offline Markdown interchange using `scope → wing` and `collection → room`. This is separate from explicit read-only MCP federation |
| `jambavan handoff --write-pr-template [--scope <scope>] [--share-safe] [--post]` | Runs the `jambavan_session_handoff` card card and injects it as an HTML-comment-bounded block into `.github/pull_request_template.md` (see `src/tools/pr-handoff.ts` for the pure inject/replace transform); idempotent re-injection, no duplication. `--share-safe` redacts local paths/secrets and omits git-sensitive data. `--post` additionally shells to the caller's own authenticated `gh pr comment` |
| `jambavan review-pack [--base <ref>] [--format markdown\|json] [--max-files <n>] [--include-worktree]` | Indexes the project, then writes a branch review pack to stdout. Markdown delegates to `jambavan_review_pack`; JSON uses `src/tools/review-pack-json.ts` for `{ base, touchedCount, analyzedCount, truncated, files[], rinMarkers[], failures[] }`, which is what the GitHub Action consumes |
| `jambavan html-handoff [--out <file>] [--scope <scope>] [--share-safe]` | Indexes the project and writes a self-contained HTML handoff report (`src/tools/html-handoff.ts`) with memory timeline, rin debt, indexed-symbol stats, git dirty files/recent commits, collapsible sections, and copy-to-clipboard. `--share-safe` redacts local paths/secrets and omits git-sensitive data. No external assets or network calls |
| `jambavan daemon` (removed in 1.0) | The detached background daemon was removed. The command is now rejected with a migration message (`src/index.ts`); `src/tools/daemon.ts` retains only a signal-free, read-only guard (`detectLegacyDaemon`/`legacyDaemonNotice`) that surfaces a leftover pre-1.0 `.jambavan/daemon.pid` so `jambavan_watch start` can refuse to double-index. No process is ever spawned or signalled. Use the in-process `jambavan_watch` for a live index |
| `jambavan gui [--port <n>] [--no-open]` | Indexes the project, then serves a dependency-free static page (`src/tools/gui.ts`) over Node's `http` module bound to `127.0.0.1` only — a force-directed graph view (from `buildSymbolGraph`, capped to the 400 highest-degree nodes), rin debt (`harvestRin`), and failure records (`MemoryStore`). `/api/data` serves the graph/sidebar data; `/api/node/:id` serves click-through source snippets, callers, callees, and heat counts. Opens the default browser unless `--no-open` is passed |

`node dist/benchmark.js --json` (not a `jambavan` subcommand, run directly) emits the same benchmark data as `npm run bench` as one JSON object instead of tables.

---

## Registration

`install.sh` / `install.ps1` (see README) attempt registration for detected hosts. Claude Code and Codex registration can fail at their CLIs; Cursor requires an existing host directory and valid existing JSON; Continue is auto-written only when its host directory exists and `config.yaml` is absent. Existing Continue YAML requires a manual merge. Manual equivalents:

**Claude Code**
```bash
claude mcp add jambavan -- npx -y jambavan
```

**Codex CLI**
```bash
codex mcp add jambavan -- npx -y jambavan
```
Persists to `~/.codex/config.toml` as `[mcp_servers.jambavan]` (top-level key is `mcp_servers`, not `mcpServers`).

**Cursor** (`~/.cursor/mcp.json` global, or `.cursor/mcp.json` per-project)
```json
{
  "mcpServers": {
    "jambavan": { "command": "npx", "args": ["-y", "jambavan"] }
  }
}
```

**Continue** — add Jambavan to `~/.continue/config.yaml`:
```yaml
name: Local config
version: 1.0.0
schema: v1
mcpServers:
  - name: Jambavan
    command: npx
    args:
      - -y
      - jambavan
```

**Claude Code plugin** — this repo is also a plugin marketplace (`.claude-plugin/marketplace.json` + `plugins/jambavan/`). The plugin's `plugin.json` declares the same MCP server and ships five skills, each auto-discovered from `plugins/jambavan/skills/<name>/SKILL.md` — no listing in `plugin.json` needed:

| Skill | Invoke as | Purpose |
|---|---|---|
| Vibhishana Niti | `/jambavan:vibhishana-niti` | Efficient-dev discipline (the ladder, non-negotiable rules) |
| Using Jambavan | `/jambavan:using-jambavan` | Tool session protocol (index → context → memory) |
| Root Cause Debugger | `/jambavan:root-cause-debugger` | Observe/compare/hypothesize/fix before any bug fix — same protocol as the `root_cause` prompt |
| Release Checker | `/jambavan:release-checker` | Evidence gate before claiming tests/build/fix/requirements/release are done — same protocol as the `verify_gate` prompt |
| Strict Reviewer | `/jambavan:strict-reviewer` | Severe-senior-engineer review checklist built on `jambavan_review_pack` |

So `/plugin install jambavan@jambavan` wires up the server and all five skills without manual config:
```shell
/plugin marketplace add beingmartinbmc/jambavan
/plugin install jambavan@jambavan
```

---

## Source layout

```
src/
├── index.ts                  # Entrypoint — starts MCP server, shows --help, CLI subcommands
│
├── mcp/
│   └── server.ts             # MCP Server (stdio transport): tools/list + tools/call,
│                             # opt-in gating of write/bash tools
│
├── integrations/
│   └── mempalace.ts          # Lazy read-only MemPalace MCP subprocess adapter
│
├── index/
│   ├── indexer.ts            # SQLite symbol index, FTS5/LIKE search, full/incremental indexing
│   ├── ast-parser.ts         # Symbol extractor (tree-sitter + regex fallback)
│   ├── portable.ts           # Per-file fallback on Node builds without FTS5
│   ├── file-cache.ts         # SQLite: file hash → indexed state (incremental)
│   ├── watcher.ts            # Node fs.watch and per-path coalescing
│   └── test-map.ts           # Heuristically associates symbols/files with test references
│
├── knowledge/
│   └── graph.ts              # Lightweight inferred code graph (nodes/edges,
│                             # EXTRACTED vs INFERRED), import-path resolution,
│                             # report / query / shortest-path
│
├── memory/
│   ├── store.ts              # OKF bundle manager: read/write/search concept docs
│   ├── archive.ts            # Global archive + read-only legacy federation
│   ├── migrate.ts            # Conflict-safe legacy migration + stale marker
│   └── project-scope.ts      # Clone-stable, credential-free project identity
│
├── context/
│   ├── assembler.ts          # Ranks + packs symbols within token budget
│   ├── token-counter.ts      # js-tiktoken cl100k_base estimates for host-model tokens
│   └── diff-enricher.ts      # Recent git history per symbol line range (execFileSync, no shell)
│
├── tools/
│   ├── registry.ts           # Tool registry + dispatcher (central output cap)
│   ├── path-guard.ts         # resolveInsideRoot containment + secret-file guard
│   ├── read-file.ts          # read_file (line ranges, size cap)
│   ├── write-file.ts         # write_file + patch_file
│   ├── search.ts             # ripgrep / grep wrapper + list_files
│   ├── bash.ts               # Shell execution with footgun blocks + no-color env
│   ├── sankshipta.ts         # Deterministic prose/prompt compression
│   ├── memory.ts             # jambavan_memory_* descriptors + handlers
│   ├── failure-memory.ts     # jambavan_failure_store/_search — structured failure records
│   ├── session-handoff.ts    # jambavan_session_handoff — portable handoff document
│   ├── jambavan.ts           # Core jambavan_* handlers + awaken protocol text
│   ├── vibhishana-niti.ts    # dev_rules prompt + jambavan_debt_ledger
│   ├── mool-kaaran.ts       # root_cause prompt — root-cause investigation protocol
│   ├── praman.ts            # verify_gate prompt — verification gate protocol
│   ├── yukti.ts             # strategy_plan prompt — approach strategy protocol
│   ├── vibhaajan.ts         # decompose_task prompt — parallel decomposition protocol
│   ├── doctor.ts            # jambavan_doctor — environment/config health check
│   ├── review-pack.ts       # jambavan_review_pack — touched symbols/callers/tests/failures/risk
│   ├── review-pack-json.ts  # `jambavan review-pack --format json` — review summary schema
│   ├── html-handoff.ts      # `jambavan html-handoff` — self-contained browser handoff report
│   ├── memory-bridge.ts     # `jambavan bridge` CLI — Jambavan <-> MemPalace markdown conversion
│   ├── pr-handoff.ts        # `jambavan handoff` CLI — inject handoff card into a PR template
│   ├── daemon.ts            # Legacy daemon migration guard (read-only PID detection, no signals)
│   └── gui.ts               # `jambavan gui` CLI — local dependency-free graph/rin/failure visualizer
│
├── config/
│   └── jambavan.config.ts    # Runtime config (project root, token budget, ignore list)
│
├── benchmark.ts              # `npm run bench` — index / context / graph / tools
├── self-check.ts             # `npm run self-check` — end-to-end smoke
└── tool-check.ts             # `npm run tool-check` — every advertised tool over stdio

test/                         # node:test unit suites (*.test.ts)
test-support/                 # shared test helpers (temp config, env sandbox)
```

---

## How `jambavan_context` works

```
Host model calls jambavan_context { "query": "auth middleware" }
         │
         ▼
  JambavanIndex.search(query, limit=30)
  ├─ Node SQLite FTS5/BM25 search over names, identifier words and content
  ├─ LIKE fallback for tokenizer edge cases or FTS5 errors
  └─ Re-rank exact/prefix name matches ahead of BM25 order
         │
         ▼
  ContextAssembler.assemble(chunks, { budgetOverride? })
  ├─ Sort by relevance score descending
  ├─ Greedily pack into token budget (default: 8 000 cl100k_base tokens;
  │  reserved down to 80% if include_diff/include_tests requested)
  └─ Format: ### file.ts:10-45 [function]\n```\n...\n```
         │
         ▼
  Optional enrichment (share the remaining ~20% of the budget, never on top of it)
  ├─ include_diff  → diff-enricher.ts: recent git history per symbol line range
  └─ include_tests → test-map.ts: heuristic test-file associations per symbol
         │
         ▼
  MCP text result returned to host model
  → Host model receives bounded relevant context without reading whole files
```

`js-tiktoken` counts are exact for `cl100k_base`; they are approximate estimates for host models that use a different tokenizer.

---

## How `jambavan_memory_*` works

Local memories are [Open Knowledge Format](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md) concept documents in the root-independent `~/.jambavan/memory` archive. No local memory database or embedding model is required. Physical IDs remain `<scope>/<slug>`; `collection` is frontmatter for logical organization and filtering.

```
jambavan_memory_store { "title": "Why we use GraphQL", "body": "...", "collection": "decisions" }
         │
         ▼
  MemoryStore.store()
  ├─ Choose explicit scope, active Git-derived scope, or rootless `global`
  ├─ slugify title → scope/why-we-use-graphql.md
  ├─ Serialize YAML frontmatter (type, title, collection, tags, timestamp, …)
  ├─ Write markdown file
  ├─ Append to log.md
  └─ Rebuild scope index.md
         │
         ▼
  ~/.jambavan/memory/my-project/why-we-use-graphql.md
  → Human-readable and portable

jambavan_memory_read { "query": "graphql rationale", "scope": "my-project" }
         │
         ▼
  MemoryArchive.search()
  ├─ Load global docs plus eligible read-only legacy docs
  ├─ Filter by project scope, collection, source, tag and type
  ├─ Build BM25 corpus (title x3, tags x2, description x2, collection x2, source x1, body x1)
  ├─ Retrieve candidates by BM25 and pooled vector similarity
  └─ Rerank by archive-adjusted similarity, BM25 and exact title
```

Project scope identity is derived in this order: validated `JAMBAVAN_SCOPE`; normalized Git remote path plus the initial commit; initial commit plus repository basename when no remote exists; or the historical absolute-path hash for a non-Git directory. Only a sanitized basename and digest appear in the scope. Raw remotes, credentials, and absolute paths are never project identifiers.

When the default global archive is active, `MemoryArchive` can read an active repository's legacy `.jambavan/memory` store without changing it. Legacy `general` and old path-derived project scopes are remapped in memory to the active project scope; explicitly named alternative scopes remain unchanged. Global documents win exact-content deduplication. `jambavan memory migrate` performs the same remap as a preflighted copy, aborts all writes on target ID/title conflicts, preserves invalidated documents and temporal metadata, never deletes the source, and records a path-hashed marker so diagnostics can detect later source changes.

The source build verifies and quantizes [all-MiniLM-L12-v2](./assets/MODEL.md). The encoder splits identifiers and uses WordPiece tokens. A query gets up to 126 pieces. Documents use up to 1,024 pieces from the first 16,000 characters in non-overlapping windows of 126 plus two special tokens. The encoder pools contextual vectors into one normalized 384-dimensional vector per text. One lazy WebAssembly arena uses about 87 MB for unpacked projections and scratch space. No memory is sent to another process for built-in inference.

Search scores every filtered document. It keeps lexical matches and drops weak semantic-only hits, applying stricter thresholds to identifiers and failure records. For a unit document vector `v` and the filtered archive centroid `m`, `dot(v, m)` is that document’s average similarity to the archive. Subtracting half of its excess over `dot(m, m)` reduces the advantage of generic notes in linear time. BM25 contributes more for identifiers than for isolated words in a question. Exact titles receive a separate boost. Scores are relative to the filtered archive.

SQLite stores document vectors in `<memoryDir>/.vectors.db` by ID and a digest of model revision and content. Locked, corrupt and read-only caches fall back to local computation. A process cache retains up to 2,048 vectors by digest. Node builds without FTS5 skip the persistent vector cache and keep code indexes in `.jambavan/portable-v1/`.

With `JAMBAVAN_EMBED_MODEL` configured, explicit local memory queries add loopback Ollama similarities for up to 512 recent filtered documents. Each input is limited to 4,000 characters and the overall request budget is 15 seconds. The process caches Ollama vectors by model and text. Invalid responses fall back to offline ranking with a warning. Automatic context never sends text to Ollama.

`jambavan_session_handoff` accepts selected JSONL exports with an explicit host format and source. `SessionTurn` records preserve source and line identity, skip exact replays and stay out of startup summaries and handoff exports.

MemPalace federation is a separate explicit read path. A persistent `mempalace-mcp` child is started lazily only for `provider: "mempalace"` or `provider: "all"`. The adapter validates the documented v3.5.0 read tool set (`mempalace_search`, `mempalace_get_drawer`, `mempalace_list_drawers`, `mempalace_get_taxonomy`, `mempalace_status`), maps scope/collection to wing/room, applies a 60-second timeout, bounds output, sanitizes failures, and reconnects once only after transport closure. It exposes no generic proxy and no MemPalace mutations.

### OKF archive layout

```
~/.jambavan/memory/
├── log.md                     # Chronological update history
├── general/
│   ├── index.md               # Auto-generated directory listing
│   └── <slug>.md              # One concept doc per memory
└── my-project/
    ├── index.md
    └── <slug>.md
```

Each concept doc:

```markdown
---
type: Memory
title: "Why we use GraphQL"
description: "Why we use GraphQL"
tags: ["architecture", "api"]
scope: my-project
collection: decisions
timestamp: 2026-06-01T12:00:00.000Z
---

We evaluated REST vs GraphQL in Q1 2026. GraphQL won because ...
```

---

## Why no LLM in Jambavan?

Jambavan keeps retrieval, storage, and deterministic transforms separate from the host's model. The registered MCP host decides how to reason and act; Jambavan supplies the same local tools over stdio. This keeps Jambavan's own behavior reproducible and avoids adding another model call or upload path.

---

## Configuration

Jambavan reads environment variables from the process that launches it. It deliberately does **not** auto-load a repository `.env` file, because importing arbitrary project secrets into an MCP process would widen secret exposure. Set variables in the host's MCP server config or export them before launching the host.

| Env var | Default | Description |
|---|---|---|
| `JAMBAVAN_ROOT` | auto-detect | Project root to index and serve |
| `JAMBAVAN_SCOPE` | Git-derived scope | Optional validated clone-independent override; otherwise remote + initial commit, initial commit + basename, or a non-Git path hash |
| `JAMBAVAN_MEMORY_HOME` | `~/.jambavan/memory` | Complete override for the root-independent OKF archive |
| `JAMBAVAN_MEMPALACE_COMMAND` | `mempalace-mcp` | Executable for explicit read-only MemPalace provider calls |
| `JAMBAVAN_TOKEN_BUDGET` | `8000` | Max approximate `cl100k_base` tokens in `jambavan_context` output |
| `JAMBAVAN_DEV_MODE` | `full` | Default Vibhishana Niti level (`lite` / `full` / `ultra`) |
| `JAMBAVAN_ALLOW_WRITE` | off | `1` registers `write_file` + `patch_file` + `jambavan_compress_prompt` |
| `JAMBAVAN_ALLOW_BASH` | off | `1` registers `bash` |
| `JAMBAVAN_ALLOW_OUTSIDE_ROOT` | off | `1` disables direct-path project-root containment |
| `JAMBAVAN_ALLOW_SECRETS` | off | `1` allows direct paths that match the secret-file guard |
| `JAMBAVAN_BASH_INHERIT_ENV` | off | `1` passes the full host env to `bash` |
| `JAMBAVAN_MAX_OUTPUT_CHARS` | `100000` | Global cap on any tool's returned output |
| `JAMBAVAN_MAX_READ_BYTES` | `5242880` | Max file size `read_file` will load |

`JAMBAVAN_SCOPE` is used by project-scoped awakening, context-memory enrichment, failures, handoffs, and default memory writes. Rootless writes default to `global`; an explicit tool-level scope always wins. `JAMBAVAN_MEMORY_HOME` never follows project-root rebinding.

---

## Sankshipta tool discipline

Jambavan bakes token-efficient computer use into its startup protocol and Vibhishana Niti: avoid unnecessary calls; prefer indexed context, `max_results`, line ranges, git summaries, structured projections (`jq`/`yq`/`awk`/`cut`), quiet/no-color commands, and hash/mtime polling over dump-and-read loops. The `bash` tool also exports `NO_COLOR=1` and `FORCE_COLOR=0` by default so checks return less ANSI noise.

---

## Safety model

Jambavan is driven by a host model, so source mutation and shell execution are granted explicitly:

- **Source mutation and shell are off by default.** `read_file`, `search`, and `list_files` register without opt-in. `JAMBAVAN_ALLOW_WRITE=1` adds `write_file`, `patch_file`, and `jambavan_compress_prompt`; `JAMBAVAN_ALLOW_BASH=1` adds `bash`. Indexing writes under `<repo>/.jambavan/`; memories and failure records write under `~/.jambavan/memory/` by default. Both roots self-ignore with a nested `.gitignore`.
- **Unresolved root binding fails closed.** Launch-time `JAMBAVAN_ROOT` wins. Otherwise Jambavan walks up from process cwd, and a supported single file-URI MCP `roots/list` result may replace that result. If the source remains `cwd-fallback`, repository-bound tools are blocked while rootless memory remains available. `jambavan_awaken.root` or `jambavan_index.root` can bind an existing absolute directory inside the original fallback root. A `tool-input` root can be re-pointed within that same boundary for shared-server hosts; `env`, `client-roots`, and `cwd-project` roots stay fixed.
- **Path containment.** Direct file/search/list path arguments and the shell working directory resolve inside `JAMBAVAN_ROOT`; symlinks are checked via `realpath`. An enabled shell command is not path-sandboxed. `JAMBAVAN_ALLOW_OUTSIDE_ROOT=1` disables direct-path containment for trusted local use.
- **Direct secret-path guard.** Known secret basenames/extensions and immediate parent directories are refused for direct file/search/list paths and shell working directories unless `JAMBAVAN_ALLOW_SECRETS=1`. This is not content scanning and does not stop an enabled shell command from opening a secret file.
- **`bash` isolation.** Runs with a minimal no-color env (no inherited host secrets unless `JAMBAVAN_BASH_INHERIT_ENV=1`) and a best-effort footgun blocklist for obvious root/home/project wipes, destructive git resets/cleans, fork bombs, and blind remote shell pipes. The blocklist is **not** a security boundary — run inside a container/microVM for real isolation.
- **Output caps.** Every tool result is truncated at `JAMBAVAN_MAX_OUTPUT_CHARS`; `read_file` refuses files over `JAMBAVAN_MAX_READ_BYTES` before loading them. Host-supplied numeric params (line ranges, `max_results`, `limit`) are clamped to safe ranges.

---

## Testing

No test framework dependency — tests use Node's built-in `node:test` runner via the already-installed `ts-node`.

| Command | What it covers |
|---|---|
| `npm run unit` | `test/*.test.ts` — registry caps/dispatch, path-guard containment & secret blocking, file-tool behavior, `bash` footguns & env isolation, graph confidence semantics (incl. import-resolved edges), sankshipta compression, project-scope hashing, failure-record collision handling, session export/import round-trips, test-map association |
| `npm run self-check` | End-to-end smoke of read/memory/graph/rin/sankshipta against a temp project |
| `npm run tool-check` | Asserts every advertised MCP tool is exercised |
| `npm test` | Runs all three |

---

## Incremental index

```
First run (jambavan_index):
  Parse all source files → extract symbols → store in SQLite
  Time: O(n files)

Every subsequent call (jambavan_index):
  Discover and hash candidate files → compare to cache → skip unchanged
  Re-parse only stale/new files
  Report symbols extracted this run separately from total symbols in SQLite
  Discovery/hash: O(n files)
  Parsing: O(changed files)
```
