import { briefing, decide, makeScout, needs, openPlans, targets, think, topGaps, type Scout } from './ai.ts'
import { cannotAfford, money, requiredBid } from './rules.ts'
import { ROLE_NAMES, TEAM_IDS, type Actor, type AuctionState, type Config, type Controller, type Franchise, type Intent, type LogKind, type Outcome, type PlayerInfo, type Result, type RoleCode, type TeamId } from './types.ts'

const RESULT_PAUSE = 4000
const no = (error: string): Outcome => ({ ok: false, error })
const ask = (error: string): Outcome => ({ ok: false, error, confirm: true })
const OK: Outcome = { ok: true }
const HOST_ONLY = 'Only the host can do that.'

export interface PoolDef { players: PlayerInfo[]; sets: string[]; teams: Record<TeamId, Franchise> }

/**
 * The one auction engine. Single player runs it in the browser, multiplayer runs it on the server, and clients
 * never compute an outcome. State is plain JSON; time only moves through advance(), so a seed replays exactly.
 */
export class Auction {
  readonly scout: Scout
  /** Called after each lot is resolved, for persistence. */
  onResult?: (r: Result) => void

  readonly pool: PoolDef
  s: AuctionState
  private wall: () => number

  constructor(pool: PoolDef, s: AuctionState, wall: () => number = Date.now) {
    this.pool = pool; this.s = s; this.wall = wall
    this.scout = makeScout(pool.players, pool.teams)
  }

  static create(pool: PoolDef, config: Config, controllers: Partial<Record<TeamId, Controller>>, wall: () => number = Date.now) {
    const order: Record<string, string[]> = {}
    for (const c of pool.sets) order[c] = []
    for (const p of pool.players) (order[p.set] ??= []).push(p.id)
    const idle: Controller = config.wisher ? 'none' : 'ai'
    const s: AuctionState = {
      v: 1, config, phase: 'lobby', paused: false, pauseReason: '', clock: 0, seq: 0, nav: 1, rng: config.seed | 0,
      sets: Object.keys(order).filter(c => order[c]!.length), order, setIdx: 0,
      players: Object.fromEntries(pool.players.map(p => [p.id, { status: 'pending', team: null, price: 0, lot: 0 }])),
      teams: Object.fromEntries(TEAM_IDS.map(id => { const f = pool.teams[id]; return [id, { purse: f.purse, startPurse: f.purse, slots: f.slots, overseas: f.overseas, controller: controllers[id] ?? idle, signings: [] }] })) as unknown as AuctionState['teams'],
      lot: null, resultLeft: 0, last: null, lotNo: 0,
      accel: { stage: 'none', nominations: {}, decisions: {}, list: [], cursor: 0, savedAt: 0, retry: [] },
      results: [], audit: [], log: [], logN: 0, plans: {}, missed: {}, startedWall: 0, endedWall: 0, quit: false,
    }
    return new Auction(pool, s, wall)
  }

  info(pid: string) { return this.scout.info[pid]! }
  needs(team: TeamId) { return needs(this.s, this.scout, team) }
  briefing(team: TeamId) { return briefing(this.s, this.scout, team) }
  nextPrice() { const l = this.s.lot; return l ? requiredBid(this.info(l.pid).base, l.price, !!l.leader) : 0 }

  /** Seat changes, including mid-lot: a franchise handed to the AI joins the current lot with a fresh plan. */
  setController(team: TeamId, c: Controller) {
    const s = this.s
    if (s.teams[team].controller === c) return
    s.teams[team].controller = c
    delete s.plans[team]
    if (c === 'ai' && s.phase === 'open' && s.lot) { const plan = openPlans(s, this.scout, this.info(s.lot.pid))[team]; if (plan) s.plans[team] = plan }
    this.log('info', `${team} is now ${c === 'human' ? 'played by a participant' : c === 'ai' ? 'played by the AI' : 'not bidding'}`, team)
  }
  pauseFor(reason: string) {
    const s = this.s
    if (s.paused || (s.phase !== 'open' && s.phase !== 'result')) return
    s.paused = true; s.pauseReason = reason; this.log('info', reason); this.audit('Auction', 'Paused', reason)
  }

