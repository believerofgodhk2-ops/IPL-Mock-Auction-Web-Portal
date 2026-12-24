import { cannotAfford, hash01, money, nextRandom } from './rules.ts'
import { ROLE_CODES, ROLE_NAMES, type AiPlan, type AuctionState, type Franchise, type PlayerInfo, type RoleCode, type TeamId } from './types.ts'

export interface Scout { info: Record<string, PlayerInfo>; teams: Record<TeamId, Franchise>; pct: Record<string, number>; median: number }
export type Needs = Record<RoleCode, number>

/** Strength a 25-player squad wants in each role, in "good player" units. */
const TARGET: Needs = { O: 2.5, M: 2.5, F: 1.9, K: 1.6, A: 2.6, P: 4.6, S: 2.1 }

export function makeScout(players: PlayerInfo[], teams: Record<TeamId, Franchise>): Scout {
  // Percentiles, not rupee thresholds, drive quality. That is what lets a custom pool with any price scale work.
  const vals = players.map(p => p.est).sort((a, b) => a - b)
  const pct: Record<string, number> = {}
  for (const p of players) {
    let lo = 0, hi = vals.length
    while (lo < hi) { const m = (lo + hi) >> 1; if (vals[m]! <= p.est) lo = m + 1; else hi = m }
    pct[p.id] = vals.length ? lo / vals.length : 0.5
  }
  return { info: Object.fromEntries(players.map(p => [p.id, p])), teams, pct, median: vals[vals.length >> 1] ?? 30 }
}
/** Rating on the same 1-10 scale as retained players. */
export const rating = (sc: Scout, pid: string) => 2.5 + 6 * (sc.pct[pid] ?? 0.5) ** 2

const contribution = (roles: string, r: number, out: Needs) => {
  const w = Math.max(0, (r - 2.5) / 6)
  ;[...roles].forEach((c, i) => { if (c in out) out[c as RoleCode] += i === 0 ? w : w * 0.45 })
}
/** Need per role: 0 = covered, 1 = wide open. Recomputed from the squad each time, so every purchase changes it. */
export function needs(s: AuctionState, sc: Scout, team: TeamId): Needs {
  const have = Object.fromEntries(ROLE_CODES.map(r => [r, 0])) as Needs
  const f = sc.teams[team]
  for (const p of f.retained) contribution(p.roles, p.rating, have)
  for (const g of s.teams[team].signings) contribution(sc.info[g.pid]!.roles, Math.max(5, rating(sc, g.pid)), have)
  const out = {} as Needs
  for (const r of ROLE_CODES) {
    const gap = Math.max(0, TARGET[r] * (f.boost[r] ?? 1) - have[r]) / TARGET[r]
    out[r] = Math.min(1, gap)
  }
  return out
}
export const topGaps = (n: Needs, min = 0.15) => ROLE_CODES.filter(r => n[r] >= min).sort((a, b) => n[b] - n[a])

const available = (s: AuctionState) => Object.keys(s.players).filter(id => s.players[id]!.status !== 'sold' && s.players[id]!.status !== 'live')

/** Shortlist used in briefings, nominations and "missed target" switching. */
export function targets(s: AuctionState, sc: Scout, team: TeamId, limit = 6): string[] {
  const n = needs(s, sc, team), t = s.teams[team]
  if (t.slots <= 0) return []
  return available(s)
    .filter(id => { const p = sc.info[id]!; return p.base <= t.purse && (!p.overseas || t.overseas > 0) })
    .map(id => { const p = sc.info[id]!; const need = fit(p, n); return { id, v: need * (0.3 + sc.pct[id]!) * (p.goa === team ? 1.5 : 1) * (0.9 + 0.2 * hash01(s.config.seed + team + id)) } })
    .filter(x => x.v > 0.08).sort((a, b) => b.v - a.v).slice(0, limit).map(x => x.id)
}
const fit = (p: PlayerInfo, n: Needs) => {
  const [a, ...rest] = [...p.roles] as RoleCode[]
  return Math.min(1, (n[a!] ?? 0) + 0.25 * rest.reduce((m, r) => Math.max(m, n[r] ?? 0), 0))
}

export interface Briefing { strengths: RoleCode[]; gaps: RoleCode[]; style: string; targets: string[]; allocation: { role: RoleCode; lakh: number }[]; needs: Needs }
export function briefing(s: AuctionState, sc: Scout, team: TeamId): Briefing {
  const n = needs(s, sc, team), gaps = topGaps(n)
  const sum = gaps.reduce((a, r) => a + n[r], 0) || 1
  return {
    strengths: ROLE_CODES.filter(r => n[r] < 0.08), gaps, style: sc.teams[team].style, targets: targets(s, sc, team), needs: n,
    allocation: gaps.map(role => ({ role, lakh: Math.round((s.teams[team].purse * n[role]) / sum / 5) * 5 })),
  }
}

