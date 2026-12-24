import { applyPatch, Auction, briefing, clockOf, makeView, recordsOf, type Actor, type AuctionState, type Briefing, type Config, type Franchise, type Intent, type OfficialData, type Outcome, type PlayerInfo, type PoolDef, type Records, type TeamId, type View } from '@auction/engine'
import { setsOf } from '@auction/engine/import'
import type { ClientMsg, RoomInfo, ServerMsg } from '../../../../packages/server/src/protocol.ts'
import { makeScout } from '../../../../packages/engine/src/ai.ts'
import { load, pref, save, wsUrl } from './platform.ts'

export type Conn = 'connecting' | 'online' | 'reconnecting' | 'closed'
export interface Snap {
  view: View; info: Record<string, PlayerInfo>; players: PlayerInfo[]; sets: string[]; teams: Record<TeamId, Franchise>
  me: { team: TeamId | null; host: boolean; spectator: boolean; id: string }; room: RoomInfo | null; conn: Conn; closed: string
}
type Bare<T> = T extends unknown ? Omit<T, 'id'> : never
export interface Session {
  kind: 'local' | 'remote'; snap: Snap | null
  subscribe(f: () => void): () => void
  act(i: Intent): Promise<Outcome>
  ask(m: Bare<ClientMsg>): Promise<Outcome & { url?: string }>
  records(): Promise<Records>
  remaining(): number
  close(): void
}
export const loadOfficial = () => import('@auction/engine/official').then(m => m.default as unknown as OfficialData)
export const officialPool = (d: OfficialData, custom: PlayerInfo[] | null): PoolDef => custom ? { players: custom, sets: setsOf(custom), teams: d.teams } : { players: d.players, sets: d.sets, teams: d.teams }

/** Same scouting briefing the AI uses, computed from the visible state. */
let scoutKey: unknown, scout: ReturnType<typeof makeScout>
export function brief(s: Snap, team: TeamId): Briefing {
  if (scoutKey !== s.players) { scoutKey = s.players; scout = makeScout(s.players, s.teams) }
  return briefing(s.view as unknown as AuctionState, scout, team)
}

class Base { snap: Snap | null = null; private fs = new Set<() => void>(); subscribe = (f: () => void) => { this.fs.add(f); return () => { this.fs.delete(f) } }; protected emit(s: Partial<Snap>) { this.snap = { ...this.snap!, ...s }; for (const f of this.fs) f() } }

export interface SavedLocal { state: AuctionState; custom: PlayerInfo[] | null; team: TeamId | null; name: string }
export interface HistoryItem { id: string; at: number; team: TeamId | null; pool: string; records: Records; purses: Record<TeamId, number>; custom: PlayerInfo[] | null }

export class LocalSession extends Base implements Session {
  kind = 'local' as const
  private a: Auction; private timer: ReturnType<typeof setInterval>; private last = performance.now(); private sig = ''; private actor: Actor; private filed = false
  private custom: PlayerInfo[] | null; private team: TeamId | null; private name: string
  constructor(d: OfficialData, o: { config: Config; team: TeamId | null; name: string; custom: PlayerInfo[] | null } | SavedLocal) {
    super()
    const pool = officialPool(d, o.custom)
    this.custom = o.custom; this.team = o.team; this.name = o.name || 'You'
    if ('state' in o) { this.a = new Auction(pool, o.state); this.a.pauseFor('Picked up where you left off. Resume when ready.') }
    else this.a = Auction.create(pool, o.config, o.team ? { [o.team]: 'human' } : {})
    this.actor = { host: true, team: o.team, name: this.name }
    this.a.onResult = () => this.store()
    this.snap = { view: makeView(this.a), info: this.a.scout.info, players: pool.players, sets: this.a.s.sets, teams: pool.teams, me: { team: o.team, host: true, spectator: false, id: 'me' }, room: null, conn: 'online', closed: '' }
    this.timer = setInterval(() => this.tick(), 50)
    addEventListener('pagehide', this.store)
  }
  private tick() {
    const t = performance.now(), dt = Math.min(t - this.last, 2000); this.last = t // a sleeping laptop does not run out the clock
    this.a.advance(dt * this.a.s.config.speed); this.refresh()
  }
  private refresh() {
    const s = this.a.s, sig = [s.phase, s.paused, s.nav, s.seq, s.logN, s.audit.length, s.lot?.passed.length, s.config.speed, s.config.seconds].join()
    if (sig === this.sig) return
    this.sig = sig; this.emit({ view: makeView(this.a) })
    if (s.phase === 'ended' && !this.filed) { this.filed = true; void this.file() }
    if (s.phase === 'lobby') this.filed = false
  }
  private store = () => { if (this.a.s.phase !== 'lobby' && this.a.s.phase !== 'ended') void save('current', { state: structuredClone(this.a.s), custom: this.custom, team: this.team, name: this.name } satisfies SavedLocal) }
  private async file() {
    const purses = Object.fromEntries(Object.entries(this.a.s.teams).map(([k, t]) => [k, t.purse])) as Record<TeamId, number>
    const item: HistoryItem = { id: String(Date.now()), at: Date.now(), team: this.team, pool: this.custom ? 'Custom pool' : 'Official pool', records: recordsOf(this.a), purses, custom: this.custom }
    await save('history', [item, ...((await load<HistoryItem[]>('history')) ?? [])].slice(0, 12)); await save('current', undefined)
  }
  async act(i: Intent) { this.tick(); const r = this.a.act(this.actor, i); this.refresh(); return r }
  async ask(): Promise<Outcome> { return { ok: false, error: 'Only available in online rooms.' } }
  async records() { return recordsOf(this.a) }
  remaining() { const c = clockOf(this.a); return c.running ? Math.max(0, c.remaining - (performance.now() - this.last) * this.a.s.config.speed) : c.remaining }
  close() { clearInterval(this.timer); removeEventListener('pagehide', this.store); this.store() }
}