  // ---- records ----
  private log(kind: LogKind, text: string, team?: TeamId) { this.s.log.push({ n: ++this.s.logN, kind, text, wall: this.wall(), ...(team && { team }) }); if (this.s.log.length > 4000) this.s.log.splice(0, 500) }
  audit(actor: string, action: string, detail = '') { this.s.audit.push({ n: this.s.audit.length + 1, wall: this.wall(), actor, action, detail }) }
  private host(a: Actor, action: string, detail = '') { this.audit(`Host (${a.name})`, action, detail); this.log('host', detail ? `${action}: ${detail}` : action) }

  // ---- clock ----
  /** Move auction time forward. Steps are capped so a slow tick cannot let an AI bid after zero. */
  advance(ms: number) {
    let left = ms
    while (left > 0) {
      const { phase, paused } = this.s
      if (paused || (phase !== 'open' && phase !== 'result')) return
      const dt = Math.min(left, 50)
      left -= dt; this.s.clock += dt
      if (phase === 'open') this.tickLot(dt)
      else if ((this.s.resultLeft -= dt) <= 0) this.openNext()
    }
  }
  private tickLot(dt: number) {
    const l = this.s.lot!
    l.remaining = Math.max(0, l.remaining - dt)
    if (l.remaining <= 0) return this.resolve(l.leader ? 'SOLD' : 'UNSOLD', l.leader, l.price, null)
    this.tickAi()
  }
  private tickAi() {
    const s = this.s, l = s.lot!
    let due: TeamId | null = null
    for (const id of TEAM_IDS) {
      const p = s.plans[id]
      if (!p || p.out || id === l.leader || s.teams[id].controller !== 'ai' || p.nextAt > s.clock) continue
      if (!due || p.nextAt < s.plans[due]!.nextAt) due = id
    }
    if (!due) return
    const plan = s.plans[due]!, price = this.nextPrice(), move = decide(s, this.scout, due, price)
    if (move.kind === 'bid') { plan.bids++; this.placeBid(due, price, 'ai', move.reason) }
    else if (move.kind === 'withdraw') this.log('ai', `${due} ${move.text}`, due)
    else if (!plan.out) { // hesitates, but never past the hammer
      plan.nextAt = Math.min(think(s, plan, price) + 2500, s.clock + Math.max(300, l.remaining - 1200))
      this.log('ai', `${due} hesitates at ${money(price)}`, due)
    }
  }

  // ---- bidding ----
  private placeBid(team: TeamId, price: number, by: 'human' | 'ai', reason?: string) {
    const s = this.s, l = s.lot!
    l.price = price; l.leader = team; l.remaining = l.total = s.config.seconds * 1000
    l.passed = l.passed.filter(t => t !== team)
    l.bids.push({ team, price, seq: ++s.seq, at: s.clock, wall: this.wall(), by, ...(reason && { reason }) })
    this.log('bid', reason ? `${team} bids ${money(price)}. ${reason}` : `${team} bids ${money(price)}`, team)
    for (const id of TEAM_IDS) { const p = s.plans[id]; if (p && !p.out && id !== team) p.nextAt = think(s, p, price) }
  }
  private bid(a: Actor, lotNo: number, price: number): Outcome {
    const s = this.s, l = s.lot
    if (!a.team) return no('You are not assigned to a franchise.')
    if (s.phase !== 'open' || !l) return no('Bidding is closed for this lot.')
    if (s.paused) return no('The auction is paused.')
    if (l.no !== lotNo) return no('That lot has closed. The next player is up.')
    if (l.remaining <= 0) return no('Time ran out before your bid arrived.')
    if (l.leader === a.team) return no('You already hold the highest bid.')
    const need = this.nextPrice()
    if (price !== need) return no(price < need ? `Another bid arrived first. The next bid is ${money(need)}.` : `The next valid bid is ${money(need)}.`)
    const why = cannotAfford(s, a.team, this.info(l.pid), price)
    if (why) return no(why)
    this.placeBid(a.team, price, 'human')
    return OK
  }
  private pass(a: Actor, lotNo: number): Outcome {
    const l = this.s.lot
    if (!a.team) return no('You are not assigned to a franchise.')
    if (this.s.phase !== 'open' || !l || l.no !== lotNo) return no('That lot has closed.')
    if (l.leader === a.team) return no('You hold the highest bid, so you cannot pass.')
    if (!l.passed.includes(a.team)) { l.passed.push(a.team); this.log('info', `${a.team} passes`, a.team) }
    return OK
  }

