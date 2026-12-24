import { useEffect, useMemo, useRef, useState } from 'react'
import { money, ROLE_NAMES, TEAM_IDS, type PlayerInfo, type TeamId, type View } from '@auction/engine'
import { sound } from '../lib/sound.ts'
import { Btn, Crest, Dialog, roleClass, roleLabel, rolesText, secondary, useAct, useSession } from '../ui/ui.tsx'
import { HostPanel } from './host.tsx'
import { Nominate, Prep } from './accel.tsx'
import { Invites, TeamViewer } from './lobby.tsx'

const C = 2 * Math.PI * 52
/** Only this component touches the DOM while the clock runs, and only with a dash offset and a number. */
function Ring() {
  const { s, snap } = useSession(), arc = useRef<SVGCircleElement>(null), num = useRef<HTMLSpanElement>(null), box = useRef<HTMLDivElement>(null), total = snap.view.lot?.total ?? 30_000, speed = snap.view.config.speed
  useEffect(() => {
    let raf = 0, prev = -1
    const loop = () => {
      const left = s.remaining(), sec = Math.ceil(left / 1000), hot = left > 0 && left <= Math.min(5000, total / 2)
      if (arc.current) arc.current.style.strokeDashoffset = String(C * (1 - left / total))
      if (sec !== prev) { if (num.current) num.current.textContent = String(sec); box.current?.classList.toggle('hot', hot); if (hot && speed === 1 && sec < prev) sound.tick(); prev = sec }
      raf = requestAnimationFrame(loop)
    }
    loop(); return () => cancelAnimationFrame(raf)
  }, [s, total, speed])
  return <div className="ring" ref={box} role="timer" aria-label="Seconds left"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52" className="track" /><circle ref={arc} cx="60" cy="60" r="52" className="arc" strokeDasharray={C} /></svg><span ref={num} /></div>
}
function Count({ value }: { value: number }) {
  const [v, setV] = useState(value), from = useRef(value)
  useEffect(() => {
    const a = from.current; if (a === value) return
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || value < a) { from.current = value; setV(value); return }
    let raf = 0; const t0 = performance.now()
    const step = (t: number) => { const k = Math.min(1, (t - t0) / 260), x = Math.round(a + (value - a) * (1 - (1 - k) ** 3)); from.current = x; setV(x); if (k < 1) raf = requestAnimationFrame(step) }
    raf = requestAnimationFrame(step); return () => cancelAnimationFrame(raf)
  }, [value])
  return <>{money(v)}</>
}
function Announcer() {
  const { s, snap } = useSession(), { lot, last } = snap.view, [polite, setP] = useState(''), [loud, setL] = useState(''), p = lot && snap.info[lot.pid]
  useEffect(() => { if (p) setL(`Lot ${lot!.no}. ${p.name}, ${roleLabel(p)}, ${p.country}. Base price ${money(p.base)}.`) }, [lot?.no])
  useEffect(() => { if (lot?.leader) { const t = setTimeout(() => setP(`${lot.leader} bids ${money(lot.price)}`), 250); return () => clearTimeout(t) } }, [lot?.bidCount])
  useEffect(() => { if (last) setL(last.outcome === 'SOLD' ? `Sold. ${last.name} to ${snap.teams[last.team!].name} for ${money(last.price)}.` : `Unsold. ${last.name}.`) }, [last?.lot, last?.outcome])
  useEffect(() => { let was = 99; const t = setInterval(() => { const x = Math.ceil(s.remaining() / 1000); for (const m of [10, 5]) if (was > m && x <= m && x > 0 && was < 99) setP(`${m} seconds left`); was = x || 99 }, 250); return () => clearInterval(t) }, [s])
  return <><div className="sr" aria-live="polite">{polite}</div><div className="sr" aria-live="assertive">{loud}</div></>
}
const initials = (n: string) => n.split(/\s+/).map(x => x[0]).filter(Boolean).slice(0, 3).join('').toUpperCase()

