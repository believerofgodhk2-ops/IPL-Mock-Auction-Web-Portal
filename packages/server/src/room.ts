import type { WebSocket } from 'ws'
import { Auction, clean, clockOf, diff, makeView, recordsOf, TEAM_IDS, type OfficialData, type PlayerInfo, type PoolDef, type Result, type TeamId, type View } from '@auction/engine'
import { setsOf } from '@auction/engine/import'
import officialJson from '@auction/engine/official' with { type: 'json' }
import type { ClientMsg, RoomInfo, ServerMsg } from './protocol.ts'
import type { SavedPerson, SavedRoom, Store } from './store.ts'
import { shortId, type Tokens } from './tokens.ts'

export const official = officialJson as unknown as OfficialData
export const poolDef = (custom: PlayerInfo[] | null): PoolDef => custom ? { players: custom, sets: setsOf(custom), teams: official.teams } : { players: official.players, sets: official.sets, teams: official.teams }
export interface Deps { store: Store; tokens: Tokens; publicUrl: string }
const now = () => performance.now()

export class Room {
  readonly code: string
  readonly auction: Auction
  private people: SavedPerson[]; private invites: SavedRoom['invites']
  private socks = new Map<string, WebSocket>()
  private view: View; private sig = ''; private last = now(); private lastClock = 0; private auditSaved: number; private pending: Result[] = []; private emptySince = 0
  idleSince = Date.now()
  private d: Deps

  constructor(saved: SavedRoom, d: Deps, recovered = false) {
    this.d = d; this.code = saved.code; this.people = saved.people; this.invites = saved.invites
    this.auction = new Auction(poolDef(saved.pool), saved.state)
    this.auction.onResult = r => this.pending.push(r)
    this.auditSaved = recovered ? saved.state.audit.length : 0
    if (recovered) this.auction.pauseFor('The server restarted. The host can resume.')
    this.view = makeView(this.auction); this.sig = this.signature()
  }
  get mode() { return this.auction.s.config.mode }
  get connected() { return this.socks.size }

  // ---- seats ----
  seatToken(p: SavedPerson) { return this.d.tokens.sign({ k: 'seat', r: this.code, p: p.id, v: p.version }) }
  person(id: string) { return this.people.find(p => p.id === id) }
  join(name: string, spectator: boolean): SavedPerson | string {
    if (this.people.length >= 200) return 'This room is full.'
    const p: SavedPerson = { id: shortId(), name: clean(name, 24) || 'Guest', role: spectator ? 'spectator' : 'player', team: null, version: 1, lastId: 0 }
    this.people.push(p); this.savePeople(); this.sendRoom(); return p
  }
  /** An assigned link always leads back to the same seat, so it also works for reconnecting on another device. */
  joinInvite(team: TeamId, v: number, name: string): SavedPerson | string {
    const inv = this.invites[team]
    if (!inv || inv.v !== v) return 'This invitation was replaced or revoked. Ask the host for a new link.'
    const seat = inv.person && this.person(inv.person)
    if (seat && seat.team === team) return seat
    if (this.taken(team, '')) return `${team} already has a player. Ask the host for another franchise.`
    const p = this.join(name, false)
    if (typeof p === 'string') return p
    p.team = team; inv.person = p.id; this.syncSeats(); return p
  }
  private syncSeats() {
    const idle = this.auction.s.config.wisher ? 'none' : 'ai'
    for (const t of TEAM_IDS) this.auction.setController(t, this.people.some(p => p.team === t) ? 'human' : idle)
    this.savePeople(); this.sendRoom(); this.flush()
  }
  private savePeople() { this.d.store.people({ code: this.code, people: this.people, invites: this.invites }) }
  private taken(team: TeamId, except: string) { return !this.auction.s.config.allowDuplicate && this.people.some(p => p.team === team && p.id !== except) }

  info(): RoomInfo {
    const s = this.auction.s
    return { code: this.code, mode: s.config.mode, publicUrl: this.d.publicUrl, dataLabel: s.config.pool === 'official' ? official.meta.status : 'Custom pool', people: this.people.map(p => ({ id: p.id, name: p.name, role: p.role, team: p.team as TeamId | null, online: this.socks.has(p.id) })) }
  }

  // ---- connections ----
  connect(ws: WebSocket, p: SavedPerson) {
    const old = this.socks.get(p.id)
    if (old && old !== ws) { this.send(old, { t: 'bye', reason: 'You opened this seat somewhere else.' }); old.close(4001) }
    this.socks.set(p.id, ws); this.emptySince = 0
    this.tick()
    this.send(ws, { t: 'init', you: this.you(p), room: this.info(), view: { ...this.view, clock: clockOf(this.auction) }, pool: { ...this.auction.pool }, seq: p.lastId, now: Date.now() })
    this.sendRoom()
  }
  disconnect(ws: WebSocket, p: SavedPerson) {
    if (this.socks.get(p.id) !== ws) return
    this.socks.delete(p.id); this.idleSince = Date.now()
    if (!this.socks.size) this.emptySince = Date.now()
    this.sendRoom()
  }
  private you(p: SavedPerson) { return { id: p.id, role: p.role, team: p.team as TeamId | null } }
  private send(ws: WebSocket, m: ServerMsg) { if (ws.readyState === 1) ws.send(JSON.stringify(m)) }
  private cast(m: ServerMsg) { const x = JSON.stringify(m); for (const ws of this.socks.values()) if (ws.readyState === 1) ws.send(x) }
  private sendRoom() { const room = this.info(); for (const [id, ws] of this.socks) { const p = this.person(id); if (p) this.send(ws, { t: 'room', room, you: this.you(p) }) } }