  // ---- lots ----
  private openLot(pid: string, round: 'main' | 'accel') {
    const s = this.s, p = this.info(pid), total = s.config.seconds * 1000
    s.phase = 'open'; s.nav++; s.last = null; s.resultLeft = 0
    s.players[pid]!.status = 'live'
    s.lot = { no: ++s.lotNo, pid, round, set: p.set, price: p.base, leader: null, bids: [], remaining: total, total, passed: [] }
    s.plans = openPlans(s, this.scout, p)
    this.log('info', `Lot ${s.lotNo}: ${p.name}, base ${money(p.base)}`)
  }
  private resolve(outcome: 'SOLD' | 'UNSOLD', team: TeamId | null, price: number, manual: Actor | null) {
    const s = this.s, l = s.lot!, p = this.info(l.pid), ps = s.players[l.pid]!
    if (s.phase !== 'open' || ps.status !== 'live') return // a lot resolves once
    const r: Result = { lot: l.no, pid: l.pid, name: p.name, set: p.set, round: l.round, outcome, team: outcome === 'SOLD' ? team : null, price: outcome === 'SOLD' ? price : 0, bids: l.bids, manual: !!manual, wall: this.wall() }
    ps.lot = l.no
    if (l.round === 'accel') ps.accelUsed = true
    const wanted = outcome === 'SOLD' ? TEAM_IDS.filter(t => t !== team && s.teams[t].controller === 'ai' && targets(s, this.scout, t, 3).concat(s.plans[t]!.bids ? l.pid : []).includes(l.pid)) : []
    if (outcome === 'SOLD' && team) {
      const t = s.teams[team], before = topGaps(this.needs(team))
      t.purse -= price; t.slots--; if (p.overseas) t.overseas--
      t.signings.push({ pid: l.pid, price, lot: l.no })
      ps.status = 'sold'; ps.team = team; ps.price = price
      this.log('sold', `SOLD: ${p.name} to ${team} for ${money(price)}${manual ? ' (host decision)' : ''}`, team)
      if (t.controller === 'ai') this.adjust(team, p, before)
      for (const w of wanted) this.switchTarget(w, p)
    } else {
      ps.status = 'unsold'
      this.log('unsold', `UNSOLD: ${p.name}${manual ? ' (host decision)' : ''}`)
    }
    if (manual) this.host(manual, `Manual ${outcome}`, `${p.name}${team && outcome === 'SOLD' ? ` to ${team} for ${money(price)}` : ''}`)
    else this.audit('Auction', outcome, `Lot ${l.no}, ${p.name}${r.team ? `, ${r.team}, ${money(price)}` : ''}`)
    s.results.push(r); s.last = r; s.phase = 'result'; s.resultLeft = RESULT_PAUSE; s.nav++
    this.onResult?.(r)
  }
  /** After a purchase: say how the franchise's priorities moved. */
  private adjust(team: TeamId, p: PlayerInfo, before: RoleCode[]) {
    const role = p.roles[0] as RoleCode, now = topGaps(this.needs(team))
    const miss = this.s.missed[team]; if (miss) delete miss[role]
    const next = now.filter(r => r !== role).slice(0, 2).map(r => ROLE_NAMES[r].toLowerCase())
    if (before.includes(role) && !now.includes(role)) this.log('ai', `${team}: ${ROLE_NAMES[role].toLowerCase()} covered.${next.length ? ` Focus moves to ${next.join(' and ')}` : ''}`, team)
    else if (next.length && now[0] !== before[0]) this.log('ai', `${team}: priority is now ${ROLE_NAMES[now[0]!].toLowerCase()}`, team)
  }
  private switchTarget(team: TeamId, p: PlayerInfo) {
    const role = p.roles[0] as RoleCode
    if (this.needs(team)[role] < 0.15) return
    ;(this.s.missed[team] ??= {})[role] = p.name
    const alt = targets(this.s, this.scout, team, 12).find(id => this.info(id).roles.includes(role))
    if (alt) this.log('ai', `${team} missed ${p.name}, now looking at ${this.info(alt).name}`, team)
  }
  private everyoneFull() { return TEAM_IDS.every(t => this.s.teams[t].controller === 'none' || this.s.teams[t].slots <= 0) }

