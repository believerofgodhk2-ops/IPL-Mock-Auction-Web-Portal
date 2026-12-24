import official from '../src/data/official.json' with { type: 'json' }
import { Auction, TEAM_IDS, type Actor, type Config, type Controller, type OfficialData, type PlayerInfo, type PoolDef, type TeamId } from '../src/index.ts'
export const data = official as unknown as OfficialData
export const pool: PoolDef = { players: data.players, sets: data.sets, teams: data.teams }
export const cfg = (o: Partial<Config> = {}): Config => ({ mode: 'single', wisher: false, pool: 'official', seconds: 30, speed: 1, seed: 7, allowDuplicate: false, ...o })
export const host: Actor = { host: true, team: 'CSK', name: 'Host' }
export const as = (team: TeamId): Actor => ({ host: false, team, name: team })
export const allHuman = Object.fromEntries(TEAM_IDS.map(t => [t, 'human'])) as Record<TeamId, Controller>
/** Ten human franchises, so nothing happens unless the test does it. */
export const quiet = (o: Partial<Config> = {}, p = pool) => { const a = Auction.create(p, cfg(o), allHuman, () => 1_800_000_000_000); a.act(host, { t: 'start' }); return a }
export const bid = (a: Auction, team: TeamId) => a.act(as(team), { t: 'bid', lot: a.s.lot!.no, price: a.nextPrice() })
export const player = (id: string, o: Partial<PlayerInfo> = {}): PlayerInfo => ({ id, name: id, country: 'India', role: 'BATTER', roles: 'M', base: 30, set: 'A', capped: false, overseas: false, est: 60, ...o })
export function runOut(a: Auction, limit = 60_000) { let n = 0; while (a.s.phase !== 'prep' && a.s.phase !== 'ended' && n++ < limit) a.advance(1000) }
