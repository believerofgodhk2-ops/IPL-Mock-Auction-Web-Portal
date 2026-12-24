import { useEffect, useRef, useState } from 'react'
import { money, TEAM_IDS, type Config, type OfficialData, type PlayerInfo, type TeamId } from '@auction/engine'
import { blankRow, parseCsv, TEMPLATE, toDraft, toPool, validateDraft, type DraftRow } from '@auction/engine/import'
import { api, EMBED, pref, saveFile } from '../lib/platform.ts'
import { Btn, Crest, useUi } from '../ui/ui.tsx'
import { TeamChoice } from './home.tsx'

function PoolEditor({ rows, setRows }: { rows: DraftRow[]; setRows: (f: (r: DraftRow[]) => DraftRow[]) => void }) {
  const ui = useUi(), file = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false), [page, setPage] = useState(0), errs = validateDraft(rows), bad = new Set(errs.map(e => e.key)), PER = 25
  const read = async (f: File) => {
    setBusy(true)
    try {
      if (f.size > 5_000_000) throw new Error('That file is over 5 MB.')
      let table: unknown[][]
      if (/\.(xlsx|xls)$/i.test(f.name)) { const X = await import('@e965/xlsx'), wb = X.read(await f.arrayBuffer(), { sheetRows: 1100 }); table = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: false, defval: '' }) }
      else table = parseCsv(await f.text())
      const r = toDraft(table)
      if (!r.rows.length) throw new Error('No players were found in that file.')
      setRows(() => r.rows); setPage(0)
      ui.toast(r.missing.length ? `Loaded ${r.rows.length} rows, but no column was found for ${r.missing.join(', ')}.` : `Loaded ${r.rows.length} players.`, r.missing.length ? 'bad' : 'good')
    } catch (e) { ui.toast((e as Error).message || 'That file could not be read.', 'bad') }
    setBusy(false); if (file.current) file.current.value = ''
  }
  const edit = (k: number, p: Partial<DraftRow>) => setRows(r => r.map(x => (x.key === k ? { ...x, ...p } : x)))
  const move = (k: number, by: number) => setRows(r => { const i = r.findIndex(x => x.key === k), j = i + by; if (j < 0 || j >= r.length) return r; const c = [...r]; [c[i], c[j]] = [c[j]!, c[i]!]; return c })
  const pages = Math.max(1, Math.ceil(rows.length / PER)), shown = rows.slice(page * PER, page * PER + PER)
  return <div className="pool-ed">
    <div className="row"><label className={`btn gold file ${busy ? 'busy' : ''}`}>{busy ? 'Reading file' : 'Upload Excel or CSV'}<input ref={file} type="file" accept=".csv,.xlsx,.xls,text/csv" onChange={e => { const f = e.target.files?.[0]; if (f) void read(f) }} /></label>
      {!EMBED && <><Btn onClick={() => void saveFile('player-pool-template.csv', new Blob([TEMPLATE], { type: 'text/csv' }))}>Download template</Btn><a className="btn plain" href="/samples/custom-pool-sample.csv" download>Download sample</a></>}
      <Btn onClick={() => { setRows(r => [...r, blankRow(Math.max(0, ...r.map(x => x.key)) + 1)]); setPage(Math.floor(rows.length / PER)) }}>Add a player</Btn></div>
    {!rows.length ? <p className="muted">Needs a name, role and base price for each player. Prices can be in crore or lakh. Only the players you upload are auctioned.</p> : <>
      <p className={errs.length ? 'bad' : 'good'} role="status">{errs.length ? `${bad.size} ${bad.size === 1 ? 'row needs' : 'rows need'} fixing before you can start.` : `${rows.length} players ready.`}{errs.length > 0 && <Btn kind="quiet" onClick={() => setPage(Math.max(0, Math.floor(rows.findIndex(r => bad.has(r.key)) / PER)))}>Go to the first one</Btn>}</p>
      <div className="scroll"><table className="edit"><thead><tr><th>Player</th><th>Country</th><th>Role</th><th>Base (lakh)</th><th>Value (lakh)</th><th>Set</th><th>Secondary</th><th>Capped</th><th>Overseas</th><th>Order</th></tr></thead><tbody>{shown.map(r => {
        const e = errs.filter(x => x.key === r.key), has = (f: string) => e.some(x => x.field === f) || undefined, T = (f: 'name' | 'country' | 'role' | 'base' | 'est' | 'set' | 'secondary', w: number) => <td><input style={{ width: w }} value={r[f]} aria-invalid={has(f)} aria-label={`${f} for ${r.name || 'new player'}`} onChange={x => edit(r.key, { [f]: x.target.value })} /></td>
        return [<tr key={r.key}>{T('name', 170)}{T('country', 110)}{T('role', 130)}{T('base', 70)}{T('est', 70)}{T('set', 90)}{T('secondary', 110)}<td><input type="checkbox" checked={r.capped} aria-label="Capped" onChange={x => edit(r.key, { capped: x.target.checked })} /></td><td><input type="checkbox" checked={r.overseas} aria-label="Overseas" onChange={x => edit(r.key, { overseas: x.target.checked })} /></td>
          <td className="nowrap"><Btn kind="quiet" aria-label={`Move ${r.name} up`} onClick={() => move(r.key, -1)}>Up</Btn><Btn kind="quiet" aria-label={`Move ${r.name} down`} onClick={() => move(r.key, 1)}>Down</Btn><Btn kind="quiet" aria-label={`Delete ${r.name}`} onClick={() => setRows(x => x.filter(y => y.key !== r.key))}>Delete</Btn></td></tr>,
          e.length > 0 && <tr key={r.key + 'e'} className="err"><td colSpan={10}>{e.map(x => x.message).join(' ')}</td></tr>] })}</tbody></table></div>
      {pages > 1 && <div className="row"><Btn disabled={!page} onClick={() => setPage(page - 1)}>Previous</Btn><span>Page {page + 1} of {pages}</span><Btn disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</Btn></div>}</>}
  </div>
}

