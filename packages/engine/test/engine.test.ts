import { describe, expect, it } from 'vitest'
import { applyPatch, Auction, diff, increment, makeView, recordsOf, TEAM_IDS, type Intent } from '../src/index.ts'
import { allHuman, as, bid, cfg, data, host, player, pool, quiet, runOut } from './helpers.ts'

const err = (r: { ok: boolean; error?: string }) => (r.ok ? '' : r.error!)
const H = (a: Auction, i: Record<string, unknown>) => a.act(host, { nav: a.s.nav, ...i } as unknown as Intent)

describe('official data', () => {
  it('has the 295 active players in 40 sets, in official order', () => {
    expect(data.players).toHaveLength(295); expect(data.sets).toHaveLength(40); expect(data.sets[0]).toBe('BA1')
    expect(new Set(data.players.map(p => p.name)).size).toBe(295)
    const idx = data.players.map(p => data.sets.indexOf(p.set)); expect(idx).toEqual([...idx].sort((a, b) => a - b))
  })
  it('contains every late addition named in the brief and no withdrawn or retained player', () => {
    const names = new Set(data.players.map(p => p.name))
    for (const n of ['Devon Conway', 'Mayank Agarwal', 'Rahmanullah Gurbaz', 'Nahid Rana', 'Taskin Ahmed', 'Hasan Mahmud']) expect(names.has(n)).toBe(true)
    for (const n of data.meta.withdrawn) expect(names.has(n)).toBe(false)
    for (const t of TEAM_IDS) for (const r of data.teams[t].retained) expect(names.has(r.name)).toBe(false)
  })
  it('matches the specified purses and slots, with squads that add up to 25 and 8 overseas', () => {
    const want = { CSK: [3405, 7, 3], MI: [3025, 9, 2], RCB: [1415, 5, 1], KKR: [4165, 8, 3], SRH: [4015, 7, 3], RR: [2705, 6, 3], DC: [3950, 9, 4], PBKS: [2560, 7, 3], GT: [875, 3, 2], LSG: [5085, 8, 4] }
    for (const t of TEAM_IDS) { const f = data.teams[t]; expect([f.purse, f.slots, f.overseas]).toEqual(want[t]); expect(f.retained.length + f.slots).toBe(25); expect(f.retained.filter(r => r.overseas).length + f.overseas).toBe(8) }
    expect(TEAM_IDS.flatMap(t => data.teams[t].refunds.map(r => [t, r.lakh]))).toEqual([['CSK', 600], ['PBKS', 700], ['LSG', 340]])
  })
})