  handle(ws: WebSocket, p: SavedPerson, m: ClientMsg) {
    if (m.t === 'ping') return this.send(ws, { t: 'pong', c: m.c, now: Date.now() })
    if (m.t === 'hello') return
    const reply = (error?: string, extra: object = {}) => this.send(ws, { t: 'ack', id: m.id, ok: !error, ...(error && { error }), ...extra })
    // Message ids only go up, so a captured or resent bid is refused. The high-water mark survives reconnects and restarts.
    if (m.id <= p.lastId) return reply('That request was already handled.')
    p.lastId = m.id
    const host = p.role === 'host', a = this.auction
    switch (m.t) {
      case 'intent': {
        if (p.role === 'spectator') return reply('Spectators can watch but not take part.')
        this.advance() // bring the clock to this instant first, so arrival order and the zero cut-off are exact
        const r = a.act({ host, team: p.team as TeamId | null, name: p.name }, m.i)
        reply(r.ok ? undefined : r.error, r.ok ? { at: Date.now() } : { confirm: r.confirm })
        return this.flush()
      }
      case 'claim': {
        if (p.role === 'spectator') return reply('Spectators cannot take a franchise.')
        if (this.mode === 'assigned' && !host) return reply('The host assigns franchises in this room.')
        if (a.s.phase !== 'lobby') return reply('Franchises are locked once the auction starts.')
        if (m.team && this.taken(m.team, p.id)) return reply(`${m.team} is already taken.`)
        p.team = m.team; reply(); return this.syncSeats()
      }
      case 'assign': {
        const q = this.person(m.person)
        if (!host) return reply('Only the host can assign franchises.')
        if (!q || q.role === 'spectator') return reply('That participant cannot hold a franchise.')
        if (m.team && this.taken(m.team, q.id)) return reply(`${m.team} is already taken.`)
        for (const i of Object.values(this.invites)) if (i.person === q.id) { i.v++; i.person = null }
        q.team = m.team; a.audit(`Host (${p.name})`, 'Seat change', `${q.name}: ${m.team ?? 'no franchise'}`); reply(); return this.syncSeats()
      }
      case 'remove': {
        const q = this.person(m.person)
        if (!host) return reply('Only the host can remove participants.')
        if (!q || q.role === 'host') return reply('That participant cannot be removed.')
        for (const i of Object.values(this.invites)) if (i.person === q.id) { i.v++; i.person = null }
        this.people = this.people.filter(x => x !== q)
        const s = this.socks.get(q.id); if (s) { this.send(s, { t: 'bye', reason: 'The host removed you from this room.' }); this.socks.delete(q.id); s.close(4003) }
        a.audit(`Host (${p.name})`, 'Participant removed', q.name); reply(); return this.syncSeats()
      }
      case 'invite': {
        if (!host) return reply('Only the host can create invitations.')
        const i = (this.invites[m.team] ??= { v: 1, person: null })
        if (m.renew) { i.v++; i.person = null }
        this.savePeople()
        return reply(undefined, { url: `${this.d.publicUrl}/room/${this.code}?team=${m.team}&token=${this.d.tokens.sign({ k: 'invite', r: this.code, team: m.team, v: i.v })}` })
      }
      case 'records': return this.send(ws, { t: 'records', id: m.id, records: recordsOf(a) })
    }
  }

  // ---- loop ----
  private advance() { const t = now(); this.auction.advance(Math.min(t - this.last, 60_000)); this.last = t }
  tick() {
    if (this.emptySince && Date.now() - this.emptySince > 30_000) { this.auction.pauseFor('Everyone left the room. The host can resume.'); this.emptySince = 0 }
    this.advance(); this.flush()
    const c = clockOf(this.auction)
    if (c.running && Date.now() - this.lastClock >= 1000) { this.lastClock = Date.now(); this.cast({ t: 'clock', clock: c, now: Date.now() }) }
  }
  private signature() { const s = this.auction.s, x = s.accel; return [s.phase, s.paused, s.nav, s.seq, s.logN, s.audit.length, s.lot?.passed.length, x.stage, x.list.length, x.savedAt, s.config.seconds].join() }
  /** Broadcast what changed, then persist. Nothing is sent or written while only the clock moves. */
  private flush() {
    const sig = this.signature()
    if (sig === this.sig) return
    this.sig = sig
    const next = makeView(this.auction)
    const p = diff(this.view, next); if (p) { this.lastClock = Date.now(); this.cast({ t: 'patch', p, now: Date.now() }) }
    this.view = next; this.save()
  }
  save() {
    const a = this.auction.s.audit
    this.d.store.save(this.code, this.auction.s, a.slice(this.auditSaved), this.pending)
    this.auditSaved = a.length; this.pending = []
  }
  shutdown() { this.advance(); this.save(); this.savePeople(); for (const ws of this.socks.values()) ws.close(1012) }
}
