# Review pack example

Before opening or updating a PR, ask the host model to call:

```text
jambavan_doctor {}
jambavan_review_pack { "base": "main" }
```

Illustrative output shape, not captured output from this repository:

```text
# Jambavan Review Pack
Base: main
Touched files: src/mcp/server.ts, src/mcp/tool-aliases.ts

src/mcp/server.ts
- touched symbols: startServer, handleToolCall
- callers: dist/index.js -> startServer
- heuristic test references: test/tool-aliases.test.ts
- risk flags: write-gated alias; verify disabled-tool listing
```

Use it to seed a PR description or review checklist with touched symbols, likely callers, heuristic test-file references, and risk flags. The test references are path/name associations, not execution coverage.

Outside an MCP host, run the same analysis from the CLI:

```bash
npx jambavan review-pack --base origin/main --format markdown
npx jambavan review-pack --base origin/main --format json --max-files 30
```

The JSON shape is intended for automation:

```json
{
  "base": "origin/main",
  "touchedCount": 2,
  "files": [
    {
      "status": "M",
      "path": "src/mcp/server.ts",
      "symbols": [
        {
          "name": "startServer",
          "type": "function",
          "startLine": 450,
          "deleted": false,
          "callers": ["main"],
          "testAssociations": ["test/tool-aliases.test.ts"],
          "tests": ["test/tool-aliases.test.ts"]
        }
      ],
      "risks": ["has open rin debt marker(s)"]
    }
  ],
  "rinMarkers": [
    {
      "file": "./src/mcp/server.ts",
      "line": 500,
      "comment": "temporary guard, remove when aliases are generated",
      "hasUpgrade": true
    }
  ],
  "failures": [],
  "warnings": []
}
```

`tests` is retained as a deprecated 2.x compatibility alias for `testAssociations`.

`rinMarkers` only includes rin debt in touched files. The bundled [Jambavan PR Review workflow](../.github/workflows/jambavan-review.yml) runs the JSON form on pull requests and updates one idempotent PR comment marked with `<!-- jambavan-review -->`.

Downstream repositories can call that workflow without checking out or building Jambavan from source:

```yaml
name: Jambavan review
on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    uses: beingmartinbmc/jambavan/.github/workflows/jambavan-review.yml@main
    with:
      package_version: 3.0.0
```

The called workflow runs the requested published package version (`latest` by default) with only repository-read and PR-comment permissions. Pin both `package_version` and the workflow reference to a release tag or commit SHA for reproducible or security-sensitive use. GitHub gives fork pull requests a read-only token, so their review pack can run but cannot post the comment.