describe('bids and countdown', () => {
  it('uses the specified increments', () => { expect([30, 95, 100, 190, 200, 480, 500, 2500].map(increment)).toEqual([5, 5, 10, 10, 20, 20, 25, 25]) })
  it('opens at 30 seconds and resets on every valid bid', () => {
    const a = quiet(); expect(a.s.lot!.remaining).toBe(30_000)
    a.advance(12_000); expect(a.s.lot!.remaining).toBe(18_000)
    expect(bid(a, 'MI').ok).toBe(true); expect(a.s.lot!.remaining).toBe(30_000); expect(a.s.lot!.price).toBe(a.info(a.s.lot!.pid).base)
  })
  it('resets for AI bids too', () => {
    const a = Auction.create(pool, cfg({ seed: 3 }), {}, () => 0); a.act(host, { t: 'start' })
    for (let n = 0, seen = 0; n < 4000 && !seen; n++) { const s = a.s.seq; a.advance(50); if (a.s.seq > s && a.s.phase === 'open') { seen = 1; expect(a.s.lot!.remaining).toBe(30_000); expect(a.s.lot!.bids.at(-1)!.by).toBe('ai'); expect(a.s.lot!.bids.at(-1)!.reason).toBeTruthy() } }
    expect(a.s.seq).toBeGreaterThan(0)
  })
  it.each([15, 10, 5] as const)('supports a %i second countdown', s => { const a = quiet({ seconds: s }); a.advance(s * 1000 - 50); expect(a.s.phase).toBe('open'); a.advance(50); expect(a.s.last!.outcome).toBe('UNSOLD') })
  it('declares UNSOLD with no bids, then moves on by itself after a pause', () => {
    const a = quiet(), first = a.s.lot!.pid; a.advance(30_000)
    expect(a.s.phase).toBe('result'); expect(a.s.players[first]!.status).toBe('unsold')
    a.advance(4000); expect(a.s.phase).toBe('open'); expect(a.s.lot!.pid).toBe(data.players[1]!.id)
  })
  it('sells to the highest bidder and updates purse, slots and signings', () => {
    const a = quiet(); H(a, { t: 'selectSet', set: 'AL1', confirm: true }) // Stokes, overseas
    bid(a, 'MI'); bid(a, 'KKR'); const { purse, slots, overseas } = a.s.teams.KKR
    a.advance(30_000); const p = a.s.last!
    expect([p.outcome, p.team, p.price]).toEqual(['SOLD', 'KKR', 220])
    expect([a.s.teams.KKR.purse, a.s.teams.KKR.slots, a.s.teams.KKR.overseas]).toEqual([purse - 220, slots - 1, overseas - 1])
    expect(a.s.teams.KKR.signings).toHaveLength(1); expect(p.bids).toHaveLength(2)
    expect(err(a.act(as('MI'), { t: 'bid', lot: p.lot, price: 240 }))).toMatch(/closed/)
  })
  it('rejects wrong price, stale lot, self-raise, no seat, paused and unaffordable bids', () => {
    const a = quiet(), no = a.s.lot!.no
    expect(err(a.act(as('MI'), { t: 'bid', lot: no, price: 999 }))).toMatch(/next valid bid/)
    expect(err(a.act(as('MI'), { t: 'bid', lot: no + 1, price: 75 }))).toMatch(/closed/)
    bid(a, 'MI'); expect(err(bid(a, 'MI'))).toMatch(/already hold/)
    expect(err(a.act(as('RR'), { t: 'bid', lot: no, price: 75 }))).toMatch(/Another bid arrived first/)
    expect(err(a.act({ host: false, team: null, name: 'x' }, { t: 'bid', lot: no, price: a.nextPrice() }))).toMatch(/not assigned/)
    H(a, { t: 'purse', team: 'RR', lakh: 10 }); expect(err(bid(a, 'RR'))).toMatch(/below/)
    H(a, { t: 'pause' }); expect(err(bid(a, 'DC'))).toMatch(/paused/)
  })
  it('enforces squad and overseas limits', () => {
    const a = quiet(); H(a, { t: 'selectSet', set: 'AL1', confirm: true })
    a.s.teams.RCB.overseas = 0; expect(err(bid(a, 'RCB'))).toMatch(/overseas/)
    a.s.teams.GT.slots = 0; expect(err(bid(a, 'GT'))).toMatch(/squad slot/)
  })
  it('keeps the remaining time through pause and resume', () => {
    const a = quiet(); a.advance(11_000); H(a, { t: 'pause' }); a.advance(60_000); expect(a.s.lot!.remaining).toBe(19_000)
    H(a, { t: 'resume' }); a.advance(1000); expect(a.s.lot!.remaining).toBe(18_000)
  })
})

