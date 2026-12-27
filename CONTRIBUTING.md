# Contributing

## Your first contribution

1. Search [issues](https://github.com/beingmartinbmc/jambavan/issues) and [Discussions](https://github.com/beingmartinbmc/jambavan/discussions) before starting. Ask usage questions in Discussions; reserve issues for reproducible bugs and focused feature requests.
2. Fork the repository, create a branch from `main`, and keep the change focused on one problem.
3. Install Node 24 and run `npm ci`.
4. Add or update the smallest relevant test for non-trivial behavior, then make the change.
5. Run the validation matrix below and open a pull request using the repository template.

Small documentation, test, and issue improvements are welcome. For larger behavior or interface changes, start a Discussion or issue first so the approach can be agreed before implementation.

## Development setup

Use Node 24 for the shortest path to the same environment as release CI:

```bash
npm ci
```

The first build or test verifies and packs the [offline model](./assets/MODEL.md). Keep the generated `assets/minilm.bin` out of Git. Run `npm run bench:retrieval` after changing ranking and `npm run smoke:clients` with installed agent CLIs after changing MCP discovery.

Keep changes focused, add a regression test for non-trivial behavior, and do not commit `.jambavan/`, generated benchmark JSON, credentials, or local MCP configuration.

## Validation matrix

| Change | Required checks |
| --- | --- |
| Community or documentation only | `npm run docs-check` |
| Installer or host setup | `npm run docs-check`, `npm run installer-check` |
| Runtime, CLI, or tool behavior | `npm run lint`, `npm test`, `npm run coverage` |
| Dependencies or distributable contents | `npm run lint`, `npm test`, `npm run smoke:pack` |
| Release preparation | `npm run docs-check`, `npm run installer-check`, `npm run lint`, `npm test`, `npm run coverage`, `npm run smoke:pack` |

Run any narrower test that directly exercises the changed behavior as well. If a listed check is not applicable or cannot run, explain why in the pull request.

## Pull requests

Explain the problem, the smallest chosen fix, and the checks run. Link an issue when one exists. Update user-facing setup or command documentation when behavior changes. Review the [Code of Conduct](CODE_OF_CONDUCT.md). Security reports must follow [SECURITY.md](SECURITY.md), not a public issue.

GitHub Releases provide the project changelog. Add migration instructions to a release or focused document only when a release introduces a breaking configuration, command, or data-format change.

## Releases (maintainers)

Keep `package.json`, `package-lock.json`, `server.json`, and the Claude plugin version aligned; `npm run docs-check` enforces this. Before tagging, configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for the `jambavan` package, owner `beingmartinbmc`, repository `jambavan`, workflow `release.yml`, with no environment. The workflow uses GitHub OIDC and requires npm 11.5.1 or newer. It no longer reads `NODE_TOKEN`. Only tag a commit on `main` with `v` followed by the exact package version. The release job installs the tarball in a temporary project, checks the CLI and stdio server, then publishes that same archive. After that package version exists on npm, publish the matching `server.json` to the official MCP Registry with the credentialed publisher:

```bash
mcp-publisher login github
mcp-publisher publish
```

In GitHub Actions, use `mcp-publisher login github-oidc` with only `contents: read` and `id-token: write`. Never run either publish command from pull-request CI.
