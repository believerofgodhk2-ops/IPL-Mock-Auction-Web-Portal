import type { Category, PlayerInfo, RoleCode } from './types.ts'

/** RFC 4180 style parser: quoted fields, doubled quotes, embedded newlines, CRLF, BOM, comma/semicolon/tab. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, ''), first = src.split(/\r?\n/, 1)[0] ?? ''
  const count = (d: string) => first.replace(/"[^"]*"/g, '').split(d).length
  const sep = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0]!
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (q) { if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c }
    else if (c === '"' && !cell.trim()) { q = true; cell = '' }
    else if (c === sep) { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows.filter(r => r.some(c => c.trim()))
}
/** Strips control characters and markup brackets, and neutralises spreadsheet formulas. */
export const clean = (v: unknown, max = 80) => String(v ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e<>]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[=+@]+/, '').slice(0, max)

type Field = 'name' | 'country' | 'role' | 'base' | 'est' | 'set' | 'order' | 'capped' | 'overseas' | 'secondary' | 'notes' | 'age'
const ALIASES: Record<Field, string[]> = {
  name: ['name', 'player', 'player name', 'full name', 'cricketer'], country: ['country', 'nation', 'nationality'],
  role: ['role', 'type', 'category', 'specialism', 'primary role', 'player type', 'skill'],
  base: ['base price', 'base', 'reserve price', 'price', 'reserve', 'starting price', 'base value'],
  est: ['estimated value', 'est value', 'estimate', 'est', 'value', 'internal estimated value', 'market value', 'valuation'],
  set: ['set', 'set name', 'set code', 'group'], order: ['order', 'sr', 'sr no', 'serial', 'no', 'lot', 'sequence', 'set order'],
  capped: ['capped', 'capped uncapped', 'status', 'c u', 'c u a', 'capped status'], overseas: ['overseas', 'foreign', 'is overseas', 'overseas status', 'indian overseas'],
  secondary: ['secondary roles', 'secondary role', 'secondary', 'other roles'], notes: ['notes', 'note', 'comments', 'remarks'], age: ['age'],
}
const norm = (h: string) => h.toLowerCase().replace(/\(.*?\)|₹|rs\.?|inr/g, ' ').replace(/[^a-z]+/g, ' ').trim()

export interface DraftRow { key: number; name: string; country: string; role: string; base: string; est: string; set: string; capped: boolean; overseas: boolean; secondary: string; notes: string; age: string; extra: Record<string, string> }
export interface RowError { key: number; field: string; message: string }

/** Header text or a unit in the cell decides lakh or crore. With neither, 20 or less reads as crore. */
export function toLakh(raw: string, header = ''): number {
  const t = String(raw).toLowerCase().replace(/,/g, ''), m = t.match(/\d*\.?\d+/)
  if (!m || /-\s*\d/.test(t)) return NaN
  const n = parseFloat(m[0]), hint = t.replace(m[0], ' ') + ' ' + header.toLowerCase()
  if (/\bcr|crore/.test(hint)) return Math.round(n * 100)
  if (/lakh|lac|\bl\b/.test(hint)) return Math.round(n)
  if (n >= 100_000) return Math.round(n / 100_000)
  return Math.round(n <= 20 ? n * 100 : n)
}
const yes = (v: string) => /^(y|yes|true|1|overseas|foreign|os)$/i.test(v.trim())

export function parseRole(v: string): { category: Category; roles: string } | null {
  const t = v.toLowerCase().replace(/[^a-z]+/g, ' ').trim()
  if (!t) return null
  if (/keep|^wk|^w k/.test(t)) return { category: 'WICKETKEEPER', roles: /open/.test(t) ? 'KO' : 'K' }
  if (/all ?round|^ar$|^al$/.test(t)) return { category: 'ALL-ROUNDER', roles: 'A' + (/spin/.test(t) ? 'S' : /pace|seam|fast|medium/.test(t) ? 'P' : '') }
  if (/spin|orthodox|leg|off|wrist|^sp$/.test(t)) return { category: 'BOWLER', roles: 'S' }
  if (/pace|fast|seam|medium|bowl|^fa$|^bo?wl?$/.test(t)) return { category: 'BOWLER', roles: 'P' }
  if (/open/.test(t)) return { category: 'BATTER', roles: 'O' }
  if (/finish/.test(t)) return { category: 'BATTER', roles: 'F' }
  if (/bat|middle|^ba$/.test(t)) return { category: 'BATTER', roles: 'M' }
  return null
}