  /** Put an unresolved live player back without marking an outcome. */
  private shelve(status: 'skipped' | 'pending' = 'skipped') {
    const s = this.s
    if (s.phase === 'open' && s.lot) { const ps = s.players[s.lot.pid]!; ps.status = status; ps.skips = (ps.skips ?? 0) + 1 }
    s.lot = null; s.plans = {}; s.last = null
  }
  /** First waiting player from the current set onward; the official order is the default. */
  private openNext(): void {
    const s = this.s
    if (this.everyoneFull()) return this.finish('All squads are full')
    if (s.accel.stage === 'live') return this.openNextAccel()
    for (let i = s.setIdx; i < s.sets.length; i++) {
      const pid = s.order[s.sets[i]!]!.find(id => s.players[id]!.status === 'pending')
      if (pid) { if (i !== s.setIdx) { s.setIdx = i; this.log('info', `Set ${s.sets[i]} begins`) } return this.openLot(pid, 'main') }
    }
    this.enterPrep()
    this.log('info', 'All sets complete. Nominate players for the acceleration round.')
  }
  private openNextAccel(): void {
    const a = this.s.accel
    while (a.cursor < a.list.length) {
      const pid = a.list[a.cursor++]!, ps = this.s.players[pid]!
      if (!ps.accelUsed && ps.status !== 'sold') return this.openLot(pid, 'accel')
    }
    const pid = a.retry.shift() // players the host skipped come back once, after the approved order
    if (pid) return this.s.players[pid]!.accelUsed ? this.openNextAccel() : this.openLot(pid, 'accel')
    this.finish('Acceleration round complete')
  }
  private finish(why: string) {
    const s = this.s
    this.shelve(); s.phase = 'ended'; s.nav++; s.endedWall = this.wall()
    if (s.accel.stage === 'live') s.accel.stage = 'done'
    this.log('info', `Auction complete. ${why}.`); this.audit('Auction', 'Ended', why)
  }

  // ---- acceleration round ----
  eligible(pid: string) { const p = this.s.players[pid]; return !!p && !p.accelUsed && (p.status === 'unsold' || p.status === 'pending' || p.status === 'skipped') }
  private enterPrep() {
    const s = this.s
    this.shelve(); s.phase = 'prep'; s.paused = false; s.nav++
    if (s.accel.stage === 'none') s.accel.stage = 'draft'
    for (const id of TEAM_IDS) {
      const t = s.teams[id]
      if (t.controller !== 'ai' || t.slots <= 0) continue
      const already = Object.values(s.accel.nominations).filter(v => v.includes(id)).length
      const want = Math.min(8, t.slots * 2 + 1)
      for (const pid of targets(s, this.scout, id, want).filter(p => this.eligible(p)).slice(0, Math.max(0, want - already))) this.addNomination(id, pid)
    }
  }
  private addNomination(team: TeamId, pid: string) {
    const list = (this.s.accel.nominations[pid] ??= [])
    if (list.includes(team)) return
    list.push(team); this.audit(team, 'Nomination', this.info(pid).name)
  }

