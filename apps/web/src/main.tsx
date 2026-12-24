import { Component, StrictMode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { OfficialData, TeamId } from '@auction/engine'
import '@fontsource/saira-condensed/latin-600.css'
import '@fontsource/saira-condensed/latin-700.css'
import '@fontsource/saira-condensed/latin-ext-700.css'
import '@fontsource/barlow/latin-400.css'
import '@fontsource/barlow/latin-600.css'
import '@fontsource/barlow/latin-ext-400.css'
import './style.css'
import { Btn, SessionCtx, UiProvider, useUi } from './ui/ui.tsx'
import { EMBED, load, pref } from './lib/platform.ts'
import { loadOfficial, LocalSession, RemoteSession, type HistoryItem, type SavedLocal, type Session, type Snap } from './lib/session.ts'
import { DataStatus, Home, joinRoom } from './screens/home.tsx'
import { Setup, type LocalStart } from './screens/setup.tsx'
import { Lobby } from './screens/lobby.tsx'
import { Stage } from './screens/stage.tsx'
import { Results } from './screens/results.tsx'

function useRoute() {
  const read = () => (EMBED ? '/' : location.pathname + location.search), [r, setR] = useState(() => ({ path: read(), state: undefined as unknown }))
  useEffect(() => { const f = () => setR({ path: read(), state: undefined }); addEventListener('popstate', f); return () => removeEventListener('popstate', f) }, [])
  const go = useCallback((path: string, state?: unknown) => { if (!EMBED) history.pushState(null, '', path); setR({ path, state }); scrollTo(0, 0) }, [])
  return { ...r, go }
}
function Live({ s, d, go }: { s: Session; d: OfficialData; go: (p: string, st?: unknown) => void }) {
  const snap = useSyncExternalStore(s.subscribe, () => s.snap) as Snap, ui = useUi(), v = snap.view, value = useMemo(() => ({ s, snap }), [s, snap])
  const leave = async () => { if (await ui.confirm(s.kind === 'local' ? 'Leave this auction? It is saved, and you can resume it from the home screen.' : 'Leave the room? You can come back with the same link.', 'Leave')) go('/') }
  if (snap.conn === 'closed') return <main id="main"><h1>You are out of this room</h1><p>{snap.closed}</p><Btn kind="gold" onClick={() => go('/')}>Go home</Btn></main>
  const purses = Object.fromEntries(Object.entries(v.teams).map(([k, t]) => [k, t.purse])) as Record<TeamId, number>
  return <SessionCtx.Provider value={value}>
    {snap.conn === 'reconnecting' && <div className="offline" role="alert">Connection lost. Reconnecting. You cannot bid until this clears.</div>}
    {v.core.phase === 'lobby' ? <Lobby /> : v.core.phase === 'ended' ? <Results load={() => s.records()} info={snap.info} teams={snap.teams} purses={purses} home={() => go('/')} again={s.kind === 'local' ? seed => go('/play', { config: { ...v.config, seed, speed: 1 }, team: snap.me.team, name: pref.get('name') ?? '', custom: v.config.pool === 'custom' ? snap.players : null } satisfies LocalStart) : undefined} /> : <Stage leave={() => void leave()} />}
    {v.config.pool === 'official' && v.core.phase === 'lobby' && <div className="pad"><DataStatus d={d} /></div>}
  </SessionCtx.Provider>
}
function Play({ d, state, go }: { d: OfficialData; state: unknown; go: (p: string, st?: unknown) => void }) {
  const [s, setS] = useState<LocalSession>()
  useEffect(() => { let on = true, made: LocalSession | undefined; const mk = (x: LocalStart | SavedLocal | undefined) => { if (!on) return; if (!x) return go('/new/single'); made = new LocalSession(d, structuredClone(x)); setS(made) }; if (state) mk(state as LocalStart); else void load<SavedLocal>('current').then(mk); return () => { on = false; made?.close() } }, [state, d])
  return s ? <Live key={String(s.snap?.view.config.seed)} s={s} d={d} go={go} /> : <main id="main"><p>Setting up the auction room.</p></main>
}
function RoomGate({ d, code, query, go }: { d: OfficialData; code: string; query: URLSearchParams; go: (p: string) => void }) {
  const [token, setToken] = useState(() => (query.get('token') ? null : pref.get('seat:' + code))), [s, setS] = useState<RemoteSession>(), [, bump] = useState(0), [name, setName] = useState(pref.get('name') ?? ''), [err, setErr] = useState(''), [busy, setBusy] = useState(false), invite = useRef(query.get('token')), team = useRef(query.get('team'))
  useEffect(() => { if (query.get('token')) history.replaceState(null, '', '/room/' + code) }, []) // keep the private link out of history and screenshots
  useEffect(() => { if (!token) return; const x = new RemoteSession(code, token); x.listeners = () => bump(n => n + 1); setS(x); return () => { x.close(); setS(undefined) } }, [token, code])
  const enter = async (spectator: boolean) => { setBusy(true); setErr(''); pref.set('name', name || null); try { const r = await joinRoom(code, { name, spectator, ...(invite.current && !spectator && { invite: invite.current }) }); setToken(r.token) } catch (e) { setErr((e as Error).message) } setBusy(false) }
  if (token && s?.snap) return <Live s={s} d={d} go={go} />
  if (token && !s?.ended) return <main id="main"><h1>Room {code}</h1><p role="status">{s?.pendingConn === 'reconnecting' ? 'Trying to reach the room again.' : 'Entering the room.'}</p></main>
  return <main id="main" className="narrow"><h1>Join room {code}</h1>{invite.current && team.current && <p className="lead">You have been invited to run {d.teams[team.current as TeamId]?.name ?? 'a franchise'}.</p>}{(err || s?.ended) && <p className="bad" role="alert">{err || s?.ended}</p>}
    <form className="fields" onSubmit={e => { e.preventDefault(); void enter(false) }}><label>Your name<input value={name} maxLength={24} required autoFocus onChange={e => setName(e.target.value)} /></label><div className="row"><Btn type="submit" kind="gold" busy={busy} disabled={!name.trim()}>Join room</Btn>{!invite.current && <Btn busy={busy} onClick={() => void enter(true)}>Watch only</Btn>}</div></form></main>
}
type InstallEvent = Event & { prompt(): Promise<void> }
function Shell() {
  const { path, state, go } = useRoute(), [d, setD] = useState<OfficialData>(), [err, setErr] = useState(''), [inst, setInst] = useState<InstallEvent | null>(null), [upd, setUpd] = useState<ServiceWorker | null>(null), [net, setNet] = useState(navigator.onLine)
  useEffect(() => { loadOfficial().then(setD, () => setErr('The player data could not be loaded. Refresh to try again.')) }, [])
  useEffect(() => { const a = (e: Event) => { e.preventDefault(); setInst(e as InstallEvent) }, b = () => setInst(null), n = () => setNet(navigator.onLine); addEventListener('beforeinstallprompt', a); addEventListener('appinstalled', b); addEventListener('online', n); addEventListener('offline', n); return () => { removeEventListener('beforeinstallprompt', a); removeEventListener('appinstalled', b); removeEventListener('online', n); removeEventListener('offline', n) } }, [])
  useEffect(() => {
    if (EMBED || !import.meta.env.PROD || !('serviceWorker' in navigator) || location.protocol === 'app:') return
    navigator.serviceWorker.register('/sw.js').then(r => { const see = (w: ServiceWorker | null) => { if (w) w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) setUpd(w) }) }; if (r.waiting && navigator.serviceWorker.controller) setUpd(r.waiting); see(r.installing); r.addEventListener('updatefound', () => see(r.installing)) }).catch(() => {})
    let had = !!navigator.serviceWorker.controller; navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) location.reload(); had = true })
  }, [])
  const [p, qs] = path.split('?'), query = useMemo(() => new URLSearchParams(qs), [qs]), room = p!.match(/^\/room\/([A-Za-z0-9]{6})\/?$/)?.[1]?.toUpperCase(), live = p === '/play' || !!room
  return <><a className="skip" href="#main">Skip to content</a>
    <header className="top"><button className="brand" onClick={() => !live && go('/')} aria-label="Mock Auction 2027, go home"><svg viewBox="0 0 32 32" width="28" aria-hidden="true"><path d="M4 21 17 8l7 7-13 13z" fill="#e8b949" /><path d="M14 5l3-3 13 13-3 3z" fill="#ffe29a" /></svg><b>Mock Auction 2027</b></button>{live && <span className="live">Live</span>}{!net && <span className="tag warn">Offline: single player only</span>}<span className="grow" />{inst && <Btn onClick={() => void inst.prompt()}>Install app</Btn>}</header>
    {upd && <div className="offline update" role="status">A new version is ready. <Btn onClick={() => upd.postMessage('skip')}>Update now</Btn></div>}
    {err ? <main id="main"><p className="bad">{err}</p></main> : !d ? <main id="main" className="hero"><h1>IPL 2027 Mock Auction</h1></main>
      : room ? <RoomGate key={room} d={d} code={room} query={query} go={go} /> : p === '/play' ? <Play d={d} state={state} go={go} /> : p === '/new/single' || p === '/new/host' ? <Setup key={path} d={d} kind={p === '/new/host' ? 'host' : 'single'} query={query} go={go} />
      : p!.startsWith('/history/') ? <History d={d} id={p!.slice(9)} go={go} /> : <Home d={d} go={go} />}</>
}
function History({ d, id, go }: { d: OfficialData; id: string; go: (p: string) => void }) {
  const [h, setH] = useState<HistoryItem | null>()
  useEffect(() => { void load<HistoryItem[]>('history').then(x => setH(x?.find(y => y.id === id) ?? null)) }, [id])
  if (h === undefined) return <main id="main"><p>Loading the record.</p></main>
  if (!h) return <main id="main"><p>That auction is not saved on this device.</p><Btn onClick={() => go('/')}>Home</Btn></main>
  return <Results load={async () => h.records} info={Object.fromEntries((h.custom ?? d.players).map(p => [p.id, p]))} teams={d.teams} purses={h.purses} home={() => go('/')} />
}
class Guard extends Component<{ children: ReactNode }, { e: boolean }> { state = { e: false }; static getDerivedStateFromError() { return { e: true } } render() { return this.state.e ? <main><h1>This screen stopped working</h1><p>Your auction is saved. Reload to carry on.</p><button className="btn gold" onClick={() => location.reload()}>Reload</button></main> : this.props.children } }
createRoot(document.getElementById('root')!).render(<StrictMode><Guard><UiProvider><Shell /></UiProvider></Guard></StrictMode>)
