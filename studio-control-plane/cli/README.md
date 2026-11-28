# Helm CLI

The maintained connection, pairing, installation, validation, and recovery guide is [docs/AGENT-CLI.md](../docs/AGENT-CLI.md), also hosted at [the agent entry point](http://127.0.0.1:4181/agents/README.md). Use its pinned download and checksum.

From a source checkout with Node 22.16 or newer:

```sh
node cli/helm.mjs --help
node cli/helm.mjs --version
node cli/helm.mjs login --pair --name "Desktop research agent"
node cli/helm.mjs status
```

For maintainers, edit `cli/helm.mjs`, then run `npm run cli:sync` and `npm run agents:sync`. Commit the immutable download, manifest, checksum, and updated guide together. `npm run cli:check` and `npm run agents:check` verify their agreement. Keep previous content-addressed releases available.

`tests/cli.test.ts` exercises real processes against synthetic HTTP servers. `tests/cli-integration.test.ts` uses the real API in a disposable studio. `tests/agent-access-browser.mjs` pairs a real CLI through Settings, checks private storage and redaction, proves validation leaves all database tables unchanged, and verifies revocation.
