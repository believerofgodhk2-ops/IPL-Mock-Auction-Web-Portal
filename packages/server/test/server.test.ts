import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { applyPatch, type Intent, type TeamId, type View } from '@auction/engine'
import { startServer } from '../src/app.ts'
import type { ServerMsg } from '../src/protocol.ts'

type Srv = Awaited<ReturnType<typeof startServer>>
let srv: Srv | null = null; const open: WebSocket[] = []
const boot = async (dbPath = ':memory:', extra = {}) => (srv = await startServer({ port: 0, publicUrl: 'https://auction.example.com', dbPath, ...extra }))
afterEach(async () => { open.splice(0).forEach(w => w.terminate()); await srv?.stop(); srv = null })
const post = async (path: string, body: object) => { const r = await fetch(`http://localhost:${srv!.port}${path}`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, ...((await r.json()) as { code?: string; token?: string; error?: string }) } }

class Client {
  view!: View; msgs: ServerMsg[] = []; id = 0; ws: WebSocket; you!: { team: TeamId | null; role: string }; sizes: number[] = []; closed = 0
  constructor(token: string) {
    this.ws = new WebSocket(`ws://localhost:${srv!.port}/ws`); open.push(this.ws)
    this.ws.on('open', () => this.ws.send(JSON.stringify({ t: 'hello', token }))); this.ws.on('close', c => (this.closed = c)); this.ws.on('error', () => {})
    this.ws.on('message', d => { const m = JSON.parse(String(d)) as ServerMsg; this.msgs.push(m); if (m.t === 'init') { this.view = m.view; this.you = m.you; this.id = Math.max(this.id, m.seq) } if (m.t === 'room') this.you = m.you; if (m.t === 'patch') { this.sizes.push(String(d).length); this.view = applyPatch(this.view, m.p) } })
  }
  async until(f: () => unknown, ms = 4000) { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out: ' + f); await new Promise(r => setTimeout(r, 10)) } return this }
  ready() { return this.until(() => this.view) }
  async ask(m: object, id = ++this.id) { this.ws.send(JSON.stringify({ id, ...m })); const f = () => this.msgs.find(x => (x.t === 'ack' || x.t === 'records') && x.id === id); await this.until(f); return f() as Extract<ServerMsg, { t: 'ack' }> & { records: { results: unknown[]; audit: { action: string }[] } } }
  act(i: Record<string, unknown>) { return this.ask({ t: 'intent', i: { ...(this.view.core && { nav: this.view.core.nav }), ...i } as Intent }) }
  bid(price = this.view.core.next) { return this.ask({ t: 'intent', i: { t: 'bid', lot: this.view.lot!.no, price } }) }
}
const room = async (o: object = {}) => { const r = await post('/api/rooms', { mode: 'open', name: 'Asha', team: 'CSK', wisher: true, seconds: 5, ...o }); return { code: r.code!, host: await new Client(r.token!).ready(), token: r.token! } }
const join_ = async (code: string, o: object = {}) => { const r = await post(`/api/rooms/${code}/join`, { name: 'Guest', ...o }); return { ...r, c: r.token ? await new Client(r.token).ready() : (null as unknown as Client) } }

describe('open lobby', () => {
  it('joins by code, picks free teams only, and syncs bids to everyone including spectators', async () => {
    await boot(); const { code, host } = await room(), { c: a } = await join_(code.toLowerCase()), { c: s } = await join_(code, { spectator: true })
    expect((await a.ask({ t: 'claim', team: 'CSK' })).error).toMatch(/already taken/); expect((await a.ask({ t: 'claim', team: 'MI' })).ok).toBe(true)
    expect((await s.ask({ t: 'claim', team: 'RR' })).error).toMatch(/Spectators/)
    await host.act({ t: 'start' }); await a.until(() => a.view.lot); expect((await a.ask({ t: 'claim', team: 'RR' })).error).toMatch(/locked/)
    expect((await a.bid()).ok).toBe(true); await s.until(() => s.view.lot?.leader === 'MI'); await host.until(() => host.view.lot?.leader === 'MI')
    expect((await s.act({ t: 'bid', lot: 1, price: 85 })).error).toMatch(/Spectators/); expect((await a.act({ t: 'pause' })).error).toMatch(/Only the host/)
    await s.until(() => s.view.last?.outcome === 'SOLD', 8000); expect(s.view.teams.MI.slots).toBe(8); expect(a.view.teams).toEqual(host.view.teams); expect(Math.max(...s.sizes)).toBeLessThan(4096)
  })
  it('orders simultaneous bids by arrival and rejects the loser clearly', async () => {
    await boot(); const { code, host } = await room(), a = (await join_(code)).c, b = (await join_(code)).c; await a.ask({ t: 'claim', team: 'MI' }); await b.ask({ t: 'claim', team: 'DC' }); await host.act({ t: 'start' }); await Promise.all([a.until(() => a.view.lot), b.until(() => b.view.lot)])
    const price = a.view.core.next, r = await Promise.all([a.bid(price), b.bid(price)]); expect(r.filter(x => x.ok)).toHaveLength(1); expect(r.find(x => !x.ok)!.error).toMatch(/Another bid arrived first/)
    await host.until(() => host.view.lot?.bidCount === 1); const n = srv!.rooms.get(code)!.auction.s.lot!.bids[0]!; expect(n.seq).toBe(1); expect(n.wall).toBeGreaterThan(1.7e12)
  })
  it('refuses replayed ids, malformed messages and forged tokens', async () => {
    await boot(); const { host } = await room(); await host.act({ t: 'start' }); await host.until(() => host.view.lot); const id = host.id
    host.msgs = []; expect((await host.ask({ t: 'intent', i: { t: 'pause' } }, id)).error).toMatch(/already handled/)
    host.ws.send('{nope'); host.ws.send(JSON.stringify({ t: 'intent', id: 99, i: { t: 'bid', lot: '1', price: 1e99 } })); await host.until(() => host.msgs.filter(m => m.t === 'ack' && /not understood/.test(m.error ?? '')).length === 2)
    const bad = new Client('abc.def'); await bad.until(() => bad.closed); expect(bad.closed).toBe(4003)
  })
  it('drops oversized messages', async () => { await boot(); const { host } = await room(); host.ws.send('x'.repeat(40_000)); await host.until(() => host.closed); expect(host.closed).toBe(1009) })
  it('synchronises pause, purse edits, manual results and navigation', async () => {
    await boot(); const { code, host } = await room({ seconds: 30 }), { c: s } = await join_(code, { spectator: true }); await host.act({ t: 'start' }); await host.until(() => host.view.lot)
    await host.act({ t: 'purse', team: 'GT', lakh: 4000 }); await s.until(() => s.view.teams.GT.purse === 4000)
    await host.act({ t: 'pause' }); await s.until(() => s.view.core.paused); await host.act({ t: 'resume' }); await s.until(() => !s.view.core.paused)
    await host.act({ t: 'sold', team: 'GT', price: 300 }); await s.until(() => s.view.last?.manual); expect(s.view.teams.GT.purse).toBe(3700)
    await host.until(() => host.view.last); await host.act({ t: 'selectSet', set: 'FA1' }); await s.until(() => s.view.lot?.set === 'FA1'); await host.until(() => host.view.lot?.set === 'FA1')
    await host.act({ t: 'unsold' }); await s.until(() => s.view.last?.outcome === 'UNSOLD'); const rec = await s.ask({ t: 'records' }); expect(rec.records.results).toHaveLength(2); expect(rec.records.audit.map(e => e.action)).toEqual(expect.arrayContaining(['Purse edit', 'Set selected', 'Manual SOLD']))
  })
})

describe('host-assigned lobby', () => {
  it('uses signed links per team, restores the same seat, and revokes', async () => {
    await boot(); const { code, host } = await room({ mode: 'assigned' }), inv = await host.ask({ t: 'invite', team: 'RR' }), url = new URL(inv.url!)
    expect(url.origin + url.pathname).toBe(`https://auction.example.com/room/${code}`); const invite = url.searchParams.get('token')!
    const j = await join_(code, { invite, name: 'Ravi' }); await j.c.until(() => j.c.you.team === 'RR'); expect((await j.c.ask({ t: 'claim', team: 'MI' })).error).toMatch(/host assigns/)
    await host.act({ t: 'start' }); await j.c.until(() => j.c.view.lot); expect((await j.c.bid()).ok).toBe(true)
    j.c.ws.close(); await host.until(() => host.msgs.some(m => m.t === 'room' && m.room.people.some(p => p.team === 'RR' && !p.online)))
    const again = await join_(code, { invite }); expect(again.c.you.team).toBe('RR'); expect(again.c.view.teams.RR.controller).toBe('human')
    const id = srv!.rooms.get(code)!.info().people.find(p => p.team === 'RR')!.id; await host.ask({ t: 'remove', person: id }); await again.c.until(() => again.c.closed === 4003); expect((await join_(code, { invite })).status).toBe(403)
    const plain = await join_(code); expect((await plain.c.act({ t: 'bid', lot: 1, price: 85 })).error).toMatch(/not assigned/)
  })
  it('team links never displace a seated player, and stop leading to someone who changed team', async () => {
    await boot(); const { code, host } = await room(), link = async (team: string) => new URL((await host.ask({ t: 'invite', team })).url!).searchParams.get('token')!, rr = await link('RR'), a = await join_(code); await a.c.ask({ t: 'claim', team: 'RR' })
    const no = await join_(code, { invite: rr }); expect(no.status).toBe(403); expect(no.error).toMatch(/already has a player/); await a.c.ask({ t: 'claim', team: 'DC' })
    const b = await join_(code, { invite: rr }); expect(b.c.you.team).toBe('RR'); await b.c.ask({ t: 'claim', team: 'GT' }); const c = await join_(code, { invite: rr }); expect(c.c.you.team).toBe('RR'); await b.c.until(() => b.c.you.team === 'GT')
    expect((await join_(code, { invite: await link('CSK') })).status).toBe(403)
  })
  it('rejects a link from another room and lets the host reassign', async () => {
    await boot(); const one = await room({ mode: 'assigned' }), two = await room({ mode: 'assigned' }), url = new URL((await one.host.ask({ t: 'invite', team: 'KKR' })).url!)
    expect((await join_(two.code, { invite: url.searchParams.get('token') })).status).toBe(403)
    const g = await join_(one.code); await one.host.ask({ t: 'assign', person: srv!.rooms.get(one.code)!.info().people[1]!.id, team: 'LSG' }); await g.c.until(() => g.c.you.team === 'LSG')
  })
})

describe('persistence and modes', () => {
  it('recovers a live room after a restart, paused, with the same seats', async () => {
    const db = join(mkdtempSync(join(tmpdir(), 'auc-')), 'a.sqlite'); await boot(db); const { code, host, token } = await room({ seconds: 30 }); await host.act({ t: 'start' }); await host.until(() => host.view.lot); await host.bid(); await host.act({ t: 'hammer' }); await host.until(() => host.view.last)
    expect(srv!.store.count('bids', code)).toBe(1); expect(srv!.store.count('results', code)).toBe(1); expect(srv!.store.count('audit', code)).toBeGreaterThan(1); const purse = host.view.teams.CSK.purse
    await srv!.stop(); await boot(db); const back = await new Client(token).ready(); expect(back.you).toMatchObject({ role: 'host', team: 'CSK' }); expect(back.view.core).toMatchObject({ paused: true }); expect(back.view.teams.CSK.purse).toBe(purse)
    expect((await back.act({ t: 'resume' })).ok).toBe(true); await back.until(() => back.view.lot?.no === 2, 6000)
  })
  it('plays custom pools only with uploaded players', async () => {
    await boot(); const players = ['Al', 'Bo', 'Cy'].map(name => ({ name, country: 'India', role: 'BATTER', roles: 'M', base: 30, est: 60, set: 'ONE', capped: false, overseas: false })), { host } = await room({ pool: 'custom', players })
    const init = host.msgs.find(m => m.t === 'init')!; expect(init.t === 'init' && init.pool.players.map(p => p.name)).toEqual(['Al', 'Bo', 'Cy']); expect((await post('/api/rooms', { mode: 'open', pool: 'custom', players: [{}] })).status).toBe(400)
  })
  it('fills free franchises with AI unless wisher mode is on', async () => { await boot(); const { host } = await room({ wisher: false }); expect(host.view.teams.MI.controller).toBe('ai'); const w = await room(); expect(w.host.view.teams.MI.controller).toBe('none') })
  it('checks the optional host passcode and rate limits room creation', async () => {
    await boot(':memory:', { hostPasscode: 'open sesame' }); expect((await post('/api/rooms', { mode: 'open' })).status).toBe(401); expect((await post('/api/rooms', { mode: 'open', passcode: 'open sesame' })).status).toBe(201)
    let last = 0; for (let i = 0; i < 12; i++) last = (await post('/api/rooms', { mode: 'open' })).status; expect(last).toBe(429)
  })
  it('runs nominations and a finalised acceleration round over the network', async () => {
    await boot(); const { code, host } = await room(), { c: a } = await join_(code); await a.ask({ t: 'claim', team: 'MI' }); await host.act({ t: 'start' }); await host.until(() => host.view.lot); const pid = host.view.lot!.pid
    expect((await host.act({ t: 'prep' })).confirm).toBe(true); await host.act({ t: 'prep', confirm: true }); await a.until(() => a.view.core.phase === 'prep')
    await a.act({ t: 'nominate', pid }); await host.act({ t: 'nominate', pid }); await host.until(() => host.view.accel.nominations[pid]?.length === 2); expect((await a.act({ t: 'finalise', confirm: true })).error).toMatch(/Only the host/)
    await host.act({ t: 'accept', pid }); await host.act({ t: 'finalise', confirm: true }); await a.until(() => a.view.accel.stage === 'final'); await host.act({ t: 'accelStart' }); await a.until(() => a.view.lot?.round === 'accel'); expect(a.view.lot!.pid).toBe(pid)
  })
})