export function toDraft(rows: unknown[][]): { rows: DraftRow[]; missing: string[] } {
  const head = (rows[0] ?? []).map(h => clean(h, 60)), map: Partial<Record<Field, number>> = {}
  const keys = head.map(norm)
  for (const f of Object.keys(ALIASES) as Field[]) { const i = ALIASES[f].map(a => keys.indexOf(a)).find(x => x >= 0); if (i !== undefined) map[f] = i }
  const used = new Set(Object.values(map)), at = (r: unknown[], f: Field) => (map[f] === undefined ? '' : clean(r[map[f]!], f === 'notes' ? 240 : 80))
  const unit = (raw: string, f: Field) => { if (!raw) return ''; const n = toLakh(raw, head[map[f]!] ?? ''); return Number.isNaN(n) ? raw : String(n) }
  const out = rows.slice(1).map((r, i) => {
    const country = at(r, 'country'), cap = at(r, 'capped'), os = at(r, 'overseas')
    return {
      ord: Number(at(r, 'order')) || i, key: i + 1, name: at(r, 'name'), country, role: at(r, 'role'), base: unit(at(r, 'base'), 'base'), est: unit(at(r, 'est'), 'est'), set: (at(r, 'set') || 'SET 1').toUpperCase().slice(0, 16),
      capped: /^(capped|c|yes|y|true|1)$/i.test(cap), overseas: os ? (/^indian?$/i.test(os) ? false : yes(os)) : !!country && !/^(india|ind)$/i.test(country), secondary: at(r, 'secondary'), notes: at(r, 'notes'), age: at(r, 'age'),
      extra: Object.fromEntries(head.map((h, j) => [h, clean(r[j], 120)] as const).filter(([h, v], j) => h && v && !used.has(j)).slice(0, 12)),
    }
  })
  if (map.order !== undefined) out.sort((a, b) => a.ord - b.ord)
  return { rows: out.map(({ ord: _o, ...r }) => r), missing: (['name', 'role', 'base'] as const).filter(f => map[f] === undefined) }
}
export const blankRow = (key: number): DraftRow => ({ key, name: '', country: 'India', role: 'Batter', base: '30', est: '', set: 'SET 1', capped: false, overseas: false, secondary: '', notes: '', age: '', extra: {} })

export const MAX_POOL = 1000
export function validateDraft(rows: DraftRow[]): RowError[] {
  const e: RowError[] = [], seen = new Map<string, number>()
  if (rows.length > MAX_POOL) e.push({ key: 0, field: 'pool', message: `A pool can hold up to ${MAX_POOL} players.` })
  for (const r of rows) {
    const add = (field: string, message: string) => e.push({ key: r.key, field, message })
    if (!r.name.trim()) add('name', 'Name is required.')
    else { const k = r.name.trim().toLowerCase(); if (seen.has(k)) add('name', `Duplicate of row ${seen.get(k)}.`); else seen.set(k, r.key) }
    if (!parseRole(r.role)) add('role', 'Use batter, wicketkeeper, all-rounder, pace bowler or spinner.')
    const b = Number(r.base); if (!r.base.trim() || !Number.isFinite(b) || b < 5 || b > 10_000) add('base', 'Base price must be 5 to 10000 lakh.')
    if (r.est.trim()) { const v = Number(r.est); if (!Number.isFinite(v) || v < 0 || v > 100_000) add('est', 'Estimated value must be a number in lakh.') }
  }
  return e
}
export function toPool(rows: DraftRow[]): PlayerInfo[] {
  const players = rows.map((r, i): PlayerInfo => {
    const role = parseRole(r.role)!, base = Math.round(Number(r.base))
    const extra = r.secondary.split(/[;,/|]+/).map(x => parseRole(x)?.roles[0]).filter((x): x is RoleCode => !!x)
    const age = Math.round(Number(r.age))
    return { id: `c${i + 1}`, sr: i + 1, name: clean(r.name), country: clean(r.country) || 'India', role: role.category, roles: [...new Set([...role.roles, ...extra])].join(''), base, est: Math.round(Number(r.est)) || base, set: clean(r.set, 16).toUpperCase() || 'SET 1', capped: !!r.capped, overseas: !!r.overseas, ...(age > 0 && age < 70 && { age }), ...(r.notes && { notes: clean(r.notes, 240) }), ...(Object.keys(r.extra).length && { extra: r.extra }) }
  })
  return players
}
export const setsOf = (p: PlayerInfo[]) => [...new Set(p.map(x => x.set))]

/** Server-side check of an uploaded pool: never trust what a client sends. */
export function sanitisePool(input: unknown): PlayerInfo[] | string {
  if (!Array.isArray(input) || !input.length) return 'The player pool is empty.'
  if (input.length > MAX_POOL) return `A pool can hold up to ${MAX_POOL} players.`
  const cats = ['BATTER', 'WICKETKEEPER', 'ALL-ROUNDER', 'BOWLER'], out: PlayerInfo[] = [], names = new Set<string>()
  for (const [i, x] of input.entries()) {
    const p = (x ?? {}) as Record<string, unknown>, name = clean(p.name), base = Number(p.base), est = Number(p.est) || base, roles = String(p.roles ?? '').replace(/[^OMFKAPS]/g, '').slice(0, 7), key = name.toLowerCase()
    if (!name || names.has(key) || !cats.includes(p.role as string) || !roles || !Number.isInteger(base) || base < 5 || base > 10_000 || est < 0 || est > 100_000) return `Player ${i + 1}${name ? ` (${name})` : ''} is not valid.`
    names.add(key)
    const extra = p.extra && typeof p.extra === 'object' ? Object.fromEntries(Object.entries(p.extra).slice(0, 12).map(([k, v]) => [clean(k, 40), clean(v, 120)])) : undefined
    const age = Number(p.age)
    out.push({ id: `c${i + 1}`, sr: i + 1, name, country: clean(p.country, 40) || 'India', role: p.role as Category, roles, base, est: Math.round(est), set: clean(p.set, 16).toUpperCase() || 'SET 1', capped: p.capped === true, overseas: p.overseas === true, ...(age > 0 && age < 70 && { age }), ...(p.notes ? { notes: clean(p.notes, 240) } : {}), ...(extra && { extra }) })
  }
  return out
}
export const TEMPLATE = '\uFEFFName,Country,Role,Base Price (Lakh),Estimated Value (Lakh),Set,Capped,Overseas,Secondary Roles,Notes\r\nExample Opener,India,Opener,50,180,BATTERS 1,Capped,No,Wicketkeeper,"Left-hander, powerplay"\r\nExample Quick,Australia,Pace bowler,200,650,BOWLERS 1,Capped,Yes,,\r\n'
