import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { extname, join, normalize, resolve } from 'node:path'
import { timingSafeEqual, createHash } from 'node:crypto'
import { WebSocketServer, type WebSocket } from 'ws'
import { Auction, clean, TEAM_IDS, type Config, type Mode, type PlayerInfo, type TeamId } from '@auction/engine'
import { sanitisePool } from '@auction/engine/import'
import { poolDef, Room } from './room.ts'
import { Store, type SavedPerson } from './store.ts'
import { roomCode, shortId, Tokens } from './tokens.ts'
import { isTeam, parseMessage } from './validate.ts'

export interface Options { port: number; publicUrl: string; dbPath: string; webDir?: string; secret?: string; hostPasscode?: string; origins?: string[]; trustProxy?: boolean; ttlDays?: number }
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.csv': 'text/csv; charset=utf-8', '.ico': 'image/x-icon' }

class Bucket {
  private m = new Map<string, { n: number; t: number }>()
  private rate: number; private burst: number
  constructor(rate: number, burst: number) { this.rate = rate; this.burst = burst }
  take(k: string) {
    const now = Date.now(), b = this.m.get(k) ?? { n: this.burst, t: now }
    b.n = Math.min(this.burst, b.n + ((now - b.t) / 1000) * this.rate); b.t = now; this.m.set(k, b)
    if (this.m.size > 5000) for (const [x, y] of this.m) if (now - y.t > 600_000) this.m.delete(x)
    if (b.n < 1) return false
    b.n--; return true
  }
}