/** Decide, before bidding, the most this franchise will pay for the current player and why. */
export function planFor(s: AuctionState, sc: Scout, team: TeamId, p: PlayerInfo): { max: number; reason: string } {
  const t = s.teams[team], f = sc.teams[team], n = needs(s, sc, team), need = fit(p, n), primary = p.roles[0] as RoleCode
  if (cannotAfford(s, team, p, p.base)) return { max: 0, reason: 'No purse, slot or overseas place' }
  const q = sc.pct[p.id]!, noise = hash01(`${s.config.seed}|${team}|${p.id}`), role = ROLE_NAMES[primary].toLowerCase()

  const pool = available(s)
  const affordable = pool.filter(id => sc.info[id]!.base <= t.purse && (!sc.info[id]!.overseas || t.overseas > 0))
  // Slot pressure: once lots run short, filling the squad at base price beats holding purse.
  const pressure = Math.min(1, (t.slots * 7) / Math.max(1, affordable.length + 1))
  // Rich franchises keep places open for the bigger names still to come instead of filling up on depth.
  const bigAhead = affordable.filter(id => s.players[id]!.status === 'pending' && sc.pct[id]! > 0.94 && fit(sc.info[id]!, n) > 0.3).length
  const perSlot = t.purse / t.slots
  if (q < 0.94 && s.accel.stage !== 'live' && t.slots <= Math.min(bigAhead, Math.floor(t.purse / (sc.median * 30)))) return { max: 0, reason: 'Holding places for bigger targets' }
  if (need < 0.15) {
    const depth = pressure > 0.35 && noise < 0.3 + pressure * 0.4 && p.base <= sc.median * 2
    return depth ? { max: p.base, reason: `Depth signing at base price` } : { max: 0, reason: `${ROLE_NAMES[primary]} already covered` }
  }
  const alts = affordable.filter(id => sc.info[id]!.roles[0] === primary && sc.info[id]!.est >= p.est * 0.75).length
  const missed = s.missed[team]?.[primary]

  let v = p.est * (0.62 + 0.42 * need) * (0.78 + 0.4 * noise) * f.persona.aggression
  if (q > 0.93) v *= f.persona.star
  if ((p.age ?? 27) <= 23) v *= f.persona.youth
  if (p.goa === team) v *= 1.16
  if (missed) v *= 1.12
  v *= alts <= 2 ? 1.14 : alts > 25 ? 0.94 : 1

  v *= 1 + Math.min(0.35, Math.max(0, perSlot / (sc.median * 12) - 1) * 0.25) // money per open place

  // Budget: hold back base-level money for every other slot, and more for other roles that are still open.
  const others = topGaps(n, 0.3).filter(r => r !== primary).slice(0, Math.max(0, t.slots - 1))
  const reserve = (t.slots - 1) * sc.median + others.reduce((a, r) => a + t.purse * 0.07 * n[r], 0)
  const share = n[primary] / Math.max(0.01, ROLE_CODES.reduce((a, r) => a + n[r], 0))
  const alloc = Math.max(t.purse * Math.min(0.85, share * 2.6), p.base)
  let max = Math.min(v, t.purse - reserve, alloc)
  if (max < p.base && p.base <= t.purse) {
    const keen = need * 0.35 + q * 0.12 + pressure * 0.55
    max = noise < keen && (p.base <= sc.median * 1.5 || need > 0.4) ? p.base : 0
  }
  const reason = max <= p.base * 1.05 ? 'Depth signing at base price'
    : missed ? `Replacement after missing ${missed}`
    : alts <= 2 ? `Scarce ${role} fit, few alternatives left`
    : need > 0.4 ? `Needs ${role}` : 'Squad-balancing purchase'
  return { max: Math.floor(max), reason }
}

export function openPlans(s: AuctionState, sc: Scout, p: PlayerInfo): AuctionState['plans'] {
  const plans: AuctionState['plans'] = {}
  for (const id of Object.keys(s.teams) as TeamId[]) {
    if (s.teams[id].controller !== 'ai') continue
    const { max, reason } = planFor(s, sc, id, p)
    plans[id] = { max, reason, nextAt: s.clock + 1200 + nextRandom(s) * 7000, out: max < p.base, held: 0, bids: 0 }
  }
  return plans
}

/** Deliberation time before a franchise next considers the price. Scales down for short countdowns. */
export function think(s: AuctionState, plan: AiPlan, price: number): number {
  const k = Math.min(1, s.lot!.total / 30000), near = price / Math.max(1, plan.max)
  return s.clock + (700 + nextRandom(s) * (near > 0.8 ? 6500 : 2400)) * k
}

export type AiMove = { kind: 'bid'; reason: string } | { kind: 'withdraw'; text: string } | { kind: 'wait' }
export function decide(s: AuctionState, sc: Scout, team: TeamId, price: number): AiMove {
  const plan = s.plans[team]!, lot = s.lot!, p = sc.info[lot.pid]!
  const rival = lot.leader, rivalBids = rival ? lot.bids.filter(b => b.team === rival).length : 0
  if (rivalBids === 5 && plan.held < 3) { // one adjustment when a rival is clearly committed
    const star = sc.teams[team].persona.star
    plan.held = 3
    plan.max = Math.min(s.teams[team].purse, Math.floor(plan.max * (star > 1.1 ? 1.07 : 0.95)))
  }
  const blocked = cannotAfford(s, team, p, price)
  if (price > plan.max || blocked) {
    plan.out = true
    if (!plan.bids) return { kind: 'wait' }
    return { kind: 'withdraw', text: blocked ? `steps back: ${blocked}` : `steps back at ${money(price)}, above its ${money(plan.max)} ceiling` }
  }
  if (price > plan.max * 0.85 && plan.held < 1 && nextRandom(s) < 0.5) { plan.held = 1; return { kind: 'wait' } }
  return { kind: 'bid', reason: plan.reason }
}
