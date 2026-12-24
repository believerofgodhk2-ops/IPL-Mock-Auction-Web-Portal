import { describe, expect, it } from 'vitest'
import { Auction, briefing, needs, TEAM_IDS } from '../src/index.ts'
import { planFor } from '../src/ai.ts'
import { cfg, data, host, player, pool, runOut } from './helpers.ts'
const make = (seed = 7) => Auction.create(pool, cfg({ seed }), {}, () => 0)
const give = (a: Auction, team: 'CSK' | 'DC', name: string, price = 200) => { const p = data.players.find(x => x.name === name)!; a.s.players[p.id]!.status = 'sold'; const t = a.s.teams[team]; t.signings.push({ pid: p.id, price, lot: 1 }); t.slots--; t.purse -= price; if (p.overseas) t.overseas-- }

describe('AI strategy', () => {
  it('briefs CSK on middle order, all-rounders and pace, with spin covered', () => {
    const a = make(), b = briefing(a.s, a.scout, 'CSK'); expect(b.gaps.slice(0, 3).sort()).toEqual(['A', 'M', 'P']); expect(b.strengths).toContain('S')
    expect(b.allocation.reduce((n, x) => n + x.lakh, 0)).toBeGreaterThan(3300); expect(b.targets.length).toBeGreaterThan(3)
  })
  it('lowers the CSK all-rounder priority after buying one, and stops once covered', () => {
    const a = make(), n0 = needs(a.s, a.scout, 'CSK').A; give(a, 'CSK', 'Ben Stokes', 900); const n1 = needs(a.s, a.scout, 'CSK').A; expect(n1).toBeLessThan(n0)
    give(a, 'CSK', 'Dan Lawrence', 500); give(a, 'CSK', 'Tom Curran', 200); const n2 = needs(a.s, a.scout, 'CSK'); expect(n2.A).toBeLessThan(0.2); expect(n2.P).toBeGreaterThan(0.6)
  })
  it('declines a role it has covered, with a reason', () => { const a = make(), p = data.players.find(x => x.name === 'Mujeeb Ur Rahman')!; expect(planFor(a.s, a.scout, 'CSK', p)).toMatchObject({ max: 0, reason: 'Spin already covered' }) })
  it('raises its limit for a replacement after missing a target', () => {
    const a = make(), p = data.players.find(x => x.name === 'Trent Boult')!, m0 = planFor(a.s, a.scout, 'DC', p); a.s.missed.DC = { P: 'Matheesha Pathirana' }
    const m1 = planFor(a.s, a.scout, 'DC', p); expect(m1.max).toBeGreaterThan(m0.max); expect(m1.reason).toMatch(/Replacement after missing Matheesha Pathirana/)
  })
  it('never plans beyond its purse and keeps money back for other slots', () => { const a = make(); for (const p of data.players) for (const t of TEAM_IDS) { const { max } = planFor(a.s, a.scout, t, p); expect(max).toBeLessThanOrEqual(a.s.teams[t].purse) } })
  it('logs withdrawals, hesitation, missed targets and priority changes', () => {
    const a = make(); a.act(host, { t: 'start' }); a.advance(3_600_000); const ai = a.s.log.filter(l => l.kind === 'ai').map(l => l.text).join('\n')
    for (const re of [/steps back at/, /hesitates/, /missed .* now looking at/, /priority is now|Focus moves/]) expect(ai).toMatch(re)
  })
  it('varies between seeds', () => { const buys = [1, 2, 3].map(s => { const a = make(s); a.act(host, { t: 'start' }); a.advance(1_800_000); return a.s.results.map(r => `${r.team}${r.price}`).join() }); expect(new Set(buys).size).toBe(3) })
  it('reacts to a human who drives the price up', () => {
    const run = (human: boolean) => { const a = Auction.create(pool, cfg({ seed: 4 }), { CSK: 'human' }, () => 0); a.act(host, { t: 'start' }); for (let i = 0; i < 20_000 && a.s.results.length < 9; i++) { a.advance(500); const l = a.s.lot; if (human && l && a.s.phase === 'open' && l.leader !== 'CSK' && a.nextPrice() < 700) a.act(host, { t: 'bid', lot: l.no, price: a.nextPrice() }) } return a.s.results.map(r => `${r.team}:${r.price}`).join() }
    expect(run(true)).not.toBe(run(false))
  })
  it.each([[1, 'tiny'], [40, 'huge']])('scales to a custom pool priced x%i (%s)', k => {
    const roles = [['BATTER', 'O'], ['BATTER', 'M'], ['BATTER', 'F'], ['WICKETKEEPER', 'K'], ['ALL-ROUNDER', 'AP'], ['BOWLER', 'P'], ['BOWLER', 'S']] as const
    const players = Array.from({ length: 140 }, (_, i) => player('c' + i, { role: roles[i % 7]![0], roles: roles[i % 7]![1], base: 5 * k, est: Math.round(5 * k * (1 + ((i * 37) % 100) / 12)), set: 'S' + (i % 5) }))
    const a = Auction.create({ players, sets: ['S0', 'S1', 'S2', 'S3', 'S4'], teams: pool.teams }, cfg({ pool: 'custom' }), {}, () => 0); a.act(host, { t: 'start' }); runOut(a)
    const sold = a.s.results.filter(r => r.team); expect(sold.length).toBeGreaterThan(30); expect(sold.some(r => r.price > 5 * k)).toBe(true); expect(a.s.results.some(r => !r.team)).toBe(true)
  })
})
