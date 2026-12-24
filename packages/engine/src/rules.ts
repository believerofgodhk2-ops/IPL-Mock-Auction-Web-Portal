import type { AuctionState, PlayerInfo, TeamId } from './types.ts'

export const increment = (bid: number) => (bid < 100 ? 5 : bid < 200 ? 10 : bid < 500 ? 20 : 25)
export const requiredBid = (base: number, price: number, hasBid: boolean) => (hasBid ? price + increment(price) : base)
export const money = (lakh: number) => (lakh === 0 ? '₹0' : lakh >= 100 ? `₹${(lakh / 100).toFixed(2)} Cr` : `₹${lakh} lakh`)

/** Franchise-side limits. Returns null when the franchise can take the player at this price. */
export function cannotAfford(s: AuctionState, team: TeamId, p: PlayerInfo, price: number): string | null {
  const t = s.teams[team]
  if (t.slots <= 0) return `${team} has no open squad slot.`
  if (p.overseas && t.overseas <= 0) return `${team} has no overseas slot left.`
  if (price > t.purse) return `${team} has ${money(t.purse)} left, which is below ${money(price)}.`
  return null
}

/** mulberry32: small, seedable and the same on every platform. State lives in the auction, so replays match. */
export function nextRandom(s: { rng: number }): number {
  s.rng = (s.rng + 0x6d2b79f5) | 0
  let t = Math.imul(s.rng ^ (s.rng >>> 15), 1 | s.rng)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
/** Stable per-key noise in [0,1), used for each franchise's private opinion of a player. */
export function hash01(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13
  return (h >>> 0) / 4294967296
}
