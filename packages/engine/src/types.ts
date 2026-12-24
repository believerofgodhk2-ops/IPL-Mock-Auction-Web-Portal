/** All money is an integer number of lakh. All engine time is auction milliseconds, so playback speed never changes the rules. */
export type RoleCode = 'O' | 'M' | 'F' | 'K' | 'A' | 'P' | 'S'
export const ROLE_NAMES: Record<RoleCode, string> = { O: 'Opener', M: 'Middle order', F: 'Finisher', K: 'Wicketkeeper', A: 'All-rounder', P: 'Pace', S: 'Spin' }
export const ROLE_CODES = Object.keys(ROLE_NAMES) as RoleCode[]
export const TEAM_IDS = ['CSK', 'MI', 'RCB', 'KKR', 'SRH', 'RR', 'DC', 'PBKS', 'GT', 'LSG'] as const
export type TeamId = (typeof TEAM_IDS)[number]
export type Category = 'BATTER' | 'WICKETKEEPER' | 'ALL-ROUNDER' | 'BOWLER'

export interface PlayerInfo {
  id: string; name: string; country: string; role: Category; roles: string; base: number; set: string
  capped: boolean; overseas: boolean; est: number; age?: number; sr?: number; notes?: string
  extra?: Record<string, string>; late?: boolean; goa?: string
}
export interface Retained { name: string; roles: string; rating: number; overseas?: boolean }
export interface Persona { aggression: number; star: number; youth: number }
export interface Franchise {
  name: string; purse: number; slots: number; overseas: number; color: string; ink: string
  refunds: { player: string; lakh: number }[]; persona: Persona; style: string
  boost: Partial<Record<RoleCode, number>>; retained: Retained[]
}
export interface OfficialData {
  meta: { dataAsOf: string; status: string; statusDetail: string; caveats: string[]; withdrawn: string[]; sources: { label: string; url: string }[] }
  sets: string[]; teams: Record<TeamId, Franchise>; players: PlayerInfo[]
}

export type Mode = 'single' | 'open' | 'assigned'
export type PoolKind = 'official' | 'custom'
export type Seconds = 30 | 15 | 10 | 5
export type Speed = 1 | 4 | 15
export type PlayerStatus = 'pending' | 'skipped' | 'live' | 'sold' | 'unsold'
export type Phase = 'lobby' | 'open' | 'result' | 'prep' | 'ended'
export type Controller = 'human' | 'ai' | 'none'

export interface Config { mode: Mode; wisher: boolean; pool: PoolKind; seconds: Seconds; speed: Speed; seed: number; allowDuplicate: boolean }
export interface Bid { team: TeamId; price: number; seq: number; at: number; wall: number; by: 'human' | 'ai' | 'host'; reason?: string }
export interface Lot {
  no: number; pid: string; round: 'main' | 'accel'; set: string; price: number; leader: TeamId | null
  bids: Bid[]; remaining: number; total: number; passed: TeamId[]
}
export interface Result {
  lot: number; pid: string; name: string; set: string; round: 'main' | 'accel'; outcome: 'SOLD' | 'UNSOLD'
  team: TeamId | null; price: number; bids: Bid[]; manual: boolean; wall: number; voided?: boolean
}
export interface PlayerState { status: PlayerStatus; team: TeamId | null; price: number; lot: number; accelUsed?: boolean; skips?: number }
export interface TeamState { purse: number; startPurse: number; slots: number; overseas: number; controller: Controller; signings: { pid: string; price: number; lot: number }[] }
export interface AuditEntry { n: number; wall: number; actor: string; action: string; detail: string }
export type LogKind = 'bid' | 'sold' | 'unsold' | 'ai' | 'host' | 'info'
export interface LogEntry { n: number; kind: LogKind; team?: TeamId; text: string; wall: number }
export interface Accel {
  stage: 'none' | 'draft' | 'final' | 'live' | 'done'
  nominations: Record<string, TeamId[]>; decisions: Record<string, 'accepted' | 'rejected'>
  list: string[]; cursor: number; savedAt: number; retry: string[]
}
export interface AiPlan { max: number; nextAt: number; out: boolean; reason: string; held: number; bids: number }
export interface AuctionState {
  v: 1; config: Config; phase: Phase; paused: boolean; pauseReason: string
  clock: number; seq: number; nav: number; rng: number
  sets: string[]; order: Record<string, string[]>; setIdx: number
  players: Record<string, PlayerState>; teams: Record<TeamId, TeamState>
  lot: Lot | null; resultLeft: number; last: Result | null; lotNo: number
  accel: Accel; results: Result[]; audit: AuditEntry[]; log: LogEntry[]; logN: number
  plans: Partial<Record<TeamId, AiPlan>>; missed: Partial<Record<TeamId, Partial<Record<RoleCode, string>>>>
  startedWall: number; endedWall: number; quit: boolean
}

export interface Actor { host: boolean; team: TeamId | null; name: string }
/** Controls that act on the visible lot carry `nav`, so a double click or a click made on a stale screen is refused. */
export type Intent =
  | { t: 'bid'; lot: number; price: number } | { t: 'pass'; lot: number }
  | { t: 'start' } | { t: 'pause' } | { t: 'resume' }
  | { t: 'hammer'; nav: number } | { t: 'sold'; nav: number; team: TeamId; price: number } | { t: 'unsold'; nav: number }
  | { t: 'reset'; scope: 'lot' | 'auction'; nav: number; confirm?: boolean } | { t: 'quit'; confirm?: boolean }
  | { t: 'nextPlayer'; nav: number; confirm?: boolean } | { t: 'nextSet'; nav: number; confirm?: boolean }
  | { t: 'selectSet'; nav: number; set: string; confirm?: boolean } | { t: 'selectPlayer'; nav: number; pid: string; confirm?: boolean }
  | { t: 'prep'; nav: number; confirm?: boolean }
  | { t: 'nominate'; pid: string } | { t: 'unnominate'; pid: string }
  | { t: 'accept'; pid: string } | { t: 'reject'; pid: string }
  | { t: 'accelAdd'; pids: string[] } | { t: 'accelRemove'; pid: string } | { t: 'accelOrder'; list: string[] }
  | { t: 'accelSave' } | { t: 'finalise'; confirm?: boolean } | { t: 'reopen' } | { t: 'accelStart' }
  | { t: 'purse'; team: TeamId; lakh: number } | { t: 'purseAll'; lakh: number }
  | { t: 'speed'; speed: Speed } | { t: 'seconds'; seconds: Seconds }
export type Outcome = { ok: true } | { ok: false; error: string; confirm?: boolean }
