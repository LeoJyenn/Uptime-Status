<div align="center">

# Uptime Status

Self-hosted uptime monitoring and status pages for websites, servers, and AI/model endpoints.

[Features](#features) · [Backends](#backend-options) · [Deploy](#quick-deploy) · [Host agent](#host-agent) · [Development](#development) · [License](#license)

</div>

## Features

- **Website and API checks** — monitor availability, latency, and response health.
- **Public status pages** — publish service status, incidents, maintenance, and history.
- **Host monitoring** — connect Linux, macOS, or Windows hosts with [Status-Agent](https://github.com/LeoJyenn/Status-Agent).
- **AI/model monitoring** — track model endpoint availability and response time; configure check intervals, monitoring and public visibility per channel. See the [channel monitoring upgrade notes](AI_MONITORING_MIGRATION.md) before upgrading an existing installation.
- **Alerts and maintenance** — configure notification channels, routing, and maintenance windows.
- **Multi-language interface** — public pages and administration UI support multiple locales.
- **Two backends** — deploy on Cloudflare Workers or run the Go backend on your own server.

## Backend options

| | Cloudflare Worker | Go backend |
| --- | --- | --- |
| Runtime | Cloudflare Workers | Linux server, VM, or container |
| Database | D1 or PostgreSQL | SQLite or PostgreSQL |
| Best for | Managed, serverless deployment | Self-hosting and infrastructure control |
| Guide | [Worker README](backends/worker/README.md) | [Go README](backends/go/README.md) |

## Quick deploy

### Cloudflare Workers

Deploy this repository to your own Cloudflare account with the official Deploy to Cloudflare flow:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LeoJyenn/Uptime-Status)

The button imports this public GitHub repository and starts Cloudflare's Worker deployment flow. After deployment, open the Worker URL and follow `/setup` to configure the database and administrator account. You may use D1 or PostgreSQL; review the [Worker deployment guide](backends/worker/README.md) for required bindings, secrets, and operational details.

> The button deploys the Worker application. It does not create a Status-Agent release; host-agent downloads and upgrades require published assets in [LeoJyenn/Status-Agent Releases](https://github.com/LeoJyenn/Status-Agent/releases).

### Go backend

For server and container deployment, follow the [Go backend guide](backends/go/README.md).

## Host agent

Linux ARMv7 hard-float hosts such as Cortex-A7 use the ordinary Linux command. The installer selects `linux-armv7` on `armv7l`; the versioned asset is `status-agent-<version>-linux-armv7`. This is an Agent target, not a new panel or Docker image architecture.

Update the panel before publishing a manifest with ARMv7: older backends reject a manifest containing any unknown platform. The frontend, Worker and Go backend use the platform list in `shared/agent-release-repository.json`; run `node backends/go/tools/sync-contracts.mjs` when changing it.

The admin console generates a host-specific install command. Agent release metadata and binaries are served from [LeoJyenn/Status-Agent](https://github.com/LeoJyenn/Status-Agent). Publish a GitHub Release with the expected platform assets and manifest there before using automatic installation or updates.

## Development

Requirements: Node.js 22 or later. Go backend work also requires the Go version declared in `backends/go/go.mod`.

```sh
npm ci
npm run build
```

See the [Worker guide](backends/worker/README.md) and [Go guide](backends/go/README.md) for backend-specific setup.

## Acknowledgment

This project is based on the MIT-licensed Uptime Polaris project. The copyright notices are retained in [`LICENSE`](LICENSE).

## License

MIT. See [`LICENSE`](LICENSE).