function Result({ last, p }: { last: NonNullable<View['last']>; p: PlayerInfo }) {
  const { snap } = useSession(), sold = last.outcome === 'SOLD', f = last.team ? snap.teams[last.team] : null
  const bits = useMemo(() => Array.from({ length: 42 }, (_, i) => ({ x: (i * 73) % 100, d: (i * 37) % 60 / 100, r: (i * 97) % 360, s: 0.7 + ((i * 31) % 60) / 60 })), [])
  return <div className={`verdict ${sold ? 'sold' : 'unsold'}`} style={{ '--t': f?.color ?? '#ef4b4b' } as React.CSSProperties}>
    {sold && <div className="confetti" aria-hidden="true">{bits.map((b, i) => <i key={i} style={{ left: b.x + '%', animationDelay: b.d + 's', '--r': b.r + 'deg', background: i % 3 === 0 ? '#e8b949' : i % 3 === 1 ? f!.color : '#eef3ff', scale: b.s } as React.CSSProperties} />)}</div>}
    <div className="verdict-in"><svg viewBox="0 0 80 80" className="mark" aria-hidden="true"><circle cx="40" cy="40" r="35" pathLength="1" />{sold ? <path d="M23 41l12 12 23-26" pathLength="1" /> : <><path d="M26 26l28 28" pathLength="1" /><path d="M54 26 26 54" pathLength="1" /></>}</svg>
      <strong className="stamp">{last.outcome}</strong><span className="v-name">{p.name}</span>
      {sold && f ? <span className="v-to"><Crest id={last.team!} team={f} size={54} /><span>{f.name}<b>{money(last.price)}</b></span></span> : <span className="muted">No sale{last.round === 'main' ? '. Can return in the acceleration round.' : '.'}</span>}{last.manual && <span className="muted">Host decision</span>}</div></div>
}
function MiniToast() {
  const { last } = useSession().snap.view
  if (!last) return null
  return <div key={last.lot} className={`mini ${last.outcome === 'SOLD' ? 'good' : 'bad'}`}>{last.outcome === 'SOLD' ? `Sold: ${last.name} to ${last.team}, ${money(last.price)}` : `Unsold: ${last.name}`}</div>
}

