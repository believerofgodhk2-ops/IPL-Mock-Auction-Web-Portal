import { fileURLToPath } from 'node:url'
import { startServer } from './app.ts'
const e = process.env, port = Number(e.PORT) || 8787
if (e.NODE_ENV === 'production' && !e.PUBLIC_URL) { console.error('PUBLIC_URL must be set in production, for example https://auction.example.com'); process.exit(1) }
const publicUrl = e.PUBLIC_URL || `http://localhost:${port}`
const app = await startServer({
  port, publicUrl, dbPath: e.DATABASE_PATH || './data/runtime/auction.sqlite', webDir: e.WEB_DIR || fileURLToPath(new URL('../../../apps/web/dist', import.meta.url)),
  secret: e.TOKEN_SECRET, hostPasscode: e.HOST_PASSCODE, origins: e.ALLOWED_ORIGINS?.split(',').map(x => x.trim()).filter(Boolean), trustProxy: e.TRUST_PROXY === '1', ttlDays: Number(e.ROOM_TTL_DAYS) || 30,
})
console.log(`IPL Mock Auction server on port ${app.port}, public URL ${publicUrl}`)
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { app.stop().then(() => process.exit(0)) })
