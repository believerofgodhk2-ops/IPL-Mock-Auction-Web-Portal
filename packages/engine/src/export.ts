import { TEAM_IDS, type PlayerInfo, type Result, type TeamId } from './types.ts'
import type { Records } from './view.ts'

const q = (v: unknown) => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
const iso = (ms: number) => (ms ? new Date(ms).toISOString() : '')
export const liveResults = (r: Records) => r.results.filter(x => !x.voided)

export function toCsv(rec: Records, info: Record<string, PlayerInfo>): string {
  const head = ['Lot', 'Round', 'Set', 'Player', 'Country', 'Role', 'Capped', 'Overseas', 'Base (lakh)', 'Outcome', 'Franchise', 'Final price (lakh)', 'Bids', 'Bid sequence', 'Host decision', 'Time (UTC)']
  const rows = liveResults(rec).map(r => { const p = info[r.pid]!; return [r.lot, r.round === 'accel' ? 'Acceleration' : 'Main', r.set, r.name, p.country, p.role, p.capped ? 'Yes' : 'No', p.overseas ? 'Yes' : 'No', p.base, r.outcome, r.team ?? '', r.price || '', r.bids.length, r.bids.map(b => `${b.team} ${b.price}`).join(' > '), r.manual ? 'Yes' : 'No', iso(r.wall)] })
  return '\uFEFF' + [head, ...rows].map(r => r.map(q).join(',')).join('\r\n') + '\r\n'
}
export function toJson(rec: Records, info: Record<string, PlayerInfo>, purses: Record<TeamId, number>): string {
  return JSON.stringify({ app: 'IPL 2027 Mock Auction (unofficial)', exportedAt: iso(Date.now()), seed: rec.config.seed, config: rec.config, startedAt: iso(rec.startedWall), endedAt: iso(rec.endedWall), units: 'lakh', pursesLeft: purses, results: rec.results.map(r => ({ ...r, player: info[r.pid] })), audit: rec.audit }, null, 2)
}
export interface SquadLine { team: TeamId; spent: number; players: Result[] }
export function squads(rec: Records): SquadLine[] {
  const sold = liveResults(rec).filter(r => r.team)
  return TEAM_IDS.map(team => { const players = sold.filter(r => r.team === team).sort((a, b) => b.price - a.price); return { team, players, spent: players.reduce((a, r) => a + r.price, 0) } })
}
export const biggest = (rec: Records, n = 10) => liveResults(rec).filter(r => r.team).sort((a, b) => b.price - a.price).slice(0, n)
