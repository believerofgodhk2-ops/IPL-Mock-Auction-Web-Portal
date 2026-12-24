import { createContext, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { ROLE_NAMES, type Franchise, type Intent, type PlayerInfo, type RoleCode, type TeamId } from '@auction/engine'
import type { Session, Snap } from '../lib/session.ts'

export function Btn({ kind = 'plain', busy, className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'plain' | 'gold' | 'danger' | 'quiet'; busy?: boolean }) {
  return <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy || undefined} className={`btn ${kind} ${className}`} />
}
/** Original monogram shield. Not the franchise's logo. */
export function Crest({ id, team, size = 40 }: { id: TeamId; team: Franchise; size?: number }) {
  return <svg className="crest" width={size} height={size * 1.12} viewBox="0 0 50 56" aria-hidden="true">
    <path d="M25 1 48 8v22c0 13-10 21-23 25C12 51 2 43 2 30V8z" fill={team.color} /><path d="M25 5 44 11v19c0 11-8 17-19 21C14 47 6 41 6 30V11z" fill="none" stroke={team.ink} strokeOpacity=".45" strokeWidth="1.5" />
    <text x="25" y="33" textAnchor="middle" fill={team.ink} fontFamily="Saira Condensed, sans-serif" fontWeight="700" fontSize={id.length > 3 ? 15 : id.length > 2 ? 19 : 22}>{id}</text></svg>
}
export const roleLabel = (p: PlayerInfo) => ({ BATTER: 'Batter', WICKETKEEPER: 'Wicketkeeper', 'ALL-ROUNDER': 'All-rounder', BOWLER: p.roles[0] === 'S' ? 'Spin bowler' : 'Pace bowler' })[p.role]
export const roleClass = (p: PlayerInfo) => ({ BATTER: 'r-bat', WICKETKEEPER: 'r-wk', 'ALL-ROUNDER': 'r-ar', BOWLER: p.roles[0] === 'S' ? 'r-spin' : 'r-pace' })[p.role]
export const rolesText = (r: RoleCode[]) => r.map(x => ROLE_NAMES[x].toLowerCase()).join(', ')
export const secondary = (p: PlayerInfo) => ([...p.roles].slice(p.role === 'BATTER' ? 0 : 1) as RoleCode[]).map(r => ROLE_NAMES[r]).join(', ')

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId()
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close() }, [])
  return <dialog ref={ref} className={wide ? 'dlg wide' : 'dlg'} aria-labelledby={id} onCancel={e => { e.preventDefault(); onClose() }} onClick={e => { if (e.target === ref.current) onClose() }}>
    <div className="dlg-in"><header><h2 id={id}>{title}</h2><Btn kind="quiet" onClick={onClose} aria-label="Close">Close</Btn></header>{children}</div>
  </dialog>
}

interface Ui { toast(text: string, tone?: 'info' | 'bad' | 'good'): void; confirm(text: string, yes?: string): Promise<boolean> }
const UiCtx = createContext<Ui>(null!)
export const useUi = () => useContext(UiCtx)
export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; text: string; tone: string }[]>([]), [q, setQ] = useState<{ text: string; yes: string; done: (v: boolean) => void } | null>(null), n = useRef(0)
  const ui = useRef<Ui>({
    toast(text, tone = 'info') { const id = ++n.current; setToasts(t => [...t.filter(x => x.text !== text).slice(-2), { id, text, tone }]); setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 3800) },
    confirm: (text, yes = 'Yes, continue') => new Promise(done => setQ({ text, yes, done })),
  }).current
  const answer = (v: boolean) => { q?.done(v); setQ(null) }
  return <UiCtx.Provider value={ui}>{children}
    <div className="toasts" role="status">{toasts.map(t => <div key={t.id} className={`toast ${t.tone}`}>{t.text}</div>)}</div>
    {q && <Dialog title="Please confirm" onClose={() => answer(false)}><p>{q.text}</p><div className="row end"><Btn onClick={() => answer(false)}>Cancel</Btn><Btn kind="gold" autoFocus onClick={() => answer(true)}>{q.yes}</Btn></div></Dialog>}
  </UiCtx.Provider>
}

export const SessionCtx = createContext<{ s: Session; snap: Snap }>(null!)
export const useSession = () => useContext(SessionCtx)
/** Actions about the visible lot keep the screen's marker, so they fail safely if the lot changed while you were deciding. */
const LOT_BOUND = new Set(['nextPlayer', 'reset', 'hammer', 'sold', 'unsold'])
type Loose = Intent extends infer T ? (T extends { nav: number } ? Omit<T, 'nav'> : T) : never
export function useAct() {
  const { s, snap } = useSession(), ui = useUi(), [busy, setBusy] = useState(''), ref = useRef(snap); ref.current = snap
  const act = async (i: Loose, done?: string): Promise<boolean> => {
    if (busy) return false
    setBusy(i.t)
    try {
      const nav = ref.current.view.core.nav
      let r = await s.act({ nav, ...i } as Intent)
      if (!r.ok && r.confirm) { if (!(await ui.confirm(r.error))) return false; r = await s.act({ nav: LOT_BOUND.has(i.t) ? nav : ref.current.view.core.nav, ...i, confirm: true } as Intent) }
      if (!r.ok) ui.toast(r.error, 'bad'); else if (done) ui.toast(done, 'good')
      return r.ok
    } finally { setBusy('') }
  }
  return { act, busy }
}
export function Money({ value, onSave, label, disabled }: { value: number; onSave: (lakh: number) => void; label: string; disabled?: boolean }) {
  const [t, setT] = useState((value / 100).toFixed(2)), [edit, setEdit] = useState(false)
  useEffect(() => { if (!edit) setT((value / 100).toFixed(2)) }, [value, edit])
  const commit = () => { setEdit(false); const n = Math.round(parseFloat(t) * 100); if (Number.isFinite(n) && n >= 0 && n !== value) onSave(n); else setT((value / 100).toFixed(2)) }
  return <label className="money"><span className="sr">{label}, in crore</span><span aria-hidden="true">₹</span><input inputMode="decimal" value={t} disabled={disabled} onFocus={() => setEdit(true)} onChange={e => setT(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} /><span aria-hidden="true">Cr</span></label>
}
