import { useState } from 'react'
import { money, requiredBid, TEAM_IDS, type Config, type TeamId } from '@auction/engine'
import { Btn, Dialog, roleLabel, useAct, useSession } from '../ui/ui.tsx'
import { PurseEditor } from './lobby.tsx'

export function HostPanel() {
  const { snap } = useSession(), { act, busy } = useAct(), v = snap.view, [dlg, setDlg] = useState<'' | 'reset' | 'sold' | 'sets' | 'purse'>(''), open = v.core.phase === 'open', live = open || v.core.phase === 'result', accel = v.accel.stage === 'live', B = !!busy
  return <section className="host" aria-label="Host controls"><h2>Host controls</h2><div className="groups">
    <fieldset><legend>Auction</legend><Btn kind="gold" disabled={!open || !v.lot?.leader || B} onClick={() => void act({ t: 'hammer' })}>Hammer</Btn><Btn disabled={!live || B} onClick={() => void act({ t: v.core.paused ? 'resume' : 'pause' })}>{v.core.paused ? 'Resume' : 'Pause'}</Btn><Btn disabled={B} onClick={() => setDlg('reset')}>Reset</Btn><Btn kind="danger" disabled={B} onClick={() => void act({ t: 'quit' })}>Quit auction</Btn></fieldset>
    <fieldset><legend>Player status</legend><Btn disabled={!open || B} onClick={() => setDlg('sold')}>Manual sold</Btn><Btn disabled={!open || B} onClick={() => void act({ t: 'unsold' })}>Manual unsold</Btn></fieldset>
    <fieldset><legend>Navigation</legend><Btn disabled={!live || B} onClick={() => void act({ t: 'nextPlayer' })}>Next player</Btn><Btn disabled={!live || accel || B} onClick={() => void act({ t: 'nextSet' })}>Next set</Btn><Btn disabled={B} onClick={() => setDlg('sets')}>Select set</Btn><Btn disabled={!live || accel || B} onClick={() => void act({ t: 'prep' })}>Go to acceleration round</Btn></fieldset>
    <fieldset><legend>Settings</legend><label className="inline">Countdown <select value={v.config.seconds} onChange={e => void act({ t: 'seconds', seconds: Number(e.target.value) as Config['seconds'] })}>{[30, 15, 10, 5].map(x => <option key={x} value={x}>{x} s</option>)}</select></label><Btn onClick={() => setDlg('purse')}>Edit purses</Btn></fieldset></div>
    {dlg === 'reset' && <Dialog title="Reset" onClose={() => setDlg('')}><p>What do you want to reset?</p><div className="stack"><Btn disabled={!live} onClick={() => { setDlg(''); void act({ t: 'reset', scope: 'lot' }) }}>This lot only</Btn><Btn kind="danger" onClick={() => { setDlg(''); void act({ t: 'reset', scope: 'auction' }) }}>The whole auction</Btn></div></Dialog>}
    {dlg === 'purse' && <Dialog title="Edit purses" onClose={() => setDlg('')}><PurseEditor /></Dialog>}
    {dlg === 'sold' && v.lot && <ManualSold key={v.lot.no} onClose={() => setDlg('')} />}
    {dlg === 'sets' && <Sets onClose={() => setDlg('')} />}
  </section>
}
function ManualSold({ onClose }: { onClose: () => void }) {
  const { snap } = useSession(), { act, busy } = useAct(), lot = snap.view.lot!, p = snap.info[lot.pid]!, [team, setTeam] = useState<TeamId>(lot.leader ?? snap.me.team ?? 'CSK'), [cr, setCr] = useState((lot.price / 100).toFixed(2)), n = Math.round(parseFloat(cr) * 100)
  return <Dialog title={`Sell ${p.name}`} onClose={onClose}><form className="fields" onSubmit={async e => { e.preventDefault(); if (await act({ t: 'sold', team, price: n })) onClose() }}>
    <label>Franchise<select value={team} onChange={e => setTeam(e.target.value as TeamId)}>{TEAM_IDS.map(t => <option key={t} value={t}>{t}, {money(snap.view.teams[t].purse)} left{t === lot.leader ? ' (highest bidder)' : ''}</option>)}</select></label>
    <label>Price in crore<input inputMode="decimal" value={cr} onChange={e => setCr(e.target.value)} /></label>
    <div className="row"><Btn onClick={() => setCr((lot.price / 100).toFixed(2))}>Current price</Btn><Btn onClick={() => setCr((p.base / 100).toFixed(2))}>Base price</Btn><Btn onClick={() => setCr((requiredBid(p.base, lot.price, !!lot.leader) / 100).toFixed(2))}>Next bid</Btn></div>
    <div className="row end"><Btn onClick={onClose}>Cancel</Btn><Btn type="submit" kind="gold" busy={!!busy} disabled={!Number.isFinite(n)}>Mark sold</Btn></div></form></Dialog>
}
function Sets({ onClose }: { onClose: () => void }) {
  const { snap } = useSession(), { act, busy } = useAct(), v = snap.view, [sel, setSel] = useState(v.core.set), accel = v.accel.stage === 'live'
  const by = (c: string) => snap.players.filter(p => p.set === c), wait = (id: string) => ['pending', 'skipped'].includes(v.players[id]!.status)
  const list = accel ? v.accel.list.map(id => snap.info[id]!) : by(sel), can = (id: string) => (accel ? !v.players[id]!.accelUsed && v.players[id]!.status !== 'live' : wait(id))
  return <Dialog wide title={accel ? 'Acceleration round list' : 'Select a set'} onClose={onClose}><div className="sets">
    {!accel && <ul className="setlist">{snap.sets.map(c => { const all = by(c), n = all.filter(p => wait(p.id)).length; return <li key={c}><button aria-pressed={sel === c} onClick={() => setSel(c)}><b>{c}</b><small>{n ? `${n} of ${all.length} to come` : 'Done'}{c === v.core.set ? ', current' : ''}</small></button></li> })}</ul>}
    <div>{!accel && <Btn kind="gold" busy={!!busy} disabled={!list.some(p => wait(p.id))} onClick={async () => { if (await act({ t: 'selectSet', set: sel })) onClose() }}>Go to {sel}</Btn>}
      <ul className="plain rows">{list.map(p => { const x = v.players[p.id]!; return <li key={p.id}><span className="grow"><b>{p.name}</b> <span className="muted">{roleLabel(p)}, {money(p.base)}</span></span><span className={`st ${x.status}`}>{x.status === 'sold' ? `Sold to ${x.team}, ${money(x.price)}` : { pending: 'To come', skipped: 'Skipped', live: 'On the block', unsold: 'Unsold' }[x.status]}</span>{can(p.id) && v.core.phase !== 'prep' && <Btn kind="quiet" disabled={!!busy} onClick={async () => { if (await act({ t: 'selectPlayer', pid: p.id })) onClose() }}>Bring up</Btn>}</li> })}</ul></div></div></Dialog>
}