describe('host controls', () => {
  it('refuses host actions from participants', () => {
    const a = quiet()
    for (const i of [{ t: 'pause' }, { t: 'hammer', nav: a.s.nav }, { t: 'nextPlayer', nav: a.s.nav, confirm: true }, { t: 'selectSet', set: 'FA1', nav: a.s.nav, confirm: true }, { t: 'purseAll', lakh: 1 }, { t: 'finalise', confirm: true }] as Intent[]) expect(err(a.act(as('MI'), i))).toMatch(/Only the host/)
  })
  it('hammer needs a bid; manual sold and unsold are logged as host decisions', () => {
    const a = quiet(); expect(err(H(a, { t: 'hammer' }))).toMatch(/No bids/)
    bid(a, 'DC'); H(a, { t: 'hammer' }); expect(a.s.last).toMatchObject({ outcome: 'SOLD', team: 'DC', manual: false })
    a.advance(4000); H(a, { t: 'sold', team: 'SRH', price: 500 }); expect(a.s.last).toMatchObject({ team: 'SRH', price: 500, manual: true })
    a.advance(4000); H(a, { t: 'unsold' }); expect(a.s.last).toMatchObject({ outcome: 'UNSOLD', manual: true })
    expect(a.s.audit.filter(e => e.actor.startsWith('Host') && e.action.startsWith('Manual'))).toHaveLength(2)
  })
  it('ignores a double click because the first one moved the auction on', () => {
    const a = quiet(), nav = a.s.nav; bid(a, 'DC'); a.act(host, { t: 'hammer', nav })
    expect(err(a.act(host, { t: 'hammer', nav }))).toMatch(/moved on/); expect(a.s.results).toHaveLength(1)
  })
  it('edits one purse or all, but not below a leading bid', () => {
    const a = quiet(); H(a, { t: 'purseAll', lakh: 5000 }); expect(TEAM_IDS.every(t => a.s.teams[t].purse === 5000)).toBe(true)
    bid(a, 'GT'); expect(err(H(a, { t: 'purse', team: 'GT', lakh: 5 }))).toMatch(/leading/)
  })
  it('resets a sold lot and refunds it, and restarts the auction from starting purses', () => {
    const a = quiet(), pid = a.s.lot!.pid, before = structuredClone(a.s.teams.MI); bid(a, 'MI'); H(a, { t: 'hammer' })
    expect(H(a, { t: 'reset', scope: 'lot' })).toMatchObject({ ok: false, confirm: true })
    H(a, { t: 'reset', scope: 'lot', confirm: true }); expect(a.s.teams.MI).toEqual(before); expect(a.s.lot!.pid).toBe(pid); expect(a.s.results[0]!.voided).toBe(true)
    bid(a, 'MI'); H(a, { t: 'hammer' }); H(a, { t: 'reset', scope: 'auction', confirm: true })
    expect(a.s.phase).toBe('lobby'); expect(a.s.teams.MI.purse).toBe(3025); expect(a.s.audit.at(-1)!.action).toBe('Auction restarted')
  })
  it('quits only after confirmation', () => { const a = quiet(); expect(H(a, { t: 'quit' })).toMatchObject({ confirm: true }); H(a, { t: 'quit', confirm: true }); expect(a.s.phase).toBe('ended') })
})

describe('navigation', () => {
  it('next player asks first, keeps the player available and writes no result', () => {
    const a = quiet(), pid = a.s.lot!.pid; bid(a, 'MI')
    expect(H(a, { t: 'nextPlayer' })).toMatchObject({ confirm: true }); expect(a.s.lot!.pid).toBe(pid)
    H(a, { t: 'nextPlayer', confirm: true }); expect(a.s.lot!.pid).not.toBe(pid)
    expect(a.s.players[pid]!.status).toBe('skipped'); expect(a.s.results).toHaveLength(0); expect(a.s.teams.MI.purse).toBe(3025)
    H(a, { t: 'selectPlayer', pid, confirm: true }); expect(a.s.lot!.pid).toBe(pid)
  })
  it('next set and select set move forwards and backwards without losing anything', () => {
    const a = quiet(); bid(a, 'MI'); H(a, { t: 'hammer' }); const sold = a.s.last!.pid, purse = a.s.teams.MI.purse
    H(a, { t: 'nextSet', confirm: true }); expect(a.s.lot!.set).toBe('AL1')
    H(a, { t: 'selectSet', set: 'USP2', confirm: true }); expect(a.s.lot!.set).toBe('USP2')
    H(a, { t: 'selectSet', set: 'BA1', confirm: true }); expect(a.s.lot!.set).toBe('BA1'); expect(a.s.lot!.pid).not.toBe(sold)
    expect(a.s.players[sold]!.status).toBe('sold'); expect(a.s.teams.MI.purse).toBe(purse)
    expect(a.s.audit.filter(e => e.action === 'Set selected')).toHaveLength(2)
    expect(err(H(a, { t: 'selectPlayer', pid: sold, confirm: true }))).toMatch(/not available/)
  })
})

