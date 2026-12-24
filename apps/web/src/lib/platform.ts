export const EMBED = import.meta.env.MODE === 'single'
const native = typeof window !== 'undefined' && ('Capacitor' in window || location.protocol === 'app:')
/** Web builds talk to their own origin. Native builds need VITE_SERVER_URL at build time. */
export const SERVER = (import.meta.env.VITE_SERVER_URL as string | undefined)?.replace(/\/+$/, '') ?? ''
export const MULTIPLAYER = !EMBED && (!native || !!SERVER)
export const wsUrl = () => (SERVER || location.origin).replace(/^http/, 'ws') + '/ws'

export async function api<T>(path: string, body?: object): Promise<T> {
  let r: Response
  try { r = await fetch(SERVER + path, body ? { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(body) } : undefined) } catch { throw new Error('The auction server could not be reached. Check your connection and try again.') }
  const j = await r.json().catch(() => ({ error: 'The auction server is not available here.' }))
  if (!r.ok) throw new Error(j.error ?? 'That did not work. Try again.')
  return j as T
}

/** IndexedDB key-value store for saved auctions; falls back to memory when storage is blocked. */
const mem = new Map<string, unknown>()
const db = () => new Promise<IDBDatabase>((ok, bad) => { const r = indexedDB.open('mock-auction', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error) })
export async function load<T>(k: string): Promise<T | undefined> {
  try { const d = await db(); return await new Promise((ok, bad) => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => ok(r.result as T); r.onerror = () => bad(r.error) }) } catch { return mem.get(k) as T | undefined }
}
export async function save(k: string, v: unknown) {
  mem.set(k, v)
  try { const d = await db(); await new Promise<void>((ok, bad) => { const t = d.transaction('kv', 'readwrite'); if (v === undefined) t.objectStore('kv').delete(k); else t.objectStore('kv').put(v, k); t.oncomplete = () => ok(); t.onerror = () => bad(t.error) }) } catch { /* memory copy still works for this visit */ }
}
export const pref = { get(k: string) { try { return localStorage.getItem(k) } catch { return null } }, set(k: string, v: string | null) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v) } catch { /* storage blocked */ } } }

export async function saveFile(name: string, data: Blob): Promise<void> {
  const file = new File([data], name, { type: data.type })
  if (native && navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }).catch(() => {}); return }
  const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