export async function startServer(o: Options) {
  const store = new Store(o.dbPath), publicUrl = o.publicUrl.replace(/\/+$/, '')
  const tokens = new Tokens(o.secret || store.secret()), deps = { store, tokens, publicUrl }
  const rooms = new Map<string, Room>()
  const get = (code: string): Room | null => {
    if (!/^[A-Z2-9]{6}$/.test(code)) return null
    const r = rooms.get(code); if (r) return r
    const saved = store.load(code); if (!saved) return null
    const room = new Room(saved, deps, true); rooms.set(code, room); return room
  }
  const creates = new Bucket(0.1, 10), joins = new Bucket(1, 30)
  const allowed = new Set([new URL(publicUrl).origin, 'capacitor://localhost', 'https://localhost', 'http://localhost', 'app://auction', ...(o.origins ?? [])])
  const okOrigin = (x?: string) => !x || allowed.has(x) || (process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(x))
  const ip = (q: IncomingMessage) => (o.trustProxy && String(q.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim()) || q.socket.remoteAddress || '?'

  const json = (s: ServerResponse, code: number, body: unknown) => { s.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); s.end(JSON.stringify(body)) }
  const body = (q: IncomingMessage, limit = 1_000_000) => new Promise<Record<string, unknown>>((ok, bad) => {
    let n = 0; const parts: Buffer[] = []
    q.on('data', (c: Buffer) => { if ((n += c.length) > limit) { bad(new Error('too large')); q.destroy() } else parts.push(c) })
    q.on('end', () => { try { const v = JSON.parse(Buffer.concat(parts).toString() || '{}'); v && typeof v === 'object' && !Array.isArray(v) ? ok(v) : bad(new Error('bad json')) } catch { bad(new Error('bad json')) } })
    q.on('error', bad)
  })
  const passOk = (v: unknown) => { const h = (x: string) => createHash('sha256').update(x).digest(); return timingSafeEqual(h(String(v ?? '')), h(o.hostPasscode!)) }

  async function api(q: IncomingMessage, s: ServerResponse, path: string) {
    if (path === '/api/health') return json(s, 200, { ok: true, rooms: rooms.size })
    if (path === '/api/config') return json(s, 200, { publicUrl, passcode: !!o.hostPasscode })
    if (path === '/api/rooms' && q.method === 'POST') {
      if (!creates.take(ip(q))) return json(s, 429, { error: 'Too many rooms created. Wait a minute and try again.' })
      const b = await body(q)
      if (o.hostPasscode && !passOk(b.passcode)) return json(s, 401, { error: 'That host passcode is not right.' })
      const mode = b.mode as Mode; if (mode !== 'open' && mode !== 'assigned') return json(s, 400, { error: 'Choose open lobby or host-assigned.' })
      let pool: PlayerInfo[] | null = null
      if (b.pool === 'custom') { const p = sanitisePool(b.players); if (typeof p === 'string') return json(s, 400, { error: p }); pool = p }
      const seconds = [30, 15, 10, 5].includes(b.seconds as number) ? (b.seconds as Config['seconds']) : 30, team = isTeam(b.team) ? b.team : null
      const seed = Number.isInteger(b.seed) ? (b.seed as number) : Math.floor(Math.random() * 2 ** 31)
      const config: Config = { mode, wisher: b.wisher === true, pool: pool ? 'custom' : 'official', seconds, speed: 1, seed, allowDuplicate: b.allowDuplicate === true }
      const a = Auction.create(poolDef(pool), config, team ? { [team]: 'human' } : {})
      const host: SavedPerson = { id: shortId(), name: clean(b.name, 24) || 'Host', role: 'host', team, version: 1, lastId: 0 }
      let code = roomCode(); while (store.load(code)) code = roomCode()
      const saved = { code, createdAt: Date.now(), state: a.s, pool, people: [host], invites: Object.fromEntries(TEAM_IDS.filter(t => t !== team).map(t => [t, { v: 1, person: null }])) }
      store.create(saved); const room = new Room(saved, deps); rooms.set(code, room)
      return json(s, 201, { code, token: room.seatToken(host) })
    }
    const m = path.match(/^\/api\/rooms\/([A-Za-z0-9]{6})(\/join)?$/), room = m && get(m[1]!.toUpperCase())
    if (m) {
      if (!joins.take(ip(q))) return json(s, 429, { error: 'Too many attempts. Wait a moment and try again.' })
      if (!room) return json(s, 404, { error: 'No room has that code.' })
      if (!m[2] && q.method === 'GET') return json(s, 200, { code: room.code, mode: room.mode, phase: room.auction.s.phase, pool: room.auction.s.config.pool })
      if (m[2] && q.method === 'POST') {
        const b = await body(q, 10_000); let p: SavedPerson | string
        if (b.invite) {
          const c = tokens.verify(String(b.invite))
          if (!c || c.k !== 'invite' || c.r !== room.code || !isTeam(c.team)) return json(s, 403, { error: 'This invitation link is not valid for this room.' })
          p = room.joinInvite(c.team as TeamId, c.v, String(b.name ?? ''))
        } else p = room.join(String(b.name ?? ''), b.spectator === true)
        return typeof p === 'string' ? json(s, 403, { error: p }) : json(s, 200, { code: room.code, token: room.seatToken(p) })
      }
    }
    json(s, 404, { error: 'Not found' })
  }

  const web = o.webDir && existsSync(o.webDir) ? resolve(o.webDir) : null
  const zipped = new Map<string, Buffer>() // the web build does not change while the server runs
  function files(q: IncomingMessage, s: ServerResponse, path: string) {
    if (!web) return json(s, 404, { error: 'Web build not found. Run npm run build.' })
    let f = resolve(join(web, normalize(decodeURIComponent(path))))
    const hit = f.startsWith(web) && existsSync(f) && statSync(f).isFile()
    if (!hit) { if (extname(path) && !path.startsWith('/room/')) { s.writeHead(404).end(); return } f = join(web, 'index.html') } // deep links load the app
    const html = f.endsWith('.html')
    const zip = /\.(html|js|css|json|svg|webmanifest|csv)$/.test(f) && /\bgzip\b/.test(String(q.headers['accept-encoding'] ?? ''))
    if (zip && !zipped.has(f)) zipped.set(f, gzipSync(readFileSync(f)))
    s.writeHead(200, { ...(zip && { 'content-encoding': 'gzip' }), vary: 'accept-encoding', 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'cache-control': /[/\\]assets[/\\]/.test(f) ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...(html && { 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'" }) })
    if (q.method === 'HEAD') return void s.end()
    if (zip) return void s.end(zipped.get(f))
    createReadStream(f).pipe(s)
  }

  const http = createServer((q, s) => {
    const origin = q.headers.origin, path = (q.url ?? '/').split('?')[0]!
    s.setHeader('x-content-type-options', 'nosniff'); s.setHeader('referrer-policy', 'no-referrer'); s.setHeader('x-frame-options', 'DENY')
    if (publicUrl.startsWith('https:')) s.setHeader('strict-transport-security', 'max-age=31536000')
    if (path.startsWith('/api/')) {
      if (!okOrigin(origin)) return json(s, 403, { error: 'Origin not allowed' })
      if (origin) { s.setHeader('access-control-allow-origin', origin); s.setHeader('vary', 'origin'); s.setHeader('access-control-allow-headers', 'content-type') }
      if (q.method === 'OPTIONS') { s.writeHead(204).end(); return }
      api(q, s, path).catch(e => { if (!s.headersSent) json(s, e.message === 'too large' ? 413 : 400, { error: e.message === 'too large' ? 'That upload is too large.' : 'That request could not be read.' }) })
      return
    }
    if (q.method !== 'GET' && q.method !== 'HEAD') { s.writeHead(405).end(); return }
    try { files(q, s, path) } catch { s.writeHead(400).end() }
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 })
  http.on('upgrade', (q, sock, head) => {
    if ((q.url ?? '').split('?')[0] !== '/ws' || !okOrigin(q.headers.origin)) { sock.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return sock.destroy() }
    wss.handleUpgrade(q, sock, head, ws => wss.emit('connection', ws))
  })
  const alive = new WeakMap<WebSocket, boolean>()
  wss.on('connection', (ws: WebSocket) => {
    let room: Room | null = null, who: SavedPerson | null = null, strikes = 0
    const limit = new Bucket(15, 40); alive.set(ws, true)
    const bye = (reason: string, code = 4000) => { ws.send(JSON.stringify({ t: 'bye', reason })); ws.close(code) }
    const late = setTimeout(() => { if (!who) bye('No sign-in received.', 4002) }, 8000)
    ws.on('pong', () => alive.set(ws, true)); ws.on('error', () => {})
    ws.on('message', (data, bin) => {
      if (!limit.take('x')) { if (++strikes > 60) bye('Too many messages.', 4008); return }
      const m = bin ? null : parseMessage(String(data))
      if (!m) { if (++strikes > 10) bye('Too many invalid messages.', 4008); else ws.send(JSON.stringify({ t: 'ack', id: 0, ok: false, error: 'That message was not understood.' })); return }
      if (m.t === 'hello') {
        if (who) return
        const c = tokens.verify(m.token), r = c?.k === 'seat' ? get(c.r) : null, p = c?.k === 'seat' && r ? r.person(c.p) : undefined
        if (!r || !p || c!.v !== p.version) return bye('Your seat in this room is no longer valid.', 4003)
        clearTimeout(late); room = r; who = p; return r.connect(ws, p)
      }
      if (!room || !who) return bye('Sign in first.', 4002)
      if (room.person(who.id) !== who) return bye('The host removed you from this room.', 4003)
      room.handle(ws, who, m)
    })
    ws.on('close', () => { clearTimeout(late); if (room && who) room.disconnect(ws, who) })
  })

  const loop = setInterval(() => { for (const [c, r] of rooms) { try { r.tick() } catch (e) { console.error(`room ${c}`, e) } } }, 100)
  const beat = setInterval(() => { for (const ws of wss.clients) { if (!alive.get(ws)) { ws.terminate(); continue } alive.set(ws, false); ws.ping() } }, 15_000)
  const sweep = setInterval(() => { for (const [c, r] of rooms) if (!r.connected && Date.now() - r.idleSince > 3_600_000) { r.save(); rooms.delete(c) } store.prune(Date.now() - (o.ttlDays ?? 30) * 86_400_000) }, 600_000)
  await new Promise<void>(ok => http.listen(o.port, ok))
  const addr = http.address(), port = typeof addr === 'object' && addr ? addr.port : o.port
  return { port, rooms, store, async stop() { clearInterval(loop); clearInterval(beat); clearInterval(sweep); for (const r of rooms.values()) r.shutdown(); for (const c of wss.clients) c.terminate(); wss.close(); await new Promise(ok => http.close(ok)); store.close() } }
}
