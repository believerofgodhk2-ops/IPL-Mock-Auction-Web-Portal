import { useEffect, useState } from 'react'
import { money, TEAM_IDS, type TeamId } from '@auction/engine'
import { brief } from '../lib/session.ts'
import { Btn, Crest, Money, roleLabel, rolesText, useAct, useSession, useUi } from '../ui/ui.tsx'

export function Briefing({ team }: { team: TeamId }) {
  const { snap } = useSession(), b = brief(snap, team), f = snap.teams[team], t = snap.view.teams[team]
  return <section className="brief" style={{ '--t': f.color } as React.CSSProperties}><header><Crest id={team} team={f} size={52} /><div><h2>{f.name} briefing</h2><p className="muted">{f.style}. {money(t.purse)}, {t.slots} slots, {t.overseas} overseas.</p></div></header>
    <div className="cols"><div><h3>Priority gaps</h3>{b.allocation.length ? <ol className="alloc">{b.allocation.slice(0, 5).map(a => <li key={a.role}><span>{rolesText([a.role])}</span><i style={{ width: `${Math.max(4, b.needs[a.role] * 100)}%` }} /><b>{money(a.lakh)}</b></li>)}</ol> : <p>Every role is covered. Buy for depth.</p>}<p className="muted">Covered: {rolesText(b.strengths) || 'nothing fully'}</p></div>
      <div><h3>Scouting shortlist</h3><ul className="plain">{b.targets.map(id => { const p = snap.info[id]!; return <li key={id}><b>{p.name}</b> <span className="muted">{roleLabel(p).toLowerCase()}, base {money(p.base)}</span></li> })}</ul></div>
      <div><h3>Retained squad ({f.retained.length})</h3><p className="squad">{f.retained.map(r => r.name + (r.overseas ? ' ✈' : '')).join(', ')}</p></div></div></section>
}
export function PurseEditor() {
  const { snap } = useSession(), { act } = useAct(), [all, setAll] = useState(5000), pre = snap.view.core.phase === 'lobby'
  return <div className="purses"><ul>{TEAM_IDS.map(id => { const f = snap.teams[id], t = snap.view.teams[id]; return <li key={id}><Crest id={id} team={f} size={26} /><span className="grow"><b>{id}</b>{f.refunds.map(r => { const without = f.purse - r.lakh; return <small key={r.player}>{t.startPurse === without ? 'Without' : 'Includes'} the {money(r.lakh)} refund for {r.player}{snap.me.host && pre && (t.purse === f.purse || t.purse === without) && <button className="link" onClick={() => void act({ t: 'purse', team: id, lakh: t.purse === f.purse ? without : f.purse })}>{t.purse === f.purse ? 'Remove it' : 'Add it back'}</button>}</small> })}</span><Money label={`${id} purse`} value={t.purse} disabled={!snap.me.host} onSave={lakh => void act({ t: 'purse', team: id, lakh })} /></li> })}</ul>
    {snap.me.host && <div className="row"><Money label="Purse for every franchise" value={all} onSave={setAll} /><Btn onClick={() => void act({ t: 'purseAll', lakh: all }, 'All purses updated.')}>Set every purse</Btn></div>}</div>
}
export function Invites() {
  const { s, snap } = useSession(), ui = useUi(), room = snap.room!, [link, setLink] = useState(''), [links, setLinks] = useState<Partial<Record<TeamId, string>>>({}), host = snap.me.host, seats = room.people.map(p => p.id + p.team).join()
  // Every team's link is ready as soon as the room opens, and is refreshed when seats change because that can retire a link.
  useEffect(() => { if (!host || snap.conn !== 'online') return; let on = true; void Promise.all(TEAM_IDS.map(async t => [t, await s.ask({ t: 'invite', team: t })] as const)).then(r => { if (on) setLinks(Object.fromEntries(r.flatMap(([t, x]) => (x.ok && x.url ? [[t, x.url]] : [])))) }); return () => { on = false } }, [host, seats, snap.conn, s])
  const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); ui.toast('Link copied.', 'good') } catch { setLink(t) } }
  const renew = async (team: TeamId) => { const r = await s.ask({ t: 'invite', team, renew: true }); if (r.ok) { setLinks(l => ({ ...l, [team]: r.url! })); ui.toast(`New ${team} link ready. The old one no longer works.`, 'good') } else ui.toast(r.error, 'bad') }
  const run = async (m: Parameters<typeof s.ask>[0]) => { const r = await s.ask(m); if (!r.ok) ui.toast(r.error, 'bad') }
  const url = `${room.publicUrl}/room/${room.code}`, lobby = snap.view.core.phase === 'lobby'
  return <section className="panel"><h2>Room {room.code}</h2>
    <div className="row"><Btn onClick={() => void copy(url)}>Copy room link</Btn><span className="muted breakable">{url}</span></div>
    {link && <p className="breakable"><b>Copy this link:</b> {link}</p>}
    <h3>People</h3><ul className="people">{room.people.map(p => <li key={p.id}><i className={p.online ? 'dot on' : 'dot'} /><span className="grow"><b>{p.name}</b> <span className="muted">{p.role === 'host' ? 'host, ' : ''}{p.role === 'spectator' ? 'spectator' : (p.team ?? 'no franchise yet')}, {p.online ? 'connected' : 'disconnected'}</span></span>
      {snap.me.host && p.role !== 'spectator' && <label className="sr-label"><span className="sr">Franchise for {p.name}</span><select value={p.team ?? ''} onChange={e => void run({ t: 'assign', person: p.id, team: (e.target.value || null) as TeamId | null })}><option value="">No franchise</option>{TEAM_IDS.map(t => <option key={t}>{t}</option>)}</select></label>}
      {snap.me.host && p.role !== 'host' && <Btn kind="quiet" onClick={async () => { if (await ui.confirm(`Remove ${p.name} from the room? Their link stops working.`, 'Remove')) void run({ t: 'remove', person: p.id }) }}>Remove</Btn>}</li>)}</ul>
    {host && <><h3>Team invite links</h3><p className="muted">Each link opens one team, and only that team. Send each to one person.</p><div className="row"><Btn kind="gold" disabled={!Object.keys(links).length} onClick={() => void copy(TEAM_IDS.filter(t => t !== snap.me.team && links[t]).map(t => `${snap.teams[t].name}: ${links[t]}`).join('\n'))}>Copy all links</Btn></div>
      <ul className="links">{TEAM_IDS.filter(t => t !== snap.me.team).map(t => { const by = room.people.filter(p => p.team === t); return <li key={t}><Crest id={t} team={snap.teams[t]} size={28} /><span className="grow"><b>{t}</b> <small className="muted">{by.length ? `${by.map(p => p.name).join(', ')} joined` : 'Not joined yet'}</small><input readOnly value={links[t] ?? 'Creating link'} aria-label={`Invite link for ${t}`} onFocus={e => e.target.select()} /></span><Btn disabled={!links[t]} onClick={() => void copy(links[t]!)}>Copy link</Btn><Btn kind="quiet" onClick={() => void renew(t)}>New link</Btn></li> })}</ul></>}
    {!snap.me.host && !snap.me.spectator && room.mode === 'open' && lobby && <><h3>Pick your franchise</h3><div className="pick">{TEAM_IDS.map(t => { const by = room.people.find(p => p.team === t), mine = snap.me.team === t; return <button key={t} className="pickb" aria-pressed={mine} disabled={!!by && !mine && !snap.view.config.allowDuplicate} onClick={() => void run({ t: 'claim', team: mine ? null : t })}><Crest id={t} team={snap.teams[t]} size={34} /><span><b>{snap.teams[t].name}</b><small>{mine ? 'Yours' : by ? `Taken by ${by.name}` : 'Free'}</small></span></button> })}</div></>}
  </section>
}
/** Read-only look at every team. There is nothing here to claim or change, and the server refuses it anyway. */
export function TeamViewer() {
  const { snap } = useSession(), held = (t: TeamId) => snap.room?.people.filter(p => p.team === t).map(p => p.name) ?? [], free = TEAM_IDS.filter(t => !held(t).length), taken = TEAM_IDS.filter(t => held(t).length), [sel, setSel] = useState<TeamId>(free[0] ?? 'CSK'), f = snap.teams[sel], t = snap.view.teams[sel], who = held(sel)
  const group = (title: string, ids: TeamId[]) => ids.length > 0 && <><h3>{title}</h3><div className="pick">{ids.map(id => <button key={id} className="pickb" aria-pressed={sel === id} onClick={() => setSel(id)}><Crest id={id} team={snap.teams[id]} size={30} /><span><b>{snap.teams[id].name}</b><small>{held(id).join(', ') || (snap.view.teams[id].controller === 'ai' ? 'View only, played by the AI' : 'View only, not bidding')}</small></span></button>)}</div></>
  return <div className="viewer">{group(`Unassigned teams (${free.length})`, free)}{group(`Assigned teams (${taken.length})`, taken)}
    <section className="brief" aria-label="Team details" style={{ '--t': f.color } as React.CSSProperties}><header><Crest id={sel} team={f} size={48} /><div><h2>{f.name}</h2><p className="muted">{who.length ? `Run by ${who.join(', ')}` : 'Unassigned, view only'}. {money(t.purse)} left, {t.slots} slots, {t.overseas} overseas.</p></div></header>
      <div className="cols"><div><h3>Signings ({t.signings.length})</h3>{t.signings.length ? <ul className="plain">{t.signings.map(g => <li key={g.pid}><b>{snap.info[g.pid]!.name}</b> {money(g.price)}</li>)}</ul> : <p className="muted">None yet.</p>}</div><div><h3>Role gaps</h3><p>{rolesText(t.gaps) || 'None'}</p></div><div><h3>Retained squad ({f.retained.length})</h3><p className="squad">{f.retained.map(r => r.name + (r.overseas ? ' ✈' : '')).join(', ')}</p></div></div></section></div>
}
export function Lobby() {
  const { snap } = useSession(), { act, busy } = useAct(), c = snap.view.config, team = snap.me.team, [see, setSee] = useState<TeamId>(team ?? 'CSK'), shown = team ?? see
  return <main id="main" className="lobby">
    <div className="lobby-top"><div><h1>{snap.room ? 'Lobby' : 'Before the auction'}</h1><p className="muted">{snap.players.length} players, {c.seconds} second countdown{c.wisher ? ', wisher mode' : ''}{c.mode === 'assigned' ? ', host-assigned' : ''}.</p></div>{snap.me.host ? <Btn kind="gold" className="big" busy={busy === 'start'} onClick={() => void act({ t: 'start' })}>Start the auction</Btn> : <p className="muted">{snap.me.spectator ? 'You are watching. ' : team ? `You have ${team}. ` : snap.room?.mode === 'assigned' ? 'The host will assign your franchise. ' : ''}Waiting for the host to start.</p>}</div>
    {snap.room && <Invites />}
    {snap.me.spectator && <section className="panel"><h2>Teams</h2><TeamViewer /></section>}
    {!team && !snap.me.spectator && <label className="fields">Briefing for<select value={see} onChange={e => setSee(e.target.value as TeamId)}>{TEAM_IDS.map(t => <option key={t} value={t}>{snap.teams[t].name}</option>)}</select></label>}
    {!snap.me.spectator && <Briefing key={shown} team={shown} />}<section className="panel"><h2>Purses</h2><PurseEditor /></section></main>
}
