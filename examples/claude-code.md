# Claude Code + Jambavan

Register Jambavan as a local MCP server:

```bash
claude mcp add jambavan -- npx -y jambavan
```

Restart Claude Code after registration and run `/mcp` to confirm Jambavan is active. Recommended first prompt in a repository session:

```text
Call jambavan_doctor {} first. If it reports cwd-fallback, pass the absolute repository path as root to jambavan_doctor. Use jambavan_memory_read to find relevant decisions and failures, then jambavan_context with a focused question. Store durable decisions with jambavan_memory_store and failed approaches with jambavan_failure_store.
```

Source-mutating and shell tools are off by default. Jambavan still writes the code index under `<repo>/.jambavan/` and memories/failure records under `~/.jambavan/memory/`. Enable source mutation or shell execution only for trusted local sessions:

```bash
JAMBAVAN_ALLOW_WRITE=1 JAMBAVAN_ALLOW_BASH=1 claude
```

Check the published version with `npm view jambavan version`; register `jambavan@<version>` instead when you need a pin. Uninstall with `claude mcp remove jambavan`.
