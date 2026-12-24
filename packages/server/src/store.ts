import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { AuditEntry, AuctionState, PlayerInfo, Result } from '@auction/engine'
import type { Role } from './protocol.ts'

export interface SavedPerson { id: string; name: string; role: Role; team: string | null; version: number; lastId: number }
export interface SavedRoom { code: string; createdAt: number; state: AuctionState; pool: PlayerInfo[] | null; people: SavedPerson[]; invites: Record<string, { v: number; person: string | null }> }

export class Store {
  private db: DatabaseSync
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rooms(code TEXT PRIMARY KEY, created INTEGER, updated INTEGER, ended INTEGER DEFAULT 0, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pools(room TEXT PRIMARY KEY REFERENCES rooms(code) ON DELETE CASCADE, players TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS participants(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, id TEXT, name TEXT, role TEXT, team TEXT, version INTEGER, last_id INTEGER, PRIMARY KEY(room,id));
      CREATE TABLE IF NOT EXISTS invites(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, team TEXT, version INTEGER, person TEXT, PRIMARY KEY(room,team));
      CREATE TABLE IF NOT EXISTS results(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, lot INTEGER, at INTEGER, player TEXT, name TEXT, set_code TEXT, round TEXT, outcome TEXT, team TEXT, price INTEGER, manual INTEGER, voided INTEGER, PRIMARY KEY(room,lot,at));
      CREATE TABLE IF NOT EXISTS bids(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, seq INTEGER, lot INTEGER, at INTEGER, team TEXT, price INTEGER, by_kind TEXT, reason TEXT, PRIMARY KEY(room,seq));
      CREATE TABLE IF NOT EXISTS audit(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, n INTEGER, at INTEGER, actor TEXT, action TEXT, detail TEXT, PRIMARY KEY(room,n));`)
  }
  secret() {
    const r = this.db.prepare('SELECT v FROM settings WHERE k=?').get('secret') as { v: string } | undefined
    if (r) return r.v
    const v = randomBytes(32).toString('hex'); this.db.prepare('INSERT INTO settings VALUES(?,?)').run('secret', v); return v
  }
  private tx(f: () => void) { this.db.exec('BEGIN IMMEDIATE'); try { f(); this.db.exec('COMMIT') } catch (e) { this.db.exec('ROLLBACK'); throw e } }
  create(r: SavedRoom) {
    this.tx(() => {
      this.db.prepare('INSERT INTO rooms(code,created,updated,state) VALUES(?,?,?,?)').run(r.code, r.createdAt, r.createdAt, JSON.stringify(r.state))
      if (r.pool) this.db.prepare('INSERT INTO pools VALUES(?,?)').run(r.code, JSON.stringify(r.pool))
    })
    this.people(r)
  }
  people(r: Pick<SavedRoom, 'code' | 'people' | 'invites'>) {
    this.tx(() => {
      this.db.prepare('DELETE FROM participants WHERE room=?').run(r.code); this.db.prepare('DELETE FROM invites WHERE room=?').run(r.code)
      const a = this.db.prepare('INSERT INTO participants VALUES(?,?,?,?,?,?,?)'), b = this.db.prepare('INSERT INTO invites VALUES(?,?,?,?)')
      for (const p of r.people) a.run(r.code, p.id, p.name, p.role, p.team, p.version, p.lastId)
      for (const [t, i] of Object.entries(r.invites)) b.run(r.code, t, i.v, i.person)
    })
  }
  /** One transaction per change: the state snapshot, new audit rows, and the bid if there was one. */
  save(code: string, state: AuctionState, audit: AuditEntry[], results: Result[]) {
    this.tx(() => {
      this.db.prepare('UPDATE rooms SET state=?, updated=?, ended=? WHERE code=?').run(JSON.stringify(state), Date.now(), state.phase === 'ended' ? 1 : 0, code)
      const a = this.db.prepare('INSERT OR REPLACE INTO audit VALUES(?,?,?,?,?,?)')
      for (const e of audit) a.run(code, e.n, e.wall, e.actor, e.action, e.detail)
      const r = this.db.prepare('INSERT OR REPLACE INTO results VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'), b = this.db.prepare('INSERT OR REPLACE INTO bids VALUES(?,?,?,?,?,?,?,?)')
      for (const x of results) {
        r.run(code, x.lot, x.wall, x.pid, x.name, x.set, x.round, x.outcome, x.team, x.price, +x.manual, +!!x.voided)
        for (const y of x.bids) b.run(code, y.seq, x.lot, y.wall, y.team, y.price, y.by, y.reason ?? null)
      }
    })
  }
  load(code: string): SavedRoom | null {
    const r = this.db.prepare('SELECT * FROM rooms WHERE code=?').get(code) as { created: number; state: string } | undefined
    if (!r) return null
    const pool = this.db.prepare('SELECT players FROM pools WHERE room=?').get(code) as { players: string } | undefined
    const people = (this.db.prepare('SELECT * FROM participants WHERE room=?').all(code) as Record<string, unknown>[]).map(p => ({ id: p.id, name: p.name, role: p.role, team: p.team, version: p.version, lastId: p.last_id }) as SavedPerson)
    const invites = Object.fromEntries((this.db.prepare('SELECT * FROM invites WHERE room=?').all(code) as { team: string; version: number; person: string | null }[]).map(i => [i.team, { v: i.version, person: i.person }]))
    return { code, createdAt: r.created, state: JSON.parse(r.state), pool: pool ? JSON.parse(pool.players) : null, people, invites }
  }
  count(table: 'bids' | 'results' | 'audit', code: string) { return (this.db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE room=?`).get(code) as { c: number }).c }
  prune(olderThan: number) { this.db.prepare('DELETE FROM rooms WHERE updated<?').run(olderThan) }
  close() { this.db.close() }
}
