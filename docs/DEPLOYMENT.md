# Deployment

## Quickest route: Docker on any server

Point a domain at the server, then:

```
export DOMAIN=auction.example.com TOKEN_SECRET=$(openssl rand -hex 32)
docker compose up -d --build
```

Caddy gets the HTTPS certificate. The app, `/api` and `/ws` share one address, room links such as `/room/ABC123` work, and data is kept in the `auction-data` volume.

## Any Node or container host

Build with the Dockerfile, set `PUBLIC_URL` and `TOKEN_SECRET`, and mount a persistent disk at `/data`. The host must support WebSockets. Run one instance.

If the web files are served from a separate static host, send `/api` and `/ws` to the Node server and serve `index.html` for unknown paths.

## Environment

| Variable | Needed | Meaning |
|---|---|---|
| `PUBLIC_URL` | In production | Public HTTPS address, used in invitation links |
| `PORT` | No | Default 8787 |
| `TOKEN_SECRET` | Recommended | Signs seats and invitations. If unset, one is created and stored in the database |
| `DATABASE_PATH` | No | SQLite file. The Docker image uses `/data/auction.sqlite` |
| `HOST_PASSCODE` | No | If set, needed to create a room |
| `ALLOWED_ORIGINS` | No | Extra web addresses allowed to connect, comma separated |
| `TRUST_PROXY` | Behind a proxy | `1` reads the visitor address from the proxy, for rate limits. Only set it when a proxy is in front |
| `ROOM_TTL_DAYS` | No | Unused rooms are deleted after this many days. Default 30 |
| `VITE_SERVER_URL` | Native builds | Server address built into desktop and mobile apps |

Back up with `sqlite3 auction.sqlite ".backup copy.sqlite"`.

## Installing the PWA

Installing needs HTTPS (or localhost).

- Chrome or Edge: press **Install app** in the header.
- iPhone or iPad: in Safari, Share, then Add to Home Screen.
- Android: Install app, or the browser menu.

After the first visit, single player works offline. When a new version is deployed, people see an **Update now** message.