export class RemoteSession extends Base implements Session {
  kind = 'remote' as const
  private ws: WebSocket | null = null; private id = 0; private wait = new Map<number, (m: ServerMsg | null) => void>(); private clock = { remaining: 0, total: 1, running: false, now: 0 }; private offset = 0; private bestRtt = Infinity; private tries = 0; private dead = false; private pinger: ReturnType<typeof setInterval>
  private code: string; private token: string
  constructor(code: string, token: string) {
    super(); this.code = code; this.token = token; this.open()
    this.pinger = setInterval(() => this.ping(), 5000); addEventListener('online', this.now)
  }
  private now = () => { if (this.ws?.readyState !== 1 && !this.dead) { this.tries = 0; this.open() } }
  private ping() { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ t: 'ping', c: Date.now() })) }
  private open() {
    if (this.ws && this.ws.readyState < 2) return
    const ws = (this.ws = new WebSocket(wsUrl()))
    ws.onopen = () => { ws.send(JSON.stringify({ t: 'hello', token: this.token })) }
    ws.onmessage = e => this.on(JSON.parse(e.data) as ServerMsg)
    ws.onclose = e => {
      if (this.ws !== ws) return
      for (const f of this.wait.values()) f(null); this.wait.clear()
      if (this.dead) return
      if (e.code === 4001 || e.code === 4003) return this.end('This seat is no longer connected.')
      if (this.snap) this.emit({ conn: 'reconnecting' }); else this.pendingConn = 'reconnecting'
      setTimeout(() => { if (!this.dead) this.open() }, Math.min(8000, 400 * 2 ** this.tries++) * (0.8 + Math.random() * 0.4))
    }
  }
  pendingConn: Conn = 'connecting'; ended = ''
  private end(reason: string) { this.dead = true; this.ended ||= reason; if (this.snap) this.emit({ conn: 'closed', closed: this.ended }); else this.listeners() }
  listeners: () => void = () => {}
  private on(m: ServerMsg) {
    switch (m.t) {
      case 'init':
        this.tries = 0; this.id = Math.max(this.id, m.seq); this.setClock(m.view.clock, m.now); this.ping()
        this.snap = { view: m.view, info: Object.fromEntries(m.pool.players.map(p => [p.id, p])), players: m.pool.players, sets: m.pool.sets, teams: m.pool.teams, me: this.me(m.you), room: m.room, conn: 'online', closed: '' }
        this.emit({}); this.listeners(); return
      case 'patch': if (m.p.clock) this.setClock(m.p.clock, m.now); if (this.snap) this.emit({ view: applyPatch(this.snap.view, m.p) }); return
      case 'clock': return this.setClock(m.clock, m.now)
      case 'room': if (this.snap) this.emit({ room: m.room, me: this.me(m.you) }); return
      case 'pong': { const rtt = Date.now() - m.c; if (rtt <= this.bestRtt * 1.3) { this.bestRtt = Math.min(rtt, this.bestRtt); this.offset = m.now + rtt / 2 - Date.now() } return }
      case 'bye': this.ended = m.reason; if (/longer valid|removed/.test(m.reason)) pref.set('seat:' + this.code, null); return
      case 'ack': case 'records': this.wait.get(m.id)?.(m); this.wait.delete(m.id)
    }
  }
  private me(y: { id: string; role: string; team: TeamId | null }) { return { id: y.id, team: y.team, host: y.role === 'host', spectator: y.role === 'spectator' } }
  private setClock(c: View['clock'], now: number) { this.clock = { ...c, now } }
  /** Server remaining time, corrected for clock drift and travel time. Display only; the server decides. */
  remaining() { const c = this.clock; return c.running && this.snap?.conn === 'online' ? Math.max(0, Math.min(c.total, c.remaining - Math.max(0, Date.now() + this.offset - c.now))) : c.remaining }
  private call(m: object): Promise<ServerMsg | null> {
    if (this.ws?.readyState !== 1) return Promise.resolve(null)
    const id = ++this.id
    return new Promise(ok => { this.wait.set(id, ok); this.ws!.send(JSON.stringify({ ...m, id })); setTimeout(() => { if (this.wait.delete(id)) ok(null) }, 8000) })
  }
  async ask(m: Bare<ClientMsg>): Promise<Outcome & { url?: string }> { const r = await this.call(m); return r?.t === 'ack' ? (r.ok ? { ok: true, url: r.url } : { ok: false, error: r.error ?? 'Refused.', confirm: r.confirm }) : { ok: false, error: 'You are offline. Reconnecting now, so try again in a moment.' } }
  act(i: Intent) { return this.ask({ t: 'intent', i }) }
  async records() { const r = await this.call({ t: 'records' }); if (r?.t !== 'records') throw new Error('Could not load the records. Try again once you are reconnected.'); return r.records }
  close() { this.dead = true; clearInterval(this.pinger); removeEventListener('online', this.now); this.ws?.close() }
}
