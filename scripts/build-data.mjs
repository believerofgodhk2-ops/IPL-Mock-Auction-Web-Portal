// Turns data/official/* into the compact JSON the engine loads. No code change is needed to update auction data.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const D = new URL('../data/official/', import.meta.url)
const read = f => readFileSync(new URL(f, D), 'utf8')
const csv = f => { const [h, ...r] = read(f).trim().split(/\r?\n/).map(l => l.split(',')); return r.map(c => Object.fromEntries(h.map((k, i) => [k, c[i] ?? '']))) }

// Batting sub-roles are not on the official list, so these are scouting estimates. Order = primary, then secondary.
const SUB = {}
const put = (tags, names) => names.split(',').forEach(n => (SUB[n.trim()] = tags))
put('O', 'Pathum Nissanka,Sineth Jayawardena,Mayank Agarwal,Sahil Parakh,Ashwin Hebbar,Atharva Taide,Manan Vohra,Aaryavir Sehwag,Rohan Kunnummal,Aarya Desai,Adarsh Singh,Tim Robinson,Joshua Brown,Vihaan Malhotra,Shubham Khajuria,Jordan Hermann,Abhinav Tejrana,Swastik Chhikara')
put('OK', 'Devon Conway'); put('KO', 'Rahmanullah Gurbaz,Sam Harper,Abishek Porel,Connor Esterhuizen,Andries Gous,Aryan Juyal,Siddharth Joon')
put('KM', 'Shai Hope,Rahul Tripathi,Bipin Saurabh'); put('KF', 'Tejasvi Dahiya,Robin Minz,Ravi Singh,Mohammed Azharuddeen')
put('F', 'Shimron Hetmyer,Shahrukh Khan,Abhinav Manohar,Shamim Hossain'); put('FA', 'Paul Walter,Bevon Jacobs'); put('MA', 'Daryl Mitchell,Nehal Wadhera,Dan Lawrence')
put('AM', 'Ben Stokes,Rachin Ravindra,Deepak Hooda'); put('AF', 'Nikhil Chaudhary,Aman Khan,Keemo Paul')

const est = {} // capped players who carry a scouting value of their own; anything else falls back to the base price
const goa = Object.fromEntries(csv('goa_results.csv').map(r => [r.player, { team: r.team, price: +r.price_lakh }]))
const SPEC = { BATTER: 'M', WICKETKEEPER: 'K', 'ALL-ROUNDER': 'A' }
const setNo = {}
// Official set numbers follow first appearance on the 3 December list; BA2 was added on 16 December as set 40.
const ORDER = 'BA1 AL1 WK1 FA1 SP1 UBA1 UAL1 UWK1 UFA1 USP1 AL2 FA2 UBA2 UAL2 UWK2 UFA2 USP2 AL3 FA3 UBA3 UAL3 UWK3 UFA3 USP3 AL4 FA4 UBA4 UAL4 UFA4 FA5 UBA5 UAL5 UFA5 UBA6 UAL6 UFA6 UAL7 UAL8 UAL9 BA2'.split(' ')
ORDER.forEach((s, i) => (setNo[s] = i + 1))

const players = csv('players.csv').map(r => {
  const base = +r.base_lakh, g = goa[r.name]
  let roles = SUB[r.name] ?? (r.role === 'BOWLER' ? r.bowling : SPEC[r.role])
  if (r.role === 'ALL-ROUNDER' && r.bowling && !roles.includes(r.bowling)) roles += r.bowling
  // Scouting value: real market price where one exists, slightly compressed; otherwise around base.
  const e = est[r.name] ?? (g ? Math.round(Math.max(base, 1.02 * g.price ** 0.985) / 5) * 5 : base)
  const late = +r.sr >= 283
  const notes = [r.team_2026 && `With ${r.team_2026} in 2026`, late && 'Late addition to the official list', r.status === 'A' && 'Associate nation player'].filter(Boolean).join('. ')
  return { id: 'p' + r.sr, sr: +r.sr, name: r.name, country: r.country, age: +r.age, role: r.role, roles, base, set: r.set, capped: r.status === 'C', overseas: r.country !== 'India', est: e, ...(notes && { notes }), ...(late && { late: true }), ...(g && { goa: g.team }) }
})
players.sort((a, b) => setNo[a.set] - setNo[b.set] || a.sr - b.sr)
const bad = players.filter(p => !setNo[p.set] || !p.base || !p.roles)
if (bad.length) throw new Error('Bad rows: ' + bad.map(p => p.name))
for (const n in goa) if (!players.some(p => p.name === n)) throw new Error('Result for unknown player ' + n)

const fr = JSON.parse(read('franchises.json'))
for (const line of read('retained.txt').trim().split('\n')) {
  const [t, rest] = line.split(': ')
  fr[t].retained = rest.split('; ').map(x => { const [n, roles, r] = x.trim().split('/'); return { name: n.replace('*', ''), roles, rating: +r, ...(n.endsWith('*') && { overseas: true }) } })
}
const meta = JSON.parse(read('meta.json'))
mkdirSync(new URL('../packages/engine/src/data/', import.meta.url), { recursive: true })
writeFileSync(new URL('../packages/engine/src/data/official.json', import.meta.url), JSON.stringify({ meta, sets: ORDER, teams: fr, players }))
console.log(`official.json: ${players.length} players, ${ORDER.length} sets`)