function LotCard() {
  const { snap } = useSession(), { act, busy } = useAct(), { lot, last, core, teams, config } = snap.view, me = snap.me.team
  if (!lot) return <div className="lot empty"><p>Bringing up the next player.</p></div>
  const p = snap.info[lot.pid]!, lead = lot.leader ? snap.teams[lot.leader] : null, t = me ? teams[me] : null, closed = core.phase !== 'open', mine = lot.leader === me && !!me
  const why = !me || !t ? '' : closed ? 'Bidding is closed' : core.paused ? 'The auction is paused' : mine ? 'You hold the highest bid' : t.slots <= 0 ? 'Your squad is full' : p.overseas && t.overseas <= 0 ? 'No overseas slot left' : core.next > t.purse ? 'Above your remaining purse' : ''
  const sec = secondary(p), state = last ? (last.outcome === 'SOLD' ? ' is-sold' : ' is-unsold') : ''
  return <section className={'lot' + state} aria-label="Current lot" style={{ '--t': lead?.color ?? '#33497f', '--tink': lead?.ink ?? '#eef3ff' } as React.CSSProperties}>
    <div className="lot-top"><span>Lot {lot.no}{lot.round === 'accel' ? ', acceleration round' : `, set ${lot.set}`}</span>{core.paused && <span className="tag warn">{core.pauseReason || 'Paused'}</span>}</div>
    <div className="lot-main"><div className={`photo ${roleClass(p)}`} aria-hidden="true">{initials(p.name)}</div>
      <div className="who"><h1><span>{p.name}</span></h1><p className="facts"><b className={`role ${roleClass(p)}`}>{roleLabel(p)}</b><span>{p.country}</span>{p.age && <span>Age {p.age}</span>}<span>{p.capped ? 'Capped' : 'Uncapped'}</span>{p.overseas && <span>Overseas</span>}</p>
        <dl className="nums"><div><dt>Base price</dt><dd>{money(p.base)}</dd></div><div><dt>Estimated value</dt><dd>{money(p.est)}</dd></div>{sec && <div><dt>{p.role === 'BATTER' ? 'Bats as' : 'Also'}</dt><dd>{sec}</dd></div>}</dl>
        {(p.notes || p.extra) && <p className="muted pnotes">{[p.notes, ...Object.entries(p.extra ?? {}).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join('. ')}</p>}</div><Ring /></div>
    <div className="paddle"><div><span>{lead ? 'Highest bid' : 'Opening price'}</span><strong className="price"><Count value={lot.price} /></strong></div>{lead ? <div className="leader"><Crest id={lot.leader!} team={lead} size={48} /><span>{lead.name}{mine && <small>That is you</small>}</span></div> : <div className="leader"><span>No bids yet</span></div>}</div>
    {me && <div className="bidbar"><Btn kind="gold" className="bidbtn" disabled={!!why} busy={busy === 'bid'} aria-keyshortcuts="b" onClick={() => void act({ t: 'bid', lot: lot.no, price: core.next })}>Bid {money(core.next)}<kbd>B</kbd></Btn><Btn className="pass" disabled={closed || mine || lot.passed.includes(me)} busy={busy === 'pass'} onClick={() => void act({ t: 'pass', lot: lot.no })}>{lot.passed.includes(me) ? 'Passed' : 'Pass'}</Btn><p className="muted">{why || `${money(t!.purse)} left, ${t!.slots} slots, ${t!.overseas} overseas`}</p></div>}
    {lot.bids.length > 0 && <ol className="recent" aria-label="Latest bids">{[...lot.bids].reverse().slice(0, 4).map(b => <li key={b.seq}><b>{b.team}</b> {money(b.price)}{b.reason && <span className="muted"> {b.reason}</span>}</li>)}</ol>}
    {last && config.speed === 1 && <Result last={last} p={p} />}
  </section>
}

export function Scoreboard() {
  const { snap } = useSession(), [open, setOpen] = useState<TeamId | null>(null), v = snap.view, order = [...TEAM_IDS].sort((a, b) => Number(b === snap.me.team) - Number(a === snap.me.team))
  return <section className="board" aria-label="Franchises"><h2>Franchises</h2><ul>{order.map(id => {
    const t = v.teams[id], f = snap.teams[id], on = open === id
    return <li key={id} className={v.lot?.leader === id && v.core.phase === 'open' ? 'lead' : ''} style={{ '--t': f.color } as React.CSSProperties}><button aria-expanded={on} onClick={() => setOpen(on ? null : id)}><Crest id={id} team={f} size={32} /><span className="grow"><span className="line"><b>{id}</b><small className={`ctl ${t.controller}`}>{id === snap.me.team ? 'You' : { human: 'Human', ai: 'AI', none: 'Not bidding' }[t.controller]}</small><b className="p">{money(t.purse)}</b></span><i className="bar"><i style={{ width: `${Math.min(100, (t.purse / Math.max(1, t.startPurse)) * 100)}%` }} /></i><small className="muted one">{t.slots} slots, {t.overseas} overseas{t.gaps.length ? `. Gaps: ${rolesText(t.gaps.slice(0, 3))}` : '. No gaps'}</small></span></button>
      {on && <div className="signs">{t.signings.length ? <ul className="plain">{t.signings.map(g => <li key={g.pid}><span>{snap.info[g.pid]!.name}</span><b>{money(g.price)}</b></li>)}</ul> : <p className="muted">No signings yet.</p>}{t.gaps.length > 0 && <p className="muted">All gaps: {t.gaps.map(g => ROLE_NAMES[g].toLowerCase()).join(', ')}</p>}</div>}</li> })}</ul></section>
}
function Log() {
  const { log } = useSession().snap.view, [f, setF] = useState('all'), show = log.filter(l => f === 'all' || (f === 'ai' ? l.kind === 'ai' || (l.kind === 'bid' && /\. /.test(l.text)) : f === 'res' ? l.kind === 'sold' || l.kind === 'unsold' : l.kind === 'host'))
  return <section className="log" aria-label="Activity"><header><h2>Activity</h2><label><span className="sr">Show</span><select value={f} onChange={e => setF(e.target.value)}><option value="all">Everything</option><option value="ai">AI reasoning</option><option value="res">Results</option><option value="host">Host actions</option></select></label></header><ol tabIndex={0} aria-label="Activity entries">{show.slice(-60).reverse().map(l => <li key={l.n} className={l.kind}>{l.text}</li>)}</ol></section>
}

export function Stage({ leave }: { leave: () => void }) {
  const { snap } = useSession(), { act } = useAct(), v = snap.view, [snd, setSnd] = useState(sound.on), [dlg, setDlg] = useState<'' | 'nom' | 'room' | 'teams'>(''), host = snap.me.host
  const go = useRef(() => {}); go.current = () => { const { lot, core, teams } = v, me = snap.me.team; if (me && lot && core.phase === 'open' && !core.paused && lot.leader !== me && core.next <= teams[me].purse) void act({ t: 'bid', lot: lot.no, price: core.next }) }
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key.toLowerCase() !== 'b' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || (e.target as HTMLElement).closest?.('input,select,textarea')) return; e.preventDefault(); go.current() }; addEventListener('keydown', k); return () => removeEventListener('keydown', k) }, [])
  useEffect(() => { if (v.last && v.config.speed === 1) (v.last.outcome === 'SOLD' ? sound.sold() : sound.unsold()) }, [v.last?.lot, v.last?.outcome])
  useEffect(() => { scrollTo(0, 0) }, [v.core.phase === 'prep'])
  const left = Object.values(v.players).filter(p => p.status === 'pending' || p.status === 'skipped').length
  return <><Announcer />
    <div className="bar2"><Btn kind="quiet" onClick={leave}>Leave</Btn><span className="grow muted where">{v.core.phase === 'prep' ? 'Acceleration round preparation' : v.accel.stage === 'live' ? `Acceleration round, ${v.accel.list.length} players` : `Set ${v.core.set}, ${left} players to come`}</span>
      {host && v.config.mode === 'single' && v.core.phase !== 'prep' && <span className="seg" role="group" aria-label="Playback speed">{([1, 4, 15] as const).map(x => <button key={x} aria-pressed={v.config.speed === x} onClick={() => void act({ t: 'speed', speed: x })}>{x === 1 ? 'Real time' : x + 'x'}</button>)}</span>}
      {host && v.core.phase !== 'prep' && <Btn onClick={() => void act({ t: v.core.paused ? 'resume' : 'pause' })}>{v.core.paused ? 'Resume' : 'Pause'}</Btn>}
      {snap.me.team && v.core.phase !== 'prep' && v.accel.stage !== 'live' && <Btn onClick={() => setDlg('nom')}>Nominate player</Btn>}{snap.me.spectator && <Btn onClick={() => setDlg('teams')}>View teams</Btn>}{snap.room && <Btn onClick={() => setDlg('room')}>Room</Btn>}
      <Btn aria-pressed={snd} onClick={() => { sound.set(!snd); setSnd(!snd) }}>{snd ? 'Sound on' : 'Sound off'}</Btn></div>
    <main id="main" className="stage"><div className="left">{v.core.phase === 'prep' ? <Prep /> : <LotCard />}{host && <HostPanel />}</div><aside><Scoreboard /><Log /></aside></main>
    {v.config.speed > 1 && <MiniToast />}
    {dlg === 'nom' && <Dialog wide title="Nominate for the acceleration round" onClose={() => setDlg('')}><Nominate /></Dialog>}{dlg === 'teams' && <Dialog wide title="Teams" onClose={() => setDlg('')}><TeamViewer /></Dialog>}{dlg === 'room' && <Dialog wide title="Room" onClose={() => setDlg('')}><Invites /></Dialog>}</>
}