describe('acceleration round', () => {
  const prepared = () => {
    const a = quiet(), p1 = data.players[0]!, p2 = data.players[1]!
    a.advance(30_000); a.advance(4000); bid(a, 'MI'); H(a, { t: 'hammer' })
    expect(H(a, { t: 'prep' })).toMatchObject({ confirm: true }); H(a, { t: 'prep', confirm: true })
    return { a, unsold: p1.id, sold: p2.id, pending: data.players[40]!.id }
  }
  it('opens preparation early without starting bidding', () => { const { a } = prepared(); expect(a.s.phase).toBe('prep'); a.advance(60_000); expect(a.s.phase).toBe('prep'); expect(a.s.lot).toBeNull(); expect(a.s.results).toHaveLength(2) })
  it('lets all ten franchises nominate, merges duplicates and refuses sold players', () => {
    const { a, unsold, sold, pending } = prepared()
    for (const t of TEAM_IDS) expect(a.act(as(t), { t: 'nominate', pid: unsold }).ok).toBe(true)
    a.act(as('MI'), { t: 'nominate', pid: unsold }); a.act(as('RR'), { t: 'nominate', pid: pending })
    expect(Object.keys(a.s.accel.nominations)).toHaveLength(2); expect(a.s.accel.nominations[unsold]).toHaveLength(10)
    expect(err(a.act(as('MI'), { t: 'nominate', pid: sold }))).toMatch(/Sold/); expect(a.s.accel.list).toHaveLength(0)
  })
  it('only starts from a finalised list, in host order, once per player', () => {
    const { a, unsold, sold, pending } = prepared(), third = data.players[50]!.id
    a.act(as('MI'), { t: 'nominate', pid: unsold }); a.act(as('MI'), { t: 'nominate', pid: pending })
    expect(err(H(a, { t: 'accelStart' }))).toMatch(/Finalise/)
    H(a, { t: 'accept', pid: unsold }); H(a, { t: 'reject', pid: pending }); expect(a.s.accel.list).toEqual([unsold])
    expect(err(H(a, { t: 'accelAdd', pids: [sold] }))).toMatch(/not eligible/); H(a, { t: 'accelAdd', pids: [third, unsold] }); expect(a.s.accel.list).toEqual([unsold, third])
    H(a, { t: 'accelOrder', list: [third, unsold] }); H(a, { t: 'accelSave' })
    expect(H(a, { t: 'finalise' })).toMatchObject({ confirm: true }); H(a, { t: 'finalise', confirm: true })
    expect(err(a.act(as('MI'), { t: 'nominate', pid: pending }))).toMatch(/final/); expect(err(H(a, { t: 'accelRemove', pid: third }))).toMatch(/Reopen/)
    H(a, { t: 'reopen' }); H(a, { t: 'accelAdd', pids: [pending] }); H(a, { t: 'accelRemove', pid: pending }); H(a, { t: 'finalise', confirm: true }); H(a, { t: 'accelStart' })
    expect(a.s.lot).toMatchObject({ pid: third, round: 'accel', remaining: 30_000 }); bid(a, 'RR'); a.advance(34_000)
    expect(a.s.lot!.pid).toBe(unsold); a.advance(34_000); expect(a.s.phase).toBe('ended')
    expect(a.s.results.filter(r => r.round === 'accel').map(r => r.outcome)).toEqual(['SOLD', 'UNSOLD'])
    for (const action of ['Nomination', 'Nomination accepted', 'Nomination rejected', 'Acceleration list finalised', 'Acceleration list reopened', 'Acceleration round started']) expect(a.s.audit.some(e => e.action === action)).toBe(true)
  })
  it('brings a skipped acceleration player back once', () => {
    const { a, unsold, pending } = prepared(); H(a, { t: 'accelAdd', pids: [unsold, pending] }); H(a, { t: 'finalise', confirm: true }); H(a, { t: 'accelStart' })
    H(a, { t: 'nextPlayer', confirm: true }); expect(a.s.lot!.pid).toBe(pending); a.advance(34_000); expect(a.s.lot!.pid).toBe(unsold); a.advance(34_000); expect(a.s.phase).toBe('ended')
  })
})