  // ---- intents ----
  /** Every request, local or remote, goes through here with an authenticated actor. */
  act(a: Actor, i: Intent): Outcome {
    if (i.t === 'bid') return this.bid(a, i.lot, i.price)
    if (i.t === 'pass') return this.pass(a, i.lot)
    if (i.t === 'nominate' || i.t === 'unnominate') return this.nominate(a, i.pid, i.t === 'nominate')
    if (!a.host) return no(HOST_ONLY)
    const s = this.s, live = s.phase === 'open' || s.phase === 'result'
    if ('nav' in i && i.nav !== s.nav) return no('The auction moved on before that click arrived. Please check and try again.')
    if (s.phase === 'ended' && i.t !== 'reset') return no('The auction has ended.')
    switch (i.t) {
      case 'start':
        if (s.phase !== 'lobby') return no('The auction has already started.')
        if (!Object.values(s.teams).some(t => t.controller !== 'none')) return no('At least one franchise must be able to bid.')
        s.startedWall = this.wall(); this.host(a, 'Auction started'); this.openNext(); return OK
      case 'pause':
        if (!live) return no('There is nothing to pause.')
        if (s.paused) return no('Already paused.')
        s.paused = true; s.pauseReason = 'Paused by the host'; this.host(a, 'Paused'); return OK
      case 'resume':
        if (!s.paused) return no('The auction is already running.')
        s.paused = false; s.pauseReason = ''; this.host(a, 'Resumed'); return OK
      case 'speed':
        if (s.config.mode !== 'single') return no('Playback speed is available in single player only.')
        if (![1, 4, 15].includes(i.speed)) return no('Unknown speed.')
        s.config.speed = i.speed; return OK
      case 'seconds':
        if (![30, 15, 10, 5].includes(i.seconds)) return no('Choose 30, 15, 10 or 5 seconds.')
        s.config.seconds = i.seconds; this.host(a, 'Countdown', `${i.seconds} seconds from the next bid or lot`); return OK
      case 'purse': case 'purseAll': {
        if (!Number.isInteger(i.lakh) || i.lakh < 0 || i.lakh > 100_000) return no('Enter a purse between ₹0 and ₹1000 Cr.')
        const ids = i.t === 'purse' ? [i.team] : TEAM_IDS
        for (const id of ids) { const t = s.teams[id]; if (!t) return no('Unknown franchise.'); const l = s.lot; if (s.phase === 'open' && l?.leader === id && i.lakh < l.price) return no(`${id} is leading at ${money(l.price)}, so its purse cannot go below that.`) }
        for (const id of ids) { s.teams[id].purse = i.lakh; if (s.phase === 'lobby') s.teams[id].startPurse = i.lakh }
        this.host(a, 'Purse edit', `${i.t === 'purse' ? i.team : 'All franchises'} set to ${money(i.lakh)}`); return OK
      }
      case 'hammer':
        if (s.phase !== 'open') return no('There is no open lot.')
        if (!s.lot!.leader) return no('No bids yet. Use Manual unsold to close this lot.')
        this.audit(`Host (${a.name})`, 'Hammer', this.info(s.lot!.pid).name); s.paused = false
        this.resolve('SOLD', s.lot!.leader, s.lot!.price, null); return OK
      case 'sold': {
        if (s.phase !== 'open') return no('There is no open lot.')
        const p = this.info(s.lot!.pid)
        if (!s.teams[i.team]) return no('Choose a franchise.')
        if (!Number.isInteger(i.price) || i.price < p.base) return no(`The price must be at least the base price, ${money(p.base)}.`)
        const why = cannotAfford(s, i.team, p, i.price); if (why) return no(why)
        s.paused = false; this.resolve('SOLD', i.team, i.price, a); return OK
      }
      case 'unsold':
        if (s.phase !== 'open') return no('There is no open lot.')
        s.paused = false; this.resolve('UNSOLD', null, 0, a); return OK
      case 'reset': return this.reset(a, i.scope, !!i.confirm)
      case 'quit':
        if (s.phase === 'lobby') return no('The auction has not started.')
        if (!i.confirm) return ask('End the auction now? Completed results are kept, but no more players will be sold.')
        this.host(a, 'Auction ended by host'); s.quit = true; this.finish('Ended by the host'); return OK
      case 'nextPlayer': {
        if (!live) return no('There is no current player.')
        if (s.phase === 'open') {
          if (!i.confirm) return ask(`Skip ${this.info(s.lot!.pid).name}? Any bids on this lot are dropped and the player stays available.`)
          if (s.lot!.round === 'accel' && !(s.players[s.lot!.pid]!.skips! >= 2)) s.accel.retry.push(s.lot!.pid)
          this.host(a, 'Next player', `Skipped ${this.info(s.lot!.pid).name}`)
        }
        s.paused = false; this.shelve(); this.openNext(); return OK
      }
      case 'nextSet': {
        if (!live) return no('There is no current set.')
        if (s.accel.stage === 'live') return no('Sets are not used in the acceleration round.')
        if (s.phase === 'open' && !i.confirm) return ask('Leave this set? The open lot is dropped and remaining players stay available.')
        const code = s.sets[s.setIdx]!
        this.shelve()
        for (const id of s.order[code]!) if (s.players[id]!.status === 'pending') s.players[id]!.status = 'skipped'
        this.host(a, 'Next set', `Left ${code}`); s.paused = false
        if (s.setIdx < s.sets.length - 1) s.setIdx++
        this.openNext(); return OK
      }
      case 'selectSet': {
        const idx = s.sets.indexOf(i.set)
        if (idx < 0) return no('Unknown set.')
        if (s.phase === 'lobby') return no('Start the auction first.')
        if (s.accel.stage === 'live') return no('Sets are not used in the acceleration round.')
        const waiting = s.order[i.set]!.filter(id => ['pending', 'skipped'].includes(s.players[id]!.status))
        if (!waiting.length && !(s.phase === 'open' && s.lot!.set === i.set)) return no(`No players are left to auction in ${i.set}.`)
        if (s.phase === 'open' && !i.confirm) return ask(`Move to ${i.set}? The open lot is dropped and its player stays available.`)
        this.shelve(); s.setIdx = idx; s.paused = false
        for (const id of s.order[i.set]!) if (s.players[id]!.status === 'skipped') s.players[id]!.status = 'pending'
        if (s.accel.stage === 'final') s.accel.stage = 'draft'
        this.host(a, 'Set selected', i.set); this.openNext(); return OK
      }
      case 'selectPlayer': {
        if (!live) return no('Start the auction first.')
        const ps = s.players[i.pid]
        if (!ps) return no('Unknown player.')
        const accel = s.accel.stage === 'live'
        if (accel ? !s.accel.list.includes(i.pid) || ps.accelUsed : !['pending', 'skipped'].includes(ps.status)) return no('That player is not available to auction now.')
        if (ps.status === 'live') return no('That player is already on the block.')
        if (s.phase === 'open' && !i.confirm) return ask(`Bring up ${this.info(i.pid).name}? The open lot is dropped and its player stays available.`)
        if (accel && s.phase === 'open') s.accel.retry.push(s.lot!.pid)
        this.shelve(accel ? 'skipped' : 'pending'); s.paused = false
        if (!accel) s.setIdx = s.sets.indexOf(this.info(i.pid).set)
        this.host(a, 'Player selected', this.info(i.pid).name); this.openLot(i.pid, accel ? 'accel' : 'main'); return OK
      }
      case 'prep':
        if (!live) return no(s.phase === 'prep' ? 'Preparation is already open.' : 'Start the auction first.')
        if (s.accel.stage === 'live') return no('The acceleration round is already running.')
        if (!i.confirm) return ask('Go to acceleration round preparation? Regular sets stop and any open lot is dropped. Bidding does not start until you finalise a list.')
        this.host(a, 'Acceleration round preparation opened'); this.enterPrep(); return OK
      default: return this.accelAct(a, i)
    }
  }
  private nominate(a: Actor, pid: string, add: boolean): Outcome {
    const s = this.s, n = s.accel.nominations
    if (!a.team) return no('Only franchises can nominate.')
    if (s.phase === 'lobby' || s.phase === 'ended') return no('Nominations are not open.')
    if (s.accel.stage === 'final' || s.accel.stage === 'live') return no('The list is final. Nominations are closed.')
    if (!s.players[pid]) return no('Unknown player.')
    if (add) {
      if (s.players[pid]!.status === 'sold') return no('Sold players cannot be nominated.')
      if (!this.eligible(pid)) return no('That player is not eligible right now.')
      this.addNomination(a.team, pid)
    } else if (n[pid]?.includes(a.team)) {
      n[pid] = n[pid]!.filter(t => t !== a.team); if (!n[pid]!.length) { delete n[pid]; delete s.accel.decisions[pid] }
      this.audit(a.team, 'Nomination withdrawn', this.info(pid).name)
    }
    return OK
  }
  private accelAct(a: Actor, i: Intent): Outcome {
    const s = this.s, x = s.accel
    if (s.phase !== 'prep') return no('Open acceleration round preparation first.')
    if (i.t === 'reopen') {
      if (x.stage !== 'final') return no('The list is not final.')
      x.stage = 'draft'; this.host(a, 'Acceleration list reopened'); return OK
    }
    if (i.t === 'accelStart') {
      if (x.stage !== 'final') return no('Finalise the list before starting.')
      if (this.everyoneFull()) return no('Every squad is full.')
      x.stage = 'live'; x.cursor = 0; this.host(a, 'Acceleration round started', `${x.list.length} players`); this.openNextAccel(); return OK
    }
    if (x.stage !== 'draft') return no('The list is final. Reopen it to make changes.')
    const name = (pid: string) => this.info(pid)?.name ?? pid
    switch (i.t) {
      case 'accept': case 'reject':
        if (!x.nominations[i.pid]) return no('That player has not been nominated.')
        if (i.t === 'accept' && !this.eligible(i.pid)) return no('That player is no longer eligible.')
        x.decisions[i.pid] = i.t === 'accept' ? 'accepted' : 'rejected'
        x.list = x.list.filter(p => p !== i.pid); if (i.t === 'accept') x.list.push(i.pid)
        this.host(a, i.t === 'accept' ? 'Nomination accepted' : 'Nomination rejected', name(i.pid)); return OK
      case 'accelAdd': {
        if (!Array.isArray(i.pids) || !i.pids.length || i.pids.length > 1000) return no('Choose at least one player.')
        const add = [...new Set(i.pids)].filter(p => this.eligible(p) && !x.list.includes(p))
        if (!add.length) return no('Those players are already listed, sold or not eligible.')
        x.list.push(...add); for (const p of add) if (x.nominations[p]) x.decisions[p] = 'accepted'
        this.host(a, 'Added to acceleration list', add.length > 3 ? `${add.length} players` : add.map(name).join(', ')); return OK
      }
      case 'accelRemove':
        if (!x.list.includes(i.pid)) return no('That player is not on the list.')
        x.list = x.list.filter(p => p !== i.pid); delete x.decisions[i.pid]
        this.host(a, 'Removed from acceleration list', name(i.pid)); return OK
      case 'accelOrder':
        if (!Array.isArray(i.list) || i.list.length !== x.list.length || new Set(i.list).size !== x.list.length || !i.list.every(p => x.list.includes(p))) return no('The list changed while you were reordering. Try again.')
        x.list = [...i.list]; this.host(a, 'Acceleration list reordered'); return OK
      case 'accelSave': x.savedAt = this.wall(); this.host(a, 'Acceleration list saved', `${x.list.length} players`); return OK
      case 'finalise':
        x.list = x.list.filter(p => this.eligible(p))
        if (!x.list.length) return no('Add at least one player first.')
        if (!i.confirm) return ask(`Lock the final list of ${x.list.length} players?`)
        x.stage = 'final'; this.host(a, 'Acceleration list finalised', `${x.list.length} players: ${x.list.slice(0, 40).map(name).join(', ')}`); return OK
      default: return no('Unknown action.')
    }
  }
  private reset(a: Actor, scope: 'lot' | 'auction', confirm: boolean): Outcome {
    const s = this.s
    if (scope === 'auction') {
      if (!confirm) return ask('Restart the whole auction? Every sale, bid and signing is cleared and purses return to their starting values.')
      const keep = Object.fromEntries(TEAM_IDS.map(t => [t, s.teams[t].controller])) as Record<TeamId, Controller>
      const purses = TEAM_IDS.map(t => s.teams[t].startPurse), audit = s.audit, nav = s.nav, logN = s.logN
      this.s = Auction.create(this.pool, s.config, keep, this.wall).s
      Object.assign(this.s, { audit, nav: nav + 1, logN, lotNo: 0, seq: s.seq })
      TEAM_IDS.forEach((t, k) => { this.s.teams[t].purse = this.s.teams[t].startPurse = purses[k]! })
      this.host(a, 'Auction restarted'); return OK
    }
    if (s.phase !== 'open' && s.phase !== 'result') return no('There is no current lot to reset.')
    if (!confirm) return ask(s.phase === 'result' ? 'Undo this result and auction the player again?' : 'Clear all bids on this lot and restart its countdown?')
    const l = s.lot!, p = this.info(l.pid), ps = s.players[l.pid]!
    if (s.phase === 'result') {
      const r = s.results.at(-1)!
      r.voided = true
      if (r.team) { const t = s.teams[r.team]; t.purse += r.price; t.slots++; if (p.overseas) t.overseas++; t.signings.pop() }
      ps.team = null; ps.price = 0; ps.accelUsed = false
      this.onResult?.(r)
    }
    this.host(a, 'Lot reset', p.name); s.paused = false; this.openLot(l.pid, l.round); return OK
  }
}
