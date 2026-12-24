import type { Auction } from './engine.ts'
import { TEAM_IDS, type Accel, type Config, type Lot, type LogEntry, type Phase, type PlayerState, type Result, type RoleCode, type TeamId, type TeamState } from './types.ts'
import { topGaps } from './ai.ts'

export interface TeamView extends TeamState { gaps: RoleCode[]; needs: Record<RoleCode, number> }
/** What a screen needs. Each top-level section is sent again only when it changes, which keeps live messages small. */
export interface View {
  config: Config
  core: { phase: Phase; paused: boolean; pauseReason: string; nav: number; set: string; next: number; startedWall: number; endedWall: number }
  lot: (Omit<Lot, 'remaining' | 'bids'> & { bids: Omit<Lot['bids'][number], 'wall' | 'at'>[]; bidCount: number }) | null
  clock: { remaining: number; total: number; running: boolean }
  last: Omit<Result, 'bids'> | null
  teams: Record<TeamId, TeamView>
  players: Record<string, PlayerState>
  accel: Accel
  log: LogEntry[]
}
const LOG_KEEP = 120
export function clockOf(a: Auction): View['clock'] {
  const l = a.s.lot
  return { remaining: a.s.phase === 'open' && l ? Math.round(l.remaining) : 0, total: l?.total ?? a.s.config.seconds * 1000, running: a.s.phase === 'open' && !a.s.paused }
}
/** The seed would let someone work out AI ceilings, so shared rooms only reveal it once the auction is over. */
const publicConfig = (a: Auction): Config => (a.s.config.mode === 'single' || a.s.phase === 'ended' ? a.s.config : { ...a.s.config, seed: 0 })
export function makeView(a: Auction): View {
  const s = a.s, l = s.lot
  return structuredClone({
    config: publicConfig(a),
    core: { phase: s.phase, paused: s.paused, pauseReason: s.pauseReason, nav: s.nav, set: s.sets[s.setIdx] ?? '', next: a.nextPrice(), startedWall: s.startedWall, endedWall: s.endedWall },
    lot: l && { no: l.no, pid: l.pid, round: l.round, set: l.set, price: l.price, leader: l.leader, total: l.total, passed: l.passed, bidCount: l.bids.length, bids: l.bids.slice(-6).map(b => ({ team: b.team, price: b.price, seq: b.seq, by: b.by, ...(b.reason && { reason: b.reason }) })) },
    clock: clockOf(a),
    last: s.last && (({ bids: _b, ...r }) => r)(s.last),
    teams: Object.fromEntries(TEAM_IDS.map(t => { const n = a.needs(t); return [t, { ...s.teams[t], needs: n, gaps: topGaps(n) }] })) as Record<TeamId, TeamView>,
    players: s.players, accel: s.accel, log: s.log.slice(-LOG_KEEP),
  })
}

export type Patch = Partial<Omit<View, 'teams' | 'players' | 'log'>> & { teams?: Partial<View['teams']>; players?: Partial<View['players']>; log?: LogEntry[] }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
export function diff(prev: View, next: View): Patch | null {
  const p: Patch = {}
  for (const k of ['config', 'core', 'lot', 'last', 'accel'] as const) if (!same(prev[k], next[k])) (p as Record<string, unknown>)[k] = next[k]
  for (const k of ['teams', 'players'] as const) {
    const a = prev[k] as Record<string, unknown>, b = next[k] as Record<string, unknown>, d: Record<string, unknown> = {}
    for (const id in b) if (!same(a[id], b[id])) d[id] = b[id]
    if (Object.keys(d).length) (p as Record<string, unknown>)[k] = d
  }
  const seen = prev.log.at(-1)?.n ?? 0, fresh = next.log.filter(e => e.n > seen)
  if (fresh.length) p.log = fresh
  if (!Object.keys(p).length) return null
  p.clock = next.clock
  return p
}
export function applyPatch(v: View, p: Patch): View {
  const { teams, players, log, ...rest } = p
  return { ...v, ...rest, teams: teams ? { ...v.teams, ...(teams as View['teams']) } : v.teams, players: players ? { ...v.players, ...(players as View['players']) } : v.players, log: log ? [...v.log, ...log].slice(-LOG_KEEP) : v.log }
}
export interface Records { config: Config; results: Result[]; audit: { n: number; wall: number; actor: string; action: string; detail: string }[]; startedWall: number; endedWall: number; quit: boolean }
export const recordsOf = (a: Auction): Records => structuredClone({ config: publicConfig(a), results: a.s.results, audit: a.s.audit, startedWall: a.s.startedWall, endedWall: a.s.endedWall, quit: a.s.quit })
