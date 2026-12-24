import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
export type Claims = { k: 'seat'; r: string; p: string; v: number } | { k: 'invite'; r: string; team: string; v: number }
/** HMAC-signed tokens. The version inside is compared with the stored one, so bumping it revokes the token. */
export class Tokens {
  private secret: string
  constructor(secret: string) { this.secret = secret }
  private mac(b: string) { return createHmac('sha256', this.secret).update(b).digest('base64url') }
  sign(c: Claims) { const b = Buffer.from(JSON.stringify(c)).toString('base64url'); return `${b}.${this.mac(b)}` }
  verify(t: string): Claims | null {
    const [b, m, x] = String(t).split('.')
    if (!b || !m || x !== undefined) return null
    const want = Buffer.from(this.mac(b)), got = Buffer.from(m)
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null
    try { return JSON.parse(Buffer.from(b, 'base64url').toString()) } catch { return null }
  }
}
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O or 1/I
export const roomCode = () => [...randomBytes(6)].map(b => ALPHA[b % 32]).join('')
export const shortId = () => randomBytes(9).toString('base64url')