export interface LocalStart { config: Config; team: TeamId | null; name: string; custom: PlayerInfo[] | null }
export function Setup({ d, kind, query, go }: { d: OfficialData; kind: 'single' | 'host'; query: URLSearchParams; go: (p: string, s?: unknown) => void }) {
  const ui = useUi(), asked = query.get('team'), [team, setTeam] = useState<TeamId | null>(asked === 'none' ? null : TEAM_IDS.find(t => t === asked) ?? 'CSK'), [picking, setPicking] = useState(kind === 'single' && asked !== 'none' && !TEAM_IDS.some(t => t === asked)), [pool, setPool] = useState<'official' | 'custom'>(query.get('pool') === 'custom' ? 'custom' : 'official'), [rows, setRows] = useState<DraftRow[]>([])
  const [seconds, setSeconds] = useState<Config['seconds']>(30), [name, setName] = useState(pref.get('name') ?? ''), [mode, setMode] = useState<'open' | 'assigned'>('open'), [wisher, setWisher] = useState(false), [dup, setDup] = useState(false), [seed, setSeed] = useState(''), [pass, setPass] = useState(''), [needPass, setNeedPass] = useState(false), [busy, setBusy] = useState(false)
  useEffect(() => { if (kind === 'host') api<{ passcode: boolean }>('/api/config').then(c => setNeedPass(c.passcode)).catch(() => {}) }, [kind])
  const ready = pool === 'official' || (rows.length > 0 && !validateDraft(rows).length), seedN = /^\d{1,9}$/.test(seed) ? Number(seed) : Math.floor(Math.random() * 1e9)
  const start = async () => {
    pref.set('name', name || null); const custom = pool === 'custom' ? toPool(rows) : null
    if (kind === 'single') return go('/play', { config: { mode: 'single', wisher: false, pool, seconds, speed: 1, seed: seedN, allowDuplicate: false }, team, name, custom } satisfies LocalStart)
    setBusy(true)
    try { const r = await api<{ code: string; token: string }>('/api/rooms', { mode, name, team, wisher, seconds, allowDuplicate: dup, pool, passcode: pass, ...(seed && { seed: seedN }), ...(custom && { players: custom }) }); pref.set('seat:' + r.code, r.token); go('/room/' + r.code) } catch (e) { ui.toast((e as Error).message, 'bad') }
    setBusy(false)
  }
  if (picking) return <main id="main" className="setup"><h1>Choose your franchise</h1><TeamChoice d={d} onPick={t => { setTeam(t); setPicking(false); scrollTo(0, 0) }} /><div className="row"><Btn onClick={() => go('/')}>Back</Btn></div></main>
  return <main id="main" className="setup"><h1>{kind === 'single' ? 'Set up your auction' : 'Host a room'}</h1>
 {kind === 'single' ? <section><h2>Your franchise</h2><div className="row chosen">{team && <Crest id={team} team={d.teams[team]} size={44} />}<span><b>{team ? d.teams[team].name : 'Auctioneer only'}</b><small className="block">{team ? `${money(d.teams[team].purse)}, ${d.teams[team].slots} slots, ${d.teams[team].overseas} overseas` : 'All ten franchises are played by the AI'}</small></span><Btn onClick={() => setPicking(true)}>Change franchise</Btn></div></section> : <section><h2>Your franchise</h2><p className="muted">Every other team gets its own invite link once the room is created.</p><div className="pick" role="radiogroup" aria-label="Franchise">
      {TEAM_IDS.map(id => <label key={id} style={{ '--t': d.teams[id].color } as React.CSSProperties}><input type="radio" name="team" checked={team === id} onChange={() => setTeam(id)} /><Crest id={id} team={d.teams[id]} size={34} /><span><b>{d.teams[id].name}</b><small>{money(d.teams[id].purse)}, {d.teams[id].slots} slots</small></span></label>)}
      <label><input type="radio" name="team" checked={team === null} onChange={() => setTeam(null)} /><span><b>Auctioneer only</b><small>You run the room and do not bid</small></span></label></div></section>}
    {kind === 'host' && <section><h2>How people join</h2><div className="opts" role="radiogroup" aria-label="Room type">
      <label><input type="radio" name="mode" checked={mode === 'open'} onChange={() => setMode('open')} /><span><b>Open lobby</b><small>Anyone with the room code can pick a free franchise. Team links work too.</small></span></label>
      <label><input type="radio" name="mode" checked={mode === 'assigned'} onChange={() => setMode('assigned')} /><span><b>Host-assigned</b><small>People join a team only through its invite link, or when you assign them.</small></span></label>
      <label><input type="checkbox" checked={wisher} onChange={e => setWisher(e.target.checked)} /><span><b>Wisher mode</b><small>People only. Franchises nobody takes stay out of the bidding.</small></span></label>
      <label><input type="checkbox" checked={dup} onChange={e => setDup(e.target.checked)} /><span><b>Allow shared franchises</b><small>More than one person can bid for the same franchise.</small></span></label></div></section>}
    <section><h2>Player pool</h2><div className="opts" role="radiogroup" aria-label="Player pool">
      <label><input type="radio" name="pool" checked={pool === 'official'} onChange={() => setPool('official')} /><span><b>Official pool</b><small>{d.players.length} players in {d.sets.length} sets. Data {d.meta.status.toLowerCase()}.</small></span></label>
      <label><input type="radio" name="pool" checked={pool === 'custom'} onChange={() => setPool('custom')} /><span><b>Custom pool</b><small>Your own Excel or CSV file.</small></span></label></div>{pool === 'custom' && <PoolEditor rows={rows} setRows={f => setRows(f)} />}</section>
    <section><h2>Details</h2><div className="fields">
      <label>Your name<input value={name} maxLength={24} onChange={e => setName(e.target.value)} placeholder="Shown to others and in the audit log" /></label>
      <label>Countdown<select value={seconds} onChange={e => setSeconds(Number(e.target.value) as Config['seconds'])}>{[30, 15, 10, 5].map(s => <option key={s} value={s}>{s} seconds</option>)}</select></label>
      <label>Replay seed, optional<input inputMode="numeric" value={seed} onChange={e => setSeed(e.target.value.replace(/\D/g, '').slice(0, 9))} placeholder="Same number, same AI behaviour" /></label>
      {needPass && <label>Host passcode<input type="password" value={pass} autoComplete="off" onChange={e => setPass(e.target.value)} /></label>}</div></section>
    <div className="row end sticky"><Btn onClick={() => go('/')}>Back</Btn><Btn kind="gold" disabled={!ready} busy={busy} onClick={() => void start()}>{kind === 'single' ? 'Go to the briefing' : 'Create room'}</Btn></div></main>
}
