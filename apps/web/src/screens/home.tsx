import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { money, ROLE_CODES, TEAM_IDS, type OfficialData, type RoleCode, type TeamId } from '@auction/engine'
import { Auction } from '@auction/engine'
import { Btn, Crest, rolesText, useUi } from '../ui/ui.tsx'
import { api, load, MULTIPLAYER, pref } from '../lib/platform.ts'
import { officialPool, type HistoryItem, type SavedLocal } from '../lib/session.ts'

export function DataStatus({ d }: { d: OfficialData }) {
  const m = d.meta
  return <details className="data"><summary><b>Data as of {new Date(m.dataAsOf + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</b><span className="tag warn">Verification: {m.status.toLowerCase()}</span></summary>
    <p>{m.statusDetail}</p><ul>{m.caveats.map(c => <li key={c}>{c}</li>)}</ul><p>Withdrawn and removed: {m.withdrawn.join(', ')}.</p><p>Sources: {m.sources.map((s, i) => <span key={s.url}>{i > 0 && ', '}<a href={s.url} target="_blank" rel="noreferrer">{s.label}</a></span>)}</p></details>
}
const Hero = () => <svg className="hero-art" viewBox="0 0 520 420" aria-hidden="true">
  <defs><linearGradient id="cup" x1="0" x2="1"><stop offset="0" stopColor="#a8741a" /><stop offset=".35" stopColor="#ffe29a" /><stop offset=".6" stopColor="#e8b949" /><stop offset="1" stopColor="#8d5d10" /></linearGradient><linearGradient id="beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#dbe8ff" stopOpacity=".5" /><stop offset="1" stopColor="#dbe8ff" stopOpacity="0" /></linearGradient></defs>
  <path d="M70 60 200 400H20z" fill="url(#beam)" opacity=".45" /><path d="M450 60 320 400h180z" fill="url(#beam)" opacity=".45" />
  {[70, 450].map(x => <g key={x}><path d={`M${x} 70V330`} stroke="#33497f" strokeWidth="7" /><rect x={x - 36} y="26" width="72" height="44" rx="4" fill="#22356a" />{[0, 1, 2, 3, 4, 5, 6, 7].map(i => <circle key={i} cx={x - 26 + (i % 4) * 17.3} cy={i < 4 ? 38 : 57} r="6" fill="#f6fbff" />)}</g>)}
  <path d="M0 330Q260 250 520 330V420H0z" fill="#16295a" /><path d="M0 356Q260 290 520 356V420H0z" fill="#1d6b46" /><path d="M222 420 240 330h40l18 90z" fill="#cda768" />
  <g><path d="M196 118c-46-6-50 62 14 74M324 118c46-6 50 62-14 74" fill="none" stroke="url(#cup)" strokeWidth="13" strokeLinecap="round" /><path d="M190 96h140c0 84-18 126-54 138v28h26l12 34H206l12-34h26v-28c-36-12-54-54-54-138z" fill="url(#cup)" /><ellipse cx="260" cy="96" rx="70" ry="12" fill="#7c5210" /><ellipse cx="260" cy="93" rx="70" ry="11" fill="#ffe9b3" /><rect x="196" y="296" width="128" height="30" rx="4" fill="#0e1c40" stroke="#e8b949" strokeWidth="2" />
    <g transform="rotate(-18 260 160)"><rect x="252" y="122" width="16" height="66" rx="5" fill="#8d5d10" /><rect x="256" y="104" width="8" height="22" rx="3" fill="#6d4709" /></g><circle cx="292" cy="150" r="10" fill="#b3202c" /></g>
</svg>

/** Team choice, shown only once a mode has been picked. */
export function TeamChoice({ d, onPick }: { d: OfficialData; onPick: (t: TeamId | null) => void }) {
  return <div className="pick">{TEAM_IDS.map(id => <button key={id} className="pickb" onClick={() => onPick(id)}><Crest id={id} team={d.teams[id]} size={34} /><span><b>{d.teams[id].name}</b><small>{money(d.teams[id].purse)}, {d.teams[id].slots} slots</small></span></button>)}
    <button className="pickb" onClick={() => onPick(null)}><span><b>Auctioneer only</b><small>All ten franchises are played by the AI</small></span></button></div>
}
export function FranchiseCard({ d, id }: { d: OfficialData; id: TeamId }) {
  const [b] = useState(() => { const a = Auction.create(officialPool(d, null), { mode: 'single', wisher: false, pool: 'official', seconds: 30, speed: 1, seed: 1, allowDuplicate: false }, {}); return a.briefing(id) })
  const f = d.teams[id], weak = b.gaps.slice(0, 2), strong = [...ROLE_CODES].sort((x, y) => b.needs[x] - b.needs[y]).slice(0, 2) as RoleCode[]
  return <article className="fr" style={{ '--t': f.color } as React.CSSProperties}>
    <header><Crest id={id} team={f} size={46} /><h3>{f.name}</h3></header>
    <p className="fr-purse">{money(f.purse)}</p><p className="muted">{f.slots} open slots, {f.overseas} overseas</p>
    <dl><dt>Strength</dt><dd>{rolesText(strong)}</dd><dt>Weakness</dt><dd>{rolesText(weak) || 'none pressing'}</dd><dt>Plan</dt><dd>{b.allocation.slice(0, 2).map(x => `${money(x.lakh)} on ${rolesText([x.role])}`).join(', ')}</dd></dl>
    {f.refunds.map(r => <p className="note" key={r.player}>Includes {money(r.lakh)} back for {r.player}, who retired.</p>)}
  </article>
}

export function Home({ d, go }: { d: OfficialData; go: (p: string, s?: unknown) => void }) {
  const [cur, setCur] = useState<SavedLocal>(), [hist, setHist] = useState<HistoryItem[]>([]), [mode, setMode] = useState(''), [pool, setPool] = useState<'official' | 'custom'>('official')
  useEffect(() => { void load<SavedLocal>('current').then(setCur); void load<HistoryItem[]>('history').then(h => setHist(h ?? [])) }, [])
  const toModes = () => document.getElementById('modes')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }), q = pool === 'custom' ? 'pool=custom' : ''
  /** One mode is open at a time. Its options sit in a panel that stays hidden until the mode is selected. */
  const card = (id: string, title: string, text: string, options: ReactNode) => <Fragment key={id}>
    <article className={mode === id ? 'on' : ''}><h2 id={`mode-${id}`}>{title}</h2><p>{text}</p><Btn aria-expanded={mode === id} aria-controls={`opts-${id}`} aria-label={`Select mode: ${title}`} onClick={() => setMode(mode === id ? '' : id)}>Select mode<span className="chev" aria-hidden="true" /></Btn></article>
    <section className={`mode-opts ${id}`} id={`opts-${id}`} aria-labelledby={`mode-${id}`} hidden={mode !== id}>{options}</section></Fragment>
  return <main id="main">
    <section className="hero"><div><h1>IPL 2027 Mock Auction</h1><p>Take a franchise into the auction room. {d.players.length} players, ten purses, thirty seconds on the clock after every bid.</p>
      <div className="row">{cur && <Btn kind="gold" onClick={() => go('/play', cur)}>Resume your auction</Btn>}<Btn kind={cur ? 'plain' : 'gold'} onClick={toModes}>Choose your mode</Btn></div>
      <p className="fine">Unofficial fan project. Not connected with the BCCI, the IPL or any franchise.</p></div><Hero /></section>
    <DataStatus d={d} />
    <section className="modes" id="modes" aria-label="Ways to play">
      {card('single', 'Single player', 'You run one franchise, or just the hammer. The AI scouts, budgets and bids for the rest. Works offline.', <article className="wide"><h3>Choose your franchise</h3><TeamChoice d={d} onPick={t => go(`/new/single?team=${t ?? 'none'}${q && '&' + q}`)} /></article>)}
      {card('multi', 'Multiplayer mode', 'Play live with friends, each running a franchise.', <>
        <article><h3>Host a room</h3><p>Create a room and get a separate invite link for every team.</p><Btn onClick={() => go('/new/host' + (q && '?' + q))} disabled={!MULTIPLAYER}>Host a room</Btn>{!MULTIPLAYER && <p className="fine">Needs the deployed app and its server.</p>}</article>
        <article><h3>Join a room</h3><p>Enter the six-character code from your host, or open the team link they sent you.</p><CodeForm label="Join" go={go} /></article></>)}
      {card('watch', 'Spectate', 'Follow a live room without bidding.', <article><h3>Watch a room</h3><p>Enter the room code. You can look at every team, but not take one.</p><CodeForm label="Watch" spectator go={go} />{!MULTIPLAYER && <p className="fine">Needs the deployed app and its server.</p>}</article>)}
    </section>
    <section><h2>Player pools</h2><div className="pools">
      <article><h3>Official pool</h3><p>{d.players.length} players in {d.sets.length} sets, in the order the IPL published them, including the late additions.</p><Btn aria-pressed={pool === 'official'} onClick={() => { setPool('official'); toModes() }}>{pool === 'official' ? 'Official pool selected' : 'Use the official pool'}</Btn></article>
      <article><h3>Custom pool</h3><p>Auction only the players in your own Excel or CSV file. You upload it after choosing a mode and team.</p><Btn aria-pressed={pool === 'custom'} onClick={() => { setPool('custom'); toModes() }}>{pool === 'custom' ? 'Custom pool selected' : 'Use a custom pool'}</Btn></article></div></section>
    <section><h2>Franchises on auction morning</h2><div className="frs">{TEAM_IDS.map(id => <FranchiseCard key={id} d={d} id={id} />)}</div></section>
    {hist.length > 0 && <section><h2>Finished auctions</h2><ul className="hist">{hist.map(h => <li key={h.id}><button className="link" onClick={() => go('/history/' + h.id, h)}>{new Date(h.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}, {h.team ?? 'auctioneer'}, {h.pool.toLowerCase()}</button></li>)}</ul></section>}
  </main>
}
export async function joinRoom(code: string, body: object) { const r = await api<{ code: string; token: string }>(`/api/rooms/${code}/join`, body); pref.set('seat:' + r.code, r.token); return r }
function CodeForm({ label, spectator, go }: { label: string; spectator?: boolean; go: (p: string) => void }) {
  const [code, setCode] = useState(''), [busy, setBusy] = useState(false), ui = useUi(), id = 'code-' + label
  return <form className="code" onSubmit={async e => { e.preventDefault(); if (!spectator) return go('/room/' + code); setBusy(true); try { const r = await joinRoom(code, { name: 'Spectator', spectator: true }); go('/room/' + r.code) } catch (x) { ui.toast((x as Error).message, 'bad') } setBusy(false) }}>
    <label htmlFor={id} className="sr">Room code</label><input id={id} value={code} onChange={e => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))} placeholder="ABC123" autoComplete="off" disabled={!MULTIPLAYER} /><Btn type="submit" busy={busy} disabled={code.length !== 6 || !MULTIPLAYER}>{label}</Btn></form>
}
