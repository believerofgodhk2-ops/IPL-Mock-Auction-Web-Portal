# IPL 2027 Mock Auction

A mock of the IPL 2027 player auction for web, desktop and mobile, from one TypeScript codebase. Unofficial fan project, not connected with the BCCI, the IPL or any franchise.

## Run it

Needs Node 22.13 or newer.

```
npm install
npm run build
npm start          # http://localhost:8787
```

For development, `npm run dev` starts the server and a live-reloading client at http://localhost:5173.

| Command | What it does |
|---|---|
| `npm run check` | Rebuild data, type-check, unit and integration tests, production build |
| `npm run test:e2e` | Browser tests (run `npx playwright install chromium` once first) |
| `npm run data` | Rebuild the official pool after editing `data/official` |

## Where things are

| Path | Contents |
|---|---|
| `packages/engine` | Rules, clock, AI, acceleration round, import, export. No browser or server code |
| `packages/server` | Rooms, tokens, WebSockets, SQLite |
| `apps/web` | React client and PWA |
| `apps/desktop`, `apps/mobile` | Electron and Capacitor shells around the same web build |
| `data/official` | Auction data as CSV, JSON and text |

## Guides

[Architecture](docs/ARCHITECTURE.md), [Data](docs/DATA.md), [Deployment, environment and PWA](docs/DEPLOYMENT.md), [Android, iOS and desktop](docs/NATIVE.md), [Acceptance status](docs/ACCEPTANCE.md)
