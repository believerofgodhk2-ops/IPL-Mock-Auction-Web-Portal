import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseCsv, sanitisePool, TEMPLATE, toDraft, toLakh, toPool, validateDraft } from '../src/import.ts'
import { squads, toCsv, toJson } from '../src/export.ts'
import { recordsOf } from '../src/index.ts'
import { bid, data, host, quiet } from './helpers.ts'

describe('custom pool import', () => {
  it('reads quotes, BOM, CRLF, embedded newlines and other separators', () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, ""y""","1\n2"\r\n')).toEqual([['a', 'b'], ['x, "y"', '1\n2']]); expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']])
  })
  it('understands crore, lakh and bare rupees', () => { expect([toLakh('2 Cr'), toLakh('₹50 lakh'), toLakh('1.5', 'Base (Cr)'), toLakh('75', 'Base Price (Lakh)'), toLakh('2'), toLakh('30'), toLakh('20,000,000')]).toEqual([200, 50, 150, 75, 200, 30, 200]); expect(toLakh('-5')).toBeNaN() })
  it('imports the sample file with flexible headers and extra columns', () => {
    const { rows, missing } = toDraft(parseCsv(readFileSync(new URL('../../../data/samples/custom-pool-sample.csv', import.meta.url), 'utf8')))
    expect(missing).toEqual([]); expect(validateDraft(rows)).toEqual([]); const p = toPool(rows); expect(p).toHaveLength(14)
    expect(p[0]).toMatchObject({ name: 'Rao, Vihan', base: 50, est: 180, roles: 'OK', capped: true, overseas: false, extra: { Agent: 'Northstar' } }); expect(p[1]).toMatchObject({ base: 100, overseas: true })
    expect(sanitisePool(JSON.parse(JSON.stringify(p)))).toHaveLength(14)
  })
  it('the template itself is valid', () => { expect(validateDraft(toDraft(parseCsv(TEMPLATE)).rows)).toEqual([]) })
  it('reports field errors and cleans markup', () => {
    const { rows } = toDraft(parseCsv('Name,Role,Base\n<b>Al</b>,wizard,1\n,Batter,\nAl,Batter,30\nal,Batter,30')); const e = validateDraft(rows)
    expect(rows[0]!.name).not.toMatch(/[<>]/); expect(e.map(x => x.field)).toEqual(expect.arrayContaining(['role', 'name', 'base'])); expect(e.some(x => /Duplicate/.test(x.message))).toBe(true)
  })
  it('refuses malformed pools on the server', () => { for (const bad of [null, [], [{}], [{ name: 'A', role: 'BATTER', roles: 'M', base: -1 }], Array(1001).fill({})]) expect(typeof sanitisePool(bad)).toBe('string') })
})
describe('exports', () => {
  it('writes matching CSV and JSON, and leaves out voided results from CSV', () => {
    const a = quiet(); bid(a, 'MI'); a.act(host, { t: 'hammer', nav: a.s.nav }); a.act(host, { t: 'reset', scope: 'lot', nav: a.s.nav, confirm: true }); bid(a, 'RR'); bid(a, 'MI'); a.act(host, { t: 'hammer', nav: a.s.nav }); a.advance(34_000)
    const rec = recordsOf(a), info = a.scout.info, rows = parseCsv(toCsv(rec, info)), j = JSON.parse(toJson(rec, info, Object.fromEntries(Object.entries(a.s.teams).map(([k, t]) => [k, t.purse])) as never))
    expect(rows).toHaveLength(3); expect(rows[1]!.slice(9, 14)).toEqual(['SOLD', 'MI', String(a.s.teams.MI.signings[0]!.price), '2', expect.stringContaining('RR')]); expect(rows[2]![9]).toBe('UNSOLD')
    expect(j.results).toHaveLength(3); expect(j.pursesLeft.MI).toBe(data.teams.MI.purse - squads(rec).find(s => s.team === 'MI')!.spent)
  })
  it('neutralises spreadsheet formulas', () => { const a = quiet(); a.info(a.s.lot!.pid); a.advance(30_000); const r = recordsOf(a); r.results[0]!.name = '=HYPERLINK("x")'; expect(toCsv(r, a.scout.info)).toContain(`"'=HYPERLINK(""x"")"`) })
})
