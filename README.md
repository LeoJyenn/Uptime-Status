# Uptime Status

Self-hosted uptime monitoring and public status pages for websites, servers, and AI/model endpoints.

## Features

- Website and API health checks with public status pages.
- Host monitoring through the companion [Status-Agent](https://github.com/LeoJyenn/Status-Agent).
- Selectable Cloudflare Worker or Go backend.
- Multi-language administration and public pages.
- Configurable alerts, maintenance windows, history, and theme support.

## Repository layout

- `frontend/` — web console and public status pages.
- `backends/worker/` — Cloudflare Worker backend.
- `backends/go/` — Go backend.
- `shared/` — shared contracts, validation, and install/release configuration.
- `test/` — regression and integration tests.

## Development

Requirements: Node.js 22 or later. Go backend development additionally requires the Go version declared in `backends/go/go.mod`.

```sh
npm ci
npm run test:types
npm run test:theme-store
```

For Worker setup, see [`backends/worker/README.md`](backends/worker/README.md). For Go backend development, see [`backends/go/README.md`](backends/go/README.md).

## Host agent

The admin console generates the machine-specific install command. Agent release manifests and binaries are sourced from [LeoJyenn/Status-Agent](https://github.com/LeoJyenn/Status-Agent). A GitHub Release must exist there before downloads and automatic upgrades can work.

## License

MIT. See [`LICENSE`](LICENSE) for the retained copyright notice.
