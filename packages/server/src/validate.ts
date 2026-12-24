import { TEAM_IDS, type Intent, type TeamId } from '@auction/engine'
import type { ClientMsg } from './protocol.ts'

type O = Record<string, unknown>
const int = (v: unknown, lo = 0, hi = 1e9): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v)
export const isTeam = (v: unknown): v is TeamId => TEAM_IDS.includes(v as TeamId)
const setCode = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 16
const flag = (v: unknown) => v === undefined || typeof v === 'boolean'
const ids = (v: unknown) => Array.isArray(v) && v.length <= 1000 && v.every(id)

const NAV: Record<string, (o: O) => boolean> = {
  hammer: () => true, unsold: () => true, nextPlayer: () => true, nextSet: () => true, prep: () => true,
  sold: o => isTeam(o.team) && int(o.price, 0, 100_000), reset: o => o.scope === 'lot' || o.scope === 'auction',
  selectSet: o => setCode(o.set), selectPlayer: o => id(o.pid),
}
const FREE: Record<string, (o: O) => boolean> = {
  bid: o => int(o.lot, 1) && int(o.price, 1, 100_000), pass: o => int(o.lot, 1), start: () => true, pause: () => true, resume: () => true, quit: () => true,
  nominate: o => id(o.pid), unnominate: o => id(o.pid), accept: o => id(o.pid), reject: o => id(o.pid),
  accelAdd: o => ids(o.pids), accelRemove: o => id(o.pid), accelOrder: o => ids(o.list), accelSave: () => true, finalise: () => true, reopen: () => true, accelStart: () => true,
  purse: o => isTeam(o.team) && int(o.lakh, 0, 100_000), purseAll: o => int(o.lakh, 0, 100_000), speed: o => int(o.speed, 1, 15), seconds: o => int(o.seconds, 5, 30),
}
export function parseIntent(v: unknown): Intent | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as O, t = String(o.t)
  if (!flag(o.confirm)) return null
  if (Object.hasOwn(NAV, t)) return int(o.nav) && NAV[t]!(o) ? (o as unknown as Intent) : null
  return Object.hasOwn(FREE, t) && FREE[t]!(o) ? (o as unknown as Intent) : null
}
export function parseMessage(raw: string): ClientMsg | null {
  let o: O
  try { o = JSON.parse(raw) } catch { return null }
  if (!o || typeof o !== 'object') return null
  if (o.t === 'hello') return typeof o.token === 'string' && o.token.length < 400 ? (o as ClientMsg) : null
  if (o.t === 'ping') return typeof o.c === 'number' ? (o as ClientMsg) : null
  if (!int(o.id, 1, Number.MAX_SAFE_INTEGER)) return null
  switch (o.t) {
    case 'intent': { const i = parseIntent(o.i); return i && { t: 'intent', id: o.id, i } }
    case 'claim': return o.team === null || isTeam(o.team) ? (o as ClientMsg) : null
    case 'assign': return id(o.person) && (o.team === null || isTeam(o.team)) ? (o as ClientMsg) : null
    case 'remove': return id(o.person) ? (o as ClientMsg) : null
    case 'invite': return isTeam(o.team) && flag(o.renew) ? (o as ClientMsg) : null
    case 'records': return o as ClientMsg
    default: return null
  }
}
