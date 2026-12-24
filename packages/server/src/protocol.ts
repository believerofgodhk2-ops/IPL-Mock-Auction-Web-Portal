import type { Intent, Patch, PlayerInfo, Franchise, Records, TeamId, View, Mode } from '@auction/engine'
export type Role = 'host' | 'player' | 'spectator'
export interface Person { id: string; name: string; role: Role; team: TeamId | null; online: boolean }
export interface RoomInfo { code: string; mode: Mode; people: Person[]; publicUrl: string; dataLabel: string }
export type ClientMsg =
  | { t: 'hello'; token: string } | { t: 'ping'; c: number } | { t: 'intent'; id: number; i: Intent }
  | { t: 'claim'; id: number; team: TeamId | null } | { t: 'assign'; id: number; person: string; team: TeamId | null }
  | { t: 'remove'; id: number; person: string } | { t: 'invite'; id: number; team: TeamId; renew?: boolean } | { t: 'records'; id: number }
export type ServerMsg =
  | { t: 'init'; you: { id: string; role: Role; team: TeamId | null }; room: RoomInfo; view: View; pool: { players: PlayerInfo[]; sets: string[]; teams: Record<TeamId, Franchise> }; seq: number; now: number }
  | { t: 'patch'; p: Patch; now: number } | { t: 'clock'; clock: View['clock']; now: number } | { t: 'room'; room: RoomInfo; you: { id: string; role: Role; team: TeamId | null } }
  | { t: 'pong'; c: number; now: number } | { t: 'ack'; id: number; ok: boolean; error?: string; confirm?: boolean; url?: string; at?: number }
  | { t: 'records'; id: number; records: Records } | { t: 'bye'; reason: string }