describe('wisher mode, replay and views', () => {
  it('keeps the AI out of wisher auctions', () => {
    const a = Auction.create(pool, cfg({ mode: 'open', wisher: true }), { CSK: 'human' }, () => 0); a.act(host, { t: 'start' }); a.advance(200_000)
    expect(a.s.seq).toBe(0); H(a, { t: 'prep', confirm: true }); expect(Object.keys(a.s.accel.nominations)).toHaveLength(0)
  })
  it('replays identically from a seed and differs with another', () => {
    const run = (seed: number, step: number) => { const a = Auction.create(pool, cfg({ seed }), {}, () => 0); a.act(host, { t: 'start' }); let left = 900_000; while (left > 0) { a.advance(step); left -= step } return JSON.stringify(recordsOf(a).results) }
    expect(run(11, 100)).toBe(run(11, 1500)); expect(run(11, 100)).not.toBe(run(12, 100))
  })
  it('patches rebuild the exact view and stay small', () => {
    const a = Auction.create(pool, cfg({ seed: 5 }), {}, () => 0); a.act(host, { t: 'start' }); let v = makeView(a), mirror = v, big = 0, n = 0, total = 0
    for (let i = 0; i < 6000; i++) { a.advance(100); const next = makeView(a), p = diff(v, next); if (p) { const size = JSON.stringify(p).length; big = Math.max(big, size); total += size; n++; mirror = applyPatch(mirror, p) } v = next }
    expect({ ...mirror, clock: 0 }).toEqual({ ...v, clock: 0 }); expect(total / n).toBeLessThan(2000); expect(big).toBeLessThan(4096)
  })
  it('completes a full auction with every invariant intact', () => {
    for (const seed of [1, 2, 3, 4]) {
      const a = Auction.create(pool, cfg({ seed }), {}, () => 0); a.act(host, { t: 'start' }); runOut(a)
      if (a.s.phase === 'prep') { H(a, { t: 'accelAdd', pids: Object.keys(a.s.accel.nominations).length ? Object.keys(a.s.accel.nominations) : [data.players.find(p => a.eligible(p.id))!.id] }); H(a, { t: 'finalise', confirm: true }); H(a, { t: 'accelStart' }); runOut(a) }
      expect(a.s.phase).toBe('ended')
      for (const t of TEAM_IDS) { const x = a.s.teams[t], f = data.teams[t]; expect(x.purse).toBe(f.purse - x.signings.reduce((n, g) => n + g.price, 0)); expect(x.purse).toBeGreaterThanOrEqual(0); expect(x.slots).toBe(f.slots - x.signings.length); expect(x.slots).toBeGreaterThanOrEqual(0); expect(x.overseas).toBeGreaterThanOrEqual(0) }
      const sold = a.s.results.filter(r => r.team).map(r => r.pid); expect(new Set(sold).size).toBe(sold.length); expect(sold.length).toBeGreaterThan(50)
    }
  })
  it('runs a small custom pool without touching official players', () => {
    const p = [player('x1', { est: 5 }), player('x2', { base: 5, est: 9, set: 'B' })], a = Auction.create({ players: p, sets: ['A', 'B'], teams: pool.teams }, cfg({ pool: 'custom' }), allHuman, () => 0)
    a.act(host, { t: 'start' }); expect(Object.keys(a.s.players)).toEqual(['x1', 'x2']); bid(a, 'LSG'); runOut(a); expect(a.s.phase).toBe('prep')
  })
})
