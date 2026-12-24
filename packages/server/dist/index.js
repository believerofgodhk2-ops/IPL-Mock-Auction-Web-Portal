// src/index.ts
import { fileURLToPath } from "node:url";

// src/app.ts
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { extname, join, normalize, resolve } from "node:path";
import { timingSafeEqual as timingSafeEqual2, createHash } from "node:crypto";
import { WebSocketServer } from "ws";

// ../engine/src/types.ts
var ROLE_NAMES = { O: "Opener", M: "Middle order", F: "Finisher", K: "Wicketkeeper", A: "All-rounder", P: "Pace", S: "Spin" };
var ROLE_CODES = Object.keys(ROLE_NAMES);
var TEAM_IDS = ["CSK", "MI", "RCB", "KKR", "SRH", "RR", "DC", "PBKS", "GT", "LSG"];

// ../engine/src/rules.ts
var increment = (bid) => bid < 100 ? 5 : bid < 200 ? 10 : bid < 500 ? 20 : 25;
var requiredBid = (base, price, hasBid) => hasBid ? price + increment(price) : base;
var money = (lakh) => lakh === 0 ? "\u20B90" : lakh >= 100 ? `\u20B9${(lakh / 100).toFixed(2)} Cr` : `\u20B9${lakh} lakh`;
function cannotAfford(s, team, p, price) {
  const t = s.teams[team];
  if (t.slots <= 0) return `${team} has no open squad slot.`;
  if (p.overseas && t.overseas <= 0) return `${team} has no overseas slot left.`;
  if (price > t.purse) return `${team} has ${money(t.purse)} left, which is below ${money(price)}.`;
  return null;
}
function nextRandom(s) {
  s.rng = s.rng + 1831565813 | 0;
  let t = Math.imul(s.rng ^ s.rng >>> 15, 1 | s.rng);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}
function hash01(key) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

// ../engine/src/ai.ts
var TARGET = { O: 2.5, M: 2.5, F: 1.9, K: 1.6, A: 2.6, P: 4.6, S: 2.1 };
function makeScout(players, teams) {
  const vals = players.map((p) => p.est).sort((a, b) => a - b);
  const pct = {};
  for (const p of players) {
    let lo = 0, hi = vals.length;
    while (lo < hi) {
      const m = lo + hi >> 1;
      if (vals[m] <= p.est) lo = m + 1;
      else hi = m;
    }
    pct[p.id] = vals.length ? lo / vals.length : 0.5;
  }
  return { info: Object.fromEntries(players.map((p) => [p.id, p])), teams, pct, median: vals[vals.length >> 1] ?? 30 };
}
var rating = (sc, pid) => 2.5 + 6 * (sc.pct[pid] ?? 0.5) ** 2;
var contribution = (roles, r, out) => {
  const w = Math.max(0, (r - 2.5) / 6);
  [...roles].forEach((c, i) => {
    if (c in out) out[c] += i === 0 ? w : w * 0.45;
  });
};
function needs(s, sc, team) {
  const have = Object.fromEntries(ROLE_CODES.map((r) => [r, 0]));
  const f = sc.teams[team];
  for (const p of f.retained) contribution(p.roles, p.rating, have);
  for (const g of s.teams[team].signings) contribution(sc.info[g.pid].roles, Math.max(5, rating(sc, g.pid)), have);
  const out = {};
  for (const r of ROLE_CODES) {
    const gap = Math.max(0, TARGET[r] * (f.boost[r] ?? 1) - have[r]) / TARGET[r];
    out[r] = Math.min(1, gap);
  }
  return out;
}
var topGaps = (n, min = 0.15) => ROLE_CODES.filter((r) => n[r] >= min).sort((a, b) => n[b] - n[a]);
var available = (s) => Object.keys(s.players).filter((id2) => s.players[id2].status !== "sold" && s.players[id2].status !== "live");
function targets(s, sc, team, limit = 6) {
  const n = needs(s, sc, team), t = s.teams[team];
  if (t.slots <= 0) return [];
  return available(s).filter((id2) => {
    const p = sc.info[id2];
    return p.base <= t.purse && (!p.overseas || t.overseas > 0);
  }).map((id2) => {
    const p = sc.info[id2];
    const need = fit(p, n);
    return { id: id2, v: need * (0.3 + sc.pct[id2]) * (p.goa === team ? 1.5 : 1) * (0.9 + 0.2 * hash01(s.config.seed + team + id2)) };
  }).filter((x) => x.v > 0.08).sort((a, b) => b.v - a.v).slice(0, limit).map((x) => x.id);
}
var fit = (p, n) => {
  const [a, ...rest] = [...p.roles];
  return Math.min(1, (n[a] ?? 0) + 0.25 * rest.reduce((m, r) => Math.max(m, n[r] ?? 0), 0));
};
function briefing(s, sc, team) {
  const n = needs(s, sc, team), gaps = topGaps(n);
  const sum = gaps.reduce((a, r) => a + n[r], 0) || 1;
  return {
    strengths: ROLE_CODES.filter((r) => n[r] < 0.08),
    gaps,
    style: sc.teams[team].style,
    targets: targets(s, sc, team),
    needs: n,
    allocation: gaps.map((role) => ({ role, lakh: Math.round(s.teams[team].purse * n[role] / sum / 5) * 5 }))
  };
}
function planFor(s, sc, team, p) {
  const t = s.teams[team], f = sc.teams[team], n = needs(s, sc, team), need = fit(p, n), primary = p.roles[0];
  if (cannotAfford(s, team, p, p.base)) return { max: 0, reason: "No purse, slot or overseas place" };
  const q = sc.pct[p.id], noise = hash01(`${s.config.seed}|${team}|${p.id}`), role = ROLE_NAMES[primary].toLowerCase();
  const pool = available(s);
  const affordable = pool.filter((id2) => sc.info[id2].base <= t.purse && (!sc.info[id2].overseas || t.overseas > 0));
  const pressure = Math.min(1, t.slots * 7 / Math.max(1, affordable.length + 1));
  const bigAhead = affordable.filter((id2) => s.players[id2].status === "pending" && sc.pct[id2] > 0.94 && fit(sc.info[id2], n) > 0.3).length;
  const perSlot = t.purse / t.slots;
  if (q < 0.94 && s.accel.stage !== "live" && t.slots <= Math.min(bigAhead, Math.floor(t.purse / (sc.median * 30)))) return { max: 0, reason: "Holding places for bigger targets" };
  if (need < 0.15) {
    const depth = pressure > 0.35 && noise < 0.3 + pressure * 0.4 && p.base <= sc.median * 2;
    return depth ? { max: p.base, reason: `Depth signing at base price` } : { max: 0, reason: `${ROLE_NAMES[primary]} already covered` };
  }
  const alts = affordable.filter((id2) => sc.info[id2].roles[0] === primary && sc.info[id2].est >= p.est * 0.75).length;
  const missed = s.missed[team]?.[primary];
  let v = p.est * (0.62 + 0.42 * need) * (0.78 + 0.4 * noise) * f.persona.aggression;
  if (q > 0.93) v *= f.persona.star;
  if ((p.age ?? 27) <= 23) v *= f.persona.youth;
  if (p.goa === team) v *= 1.16;
  if (missed) v *= 1.12;
  v *= alts <= 2 ? 1.14 : alts > 25 ? 0.94 : 1;
  v *= 1 + Math.min(0.35, Math.max(0, perSlot / (sc.median * 12) - 1) * 0.25);
  const others = topGaps(n, 0.3).filter((r) => r !== primary).slice(0, Math.max(0, t.slots - 1));
  const reserve = (t.slots - 1) * sc.median + others.reduce((a, r) => a + t.purse * 0.07 * n[r], 0);
  const share = n[primary] / Math.max(0.01, ROLE_CODES.reduce((a, r) => a + n[r], 0));
  const alloc = Math.max(t.purse * Math.min(0.85, share * 2.6), p.base);
  let max = Math.min(v, t.purse - reserve, alloc);
  if (max < p.base && p.base <= t.purse) {
    const keen = need * 0.35 + q * 0.12 + pressure * 0.55;
    max = noise < keen && (p.base <= sc.median * 1.5 || need > 0.4) ? p.base : 0;
  }
  const reason = max <= p.base * 1.05 ? "Depth signing at base price" : missed ? `Replacement after missing ${missed}` : alts <= 2 ? `Scarce ${role} fit, few alternatives left` : need > 0.4 ? `Needs ${role}` : "Squad-balancing purchase";
  return { max: Math.floor(max), reason };
}
function openPlans(s, sc, p) {
  const plans = {};
  for (const id2 of Object.keys(s.teams)) {
    if (s.teams[id2].controller !== "ai") continue;
    const { max, reason } = planFor(s, sc, id2, p);
    plans[id2] = { max, reason, nextAt: s.clock + 1200 + nextRandom(s) * 7e3, out: max < p.base, held: 0, bids: 0 };
  }
  return plans;
}
function think(s, plan, price) {
  const k = Math.min(1, s.lot.total / 3e4), near = price / Math.max(1, plan.max);
  return s.clock + (700 + nextRandom(s) * (near > 0.8 ? 6500 : 2400)) * k;
}
function decide(s, sc, team, price) {
  const plan = s.plans[team], lot = s.lot, p = sc.info[lot.pid];
  const rival = lot.leader, rivalBids = rival ? lot.bids.filter((b) => b.team === rival).length : 0;
  if (rivalBids === 5 && plan.held < 3) {
    const star = sc.teams[team].persona.star;
    plan.held = 3;
    plan.max = Math.min(s.teams[team].purse, Math.floor(plan.max * (star > 1.1 ? 1.07 : 0.95)));
  }
  const blocked = cannotAfford(s, team, p, price);
  if (price > plan.max || blocked) {
    plan.out = true;
    if (!plan.bids) return { kind: "wait" };
    return { kind: "withdraw", text: blocked ? `steps back: ${blocked}` : `steps back at ${money(price)}, above its ${money(plan.max)} ceiling` };
  }
  if (price > plan.max * 0.85 && plan.held < 1 && nextRandom(s) < 0.5) {
    plan.held = 1;
    return { kind: "wait" };
  }
  return { kind: "bid", reason: plan.reason };
}

// ../engine/src/engine.ts
var RESULT_PAUSE = 4e3;
var no = (error) => ({ ok: false, error });
var ask = (error) => ({ ok: false, error, confirm: true });
var OK = { ok: true };
var HOST_ONLY = "Only the host can do that.";
var Auction = class _Auction {
  scout;
  /** Called after each lot is resolved, for persistence. */
  onResult;
  pool;
  s;
  wall;
  constructor(pool, s, wall = Date.now) {
    this.pool = pool;
    this.s = s;
    this.wall = wall;
    this.scout = makeScout(pool.players, pool.teams);
  }
  static create(pool, config, controllers, wall = Date.now) {
    const order = {};
    for (const c of pool.sets) order[c] = [];
    for (const p of pool.players) (order[p.set] ??= []).push(p.id);
    const idle = config.wisher ? "none" : "ai";
    const s = {
      v: 1,
      config,
      phase: "lobby",
      paused: false,
      pauseReason: "",
      clock: 0,
      seq: 0,
      nav: 1,
      rng: config.seed | 0,
      sets: Object.keys(order).filter((c) => order[c].length),
      order,
      setIdx: 0,
      players: Object.fromEntries(pool.players.map((p) => [p.id, { status: "pending", team: null, price: 0, lot: 0 }])),
      teams: Object.fromEntries(TEAM_IDS.map((id2) => {
        const f = pool.teams[id2];
        return [id2, { purse: f.purse, startPurse: f.purse, slots: f.slots, overseas: f.overseas, controller: controllers[id2] ?? idle, signings: [] }];
      })),
      lot: null,
      resultLeft: 0,
      last: null,
      lotNo: 0,
      accel: { stage: "none", nominations: {}, decisions: {}, list: [], cursor: 0, savedAt: 0, retry: [] },
      results: [],
      audit: [],
      log: [],
      logN: 0,
      plans: {},
      missed: {},
      startedWall: 0,
      endedWall: 0,
      quit: false
    };
    return new _Auction(pool, s, wall);
  }
  info(pid) {
    return this.scout.info[pid];
  }
  needs(team) {
    return needs(this.s, this.scout, team);
  }
  briefing(team) {
    return briefing(this.s, this.scout, team);
  }
  nextPrice() {
    const l = this.s.lot;
    return l ? requiredBid(this.info(l.pid).base, l.price, !!l.leader) : 0;
  }
  /** Seat changes, including mid-lot: a franchise handed to the AI joins the current lot with a fresh plan. */
  setController(team, c) {
    const s = this.s;
    if (s.teams[team].controller === c) return;
    s.teams[team].controller = c;
    delete s.plans[team];
    if (c === "ai" && s.phase === "open" && s.lot) {
      const plan = openPlans(s, this.scout, this.info(s.lot.pid))[team];
      if (plan) s.plans[team] = plan;
    }
    this.log("info", `${team} is now ${c === "human" ? "played by a participant" : c === "ai" ? "played by the AI" : "not bidding"}`, team);
  }
  pauseFor(reason) {
    const s = this.s;
    if (s.paused || s.phase !== "open" && s.phase !== "result") return;
    s.paused = true;
    s.pauseReason = reason;
    this.log("info", reason);
    this.audit("Auction", "Paused", reason);
  }
  // ---- records ----
  log(kind, text, team) {
    this.s.log.push({ n: ++this.s.logN, kind, text, wall: this.wall(), ...team && { team } });
    if (this.s.log.length > 4e3) this.s.log.splice(0, 500);
  }
  audit(actor, action, detail = "") {
    this.s.audit.push({ n: this.s.audit.length + 1, wall: this.wall(), actor, action, detail });
  }
  host(a, action, detail = "") {
    this.audit(`Host (${a.name})`, action, detail);
    this.log("host", detail ? `${action}: ${detail}` : action);
  }
  // ---- clock ----
  /** Move auction time forward. Steps are capped so a slow tick cannot let an AI bid after zero. */
  advance(ms) {
    let left = ms;
    while (left > 0) {
      const { phase, paused } = this.s;
      if (paused || phase !== "open" && phase !== "result") return;
      const dt = Math.min(left, 50);
      left -= dt;
      this.s.clock += dt;
      if (phase === "open") this.tickLot(dt);
      else if ((this.s.resultLeft -= dt) <= 0) this.openNext();
    }
  }
  tickLot(dt) {
    const l = this.s.lot;
    l.remaining = Math.max(0, l.remaining - dt);
    if (l.remaining <= 0) return this.resolve(l.leader ? "SOLD" : "UNSOLD", l.leader, l.price, null);
    this.tickAi();
  }
  tickAi() {
    const s = this.s, l = s.lot;
    let due = null;
    for (const id2 of TEAM_IDS) {
      const p = s.plans[id2];
      if (!p || p.out || id2 === l.leader || s.teams[id2].controller !== "ai" || p.nextAt > s.clock) continue;
      if (!due || p.nextAt < s.plans[due].nextAt) due = id2;
    }
    if (!due) return;
    const plan = s.plans[due], price = this.nextPrice(), move = decide(s, this.scout, due, price);
    if (move.kind === "bid") {
      plan.bids++;
      this.placeBid(due, price, "ai", move.reason);
    } else if (move.kind === "withdraw") this.log("ai", `${due} ${move.text}`, due);
    else if (!plan.out) {
      plan.nextAt = Math.min(think(s, plan, price) + 2500, s.clock + Math.max(300, l.remaining - 1200));
      this.log("ai", `${due} hesitates at ${money(price)}`, due);
    }
  }
  // ---- bidding ----
  placeBid(team, price, by, reason) {
    const s = this.s, l = s.lot;
    l.price = price;
    l.leader = team;
    l.remaining = l.total = s.config.seconds * 1e3;
    l.passed = l.passed.filter((t) => t !== team);
    l.bids.push({ team, price, seq: ++s.seq, at: s.clock, wall: this.wall(), by, ...reason && { reason } });
    this.log("bid", reason ? `${team} bids ${money(price)}. ${reason}` : `${team} bids ${money(price)}`, team);
    for (const id2 of TEAM_IDS) {
      const p = s.plans[id2];
      if (p && !p.out && id2 !== team) p.nextAt = think(s, p, price);
    }
  }
  bid(a, lotNo, price) {
    const s = this.s, l = s.lot;
    if (!a.team) return no("You are not assigned to a franchise.");
    if (s.phase !== "open" || !l) return no("Bidding is closed for this lot.");
    if (s.paused) return no("The auction is paused.");
    if (l.no !== lotNo) return no("That lot has closed. The next player is up.");
    if (l.remaining <= 0) return no("Time ran out before your bid arrived.");
    if (l.leader === a.team) return no("You already hold the highest bid.");
    const need = this.nextPrice();
    if (price !== need) return no(price < need ? `Another bid arrived first. The next bid is ${money(need)}.` : `The next valid bid is ${money(need)}.`);
    const why = cannotAfford(s, a.team, this.info(l.pid), price);
    if (why) return no(why);
    this.placeBid(a.team, price, "human");
    return OK;
  }
  pass(a, lotNo) {
    const l = this.s.lot;
    if (!a.team) return no("You are not assigned to a franchise.");
    if (this.s.phase !== "open" || !l || l.no !== lotNo) return no("That lot has closed.");
    if (l.leader === a.team) return no("You hold the highest bid, so you cannot pass.");
    if (!l.passed.includes(a.team)) {
      l.passed.push(a.team);
      this.log("info", `${a.team} passes`, a.team);
    }
    return OK;
  }
  // ---- lots ----
  openLot(pid, round) {
    const s = this.s, p = this.info(pid), total = s.config.seconds * 1e3;
    s.phase = "open";
    s.nav++;
    s.last = null;
    s.resultLeft = 0;
    s.players[pid].status = "live";
    s.lot = { no: ++s.lotNo, pid, round, set: p.set, price: p.base, leader: null, bids: [], remaining: total, total, passed: [] };
    s.plans = openPlans(s, this.scout, p);
    this.log("info", `Lot ${s.lotNo}: ${p.name}, base ${money(p.base)}`);
  }
  resolve(outcome, team, price, manual) {
    const s = this.s, l = s.lot, p = this.info(l.pid), ps = s.players[l.pid];
    if (s.phase !== "open" || ps.status !== "live") return;
    const r = { lot: l.no, pid: l.pid, name: p.name, set: p.set, round: l.round, outcome, team: outcome === "SOLD" ? team : null, price: outcome === "SOLD" ? price : 0, bids: l.bids, manual: !!manual, wall: this.wall() };
    ps.lot = l.no;
    if (l.round === "accel") ps.accelUsed = true;
    const wanted = outcome === "SOLD" ? TEAM_IDS.filter((t) => t !== team && s.teams[t].controller === "ai" && targets(s, this.scout, t, 3).concat(s.plans[t].bids ? l.pid : []).includes(l.pid)) : [];
    if (outcome === "SOLD" && team) {
      const t = s.teams[team], before = topGaps(this.needs(team));
      t.purse -= price;
      t.slots--;
      if (p.overseas) t.overseas--;
      t.signings.push({ pid: l.pid, price, lot: l.no });
      ps.status = "sold";
      ps.team = team;
      ps.price = price;
      this.log("sold", `SOLD: ${p.name} to ${team} for ${money(price)}${manual ? " (host decision)" : ""}`, team);
      if (t.controller === "ai") this.adjust(team, p, before);
      for (const w of wanted) this.switchTarget(w, p);
    } else {
      ps.status = "unsold";
      this.log("unsold", `UNSOLD: ${p.name}${manual ? " (host decision)" : ""}`);
    }
    if (manual) this.host(manual, `Manual ${outcome}`, `${p.name}${team && outcome === "SOLD" ? ` to ${team} for ${money(price)}` : ""}`);
    else this.audit("Auction", outcome, `Lot ${l.no}, ${p.name}${r.team ? `, ${r.team}, ${money(price)}` : ""}`);
    s.results.push(r);
    s.last = r;
    s.phase = "result";
    s.resultLeft = RESULT_PAUSE;
    s.nav++;
    this.onResult?.(r);
  }
  /** After a purchase: say how the franchise's priorities moved. */
  adjust(team, p, before) {
    const role = p.roles[0], now2 = topGaps(this.needs(team));
    const miss = this.s.missed[team];
    if (miss) delete miss[role];
    const next = now2.filter((r) => r !== role).slice(0, 2).map((r) => ROLE_NAMES[r].toLowerCase());
    if (before.includes(role) && !now2.includes(role)) this.log("ai", `${team}: ${ROLE_NAMES[role].toLowerCase()} covered.${next.length ? ` Focus moves to ${next.join(" and ")}` : ""}`, team);
    else if (next.length && now2[0] !== before[0]) this.log("ai", `${team}: priority is now ${ROLE_NAMES[now2[0]].toLowerCase()}`, team);
  }
  switchTarget(team, p) {
    const role = p.roles[0];
    if (this.needs(team)[role] < 0.15) return;
    (this.s.missed[team] ??= {})[role] = p.name;
    const alt = targets(this.s, this.scout, team, 12).find((id2) => this.info(id2).roles.includes(role));
    if (alt) this.log("ai", `${team} missed ${p.name}, now looking at ${this.info(alt).name}`, team);
  }
  everyoneFull() {
    return TEAM_IDS.every((t) => this.s.teams[t].controller === "none" || this.s.teams[t].slots <= 0);
  }
  /** Put an unresolved live player back without marking an outcome. */
  shelve(status = "skipped") {
    const s = this.s;
    if (s.phase === "open" && s.lot) {
      const ps = s.players[s.lot.pid];
      ps.status = status;
      ps.skips = (ps.skips ?? 0) + 1;
    }
    s.lot = null;
    s.plans = {};
    s.last = null;
  }
  /** First waiting player from the current set onward; the official order is the default. */
  openNext() {
    const s = this.s;
    if (this.everyoneFull()) return this.finish("All squads are full");
    if (s.accel.stage === "live") return this.openNextAccel();
    for (let i = s.setIdx; i < s.sets.length; i++) {
      const pid = s.order[s.sets[i]].find((id2) => s.players[id2].status === "pending");
      if (pid) {
        if (i !== s.setIdx) {
          s.setIdx = i;
          this.log("info", `Set ${s.sets[i]} begins`);
        }
        return this.openLot(pid, "main");
      }
    }
    this.enterPrep();
    this.log("info", "All sets complete. Nominate players for the acceleration round.");
  }
  openNextAccel() {
    const a = this.s.accel;
    while (a.cursor < a.list.length) {
      const pid2 = a.list[a.cursor++], ps = this.s.players[pid2];
      if (!ps.accelUsed && ps.status !== "sold") return this.openLot(pid2, "accel");
    }
    const pid = a.retry.shift();
    if (pid) return this.s.players[pid].accelUsed ? this.openNextAccel() : this.openLot(pid, "accel");
    this.finish("Acceleration round complete");
  }
  finish(why) {
    const s = this.s;
    this.shelve();
    s.phase = "ended";
    s.nav++;
    s.endedWall = this.wall();
    if (s.accel.stage === "live") s.accel.stage = "done";
    this.log("info", `Auction complete. ${why}.`);
    this.audit("Auction", "Ended", why);
  }
  // ---- acceleration round ----
  eligible(pid) {
    const p = this.s.players[pid];
    return !!p && !p.accelUsed && (p.status === "unsold" || p.status === "pending" || p.status === "skipped");
  }
  enterPrep() {
    const s = this.s;
    this.shelve();
    s.phase = "prep";
    s.paused = false;
    s.nav++;
    if (s.accel.stage === "none") s.accel.stage = "draft";
    for (const id2 of TEAM_IDS) {
      const t = s.teams[id2];
      if (t.controller !== "ai" || t.slots <= 0) continue;
      const already = Object.values(s.accel.nominations).filter((v) => v.includes(id2)).length;
      const want = Math.min(8, t.slots * 2 + 1);
      for (const pid of targets(s, this.scout, id2, want).filter((p) => this.eligible(p)).slice(0, Math.max(0, want - already))) this.addNomination(id2, pid);
    }
  }
  addNomination(team, pid) {
    const list = this.s.accel.nominations[pid] ??= [];
    if (list.includes(team)) return;
    list.push(team);
    this.audit(team, "Nomination", this.info(pid).name);
  }
  // ---- intents ----
  /** Every request, local or remote, goes through here with an authenticated actor. */
  act(a, i) {
    if (i.t === "bid") return this.bid(a, i.lot, i.price);
    if (i.t === "pass") return this.pass(a, i.lot);
    if (i.t === "nominate" || i.t === "unnominate") return this.nominate(a, i.pid, i.t === "nominate");
    if (!a.host) return no(HOST_ONLY);
    const s = this.s, live = s.phase === "open" || s.phase === "result";
    if ("nav" in i && i.nav !== s.nav) return no("The auction moved on before that click arrived. Please check and try again.");
    if (s.phase === "ended" && i.t !== "reset") return no("The auction has ended.");
    switch (i.t) {
      case "start":
        if (s.phase !== "lobby") return no("The auction has already started.");
        if (!Object.values(s.teams).some((t) => t.controller !== "none")) return no("At least one franchise must be able to bid.");
        s.startedWall = this.wall();
        this.host(a, "Auction started");
        this.openNext();
        return OK;
      case "pause":
        if (!live) return no("There is nothing to pause.");
        if (s.paused) return no("Already paused.");
        s.paused = true;
        s.pauseReason = "Paused by the host";
        this.host(a, "Paused");
        return OK;
      case "resume":
        if (!s.paused) return no("The auction is already running.");
        s.paused = false;
        s.pauseReason = "";
        this.host(a, "Resumed");
        return OK;
      case "speed":
        if (s.config.mode !== "single") return no("Playback speed is available in single player only.");
        if (![1, 4, 15].includes(i.speed)) return no("Unknown speed.");
        s.config.speed = i.speed;
        return OK;
      case "seconds":
        if (![30, 15, 10, 5].includes(i.seconds)) return no("Choose 30, 15, 10 or 5 seconds.");
        s.config.seconds = i.seconds;
        this.host(a, "Countdown", `${i.seconds} seconds from the next bid or lot`);
        return OK;
      case "purse":
      case "purseAll": {
        if (!Number.isInteger(i.lakh) || i.lakh < 0 || i.lakh > 1e5) return no("Enter a purse between \u20B90 and \u20B91000 Cr.");
        const ids2 = i.t === "purse" ? [i.team] : TEAM_IDS;
        for (const id2 of ids2) {
          const t = s.teams[id2];
          if (!t) return no("Unknown franchise.");
          const l = s.lot;
          if (s.phase === "open" && l?.leader === id2 && i.lakh < l.price) return no(`${id2} is leading at ${money(l.price)}, so its purse cannot go below that.`);
        }
        for (const id2 of ids2) {
          s.teams[id2].purse = i.lakh;
          if (s.phase === "lobby") s.teams[id2].startPurse = i.lakh;
        }
        this.host(a, "Purse edit", `${i.t === "purse" ? i.team : "All franchises"} set to ${money(i.lakh)}`);
        return OK;
      }
      case "hammer":
        if (s.phase !== "open") return no("There is no open lot.");
        if (!s.lot.leader) return no("No bids yet. Use Manual unsold to close this lot.");
        this.audit(`Host (${a.name})`, "Hammer", this.info(s.lot.pid).name);
        s.paused = false;
        this.resolve("SOLD", s.lot.leader, s.lot.price, null);
        return OK;
      case "sold": {
        if (s.phase !== "open") return no("There is no open lot.");
        const p = this.info(s.lot.pid);
        if (!s.teams[i.team]) return no("Choose a franchise.");
        if (!Number.isInteger(i.price) || i.price < p.base) return no(`The price must be at least the base price, ${money(p.base)}.`);
        const why = cannotAfford(s, i.team, p, i.price);
        if (why) return no(why);
        s.paused = false;
        this.resolve("SOLD", i.team, i.price, a);
        return OK;
      }
      case "unsold":
        if (s.phase !== "open") return no("There is no open lot.");
        s.paused = false;
        this.resolve("UNSOLD", null, 0, a);
        return OK;
      case "reset":
        return this.reset(a, i.scope, !!i.confirm);
      case "quit":
        if (s.phase === "lobby") return no("The auction has not started.");
        if (!i.confirm) return ask("End the auction now? Completed results are kept, but no more players will be sold.");
        this.host(a, "Auction ended by host");
        s.quit = true;
        this.finish("Ended by the host");
        return OK;
      case "nextPlayer": {
        if (!live) return no("There is no current player.");
        if (s.phase === "open") {
          if (!i.confirm) return ask(`Skip ${this.info(s.lot.pid).name}? Any bids on this lot are dropped and the player stays available.`);
          if (s.lot.round === "accel" && !(s.players[s.lot.pid].skips >= 2)) s.accel.retry.push(s.lot.pid);
          this.host(a, "Next player", `Skipped ${this.info(s.lot.pid).name}`);
        }
        s.paused = false;
        this.shelve();
        this.openNext();
        return OK;
      }
      case "nextSet": {
        if (!live) return no("There is no current set.");
        if (s.accel.stage === "live") return no("Sets are not used in the acceleration round.");
        if (s.phase === "open" && !i.confirm) return ask("Leave this set? The open lot is dropped and remaining players stay available.");
        const code = s.sets[s.setIdx];
        this.shelve();
        for (const id2 of s.order[code]) if (s.players[id2].status === "pending") s.players[id2].status = "skipped";
        this.host(a, "Next set", `Left ${code}`);
        s.paused = false;
        if (s.setIdx < s.sets.length - 1) s.setIdx++;
        this.openNext();
        return OK;
      }
      case "selectSet": {
        const idx = s.sets.indexOf(i.set);
        if (idx < 0) return no("Unknown set.");
        if (s.phase === "lobby") return no("Start the auction first.");
        if (s.accel.stage === "live") return no("Sets are not used in the acceleration round.");
        const waiting = s.order[i.set].filter((id2) => ["pending", "skipped"].includes(s.players[id2].status));
        if (!waiting.length && !(s.phase === "open" && s.lot.set === i.set)) return no(`No players are left to auction in ${i.set}.`);
        if (s.phase === "open" && !i.confirm) return ask(`Move to ${i.set}? The open lot is dropped and its player stays available.`);
        this.shelve();
        s.setIdx = idx;
        s.paused = false;
        for (const id2 of s.order[i.set]) if (s.players[id2].status === "skipped") s.players[id2].status = "pending";
        if (s.accel.stage === "final") s.accel.stage = "draft";
        this.host(a, "Set selected", i.set);
        this.openNext();
        return OK;
      }
      case "selectPlayer": {
        if (!live) return no("Start the auction first.");
        const ps = s.players[i.pid];
        if (!ps) return no("Unknown player.");
        const accel = s.accel.stage === "live";
        if (accel ? !s.accel.list.includes(i.pid) || ps.accelUsed : !["pending", "skipped"].includes(ps.status)) return no("That player is not available to auction now.");
        if (ps.status === "live") return no("That player is already on the block.");
        if (s.phase === "open" && !i.confirm) return ask(`Bring up ${this.info(i.pid).name}? The open lot is dropped and its player stays available.`);
        if (accel && s.phase === "open") s.accel.retry.push(s.lot.pid);
        this.shelve(accel ? "skipped" : "pending");
        s.paused = false;
        if (!accel) s.setIdx = s.sets.indexOf(this.info(i.pid).set);
        this.host(a, "Player selected", this.info(i.pid).name);
        this.openLot(i.pid, accel ? "accel" : "main");
        return OK;
      }
      case "prep":
        if (!live) return no(s.phase === "prep" ? "Preparation is already open." : "Start the auction first.");
        if (s.accel.stage === "live") return no("The acceleration round is already running.");
        if (!i.confirm) return ask("Go to acceleration round preparation? Regular sets stop and any open lot is dropped. Bidding does not start until you finalise a list.");
        this.host(a, "Acceleration round preparation opened");
        this.enterPrep();
        return OK;
      default:
        return this.accelAct(a, i);
    }
  }
  nominate(a, pid, add) {
    const s = this.s, n = s.accel.nominations;
    if (!a.team) return no("Only franchises can nominate.");
    if (s.phase === "lobby" || s.phase === "ended") return no("Nominations are not open.");
    if (s.accel.stage === "final" || s.accel.stage === "live") return no("The list is final. Nominations are closed.");
    if (!s.players[pid]) return no("Unknown player.");
    if (add) {
      if (s.players[pid].status === "sold") return no("Sold players cannot be nominated.");
      if (!this.eligible(pid)) return no("That player is not eligible right now.");
      this.addNomination(a.team, pid);
    } else if (n[pid]?.includes(a.team)) {
      n[pid] = n[pid].filter((t) => t !== a.team);
      if (!n[pid].length) {
        delete n[pid];
        delete s.accel.decisions[pid];
      }
      this.audit(a.team, "Nomination withdrawn", this.info(pid).name);
    }
    return OK;
  }
  accelAct(a, i) {
    const s = this.s, x = s.accel;
    if (s.phase !== "prep") return no("Open acceleration round preparation first.");
    if (i.t === "reopen") {
      if (x.stage !== "final") return no("The list is not final.");
      x.stage = "draft";
      this.host(a, "Acceleration list reopened");
      return OK;
    }
    if (i.t === "accelStart") {
      if (x.stage !== "final") return no("Finalise the list before starting.");
      if (this.everyoneFull()) return no("Every squad is full.");
      x.stage = "live";
      x.cursor = 0;
      this.host(a, "Acceleration round started", `${x.list.length} players`);
      this.openNextAccel();
      return OK;
    }
    if (x.stage !== "draft") return no("The list is final. Reopen it to make changes.");
    const name = (pid) => this.info(pid)?.name ?? pid;
    switch (i.t) {
      case "accept":
      case "reject":
        if (!x.nominations[i.pid]) return no("That player has not been nominated.");
        if (i.t === "accept" && !this.eligible(i.pid)) return no("That player is no longer eligible.");
        x.decisions[i.pid] = i.t === "accept" ? "accepted" : "rejected";
        x.list = x.list.filter((p) => p !== i.pid);
        if (i.t === "accept") x.list.push(i.pid);
        this.host(a, i.t === "accept" ? "Nomination accepted" : "Nomination rejected", name(i.pid));
        return OK;
      case "accelAdd": {
        if (!Array.isArray(i.pids) || !i.pids.length || i.pids.length > 1e3) return no("Choose at least one player.");
        const add = [...new Set(i.pids)].filter((p) => this.eligible(p) && !x.list.includes(p));
        if (!add.length) return no("Those players are already listed, sold or not eligible.");
        x.list.push(...add);
        for (const p of add) if (x.nominations[p]) x.decisions[p] = "accepted";
        this.host(a, "Added to acceleration list", add.length > 3 ? `${add.length} players` : add.map(name).join(", "));
        return OK;
      }
      case "accelRemove":
        if (!x.list.includes(i.pid)) return no("That player is not on the list.");
        x.list = x.list.filter((p) => p !== i.pid);
        delete x.decisions[i.pid];
        this.host(a, "Removed from acceleration list", name(i.pid));
        return OK;
      case "accelOrder":
        if (!Array.isArray(i.list) || i.list.length !== x.list.length || new Set(i.list).size !== x.list.length || !i.list.every((p) => x.list.includes(p))) return no("The list changed while you were reordering. Try again.");
        x.list = [...i.list];
        this.host(a, "Acceleration list reordered");
        return OK;
      case "accelSave":
        x.savedAt = this.wall();
        this.host(a, "Acceleration list saved", `${x.list.length} players`);
        return OK;
      case "finalise":
        x.list = x.list.filter((p) => this.eligible(p));
        if (!x.list.length) return no("Add at least one player first.");
        if (!i.confirm) return ask(`Lock the final list of ${x.list.length} players?`);
        x.stage = "final";
        this.host(a, "Acceleration list finalised", `${x.list.length} players: ${x.list.slice(0, 40).map(name).join(", ")}`);
        return OK;
      default:
        return no("Unknown action.");
    }
  }
  reset(a, scope, confirm) {
    const s = this.s;
    if (scope === "auction") {
      if (!confirm) return ask("Restart the whole auction? Every sale, bid and signing is cleared and purses return to their starting values.");
      const keep = Object.fromEntries(TEAM_IDS.map((t) => [t, s.teams[t].controller]));
      const purses = TEAM_IDS.map((t) => s.teams[t].startPurse), audit = s.audit, nav = s.nav, logN = s.logN;
      this.s = _Auction.create(this.pool, s.config, keep, this.wall).s;
      Object.assign(this.s, { audit, nav: nav + 1, logN, lotNo: 0, seq: s.seq });
      TEAM_IDS.forEach((t, k) => {
        this.s.teams[t].purse = this.s.teams[t].startPurse = purses[k];
      });
      this.host(a, "Auction restarted");
      return OK;
    }
    if (s.phase !== "open" && s.phase !== "result") return no("There is no current lot to reset.");
    if (!confirm) return ask(s.phase === "result" ? "Undo this result and auction the player again?" : "Clear all bids on this lot and restart its countdown?");
    const l = s.lot, p = this.info(l.pid), ps = s.players[l.pid];
    if (s.phase === "result") {
      const r = s.results.at(-1);
      r.voided = true;
      if (r.team) {
        const t = s.teams[r.team];
        t.purse += r.price;
        t.slots++;
        if (p.overseas) t.overseas++;
        t.signings.pop();
      }
      ps.team = null;
      ps.price = 0;
      ps.accelUsed = false;
      this.onResult?.(r);
    }
    this.host(a, "Lot reset", p.name);
    s.paused = false;
    this.openLot(l.pid, l.round);
    return OK;
  }
};

// ../engine/src/view.ts
var LOG_KEEP = 120;
function clockOf(a) {
  const l = a.s.lot;
  return { remaining: a.s.phase === "open" && l ? Math.round(l.remaining) : 0, total: l?.total ?? a.s.config.seconds * 1e3, running: a.s.phase === "open" && !a.s.paused };
}
var publicConfig = (a) => a.s.config.mode === "single" || a.s.phase === "ended" ? a.s.config : { ...a.s.config, seed: 0 };
function makeView(a) {
  const s = a.s, l = s.lot;
  return structuredClone({
    config: publicConfig(a),
    core: { phase: s.phase, paused: s.paused, pauseReason: s.pauseReason, nav: s.nav, set: s.sets[s.setIdx] ?? "", next: a.nextPrice(), startedWall: s.startedWall, endedWall: s.endedWall },
    lot: l && { no: l.no, pid: l.pid, round: l.round, set: l.set, price: l.price, leader: l.leader, total: l.total, passed: l.passed, bidCount: l.bids.length, bids: l.bids.slice(-6).map((b) => ({ team: b.team, price: b.price, seq: b.seq, by: b.by, ...b.reason && { reason: b.reason } })) },
    clock: clockOf(a),
    last: s.last && (({ bids: _b, ...r }) => r)(s.last),
    teams: Object.fromEntries(TEAM_IDS.map((t) => {
      const n = a.needs(t);
      return [t, { ...s.teams[t], needs: n, gaps: topGaps(n) }];
    })),
    players: s.players,
    accel: s.accel,
    log: s.log.slice(-LOG_KEEP)
  });
}
var same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function diff(prev, next) {
  const p = {};
  for (const k of ["config", "core", "lot", "last", "accel"]) if (!same(prev[k], next[k])) p[k] = next[k];
  for (const k of ["teams", "players"]) {
    const a = prev[k], b = next[k], d = {};
    for (const id2 in b) if (!same(a[id2], b[id2])) d[id2] = b[id2];
    if (Object.keys(d).length) p[k] = d;
  }
  const seen = prev.log.at(-1)?.n ?? 0, fresh = next.log.filter((e2) => e2.n > seen);
  if (fresh.length) p.log = fresh;
  if (!Object.keys(p).length) return null;
  p.clock = next.clock;
  return p;
}
var recordsOf = (a) => structuredClone({ config: publicConfig(a), results: a.s.results, audit: a.s.audit, startedWall: a.s.startedWall, endedWall: a.s.endedWall, quit: a.s.quit });

// ../engine/src/import.ts
var clean = (v, max = 80) => String(v ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e<>]/g, " ").replace(/\s+/g, " ").trim().replace(/^[=+@]+/, "").slice(0, max);
var MAX_POOL = 1e3;
var setsOf = (p) => [...new Set(p.map((x) => x.set))];
function sanitisePool(input) {
  if (!Array.isArray(input) || !input.length) return "The player pool is empty.";
  if (input.length > MAX_POOL) return `A pool can hold up to ${MAX_POOL} players.`;
  const cats = ["BATTER", "WICKETKEEPER", "ALL-ROUNDER", "BOWLER"], out = [], names = /* @__PURE__ */ new Set();
  for (const [i, x] of input.entries()) {
    const p = x ?? {}, name = clean(p.name), base = Number(p.base), est = Number(p.est) || base, roles = String(p.roles ?? "").replace(/[^OMFKAPS]/g, "").slice(0, 7), key = name.toLowerCase();
    if (!name || names.has(key) || !cats.includes(p.role) || !roles || !Number.isInteger(base) || base < 5 || base > 1e4 || est < 0 || est > 1e5) return `Player ${i + 1}${name ? ` (${name})` : ""} is not valid.`;
    names.add(key);
    const extra = p.extra && typeof p.extra === "object" ? Object.fromEntries(Object.entries(p.extra).slice(0, 12).map(([k, v]) => [clean(k, 40), clean(v, 120)])) : void 0;
    const age = Number(p.age);
    out.push({ id: `c${i + 1}`, sr: i + 1, name, country: clean(p.country, 40) || "India", role: p.role, roles, base, est: Math.round(est), set: clean(p.set, 16).toUpperCase() || "SET 1", capped: p.capped === true, overseas: p.overseas === true, ...age > 0 && age < 70 && { age }, ...p.notes ? { notes: clean(p.notes, 240) } : {}, ...extra && { extra } });
  }
  return out;
}

// ../engine/src/data/official.json
var official_default = { meta: { dataAsOf: "2026-12-16", status: "Partly verified", statusDetail: "Player names, sets, order, base prices and capped status were taken from the IPL's published auction list of 16 December 2026. Eight of ten starting purses reconcile with the IPL site's post-auction figures.", caveats: ["PBKS: this app uses \u20B925.60 Cr as specified. The IPL site's own totals imply \u20B924.60 Cr.", "GT: this app uses \u20B98.75 Cr as specified. The IPL site's own totals imply \u20B99.05 Cr.", "Estimated values, player ratings and batting positions are this app's own estimates, not official data."], withdrawn: ["Jake Fraser-McGurk", "Kusal Mendis", "Michael Bracewell", "Will Sutherland", "Riley Meredith", "David Wiese"], sources: [{ label: "IPL auction list, 16 December 2026 (PDF)", url: "https://www.iplt20.com/cms/files/jot2qw8s50z1/1C2rzkzPKzoAooxX6DUxJ2/b633d1609992f6d5e4b1ba340ecf1be2/TATA_IPL_2027_Auction_List_16th_December.pdf" }, { label: "IPL 2027 squads and purses", url: "https://www.iplt20.com/auction/2027/teams" }, { label: "IPL 2027 sold players", url: "https://www.iplt20.com/auction/2027/sold" }] }, sets: ["BA1", "AL1", "WK1", "FA1", "SP1", "UBA1", "UAL1", "UWK1", "UFA1", "USP1", "AL2", "FA2", "UBA2", "UAL2", "UWK2", "UFA2", "USP2", "AL3", "FA3", "UBA3", "UAL3", "UWK3", "UFA3", "USP3", "AL4", "FA4", "UBA4", "UAL4", "UFA4", "FA5", "UBA5", "UAL5", "UFA5", "UBA6", "UAL6", "UFA6", "UAL7", "UAL8", "UAL9", "BA2"], teams: { CSK: { name: "Chennai Super Kings", purse: 3405, slots: 7, overseas: 3, color: "#f9cd05", ink: "#0b1f4d", refunds: [{ player: "Liam Livingstone", lakh: 600 }], persona: { aggression: 1, star: 0.95, youth: 1 }, style: "Patient, role-first buying", boost: { M: 1.35, A: 1.4, P: 1.45 }, retained: [{ name: "Ruturaj Gaikwad", roles: "O", rating: 8 }, { name: "Sanju Samson", roles: "KO", rating: 9 }, { name: "Kartik Sharma", roles: "KF", rating: 6 }, { name: "Shivam Dube", roles: "FA", rating: 8 }, { name: "Noor Ahmad", roles: "S", rating: 9, overseas: true }, { name: "Rahul Chahar", roles: "S", rating: 6 }, { name: "Anshul Kamboj", roles: "P", rating: 6 }, { name: "Jack Edwards", roles: "A", rating: 6, overseas: true }, { name: "Dewald Brevis", roles: "M", rating: 7, overseas: true }, { name: "Gurjapneet Singh", roles: "P", rating: 5 }, { name: "Akeal Hosein", roles: "S", rating: 7, overseas: true }, { name: "Jamie Overton", roles: "AP", rating: 6, overseas: true }, { name: "Sarfaraz Khan", roles: "M", rating: 5 }, { name: "Mukesh Choudhary", roles: "P", rating: 4 }, { name: "Ramakrishna Ghosh", roles: "A", rating: 3 }, { name: "Shreyas Gopal", roles: "S", rating: 4 }, { name: "Ayush Mhatre", roles: "O", rating: 7 }, { name: "Urvil Patel", roles: "KO", rating: 5 }] }, MI: { name: "Mumbai Indians", purse: 3025, slots: 9, overseas: 2, color: "#1477d4", ink: "#ffffff", refunds: [], persona: { aggression: 1.12, star: 1.25, youth: 1.05 }, style: "Chases match-winners, fills depth cheaply", boost: { P: 1.35, S: 1.2 }, retained: [{ name: "Suryakumar Yadav", roles: "M", rating: 9 }, { name: "Rohit Sharma", roles: "O", rating: 8 }, { name: "Tilak Varma", roles: "M", rating: 8 }, { name: "Naman Dhir", roles: "FM", rating: 6 }, { name: "Will Jacks", roles: "OA", rating: 7, overseas: true }, { name: "Sherfane Rutherford", roles: "F", rating: 7, overseas: true }, { name: "Quinton de Kock", roles: "KO", rating: 7, overseas: true }, { name: "Ryan Rickelton", roles: "KO", rating: 7, overseas: true }, { name: "Mitch Santner", roles: "SA", rating: 8, overseas: true }, { name: "Corbin Bosch", roles: "AP", rating: 6, overseas: true }, { name: "Raj Angad Bawa", roles: "A", rating: 4 }, { name: "Jasprit Bumrah", roles: "P", rating: 10 }, { name: "Arshdeep Singh", roles: "P", rating: 9 }, { name: "Shardul Thakur", roles: "AP", rating: 6 }, { name: "Ashwani Kumar", roles: "P", rating: 5 }, { name: "Raghu Sharma", roles: "S", rating: 4 }] }, RCB: { name: "Royal Challengers Bengaluru", purse: 1415, slots: 5, overseas: 1, color: "#d8232a", ink: "#ffffff", refunds: [], persona: { aggression: 0.95, star: 0.9, youth: 0.95 }, style: "Settled XI, buying cover", boost: { A: 1.2, F: 1.1 }, retained: [{ name: "Virat Kohli", roles: "O", rating: 10 }, { name: "Phil Salt", roles: "OK", rating: 9, overseas: true }, { name: "Rajat Patidar", roles: "M", rating: 8 }, { name: "Venkatesh Iyer", roles: "MA", rating: 6 }, { name: "Tim David", roles: "F", rating: 8, overseas: true }, { name: "Devdutt Padikkal", roles: "OM", rating: 7 }, { name: "Jordan Cox", roles: "KM", rating: 6, overseas: true }, { name: "Jitesh Sharma", roles: "KF", rating: 8 }, { name: "Krunal Pandya", roles: "AS", rating: 8 }, { name: "Romario Shepherd", roles: "AF", rating: 7, overseas: true }, { name: "Josh Hazlewood", roles: "P", rating: 9, overseas: true }, { name: "Bhuvneshwar Kumar", roles: "P", rating: 8 }, { name: "Rasikh Dar", roles: "P", rating: 6 }, { name: "Yash Dayal", roles: "P", rating: 6 }, { name: "Suyash Sharma", roles: "S", rating: 6 }, { name: "Jacob Duffy", roles: "P", rating: 7, overseas: true }, { name: "Nuwan Thushara", roles: "P", rating: 6, overseas: true }, { name: "Kanishk Chouhan", roles: "A", rating: 4 }, { name: "Vicky Ostwal", roles: "S", rating: 4 }, { name: "Abhinandan Singh", roles: "P", rating: 3 }] }, KKR: { name: "Kolkata Knight Riders", purse: 4165, slots: 8, overseas: 3, color: "#5a2d8c", ink: "#ffffff", refunds: [], persona: { aggression: 1.15, star: 1.2, youth: 0.95 }, style: "Big swings on all-round value", boost: { A: 1.45, M: 1.35, P: 1.25 }, retained: [{ name: "Rinku Singh", roles: "F", rating: 8 }, { name: "Ramandeep Singh", roles: "FA", rating: 6 }, { name: "Angkrish Raghuvanshi", roles: "MO", rating: 7 }, { name: "Finn Allen", roles: "O", rating: 8, overseas: true }, { name: "Manish Pandey", roles: "M", rating: 5 }, { name: "Sarthak Ranjan", roles: "O", rating: 3 }, { name: "Tim Seifert", roles: "KO", rating: 7, overseas: true }, { name: "Cameron Green", roles: "A", rating: 8, overseas: true }, { name: "Rovman Powell", roles: "F", rating: 7, overseas: true }, { name: "Anukul Roy", roles: "A", rating: 5 }, { name: "Varun Chakravarthy", roles: "S", rating: 9 }, { name: "Sunil Narine", roles: "SA", rating: 9, overseas: true }, { name: "Harshit Rana", roles: "P", rating: 7 }, { name: "Vaibhav Arora", roles: "P", rating: 6 }, { name: "Saurabh Dubey", roles: "P", rating: 3 }, { name: "Prashant Solanki", roles: "S", rating: 3 }, { name: "Kartik Tyagi", roles: "P", rating: 5 }] }, SRH: { name: "Sunrisers Hyderabad", purse: 4015, slots: 7, overseas: 3, color: "#f26522", ink: "#1a0d05", refunds: [], persona: { aggression: 1.08, star: 1.05, youth: 1.15 }, style: "Power hitting and a lead spinner", boost: { S: 1.6, M: 1.2, K: 1.15 }, retained: [{ name: "Abhishek Sharma", roles: "O", rating: 10 }, { name: "Shivang Kumar", roles: "A", rating: 4 }, { name: "Ravichandran Smaran", roles: "M", rating: 5 }, { name: "Aniket Verma", roles: "F", rating: 6 }, { name: "Heinrich Klaasen", roles: "MK", rating: 9, overseas: true }, { name: "Ishan Kishan", roles: "KO", rating: 8 }, { name: "Salil Arora", roles: "K", rating: 4 }, { name: "Nitish Kumar Reddy", roles: "A", rating: 7 }, { name: "Brydon Carse", roles: "PA", rating: 7, overseas: true }, { name: "Pat Cummins", roles: "P", rating: 9, overseas: true }, { name: "Thangarasu Natarajan", roles: "P", rating: 7 }, { name: "Khaleel Ahmed", roles: "P", rating: 7 }, { name: "Nathan Ellis", roles: "P", rating: 7, overseas: true }, { name: "Eshan Malinga", roles: "P", rating: 7, overseas: true }, { name: "Harsh Dubey", roles: "SA", rating: 5 }, { name: "Krains Fuletra", roles: "S", rating: 3 }, { name: "Praful Hinge", roles: "P", rating: 3 }, { name: "Sakib Hussain", roles: "P", rating: 3 }] }, RR: { name: "Rajasthan Royals", purse: 2705, slots: 6, overseas: 3, color: "#e73895", ink: "#ffffff", refunds: [], persona: { aggression: 1.02, star: 1.05, youth: 1.25 }, style: "Backs youth and raw pace", boost: { P: 1.4, A: 1.35, M: 1.15 }, retained: [{ name: "Yashasvi Jaiswal", roles: "O", rating: 9 }, { name: "Dasun Shanaka", roles: "AF", rating: 5, overseas: true }, { name: "Vaibhav Sooryavanshi", roles: "O", rating: 9 }, { name: "Donovan Ferreira", roles: "FK", rating: 7, overseas: true }, { name: "Shubham Dubey", roles: "F", rating: 5 }, { name: "Lhuan-dre Pretorius", roles: "OK", rating: 6, overseas: true }, { name: "Aman Rao", roles: "O", rating: 4 }, { name: "Dhruv Jurel", roles: "KM", rating: 8 }, { name: "Ravindra Jadeja", roles: "AS", rating: 8 }, { name: "Riyan Parag", roles: "M", rating: 8 }, { name: "Jofra Archer", roles: "P", rating: 9, overseas: true }, { name: "Mohammad Shami", roles: "P", rating: 6 }, { name: "Ravi Bishnoi", roles: "S", rating: 8 }, { name: "Sandeep Sharma", roles: "P", rating: 6 }, { name: "Nandre Burger", roles: "P", rating: 7, overseas: true }, { name: "Sushant Mishra", roles: "P", rating: 3 }, { name: "Manimaran Siddharth", roles: "S", rating: 4 }, { name: "Yash Raj Punja", roles: "S", rating: 3 }, { name: "Brijesh Sharma", roles: "P", rating: 3 }] }, DC: { name: "Delhi Capitals", purse: 3950, slots: 9, overseas: 4, color: "#1d56a8", ink: "#ffffff", refunds: [], persona: { aggression: 1.12, star: 1.15, youth: 1.05 }, style: "Rebuilding the pace attack", boost: { P: 1.6, F: 1.1, A: 1.1 }, retained: [{ name: "KL Rahul", roles: "OK", rating: 9 }, { name: "Tristan Stubbs", roles: "MF", rating: 8, overseas: true }, { name: "Ashutosh Sharma", roles: "F", rating: 6 }, { name: "David Miller", roles: "F", rating: 7, overseas: true }, { name: "Sameer Rizvi", roles: "M", rating: 6 }, { name: "Prithvi Shaw", roles: "O", rating: 5 }, { name: "Madhav Tiwari", roles: "A", rating: 4 }, { name: "Rishabh Pant", roles: "KM", rating: 8 }, { name: "Axar Patel", roles: "AS", rating: 9 }, { name: "Auqib Nabi", roles: "P", rating: 6 }, { name: "Mukesh Kumar", roles: "P", rating: 6 }, { name: "Kyle Jamieson", roles: "P", rating: 6, overseas: true }, { name: "Lungi Ngidi", roles: "P", rating: 7, overseas: true }, { name: "Vipraj Nigam", roles: "SA", rating: 6 }, { name: "Zeeshan Ansari", roles: "S", rating: 5 }, { name: "Tripurana Vijay", roles: "S", rating: 4 }] }, PBKS: { name: "Punjab Kings", purse: 2560, slots: 7, overseas: 3, color: "#c8102e", ink: "#ffffff", refunds: [{ player: "Marco Jansen", lakh: 700 }], persona: { aggression: 0.98, star: 0.95, youth: 0.95 }, style: "Experienced seam cover", boost: { P: 1.6, A: 1.1, K: 1.1 }, retained: [{ name: "Shreyas Iyer", roles: "M", rating: 9 }, { name: "Marcus Stoinis", roles: "FA", rating: 7, overseas: true }, { name: "Shashank Singh", roles: "F", rating: 7 }, { name: "Priyansh Arya", roles: "O", rating: 8 }, { name: "Cooper Connolly", roles: "MA", rating: 6, overseas: true }, { name: "Vishnu Vinod", roles: "K", rating: 4 }, { name: "Musheer Khan", roles: "A", rating: 4 }, { name: "Harnoor Singh", roles: "O", rating: 3 }, { name: "Prabhsimran Singh", roles: "KO", rating: 8 }, { name: "Hardik Pandya", roles: "AF", rating: 9 }, { name: "Azmatullah Omarzai", roles: "A", rating: 7, overseas: true }, { name: "Yuzvendra Chahal", roles: "S", rating: 8 }, { name: "Ben Dwarshuis", roles: "P", rating: 6, overseas: true }, { name: "Vijaykumar Vyshak", roles: "P", rating: 5 }, { name: "Yash Thakur", roles: "P", rating: 5 }, { name: "Harpreet Brar", roles: "S", rating: 6 }, { name: "Gurnoor Brar", roles: "P", rating: 5 }, { name: "Xavier Bartlett", roles: "P", rating: 6, overseas: true }] }, GT: { name: "Gujarat Titans", purse: 875, slots: 3, overseas: 2, color: "#23395d", ink: "#e8d9a0", refunds: [], persona: { aggression: 0.9, star: 0.85, youth: 1 }, style: "Small purse, precise targets", boost: { P: 1.3, M: 1.2, F: 1.2 }, retained: [{ name: "Shubman Gill", roles: "O", rating: 9 }, { name: "Sai Sudharsan", roles: "O", rating: 9 }, { name: "Rahul Tewatia", roles: "F", rating: 6 }, { name: "Tom Banton", roles: "KM", rating: 6, overseas: true }, { name: "Glenn Phillips", roles: "MA", rating: 7, overseas: true }, { name: "Suryansh Shedge", roles: "A", rating: 5 }, { name: "Nishant Sindhu", roles: "A", rating: 4 }, { name: "Jos Buttler", roles: "KO", rating: 9, overseas: true }, { name: "Kumar Kushagra", roles: "K", rating: 4 }, { name: "Anuj Rawat", roles: "K", rating: 4 }, { name: "Jason Holder", roles: "AP", rating: 7, overseas: true }, { name: "Washington Sundar", roles: "AS", rating: 7 }, { name: "Jayant Yadav", roles: "S", rating: 4 }, { name: "Rashid Khan", roles: "S", rating: 9, overseas: true }, { name: "Mohammed Siraj", roles: "P", rating: 8 }, { name: "Kagiso Rabada", roles: "P", rating: 9, overseas: true }, { name: "Prasidh Krishna", roles: "P", rating: 8 }, { name: "Harshal Patel", roles: "P", rating: 7 }, { name: "Sai Kishore", roles: "S", rating: 7 }, { name: "Arshad Khan", roles: "P", rating: 5 }, { name: "Ashok Sharma", roles: "P", rating: 5 }, { name: "Manav Suthar", roles: "S", rating: 4 }] }, LSG: { name: "Lucknow Super Giants", purse: 5085, slots: 8, overseas: 4, color: "#1fa3dc", ink: "#04202e", refunds: [{ player: "Mitchell Marsh", lakh: 340 }], persona: { aggression: 1.15, star: 1.1, youth: 1.25 }, style: "Largest purse, betting on upside", boost: { M: 1.4, P: 1.35, K: 1.1 }, retained: [{ name: "Abdul Samad", roles: "F", rating: 6 }, { name: "Ayush Badoni", roles: "M", rating: 6 }, { name: "Mukul Choudhary", roles: "KF", rating: 4 }, { name: "Akshat Raghuwanshi", roles: "M", rating: 4 }, { name: "Aiden Markram", roles: "O", rating: 8, overseas: true }, { name: "Arshin Kulkarni", roles: "O", rating: 4 }, { name: "Nicholas Pooran", roles: "KF", rating: 9, overseas: true }, { name: "Josh Inglis", roles: "KO", rating: 8, overseas: true }, { name: "Shahbaz Ahmed", roles: "AS", rating: 5 }, { name: "Sam Curran", roles: "AP", rating: 7, overseas: true }, { name: "Kuldeep Yadav", roles: "S", rating: 9 }, { name: "Mayank Yadav", roles: "P", rating: 7 }, { name: "Mohsin Khan", roles: "P", rating: 6 }, { name: "Digvesh Singh Rathi", roles: "S", rating: 7 }, { name: "Akash Singh", roles: "P", rating: 4 }, { name: "Arjun Tendulkar", roles: "P", rating: 4 }, { name: "Prince Yadav", roles: "P", rating: 6 }] } }, players: [{ id: "p4", sr: 4, name: "Karun Nair", country: "India", age: 35, role: "BATTER", roles: "M", base: 75, set: "BA1", capped: true, overseas: false, est: 75, notes: "With DC in 2026" }, { id: "p6", sr: 6, name: "Shimron Hetmyer", country: "West Indies", age: 30, role: "BATTER", roles: "F", base: 200, set: "BA1", capped: true, overseas: true, est: 200, notes: "With RR in 2026", goa: "SRH" }, { id: "p7", sr: 7, name: "Sineth Jayawardena", country: "Sri Lanka", age: 22, role: "BATTER", roles: "O", base: 75, set: "BA1", capped: true, overseas: true, est: 75 }, { id: "p283", sr: 283, name: "Mayank Agarwal", country: "India", age: 36, role: "BATTER", roles: "O", base: 75, set: "BA1", capped: true, overseas: false, est: 75, notes: "Late addition to the official list", late: true }, { id: "p294", sr: 294, name: "Devon Conway", country: "New Zealand", age: 35, role: "BATTER", roles: "OK", base: 200, set: "BA1", capped: true, overseas: true, est: 200, notes: "Late addition to the official list", late: true }, { id: "p8", sr: 8, name: "Ben Stokes", country: "England", age: 35, role: "ALL-ROUNDER", roles: "AMP", base: 200, set: "AL1", capped: true, overseas: true, est: 1280, goa: "KKR" }, { id: "p9", sr: 9, name: "Deepak Hooda", country: "India", age: 31, role: "ALL-ROUNDER", roles: "AMS", base: 75, set: "AL1", capped: true, overseas: false, est: 75 }, { id: "p10", sr: 10, name: "Dian Forrester", country: "South Africa", age: 26, role: "ALL-ROUNDER", roles: "AP", base: 75, set: "AL1", capped: true, overseas: true, est: 75, notes: "With CSK in 2026" }, { id: "p11", sr: 11, name: "Duan Jansen", country: "South Africa", age: 26, role: "ALL-ROUNDER", roles: "AP", base: 100, set: "AL1", capped: true, overseas: true, est: 100 }, { id: "p12", sr: 12, name: "Nathan Smith", country: "New Zealand", age: 28, role: "ALL-ROUNDER", roles: "AP", base: 100, set: "AL1", capped: true, overseas: true, est: 190, goa: "CSK" }, { id: "p13", sr: 13, name: "Rachin Ravindra", country: "New Zealand", age: 27, role: "ALL-ROUNDER", roles: "AMS", base: 200, set: "AL1", capped: true, overseas: true, est: 200, notes: "With KKR in 2026", goa: "SRH" }, { id: "p14", sr: 14, name: "Shamar Springer", country: "West Indies", age: 29, role: "ALL-ROUNDER", roles: "AP", base: 75, set: "AL1", capped: true, overseas: true, est: 75 }, { id: "p16", sr: 16, name: "Connor Esterhuizen", country: "South Africa", age: 25, role: "WICKETKEEPER", roles: "KO", base: 75, set: "WK1", capped: true, overseas: true, est: 75, notes: "With GT in 2026" }, { id: "p18", sr: 18, name: "Rahul Tripathi", country: "India", age: 36, role: "WICKETKEEPER", roles: "KM", base: 75, set: "WK1", capped: true, overseas: false, est: 75, notes: "With KKR in 2026", goa: "KKR" }, { id: "p19", sr: 19, name: "Shai Hope", country: "West Indies", age: 33, role: "WICKETKEEPER", roles: "KM", base: 200, set: "WK1", capped: true, overseas: true, est: 355, goa: "SRH" }, { id: "p297", sr: 297, name: "Rahmanullah Gurbaz", country: "Afghanistan", age: 25, role: "WICKETKEEPER", roles: "KO", base: 200, set: "WK1", capped: true, overseas: true, est: 200, notes: "Late addition to the official list", late: true }, { id: "p298", sr: 298, name: "Sam Harper", country: "Australia", age: 30, role: "WICKETKEEPER", roles: "KO", base: 75, set: "WK1", capped: true, overseas: true, est: 75, notes: "Late addition to the official list", late: true }, { id: "p20", sr: 20, name: "Akash Deep", country: "India", age: 30, role: "BOWLER", roles: "P", base: 100, set: "FA1", capped: true, overseas: false, est: 300, notes: "With KKR in 2026", goa: "PBKS" }, { id: "p21", sr: 21, name: "Anrich Nortje", country: "South Africa", age: 33, role: "BOWLER", roles: "P", base: 200, set: "FA1", capped: true, overseas: true, est: 300, notes: "With LSG in 2026", goa: "GT" }, { id: "p22", sr: 22, name: "Avesh Khan", country: "India", age: 30, role: "BOWLER", roles: "P", base: 200, set: "FA1", capped: true, overseas: false, est: 300, notes: "With LSG in 2026", goa: "CSK" }, { id: "p23", sr: 23, name: "Deepak Chahar", country: "India", age: 34, role: "BOWLER", roles: "P", base: 200, set: "FA1", capped: true, overseas: false, est: 375, notes: "With MI in 2026", goa: "LSG" }, { id: "p24", sr: 24, name: "Jaydev Unadkat", country: "India", age: 35, role: "BOWLER", roles: "P", base: 100, set: "FA1", capped: true, overseas: false, est: 100, notes: "With SRH in 2026", goa: "DC" }, { id: "p25", sr: 25, name: "Matheesha Pathirana", country: "Sri Lanka", age: 24, role: "BOWLER", roles: "P", base: 200, set: "FA1", capped: true, overseas: true, est: 2535, notes: "With KKR in 2026", goa: "MI" }, { id: "p26", sr: 26, name: "Trent Boult", country: "New Zealand", age: 37, role: "BOWLER", roles: "P", base: 200, set: "FA1", capped: true, overseas: true, est: 485, notes: "With MI in 2026", goa: "PBKS" }, { id: "p27", sr: 27, name: "Tushar Deshpande", country: "India", age: 31, role: "BOWLER", roles: "P", base: 100, set: "FA1", capped: true, overseas: false, est: 300, notes: "With RR in 2026", goa: "CSK" }, { id: "p28", sr: 28, name: "Allah Mohammad Ghazanfar", country: "Afghanistan", age: 21, role: "BOWLER", roles: "S", base: 150, set: "SP1", capped: true, overseas: true, est: 150, notes: "With MI in 2026" }, { id: "p29", sr: 29, name: "Arab Gul", country: "Afghanistan", age: 21, role: "BOWLER", roles: "S", base: 75, set: "SP1", capped: true, overseas: true, est: 75 }, { id: "p30", sr: 30, name: "Maheesh Theekshana", country: "Sri Lanka", age: 26, role: "BOWLER", roles: "S", base: 100, set: "SP1", capped: true, overseas: true, est: 100 }, { id: "p31", sr: 31, name: "Mujeeb Ur Rahman", country: "Afghanistan", age: 26, role: "BOWLER", roles: "S", base: 200, set: "SP1", capped: true, overseas: true, est: 200 }, { id: "p32", sr: 32, name: "Himmat Singh", country: "India", age: 30, role: "BATTER", roles: "M", base: 30, set: "UBA1", capped: false, overseas: false, est: 30, notes: "With LSG in 2026" }, { id: "p33", sr: 33, name: "Mahipal Lomror", country: "India", age: 27, role: "BATTER", roles: "M", base: 40, set: "UBA1", capped: false, overseas: false, est: 40, notes: "With MI in 2026" }, { id: "p34", sr: 34, name: "Nitish Rana", country: "India", age: 33, role: "BATTER", roles: "M", base: 50, set: "UBA1", capped: false, overseas: false, est: 50, notes: "With DC in 2026", goa: "CSK" }, { id: "p35", sr: 35, name: "Pukhraj Mann", country: "India", age: 25, role: "BATTER", roles: "M", base: 30, set: "UBA1", capped: false, overseas: false, est: 30, goa: "RR" }, { id: "p36", sr: 36, name: "Sahil Parakh", country: "India", age: 19, role: "BATTER", roles: "O", base: 30, set: "UBA1", capped: false, overseas: false, est: 30, notes: "With DC in 2026", goa: "DC" }, { id: "p37", sr: 37, name: "Shahrukh Khan", country: "India", age: 31, role: "BATTER", roles: "F", base: 30, set: "UBA1", capped: false, overseas: false, est: 150, notes: "With GT in 2026", goa: "RCB" }, { id: "p38", sr: 38, name: "Uday Saharan", country: "India", age: 22, role: "BATTER", roles: "M", base: 30, set: "UBA1", capped: false, overseas: false, est: 590, goa: "LSG" }, { id: "p39", sr: 39, name: "Yash Dhull", country: "India", age: 24, role: "BATTER", roles: "M", base: 30, set: "UBA1", capped: false, overseas: false, est: 30 }, { id: "p40", sr: 40, name: "Khilan Patel", country: "India", age: 20, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL1", capped: false, overseas: false, est: 30 }, { id: "p41", sr: 41, name: "Krish Bhagat", country: "India", age: 22, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL1", capped: false, overseas: false, est: 30, notes: "With MI in 2026", goa: "MI" }, { id: "p42", sr: 42, name: "M Hemanth Reddy", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL1", capped: false, overseas: false, est: 30 }, { id: "p43", sr: 43, name: "Manvanth Kumar", country: "India", age: 23, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL1", capped: false, overseas: false, est: 30, goa: "RCB" }, { id: "p44", sr: 44, name: "Nehal Wadhera", country: "India", age: 26, role: "ALL-ROUNDER", roles: "MAS", base: 30, set: "UAL1", capped: false, overseas: false, est: 555, notes: "With PBKS in 2026", goa: "KKR" }, { id: "p45", sr: 45, name: "Prashant Veer", country: "India", age: 21, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL1", capped: false, overseas: false, est: 30, notes: "With CSK in 2026", goa: "CSK" }, { id: "p46", sr: 46, name: "Sukhdeep Singh Bajwa", country: "India", age: 26, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL1", capped: false, overseas: false, est: 95, goa: "DC" }, { id: "p47", sr: 47, name: "Vikalp Tiwari", country: "India", age: 17, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL1", capped: false, overseas: false, est: 245, goa: "RR" }, { id: "p48", sr: 48, name: "Abishek Porel", country: "India", age: 24, role: "WICKETKEEPER", roles: "KO", base: 40, set: "UWK1", capped: false, overseas: false, est: 280, notes: "With DC in 2026", goa: "SRH" }, { id: "p49", sr: 49, name: "Bipin Saurabh", country: "India", age: 27, role: "WICKETKEEPER", roles: "KM", base: 30, set: "UWK1", capped: false, overseas: false, est: 30 }, { id: "p50", sr: 50, name: "Mohammed Azharuddeen", country: "India", age: 33, role: "WICKETKEEPER", roles: "KF", base: 30, set: "UWK1", capped: false, overseas: false, est: 30 }, { id: "p51", sr: 51, name: "Ravi Singh", country: "India", age: 25, role: "WICKETKEEPER", roles: "KF", base: 30, set: "UWK1", capped: false, overseas: false, est: 300, notes: "With RR in 2026", goa: "SRH" }, { id: "p52", sr: 52, name: "SDNV Prasad", country: "India", age: 23, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK1", capped: false, overseas: false, est: 30, goa: "MI" }, { id: "p53", sr: 53, name: "Siddharth Joon", country: "India", age: 20, role: "WICKETKEEPER", roles: "KO", base: 30, set: "UWK1", capped: false, overseas: false, est: 1800, goa: "LSG" }, { id: "p54", sr: 54, name: "Tejasvi Dahiya", country: "India", age: 24, role: "WICKETKEEPER", roles: "KF", base: 30, set: "UWK1", capped: false, overseas: false, est: 75, notes: "With KKR in 2026", goa: "PBKS" }, { id: "p55", sr: 55, name: "Yash Dalal", country: "India", age: 21, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK1", capped: false, overseas: false, est: 30 }, { id: "p56", sr: 56, name: "Abhilash Shetty", country: "India", age: 28, role: "BOWLER", roles: "P", base: 30, set: "UFA1", capped: false, overseas: false, est: 30, goa: "SRH" }, { id: "p57", sr: 57, name: "Mohammed Izhar", country: "India", age: 23, role: "BOWLER", roles: "P", base: 30, set: "UFA1", capped: false, overseas: false, est: 30 }, { id: "p58", sr: 58, name: "Money Grewal", country: "India", age: 26, role: "BOWLER", roles: "P", base: 30, set: "UFA1", capped: false, overseas: false, est: 30 }, { id: "p59", sr: 59, name: "Naman Tiwari", country: "India", age: 21, role: "BOWLER", roles: "P", base: 30, set: "UFA1", capped: false, overseas: false, est: 30, notes: "With LSG in 2026" }, { id: "p60", sr: 60, name: "Onkar Tarmale", country: "India", age: 24, role: "BOWLER", roles: "P", base: 30, set: "UFA1", capped: false, overseas: false, est: 30, notes: "With SRH in 2026", goa: "KKR" }, { id: "p61", sr: 61, name: "Pratyush Kumar", country: "India", age: 19, role: "BOWLER", roles: "P", base: 30, set: "UFA1", capped: false, overseas: false, est: 30, goa: "RCB" }, { id: "p62", sr: 62, name: "Raj Limbani", country: "India", age: 22, role: "BOWLER", roles: "P", base: 30, set: "UFA1", capped: false, overseas: false, est: 30, goa: "LSG" }, { id: "p63", sr: 63, name: "Satyanarayana Raju", country: "India", age: 27, role: "BOWLER", roles: "P", base: 30, set: "UFA1", capped: false, overseas: false, est: 30 }, { id: "p64", sr: 64, name: "Badal Rawat", country: "India", age: 18, role: "BOWLER", roles: "S", base: 30, set: "USP1", capped: false, overseas: false, est: 30, goa: "RCB" }, { id: "p65", sr: 65, name: "Bailapudi Yeswanth", country: "India", age: 22, role: "BOWLER", roles: "S", base: 30, set: "USP1", capped: false, overseas: false, est: 1395, goa: "SRH" }, { id: "p66", sr: 66, name: "Gurdeep Singh Sodhi", country: "India", age: 26, role: "BOWLER", roles: "S", base: 30, set: "USP1", capped: false, overseas: false, est: 30 }, { id: "p67", sr: 67, name: "Kartik Chadha", country: "India", age: 23, role: "BOWLER", roles: "S", base: 30, set: "USP1", capped: false, overseas: false, est: 60, goa: "PBKS" }, { id: "p68", sr: 68, name: "Kumar Kartikeya", country: "India", age: 29, role: "BOWLER", roles: "S", base: 30, set: "USP1", capped: false, overseas: false, est: 30 }, { id: "p69", sr: 69, name: "Mayank Markande", country: "India", age: 29, role: "BOWLER", roles: "S", base: 30, set: "USP1", capped: false, overseas: false, est: 30, notes: "With MI in 2026" }, { id: "p70", sr: 70, name: "Satvik Deswal", country: "India", age: 20, role: "BOWLER", roles: "S", base: 30, set: "USP1", capped: false, overseas: false, est: 30, notes: "With RCB in 2026" }, { id: "p71", sr: 71, name: "Shivam Shukla", country: "India", age: 31, role: "BOWLER", roles: "S", base: 30, set: "USP1", capped: false, overseas: false, est: 30 }, { id: "p72", sr: 72, name: "Dan Lawrence", country: "England", age: 29, role: "ALL-ROUNDER", roles: "MAS", base: 200, set: "AL2", capped: true, overseas: true, est: 830, goa: "KKR" }, { id: "p73", sr: 73, name: "James Coles", country: "England", age: 22, role: "ALL-ROUNDER", roles: "AS", base: 75, set: "AL2", capped: true, overseas: true, est: 665, goa: "RR" }, { id: "p74", sr: 74, name: "Keemo Paul", country: "West Indies", age: 29, role: "ALL-ROUNDER", roles: "AFP", base: 150, set: "AL2", capped: true, overseas: true, est: 150 }, { id: "p76", sr: 76, name: "Nikhil Chaudhary", country: "Australia", age: 30, role: "ALL-ROUNDER", roles: "AFS", base: 100, set: "AL2", capped: true, overseas: true, est: 100, goa: "PBKS" }, { id: "p77", sr: 77, name: "Tom Curran", country: "England", age: 32, role: "ALL-ROUNDER", roles: "AP", base: 200, set: "AL2", capped: true, overseas: true, est: 200, goa: "RCB" }, { id: "p78", sr: 78, name: "Wiaan Mulder", country: "South Africa", age: 29, role: "ALL-ROUNDER", roles: "AP", base: 200, set: "AL2", capped: true, overseas: true, est: 200 }, { id: "p80", sr: 80, name: "Kuldeep Sen", country: "India", age: 30, role: "BOWLER", roles: "P", base: 75, set: "FA2", capped: true, overseas: false, est: 75, notes: "With RR in 2026" }, { id: "p81", sr: 81, name: "Mahli Beardman", country: "Australia", age: 21, role: "BOWLER", roles: "P", base: 200, set: "FA2", capped: true, overseas: true, est: 410, goa: "DC" }, { id: "p83", sr: 83, name: "Shamar Joseph", country: "West Indies", age: 27, role: "BOWLER", roles: "P", base: 75, set: "FA2", capped: true, overseas: true, est: 75, goa: "KKR" }, { id: "p84", sr: 84, name: "Shivam Mavi", country: "India", age: 28, role: "BOWLER", roles: "P", base: 75, set: "FA2", capped: true, overseas: false, est: 75, notes: "With SRH in 2026" }, { id: "p85", sr: 85, name: "Sonny Baker", country: "England", age: 24, role: "BOWLER", roles: "P", base: 200, set: "FA2", capped: true, overseas: true, est: 2180, goa: "DC" }, { id: "p86", sr: 86, name: "Spencer Johnson", country: "Australia", age: 31, role: "BOWLER", roles: "P", base: 200, set: "FA2", capped: true, overseas: true, est: 200, notes: "With CSK in 2026", goa: "LSG" }, { id: "p87", sr: 87, name: "Umran Malik", country: "India", age: 27, role: "BOWLER", roles: "P", base: 75, set: "FA2", capped: true, overseas: false, est: 75, notes: "With KKR in 2026" }, { id: "p88", sr: 88, name: "Aaryavir Sehwag", country: "India", age: 19, role: "BATTER", roles: "O", base: 30, set: "UBA2", capped: false, overseas: false, est: 30 }, { id: "p89", sr: 89, name: "Abhinav Manohar", country: "India", age: 32, role: "BATTER", roles: "F", base: 30, set: "UBA2", capped: false, overseas: false, est: 30 }, { id: "p90", sr: 90, name: "Ashwin Hebbar", country: "India", age: 31, role: "BATTER", roles: "O", base: 30, set: "UBA2", capped: false, overseas: false, est: 30, goa: "DC" }, { id: "p91", sr: 91, name: "Atharva Taide", country: "India", age: 26, role: "BATTER", roles: "O", base: 30, set: "UBA2", capped: false, overseas: false, est: 30 }, { id: "p92", sr: 92, name: "Balasubramaniam Sachin", country: "India", age: 23, role: "BATTER", roles: "M", base: 30, set: "UBA2", capped: false, overseas: false, est: 30 }, { id: "p93", sr: 93, name: "Kodimela Himateja", country: "India", age: 25, role: "BATTER", roles: "M", base: 30, set: "UBA2", capped: false, overseas: false, est: 30, goa: "RR" }, { id: "p94", sr: 94, name: "Shikhar Mohan", country: "India", age: 21, role: "BATTER", roles: "M", base: 30, set: "UBA2", capped: false, overseas: false, est: 30 }, { id: "p95", sr: 95, name: "Vihaan Malhotra", country: "India", age: 20, role: "BATTER", roles: "O", base: 30, set: "UBA2", capped: false, overseas: false, est: 30, notes: "With RCB in 2026" }, { id: "p96", sr: 96, name: "Emanjot Singh Chahal", country: "India", age: 22, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL2", capped: false, overseas: false, est: 30, notes: "With RR in 2026", goa: "LSG" }, { id: "p97", sr: 97, name: "Karan Lal", country: "India", age: 26, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL2", capped: false, overseas: false, est: 30 }, { id: "p98", sr: 98, name: "Mangesh Yadav", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL2", capped: false, overseas: false, est: 30, notes: "With RCB in 2026" }, { id: "p99", sr: 99, name: "Md Kounain Quraishi", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL2", capped: false, overseas: false, est: 30, goa: "GT" }, { id: "p100", sr: 100, name: "Nachiket Bhute", country: "India", age: 27, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL2", capped: false, overseas: false, est: 30 }, { id: "p101", sr: 101, name: "Samant Jakhar", country: "India", age: 23, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL2", capped: false, overseas: false, est: 485, goa: "CSK" }, { id: "p102", sr: 102, name: "Sanvir Singh", country: "India", age: 30, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL2", capped: false, overseas: false, est: 30 }, { id: "p103", sr: 103, name: "Yudhvir Singh", country: "India", age: 29, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL2", capped: false, overseas: false, est: 30, notes: "With RR in 2026", goa: "KKR" }, { id: "p104", sr: 104, name: "Andries Gous", country: "USA", age: 33, role: "WICKETKEEPER", roles: "KO", base: 50, set: "UWK2", capped: false, overseas: true, est: 50, notes: "Associate nation player" }, { id: "p105", sr: 105, name: "Aryan Juyal", country: "India", age: 25, role: "WICKETKEEPER", roles: "KO", base: 30, set: "UWK2", capped: false, overseas: false, est: 30 }, { id: "p106", sr: 106, name: "Harvansh Pangalia", country: "India", age: 20, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK2", capped: false, overseas: false, est: 30 }, { id: "p107", sr: 107, name: "Harvik Desai", country: "India", age: 27, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK2", capped: false, overseas: false, est: 30 }, { id: "p108", sr: 108, name: "Kunal Chandela", country: "India", age: 32, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK2", capped: false, overseas: false, est: 30 }, { id: "p109", sr: 109, name: "Kunal Singh Rathore", country: "India", age: 24, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK2", capped: false, overseas: false, est: 30 }, { id: "p110", sr: 110, name: "Robin Minz", country: "India", age: 24, role: "WICKETKEEPER", roles: "KF", base: 30, set: "UWK2", capped: false, overseas: false, est: 30, notes: "With MI in 2026" }, { id: "p111", sr: 111, name: "Ruchit Ahir", country: "India", age: 26, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK2", capped: false, overseas: false, est: 30, notes: "With MI in 2026" }, { id: "p112", sr: 112, name: "Chetan Sakariya", country: "India", age: 29, role: "BOWLER", roles: "P", base: 30, set: "UFA2", capped: false, overseas: false, est: 30 }, { id: "p113", sr: 113, name: "Harsh Raj", country: "India", age: 22, role: "BOWLER", roles: "P", base: 30, set: "UFA2", capped: false, overseas: false, est: 30 }, { id: "p114", sr: 114, name: "Ishant Sharma", country: "India", age: 38, role: "BOWLER", roles: "P", base: 50, set: "UFA2", capped: false, overseas: false, est: 50, notes: "With GT in 2026" }, { id: "p115", sr: 115, name: "M Nidheesh", country: "India", age: 35, role: "BOWLER", roles: "P", base: 30, set: "UFA2", capped: false, overseas: false, est: 30 }, { id: "p116", sr: 116, name: "Rishabh Rajput", country: "India", age: 22, role: "BOWLER", roles: "P", base: 30, set: "UFA2", capped: false, overseas: false, est: 30 }, { id: "p117", sr: 117, name: "Safvan Patel", country: "India", age: 28, role: "BOWLER", roles: "P", base: 30, set: "UFA2", capped: false, overseas: false, est: 30 }, { id: "p118", sr: 118, name: "Simarjeet Singh", country: "India", age: 29, role: "BOWLER", roles: "P", base: 30, set: "UFA2", capped: false, overseas: false, est: 30 }, { id: "p119", sr: 119, name: "Vivek Shelar", country: "India", age: 27, role: "BOWLER", roles: "P", base: 30, set: "UFA2", capped: false, overseas: false, est: 30, goa: "DC" }, { id: "p120", sr: 120, name: "Amit Kumar", country: "India", age: 24, role: "BOWLER", roles: "S", base: 30, set: "USP2", capped: false, overseas: false, est: 30, notes: "With SRH in 2026" }, { id: "p121", sr: 121, name: "Jhathavedh Subramanyan", country: "India", age: 27, role: "BOWLER", roles: "S", base: 30, set: "USP2", capped: false, overseas: false, est: 30, goa: "MI" }, { id: "p122", sr: 122, name: "Karthik B Nair", country: "India", age: 30, role: "BOWLER", roles: "S", base: 30, set: "USP2", capped: false, overseas: false, est: 30 }, { id: "p123", sr: 123, name: "Mohit Rathee", country: "India", age: 28, role: "BOWLER", roles: "S", base: 30, set: "USP2", capped: false, overseas: false, est: 30 }, { id: "p124", sr: 124, name: "Rahul Bhutra", country: "India", age: 25, role: "BOWLER", roles: "S", base: 30, set: "USP2", capped: false, overseas: false, est: 30 }, { id: "p125", sr: 125, name: "Rohan Bhutra", country: "India", age: 25, role: "BOWLER", roles: "S", base: 30, set: "USP2", capped: false, overseas: false, est: 30 }, { id: "p126", sr: 126, name: "Vignesh Puthur", country: "India", age: 26, role: "BOWLER", roles: "S", base: 30, set: "USP2", capped: false, overseas: false, est: 30, notes: "With RR in 2026" }, { id: "p127", sr: 127, name: "Vishal Nishad", country: "India", age: 22, role: "BOWLER", roles: "S", base: 30, set: "USP2", capped: false, overseas: false, est: 30, notes: "With PBKS in 2026" }, { id: "p128", sr: 128, name: "Daniel Sams", country: "Australia", age: 34, role: "ALL-ROUNDER", roles: "AP", base: 150, set: "AL3", capped: true, overseas: true, est: 150 }, { id: "p130", sr: 130, name: "Matthew Forde", country: "West Indies", age: 24, role: "ALL-ROUNDER", roles: "AP", base: 125, set: "AL3", capped: true, overseas: true, est: 125 }, { id: "p131", sr: 131, name: "Mohammad Nabi", country: "Afghanistan", age: 42, role: "ALL-ROUNDER", roles: "AS", base: 100, set: "AL3", capped: true, overseas: true, est: 100 }, { id: "p132", sr: 132, name: "Nqobani Mokoena", country: "South Africa", age: 20, role: "ALL-ROUNDER", roles: "AP", base: 75, set: "AL3", capped: true, overseas: true, est: 75 }, { id: "p133", sr: 133, name: "Roston Chase", country: "West Indies", age: 35, role: "ALL-ROUNDER", roles: "AS", base: 75, set: "AL3", capped: true, overseas: true, est: 75 }, { id: "p134", sr: 134, name: "Adam Milne", country: "New Zealand", age: 34, role: "BOWLER", roles: "P", base: 200, set: "FA3", capped: true, overseas: true, est: 200, notes: "With RR in 2026" }, { id: "p135", sr: 135, name: "Blessing Muzarabani", country: "Zimbabwe", age: 30, role: "BOWLER", roles: "P", base: 75, set: "FA3", capped: true, overseas: true, est: 75, notes: "With KKR in 2026" }, { id: "p136", sr: 136, name: "Dilshan Madushanka", country: "Sri Lanka", age: 26, role: "BOWLER", roles: "P", base: 75, set: "FA3", capped: true, overseas: true, est: 75, notes: "With SRH in 2026" }, { id: "p137", sr: 137, name: "Fazalhaq Farooqi", country: "Afghanistan", age: 26, role: "BOWLER", roles: "P", base: 200, set: "FA3", capped: true, overseas: true, est: 200 }, { id: "p138", sr: 138, name: "Gerald Coetzee", country: "South Africa", age: 26, role: "BOWLER", roles: "P", base: 200, set: "FA3", capped: true, overseas: true, est: 200, notes: "With SRH in 2026" }, { id: "p139", sr: 139, name: "Ottneil Baartman", country: "South Africa", age: 34, role: "BOWLER", roles: "P", base: 100, set: "FA3", capped: true, overseas: true, est: 100 }, { id: "p140", sr: 140, name: "Umesh Yadav", country: "India", age: 39, role: "BOWLER", roles: "P", base: 100, set: "FA3", capped: true, overseas: false, est: 100 }, { id: "p141", sr: 141, name: "Will O'Rourke", country: "New Zealand", age: 25, role: "BOWLER", roles: "P", base: 200, set: "FA3", capped: true, overseas: true, est: 200 }, { id: "p142", sr: 142, name: "Ajay Mandal", country: "India", age: 31, role: "BATTER", roles: "M", base: 30, set: "UBA3", capped: false, overseas: false, est: 30, notes: "With DC in 2026" }, { id: "p143", sr: 143, name: "Aman Mokhade", country: "India", age: 26, role: "BATTER", roles: "M", base: 30, set: "UBA3", capped: false, overseas: false, est: 30 }, { id: "p144", sr: 144, name: "Ankit Kumar", country: "India", age: 29, role: "BATTER", roles: "M", base: 30, set: "UBA3", capped: false, overseas: false, est: 30 }, { id: "p145", sr: 145, name: "Anmolpreet Singh", country: "India", age: 29, role: "BATTER", roles: "M", base: 30, set: "UBA3", capped: false, overseas: false, est: 30 }, { id: "p146", sr: 146, name: "Jay Jain", country: "India", age: 24, role: "BATTER", roles: "M", base: 30, set: "UBA3", capped: false, overseas: false, est: 30 }, { id: "p147", sr: 147, name: "Manan Vohra", country: "India", age: 33, role: "BATTER", roles: "O", base: 30, set: "UBA3", capped: false, overseas: false, est: 30 }, { id: "p148", sr: 148, name: "Paul Walter", country: "England", age: 32, role: "BATTER", roles: "FA", base: 50, set: "UBA3", capped: false, overseas: true, est: 485, goa: "DC" }, { id: "p149", sr: 149, name: "Rahul Kumar", country: "India", age: 19, role: "BATTER", roles: "M", base: 30, set: "UBA3", capped: false, overseas: false, est: 30, goa: "MI" }, { id: "p150", sr: 150, name: "Arjun Rajput", country: "India", age: 19, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL3", capped: false, overseas: false, est: 30 }, { id: "p151", sr: 151, name: "Ayush Vartak", country: "India", age: 22, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL3", capped: false, overseas: false, est: 30 }, { id: "p152", sr: 152, name: "Deepesh Devendran", country: "India", age: 19, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL3", capped: false, overseas: false, est: 30 }, { id: "p153", sr: 153, name: "Kartik Yadav", country: "India", age: 20, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL3", capped: false, overseas: false, est: 30, goa: "MI" }, { id: "p154", sr: 154, name: "Mohit Ulva", country: "India", age: 19, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL3", capped: false, overseas: false, est: 30 }, { id: "p155", sr: 155, name: "R S Ambrish", country: "India", age: 19, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL3", capped: false, overseas: false, est: 30 }, { id: "p156", sr: 156, name: "Tripuresh Singh", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL3", capped: false, overseas: false, est: 30 }, { id: "p157", sr: 157, name: "Varun Bisht", country: "India", age: 23, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL3", capped: false, overseas: false, est: 30 }, { id: "p158", sr: 158, name: "Abhishek Pathak", country: "India", age: 30, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK3", capped: false, overseas: false, est: 30 }, { id: "p159", sr: 159, name: "Aditya Raval", country: "India", age: 22, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK3", capped: false, overseas: false, est: 30 }, { id: "p160", sr: 160, name: "Ashish Siwach", country: "India", age: 20, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK3", capped: false, overseas: false, est: 30 }, { id: "p161", sr: 161, name: "Athish SR", country: "India", age: 22, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK3", capped: false, overseas: false, est: 30 }, { id: "p162", sr: 162, name: "Dinesh Bana", country: "India", age: 22, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK3", capped: false, overseas: false, est: 30 }, { id: "p163", sr: 163, name: "Hardik Tamore", country: "India", age: 29, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK3", capped: false, overseas: false, est: 30 }, { id: "p164", sr: 164, name: "Rituraj Sharma", country: "India", age: 24, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK3", capped: false, overseas: false, est: 30 }, { id: "p165", sr: 165, name: "Tushar Raheja", country: "India", age: 26, role: "WICKETKEEPER", roles: "K", base: 30, set: "UWK3", capped: false, overseas: false, est: 30 }, { id: "p166", sr: 166, name: "Jakeem Pollard", country: "West Indies", age: 19, role: "BOWLER", roles: "P", base: 40, set: "UFA3", capped: false, overseas: true, est: 40 }, { id: "p167", sr: 167, name: "KM Asif", country: "India", age: 33, role: "BOWLER", roles: "P", base: 30, set: "UFA3", capped: false, overseas: false, est: 30 }, { id: "p168", sr: 168, name: "Kuldip Yadav", country: "India", age: 30, role: "BOWLER", roles: "P", base: 30, set: "UFA3", capped: false, overseas: false, est: 30, notes: "With CSK in 2026" }, { id: "p169", sr: 169, name: "Navpreet Singh", country: "India", age: 25, role: "BOWLER", roles: "P", base: 30, set: "UFA3", capped: false, overseas: false, est: 30, goa: "MI" }, { id: "p170", sr: 170, name: "Pranav Ragavendra", country: "India", age: 19, role: "BOWLER", roles: "P", base: 30, set: "UFA3", capped: false, overseas: false, est: 30 }, { id: "p171", sr: 171, name: "Sahil Bhaskar", country: "India", age: 22, role: "BOWLER", roles: "P", base: 30, set: "UFA3", capped: false, overseas: false, est: 30 }, { id: "p172", sr: 172, name: "Sayan Ghosh", country: "India", age: 34, role: "BOWLER", roles: "P", base: 30, set: "UFA3", capped: false, overseas: false, est: 30 }, { id: "p173", sr: 173, name: "Tom Balkin", country: "Australia", age: 23, role: "BOWLER", roles: "P", base: 30, set: "UFA3", capped: false, overseas: true, est: 30 }, { id: "p174", sr: 174, name: "Aniket Rahal", country: "India", age: 23, role: "BOWLER", roles: "S", base: 30, set: "USP3", capped: false, overseas: false, est: 30 }, { id: "p175", sr: 175, name: "Jassinder Singh", country: "India", age: 30, role: "BOWLER", roles: "S", base: 30, set: "USP3", capped: false, overseas: false, est: 30 }, { id: "p176", sr: 176, name: "Jikku Bright", country: "India", age: 30, role: "BOWLER", roles: "S", base: 30, set: "USP3", capped: false, overseas: false, est: 30 }, { id: "p177", sr: 177, name: "Jishan Adil", country: "India", age: 26, role: "BOWLER", roles: "S", base: 30, set: "USP3", capped: false, overseas: false, est: 30 }, { id: "p178", sr: 178, name: "Khairullah Nikmal", country: "Afghanistan", age: 19, role: "BOWLER", roles: "S", base: 30, set: "USP3", capped: false, overseas: true, est: 30 }, { id: "p179", sr: 179, name: "Mayur Patel", country: "India", age: 25, role: "BOWLER", roles: "S", base: 30, set: "USP3", capped: false, overseas: false, est: 30 }, { id: "p180", sr: 180, name: "Ramesh Kumar", country: "India", age: 28, role: "BOWLER", roles: "S", base: 30, set: "USP3", capped: false, overseas: false, est: 30 }, { id: "p181", sr: 181, name: "Tejpreet Singh", country: "India", age: 26, role: "BOWLER", roles: "S", base: 30, set: "USP3", capped: false, overseas: false, est: 30 }, { id: "p15", sr: 15, name: "Wanindu Hasaranga", country: "Sri Lanka", age: 29, role: "ALL-ROUNDER", roles: "AS", base: 200, set: "AL4", capped: true, overseas: true, est: 200, notes: "With LSG in 2026" }, { id: "p182", sr: 182, name: "Chris Green", country: "Australia", age: 33, role: "ALL-ROUNDER", roles: "AS", base: 75, set: "AL4", capped: true, overseas: true, est: 75 }, { id: "p183", sr: 183, name: "Dunith Wellalage", country: "Sri Lanka", age: 24, role: "ALL-ROUNDER", roles: "AS", base: 100, set: "AL4", capped: true, overseas: true, est: 100 }, { id: "p184", sr: 184, name: "Eathan Bosch", country: "South Africa", age: 28, role: "ALL-ROUNDER", roles: "AP", base: 75, set: "AL4", capped: true, overseas: true, est: 75 }, { id: "p185", sr: 185, name: "Jason Smith", country: "South Africa", age: 32, role: "ALL-ROUNDER", roles: "AP", base: 75, set: "AL4", capped: true, overseas: true, est: 75 }, { id: "p186", sr: 186, name: "Zak Foulkes", country: "New Zealand", age: 24, role: "ALL-ROUNDER", roles: "AP", base: 100, set: "AL4", capped: true, overseas: true, est: 100, notes: "With CSK in 2026" }, { id: "p285", sr: 285, name: "George Linde", country: "South Africa", age: 35, role: "ALL-ROUNDER", roles: "AS", base: 125, set: "AL4", capped: true, overseas: true, est: 125, notes: "Late addition to the official list", late: true }, { id: "p187", sr: 187, name: "Billy Stanlake", country: "Australia", age: 32, role: "BOWLER", roles: "P", base: 125, set: "FA4", capped: true, overseas: true, est: 125 }, { id: "p188", sr: 188, name: "Dushmantha Chameera", country: "Sri Lanka", age: 35, role: "BOWLER", roles: "P", base: 100, set: "FA4", capped: true, overseas: true, est: 100, notes: "With DC in 2026", goa: "LSG" }, { id: "p189", sr: 189, name: "Kwena Maphaka", country: "South Africa", age: 20, role: "BOWLER", roles: "P", base: 75, set: "FA4", capped: true, overseas: true, est: 75, notes: "With RR in 2026" }, { id: "p190", sr: 190, name: "Lizaad Williams", country: "South Africa", age: 33, role: "BOWLER", roles: "P", base: 75, set: "FA4", capped: true, overseas: true, est: 75 }, { id: "p191", sr: 191, name: "Matthew Fisher", country: "New Zealand", age: 27, role: "BOWLER", roles: "P", base: 100, set: "FA4", capped: true, overseas: true, est: 100 }, { id: "p192", sr: 192, name: "Aarya Desai", country: "India", age: 23, role: "BATTER", roles: "O", base: 30, set: "UBA4", capped: false, overseas: false, est: 30 }, { id: "p193", sr: 193, name: "Adarsh Singh", country: "India", age: 21, role: "BATTER", roles: "O", base: 30, set: "UBA4", capped: false, overseas: false, est: 30 }, { id: "p194", sr: 194, name: "Danish Malewar", country: "India", age: 23, role: "BATTER", roles: "M", base: 30, set: "UBA4", capped: false, overseas: false, est: 30, notes: "With MI in 2026" }, { id: "p195", sr: 195, name: "Parth Choudhary", country: "India", age: 22, role: "BATTER", roles: "M", base: 30, set: "UBA4", capped: false, overseas: false, est: 30 }, { id: "p196", sr: 196, name: "Rohan Kunnummal", country: "India", age: 28, role: "BATTER", roles: "O", base: 30, set: "UBA4", capped: false, overseas: false, est: 30 }, { id: "p197", sr: 197, name: "Sachin Yadav", country: "India", age: 22, role: "BATTER", roles: "M", base: 30, set: "UBA4", capped: false, overseas: false, est: 30 }, { id: "p198", sr: 198, name: "Salman Nizar", country: "India", age: 29, role: "BATTER", roles: "M", base: 30, set: "UBA4", capped: false, overseas: false, est: 30 }, { id: "p199", sr: 199, name: "Yajas Sharma", country: "India", age: 21, role: "BATTER", roles: "M", base: 30, set: "UBA4", capped: false, overseas: false, est: 30 }, { id: "p200", sr: 200, name: "Aman Bhadoriya", country: "India", age: 25, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL4", capped: false, overseas: false, est: 30 }, { id: "p201", sr: 201, name: "Arjun Azad", country: "India", age: 25, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL4", capped: false, overseas: false, est: 30 }, { id: "p202", sr: 202, name: "Aryaman Singh", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL4", capped: false, overseas: false, est: 30, goa: "DC" }, { id: "p203", sr: 203, name: "Maxwell Swaminathan", country: "India", age: 28, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL4", capped: false, overseas: false, est: 30 }, { id: "p204", sr: 204, name: "Pugazhendi Akash", country: "India", age: 23, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL4", capped: false, overseas: false, est: 30 }, { id: "p205", sr: 205, name: "Ritik Tada", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL4", capped: false, overseas: false, est: 30 }, { id: "p206", sr: 206, name: "Sunny Sandhu", country: "India", age: 23, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL4", capped: false, overseas: false, est: 30 }, { id: "p207", sr: 207, name: "Yash Kadam", country: "India", age: 27, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL4", capped: false, overseas: false, est: 30 }, { id: "p208", sr: 208, name: "Anshuman Hooda", country: "India", age: 26, role: "BOWLER", roles: "P", base: 30, set: "UFA4", capped: false, overseas: false, est: 30 }, { id: "p209", sr: 209, name: "Arbind Rai", country: "India", age: 25, role: "BOWLER", roles: "P", base: 30, set: "UFA4", capped: false, overseas: false, est: 30 }, { id: "p210", sr: 210, name: "Atif Mushtaq", country: "India", age: 24, role: "BOWLER", roles: "P", base: 30, set: "UFA4", capped: false, overseas: false, est: 30 }, { id: "p211", sr: 211, name: "Ishant Bhardwaj", country: "India", age: 23, role: "BOWLER", roles: "P", base: 30, set: "UFA4", capped: false, overseas: false, est: 30 }, { id: "p212", sr: 212, name: "JJ Basson", country: "South Africa", age: 18, role: "BOWLER", roles: "P", base: 30, set: "UFA4", capped: false, overseas: true, est: 30, goa: "RR" }, { id: "p213", sr: 213, name: "Rakshan Readdi", country: "India", age: 26, role: "BOWLER", roles: "P", base: 30, set: "UFA4", capped: false, overseas: false, est: 30 }, { id: "p214", sr: 214, name: "Vidwath Kaverappa", country: "India", age: 28, role: "BOWLER", roles: "P", base: 30, set: "UFA4", capped: false, overseas: false, est: 30 }, { id: "p215", sr: 215, name: "Vijay Kumar", country: "India", age: 21, role: "BOWLER", roles: "P", base: 30, set: "UFA4", capped: false, overseas: false, est: 30 }, { id: "p216", sr: 216, name: "Blair Tickner", country: "New Zealand", age: 33, role: "BOWLER", roles: "P", base: 100, set: "FA5", capped: true, overseas: true, est: 100 }, { id: "p217", sr: 217, name: "Jayden Seales", country: "West Indies", age: 25, role: "BOWLER", roles: "P", base: 150, set: "FA5", capped: true, overseas: true, est: 150 }, { id: "p218", sr: 218, name: "Matthew Potts", country: "England", age: 28, role: "BOWLER", roles: "P", base: 75, set: "FA5", capped: true, overseas: true, est: 75 }, { id: "p219", sr: 219, name: "Reece Topley", country: "England", age: 33, role: "BOWLER", roles: "P", base: 75, set: "FA5", capped: true, overseas: true, est: 75 }, { id: "p220", sr: 220, name: "Richard Gleeson", country: "England", age: 39, role: "BOWLER", roles: "P", base: 150, set: "FA5", capped: true, overseas: true, est: 150, notes: "With RCB in 2026", goa: "PBKS" }, { id: "p286", sr: 286, name: "Hasan Mahmud", country: "Bangladesh", age: 30, role: "BOWLER", roles: "P", base: 75, set: "FA5", capped: true, overseas: true, est: 75, notes: "Late addition to the official list", late: true }, { id: "p287", sr: 287, name: "Nahid Rana", country: "Bangladesh", age: 24, role: "BOWLER", roles: "P", base: 200, set: "FA5", capped: true, overseas: true, est: 1370, notes: "Late addition to the official list", late: true, goa: "RR" }, { id: "p288", sr: 288, name: "Taskin Ahmed", country: "Bangladesh", age: 31, role: "BOWLER", roles: "P", base: 75, set: "FA5", capped: true, overseas: true, est: 75, notes: "Late addition to the official list", late: true }, { id: "p221", sr: 221, name: "Anirudh Singh", country: "India", age: 24, role: "BATTER", roles: "M", base: 30, set: "UBA5", capped: false, overseas: false, est: 30 }, { id: "p222", sr: 222, name: "Anmol Sharma", country: "India", age: 26, role: "BATTER", roles: "M", base: 30, set: "UBA5", capped: false, overseas: false, est: 30 }, { id: "p223", sr: 223, name: "Matthew de Villiers", country: "South Africa", age: 26, role: "BATTER", roles: "M", base: 30, set: "UBA5", capped: false, overseas: true, est: 30 }, { id: "p224", sr: 224, name: "Musaif Ajaz", country: "India", age: 24, role: "BATTER", roles: "M", base: 30, set: "UBA5", capped: false, overseas: false, est: 30 }, { id: "p225", sr: 225, name: "Rahul Raj Namala", country: "India", age: 26, role: "BATTER", roles: "M", base: 30, set: "UBA5", capped: false, overseas: false, est: 30 }, { id: "p226", sr: 226, name: "Atharva Ankolekar", country: "India", age: 26, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL5", capped: false, overseas: false, est: 30, notes: "With MI in 2026" }, { id: "p227", sr: 227, name: "Daksh Kamra", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL5", capped: false, overseas: false, est: 30, notes: "With KKR in 2026", goa: "CSK" }, { id: "p228", sr: 228, name: "Dev Lakra", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL5", capped: false, overseas: false, est: 30 }, { id: "p229", sr: 229, name: "Eden Apple Tom", country: "India", age: 21, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL5", capped: false, overseas: false, est: 30 }, { id: "p230", sr: 230, name: "Jordan Thompson", country: "England", age: 30, role: "ALL-ROUNDER", roles: "AP", base: 50, set: "UAL5", capped: false, overseas: true, est: 50 }, { id: "p231", sr: 231, name: "Madhav Singh Pathania", country: "India", age: 26, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL5", capped: false, overseas: false, est: 30 }, { id: "p232", sr: 232, name: "Sairaj Patil", country: "India", age: 30, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL5", capped: false, overseas: false, est: 30, goa: "KKR" }, { id: "p233", sr: 233, name: "Swapnil Singh", country: "India", age: 36, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL5", capped: false, overseas: false, est: 30, notes: "With RCB in 2026" }, { id: "p234", sr: 234, name: "Divansh Rawat", country: "India", age: 21, role: "BOWLER", roles: "P", base: 50, set: "UFA5", capped: false, overseas: false, est: 50 }, { id: "p235", sr: 235, name: "Ganesh Suthar", country: "India", age: 23, role: "BOWLER", roles: "P", base: 30, set: "UFA5", capped: false, overseas: false, est: 30 }, { id: "p236", sr: 236, name: "Jitender Rana", country: "India", age: 28, role: "BOWLER", roles: "P", base: 30, set: "UFA5", capped: false, overseas: false, est: 30 }, { id: "p237", sr: 237, name: "Lalit Yadav", country: "India", age: 31, role: "BOWLER", roles: "P", base: 30, set: "UFA5", capped: false, overseas: false, est: 30 }, { id: "p238", sr: 238, name: "Manit Jasrotia", country: "India", age: 23, role: "BOWLER", roles: "P", base: 30, set: "UFA5", capped: false, overseas: false, est: 30 }, { id: "p239", sr: 239, name: "Parush Mandal", country: "India", age: 23, role: "BOWLER", roles: "P", base: 30, set: "UFA5", capped: false, overseas: false, est: 30 }, { id: "p240", sr: 240, name: "Dheeraj Kumar", country: "India", age: 27, role: "BATTER", roles: "M", base: 30, set: "UBA6", capped: false, overseas: false, est: 30 }, { id: "p241", sr: 241, name: "S Sooraj Varma", country: "India", age: 24, role: "BATTER", roles: "M", base: 30, set: "UBA6", capped: false, overseas: false, est: 30 }, { id: "p242", sr: 242, name: "Shubham Khajuria", country: "India", age: 31, role: "BATTER", roles: "O", base: 30, set: "UBA6", capped: false, overseas: false, est: 30 }, { id: "p243", sr: 243, name: "Sumeir Zaveri", country: "India", age: 24, role: "BATTER", roles: "M", base: 30, set: "UBA6", capped: false, overseas: false, est: 30 }, { id: "p244", sr: 244, name: "Yash Bhatia", country: "India", age: 22, role: "BATTER", roles: "M", base: 30, set: "UBA6", capped: false, overseas: false, est: 30 }, { id: "p289", sr: 289, name: "Swastik Chhikara", country: "India", age: 21, role: "BATTER", roles: "O", base: 30, set: "UBA6", capped: false, overseas: false, est: 30, notes: "Late addition to the official list", late: true }, { id: "p291", sr: 291, name: "Abhinav Tejrana", country: "India", age: 26, role: "BATTER", roles: "O", base: 30, set: "UBA6", capped: false, overseas: false, est: 30, notes: "Late addition to the official list", late: true }, { id: "p299", sr: 299, name: "Joshua Brown", country: "Australia", age: 33, role: "BATTER", roles: "O", base: 40, set: "UBA6", capped: false, overseas: true, est: 40, notes: "Late addition to the official list", late: true }, { id: "p245", sr: 245, name: "Aman Khan", country: "India", age: 30, role: "ALL-ROUNDER", roles: "AFP", base: 30, set: "UAL6", capped: false, overseas: false, est: 30, notes: "With CSK in 2026", goa: "PBKS" }, { id: "p246", sr: 246, name: "Atit Sheth", country: "India", age: 31, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL6", capped: false, overseas: false, est: 30 }, { id: "p247", sr: 247, name: "Chiragvir Dhindsa", country: "India", age: 26, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL6", capped: false, overseas: false, est: 30 }, { id: "p248", sr: 248, name: "Hrithik Shokeen", country: "India", age: 26, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL6", capped: false, overseas: false, est: 30 }, { id: "p249", sr: 249, name: "Mayank Rawat", country: "India", age: 27, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL6", capped: false, overseas: false, est: 30, notes: "With MI in 2026" }, { id: "p250", sr: 250, name: "Praveen Dubey", country: "India", age: 33, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL6", capped: false, overseas: false, est: 30, notes: "With PBKS in 2026" }, { id: "p251", sr: 251, name: "Tanush Kotian", country: "India", age: 28, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL6", capped: false, overseas: false, est: 30 }, { id: "p252", sr: 252, name: "Yuvraj Chaudhary", country: "India", age: 25, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL6", capped: false, overseas: false, est: 30 }, { id: "p253", sr: 253, name: "Ajay Yadav", country: "India", age: 26, role: "BOWLER", roles: "P", base: 30, set: "UFA6", capped: false, overseas: false, est: 30 }, { id: "p254", sr: 254, name: "Gideon Peters", country: "South Africa", age: 27, role: "BOWLER", roles: "P", base: 30, set: "UFA6", capped: false, overseas: true, est: 30 }, { id: "p255", sr: 255, name: "Harsh Tanna", country: "India", age: 28, role: "BOWLER", roles: "P", base: 30, set: "UFA6", capped: false, overseas: false, est: 30 }, { id: "p256", sr: 256, name: "Irfan Umair", country: "India", age: 30, role: "BOWLER", roles: "P", base: 30, set: "UFA6", capped: false, overseas: false, est: 30 }, { id: "p257", sr: 257, name: "Sayed Irfan Aftab", country: "India", age: 23, role: "BOWLER", roles: "P", base: 30, set: "UFA6", capped: false, overseas: false, est: 30 }, { id: "p258", sr: 258, name: "Sunil Kumar", country: "India", age: 30, role: "BOWLER", roles: "P", base: 30, set: "UFA6", capped: false, overseas: false, est: 30 }, { id: "p292", sr: 292, name: "Navdeep Saini", country: "India", age: 34, role: "BOWLER", roles: "P", base: 50, set: "UFA6", capped: false, overseas: false, est: 50, notes: "With KKR in 2026. Late addition to the official list", late: true }, { id: "p259", sr: 259, name: "Divyansh Joshi", country: "India", age: 25, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL7", capped: false, overseas: false, est: 30, goa: "MI" }, { id: "p260", sr: 260, name: "Kartik Siddhu", country: "India", age: 21, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL7", capped: false, overseas: false, est: 30 }, { id: "p261", sr: 261, name: "R Rajkumar", country: "India", age: 33, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL7", capped: false, overseas: false, est: 30 }, { id: "p262", sr: 262, name: "Rajandeep Singh", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL7", capped: false, overseas: false, est: 30 }, { id: "p263", sr: 263, name: "Sammar Gajjar", country: "India", age: 23, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL7", capped: false, overseas: false, est: 30 }, { id: "p264", sr: 264, name: "Shubhang Hegde", country: "India", age: 26, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL7", capped: false, overseas: false, est: 30 }, { id: "p265", sr: 265, name: "Vanshaj Sharma", country: "India", age: 23, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL7", capped: false, overseas: false, est: 30 }, { id: "p266", sr: 266, name: "Yash Dabas", country: "India", age: 22, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL7", capped: false, overseas: false, est: 30 }, { id: "p267", sr: 267, name: "Amshi de Silva", country: "USA", age: 25, role: "ALL-ROUNDER", roles: "AP", base: 40, set: "UAL8", capped: false, overseas: true, est: 40, notes: "Associate nation player" }, { id: "p268", sr: 268, name: "Aryan Pandey", country: "India", age: 23, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL8", capped: false, overseas: false, est: 30 }, { id: "p269", sr: 269, name: "Ashwanth Valthapa", country: "India", age: 25, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL8", capped: false, overseas: false, est: 30 }, { id: "p270", sr: 270, name: "Harsh Tyagi", country: "India", age: 27, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL8", capped: false, overseas: false, est: 30 }, { id: "p271", sr: 271, name: "Luckyraj Vaghela", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL8", capped: false, overseas: false, est: 30 }, { id: "p272", sr: 272, name: "Mopada Ravikiran", country: "India", age: 24, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL8", capped: false, overseas: false, est: 30 }, { id: "p273", sr: 273, name: "Rohit Kumar", country: "India", age: 25, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL8", capped: false, overseas: false, est: 30 }, { id: "p274", sr: 274, name: "Yash Rathod", country: "India", age: 26, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL8", capped: false, overseas: false, est: 30, goa: "GT" }, { id: "p275", sr: 275, name: "Ankit Dabas", country: "India", age: 34, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL9", capped: false, overseas: false, est: 30 }, { id: "p276", sr: 276, name: "Irfan ul-Haq", country: "India", age: 30, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL9", capped: false, overseas: false, est: 30 }, { id: "p277", sr: 277, name: "Jitender Pal", country: "India", age: 27, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL9", capped: false, overseas: false, est: 30 }, { id: "p278", sr: 278, name: "Jonty Sidhu", country: "India", age: 29, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL9", capped: false, overseas: false, est: 30 }, { id: "p279", sr: 279, name: "Pavan Shankar", country: "India", age: 28, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL9", capped: false, overseas: false, est: 30 }, { id: "p280", sr: 280, name: "Rohan Rana", country: "India", age: 25, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL9", capped: false, overseas: false, est: 30, goa: "LSG" }, { id: "p281", sr: 281, name: "Siddhant Bansal", country: "India", age: 28, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL9", capped: false, overseas: false, est: 30 }, { id: "p282", sr: 282, name: "Sumit Sharma", country: "India", age: 26, role: "ALL-ROUNDER", roles: "AP", base: 30, set: "UAL9", capped: false, overseas: false, est: 30 }, { id: "p290", sr: 290, name: "Utkarsh Singh", country: "India", age: 28, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL9", capped: false, overseas: false, est: 30, notes: "Late addition to the official list", late: true }, { id: "p293", sr: 293, name: "Ajay Kookana", country: "India", age: 33, role: "ALL-ROUNDER", roles: "AS", base: 30, set: "UAL9", capped: false, overseas: false, est: 30, notes: "Late addition to the official list", late: true }, { id: "p1", sr: 1, name: "Bevon Jacobs", country: "New Zealand", age: 24, role: "BATTER", roles: "FA", base: 200, set: "BA2", capped: true, overseas: true, est: 200 }, { id: "p2", sr: 2, name: "Daryl Mitchell", country: "New Zealand", age: 35, role: "BATTER", roles: "MA", base: 200, set: "BA2", capped: true, overseas: true, est: 200 }, { id: "p5", sr: 5, name: "Pathum Nissanka", country: "Sri Lanka", age: 28, role: "BATTER", roles: "O", base: 75, set: "BA2", capped: true, overseas: true, est: 75, notes: "With DC in 2026" }, { id: "p284", sr: 284, name: "Shamim Hossain", country: "Bangladesh", age: 26, role: "BATTER", roles: "F", base: 75, set: "BA2", capped: true, overseas: true, est: 75, notes: "Late addition to the official list", late: true }, { id: "p295", sr: 295, name: "Jordan Hermann", country: "South Africa", age: 25, role: "BATTER", roles: "O", base: 75, set: "BA2", capped: true, overseas: true, est: 75, notes: "Late addition to the official list", late: true }, { id: "p296", sr: 296, name: "Tim Robinson", country: "New Zealand", age: 24, role: "BATTER", roles: "O", base: 75, set: "BA2", capped: true, overseas: true, est: 75, notes: "Late addition to the official list", late: true }, { id: "p300", sr: 300, name: "Pavan Rathnayake", country: "Sri Lanka", age: 24, role: "BATTER", roles: "M", base: 75, set: "BA2", capped: true, overseas: true, est: 75, notes: "Late addition to the official list", late: true }, { id: "p301", sr: 301, name: "Tawhid Hridoy", country: "Bangladesh", age: 26, role: "BATTER", roles: "M", base: 75, set: "BA2", capped: true, overseas: true, est: 75, notes: "Late addition to the official list", late: true }] };

// src/tokens.ts
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
var Tokens = class {
  secret;
  constructor(secret) {
    this.secret = secret;
  }
  mac(b) {
    return createHmac("sha256", this.secret).update(b).digest("base64url");
  }
  sign(c) {
    const b = Buffer.from(JSON.stringify(c)).toString("base64url");
    return `${b}.${this.mac(b)}`;
  }
  verify(t) {
    const [b, m, x] = String(t).split(".");
    if (!b || !m || x !== void 0) return null;
    const want = Buffer.from(this.mac(b)), got = Buffer.from(m);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    try {
      return JSON.parse(Buffer.from(b, "base64url").toString());
    } catch {
      return null;
    }
  }
};
var ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
var roomCode = () => [...randomBytes(6)].map((b) => ALPHA[b % 32]).join("");
var shortId = () => randomBytes(9).toString("base64url");

// src/room.ts
var official = official_default;
var poolDef = (custom) => custom ? { players: custom, sets: setsOf(custom), teams: official.teams } : { players: official.players, sets: official.sets, teams: official.teams };
var now = () => performance.now();
var Room = class {
  code;
  auction;
  people;
  invites;
  socks = /* @__PURE__ */ new Map();
  view;
  sig = "";
  last = now();
  lastClock = 0;
  auditSaved;
  pending = [];
  emptySince = 0;
  idleSince = Date.now();
  d;
  constructor(saved, d, recovered = false) {
    this.d = d;
    this.code = saved.code;
    this.people = saved.people;
    this.invites = saved.invites;
    this.auction = new Auction(poolDef(saved.pool), saved.state);
    this.auction.onResult = (r) => this.pending.push(r);
    this.auditSaved = recovered ? saved.state.audit.length : 0;
    if (recovered) this.auction.pauseFor("The server restarted. The host can resume.");
    this.view = makeView(this.auction);
    this.sig = this.signature();
  }
  get mode() {
    return this.auction.s.config.mode;
  }
  get connected() {
    return this.socks.size;
  }
  // ---- seats ----
  seatToken(p) {
    return this.d.tokens.sign({ k: "seat", r: this.code, p: p.id, v: p.version });
  }
  person(id2) {
    return this.people.find((p) => p.id === id2);
  }
  join(name, spectator) {
    if (this.people.length >= 200) return "This room is full.";
    const p = { id: shortId(), name: clean(name, 24) || "Guest", role: spectator ? "spectator" : "player", team: null, version: 1, lastId: 0 };
    this.people.push(p);
    this.savePeople();
    this.sendRoom();
    return p;
  }
  /** An assigned link always leads back to the same seat, so it also works for reconnecting on another device. */
  joinInvite(team, v, name) {
    const inv = this.invites[team];
    if (!inv || inv.v !== v) return "This invitation was replaced or revoked. Ask the host for a new link.";
    const seat = inv.person && this.person(inv.person);
    if (seat && seat.team === team) return seat;
    if (this.taken(team, "")) return `${team} already has a player. Ask the host for another franchise.`;
    const p = this.join(name, false);
    if (typeof p === "string") return p;
    p.team = team;
    inv.person = p.id;
    this.syncSeats();
    return p;
  }
  syncSeats() {
    const idle = this.auction.s.config.wisher ? "none" : "ai";
    for (const t of TEAM_IDS) this.auction.setController(t, this.people.some((p) => p.team === t) ? "human" : idle);
    this.savePeople();
    this.sendRoom();
    this.flush();
  }
  savePeople() {
    this.d.store.people({ code: this.code, people: this.people, invites: this.invites });
  }
  taken(team, except) {
    return !this.auction.s.config.allowDuplicate && this.people.some((p) => p.team === team && p.id !== except);
  }
  info() {
    const s = this.auction.s;
    return { code: this.code, mode: s.config.mode, publicUrl: this.d.publicUrl, dataLabel: s.config.pool === "official" ? official.meta.status : "Custom pool", people: this.people.map((p) => ({ id: p.id, name: p.name, role: p.role, team: p.team, online: this.socks.has(p.id) })) };
  }
  // ---- connections ----
  connect(ws, p) {
    const old = this.socks.get(p.id);
    if (old && old !== ws) {
      this.send(old, { t: "bye", reason: "You opened this seat somewhere else." });
      old.close(4001);
    }
    this.socks.set(p.id, ws);
    this.emptySince = 0;
    this.tick();
    this.send(ws, { t: "init", you: this.you(p), room: this.info(), view: { ...this.view, clock: clockOf(this.auction) }, pool: { ...this.auction.pool }, seq: p.lastId, now: Date.now() });
    this.sendRoom();
  }
  disconnect(ws, p) {
    if (this.socks.get(p.id) !== ws) return;
    this.socks.delete(p.id);
    this.idleSince = Date.now();
    if (!this.socks.size) this.emptySince = Date.now();
    this.sendRoom();
  }
  you(p) {
    return { id: p.id, role: p.role, team: p.team };
  }
  send(ws, m) {
    if (ws.readyState === 1) ws.send(JSON.stringify(m));
  }
  cast(m) {
    const x = JSON.stringify(m);
    for (const ws of this.socks.values()) if (ws.readyState === 1) ws.send(x);
  }
  sendRoom() {
    const room = this.info();
    for (const [id2, ws] of this.socks) {
      const p = this.person(id2);
      if (p) this.send(ws, { t: "room", room, you: this.you(p) });
    }
  }
  handle(ws, p, m) {
    if (m.t === "ping") return this.send(ws, { t: "pong", c: m.c, now: Date.now() });
    if (m.t === "hello") return;
    const reply = (error, extra = {}) => this.send(ws, { t: "ack", id: m.id, ok: !error, ...error && { error }, ...extra });
    if (m.id <= p.lastId) return reply("That request was already handled.");
    p.lastId = m.id;
    const host = p.role === "host", a = this.auction;
    switch (m.t) {
      case "intent": {
        if (p.role === "spectator") return reply("Spectators can watch but not take part.");
        this.advance();
        const r = a.act({ host, team: p.team, name: p.name }, m.i);
        reply(r.ok ? void 0 : r.error, r.ok ? { at: Date.now() } : { confirm: r.confirm });
        return this.flush();
      }
      case "claim": {
        if (p.role === "spectator") return reply("Spectators cannot take a franchise.");
        if (this.mode === "assigned" && !host) return reply("The host assigns franchises in this room.");
        if (a.s.phase !== "lobby") return reply("Franchises are locked once the auction starts.");
        if (m.team && this.taken(m.team, p.id)) return reply(`${m.team} is already taken.`);
        p.team = m.team;
        reply();
        return this.syncSeats();
      }
      case "assign": {
        const q = this.person(m.person);
        if (!host) return reply("Only the host can assign franchises.");
        if (!q || q.role === "spectator") return reply("That participant cannot hold a franchise.");
        if (m.team && this.taken(m.team, q.id)) return reply(`${m.team} is already taken.`);
        for (const i of Object.values(this.invites)) if (i.person === q.id) {
          i.v++;
          i.person = null;
        }
        q.team = m.team;
        a.audit(`Host (${p.name})`, "Seat change", `${q.name}: ${m.team ?? "no franchise"}`);
        reply();
        return this.syncSeats();
      }
      case "remove": {
        const q = this.person(m.person);
        if (!host) return reply("Only the host can remove participants.");
        if (!q || q.role === "host") return reply("That participant cannot be removed.");
        for (const i of Object.values(this.invites)) if (i.person === q.id) {
          i.v++;
          i.person = null;
        }
        this.people = this.people.filter((x) => x !== q);
        const s = this.socks.get(q.id);
        if (s) {
          this.send(s, { t: "bye", reason: "The host removed you from this room." });
          this.socks.delete(q.id);
          s.close(4003);
        }
        a.audit(`Host (${p.name})`, "Participant removed", q.name);
        reply();
        return this.syncSeats();
      }
      case "invite": {
        if (!host) return reply("Only the host can create invitations.");
        const i = this.invites[m.team] ??= { v: 1, person: null };
        if (m.renew) {
          i.v++;
          i.person = null;
        }
        this.savePeople();
        return reply(void 0, { url: `${this.d.publicUrl}/room/${this.code}?team=${m.team}&token=${this.d.tokens.sign({ k: "invite", r: this.code, team: m.team, v: i.v })}` });
      }
      case "records":
        return this.send(ws, { t: "records", id: m.id, records: recordsOf(a) });
    }
  }
  // ---- loop ----
  advance() {
    const t = now();
    this.auction.advance(Math.min(t - this.last, 6e4));
    this.last = t;
  }
  tick() {
    if (this.emptySince && Date.now() - this.emptySince > 3e4) {
      this.auction.pauseFor("Everyone left the room. The host can resume.");
      this.emptySince = 0;
    }
    this.advance();
    this.flush();
    const c = clockOf(this.auction);
    if (c.running && Date.now() - this.lastClock >= 1e3) {
      this.lastClock = Date.now();
      this.cast({ t: "clock", clock: c, now: Date.now() });
    }
  }
  signature() {
    const s = this.auction.s, x = s.accel;
    return [s.phase, s.paused, s.nav, s.seq, s.logN, s.audit.length, s.lot?.passed.length, x.stage, x.list.length, x.savedAt, s.config.seconds].join();
  }
  /** Broadcast what changed, then persist. Nothing is sent or written while only the clock moves. */
  flush() {
    const sig = this.signature();
    if (sig === this.sig) return;
    this.sig = sig;
    const next = makeView(this.auction);
    const p = diff(this.view, next);
    if (p) {
      this.lastClock = Date.now();
      this.cast({ t: "patch", p, now: Date.now() });
    }
    this.view = next;
    this.save();
  }
  save() {
    const a = this.auction.s.audit;
    this.d.store.save(this.code, this.auction.s, a.slice(this.auditSaved), this.pending);
    this.auditSaved = a.length;
    this.pending = [];
  }
  shutdown() {
    this.advance();
    this.save();
    this.savePeople();
    for (const ws of this.socks.values()) ws.close(1012);
  }
};

// src/store.ts
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes as randomBytes2 } from "node:crypto";
var Store = class {
  db;
  constructor(path) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rooms(code TEXT PRIMARY KEY, created INTEGER, updated INTEGER, ended INTEGER DEFAULT 0, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pools(room TEXT PRIMARY KEY REFERENCES rooms(code) ON DELETE CASCADE, players TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS participants(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, id TEXT, name TEXT, role TEXT, team TEXT, version INTEGER, last_id INTEGER, PRIMARY KEY(room,id));
      CREATE TABLE IF NOT EXISTS invites(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, team TEXT, version INTEGER, person TEXT, PRIMARY KEY(room,team));
      CREATE TABLE IF NOT EXISTS results(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, lot INTEGER, at INTEGER, player TEXT, name TEXT, set_code TEXT, round TEXT, outcome TEXT, team TEXT, price INTEGER, manual INTEGER, voided INTEGER, PRIMARY KEY(room,lot,at));
      CREATE TABLE IF NOT EXISTS bids(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, seq INTEGER, lot INTEGER, at INTEGER, team TEXT, price INTEGER, by_kind TEXT, reason TEXT, PRIMARY KEY(room,seq));
      CREATE TABLE IF NOT EXISTS audit(room TEXT REFERENCES rooms(code) ON DELETE CASCADE, n INTEGER, at INTEGER, actor TEXT, action TEXT, detail TEXT, PRIMARY KEY(room,n));`);
  }
  secret() {
    const r = this.db.prepare("SELECT v FROM settings WHERE k=?").get("secret");
    if (r) return r.v;
    const v = randomBytes2(32).toString("hex");
    this.db.prepare("INSERT INTO settings VALUES(?,?)").run("secret", v);
    return v;
  }
  tx(f) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      f();
      this.db.exec("COMMIT");
    } catch (e2) {
      this.db.exec("ROLLBACK");
      throw e2;
    }
  }
  create(r) {
    this.tx(() => {
      this.db.prepare("INSERT INTO rooms(code,created,updated,state) VALUES(?,?,?,?)").run(r.code, r.createdAt, r.createdAt, JSON.stringify(r.state));
      if (r.pool) this.db.prepare("INSERT INTO pools VALUES(?,?)").run(r.code, JSON.stringify(r.pool));
    });
    this.people(r);
  }
  people(r) {
    this.tx(() => {
      this.db.prepare("DELETE FROM participants WHERE room=?").run(r.code);
      this.db.prepare("DELETE FROM invites WHERE room=?").run(r.code);
      const a = this.db.prepare("INSERT INTO participants VALUES(?,?,?,?,?,?,?)"), b = this.db.prepare("INSERT INTO invites VALUES(?,?,?,?)");
      for (const p of r.people) a.run(r.code, p.id, p.name, p.role, p.team, p.version, p.lastId);
      for (const [t, i] of Object.entries(r.invites)) b.run(r.code, t, i.v, i.person);
    });
  }
  /** One transaction per change: the state snapshot, new audit rows, and the bid if there was one. */
  save(code, state, audit, results) {
    this.tx(() => {
      this.db.prepare("UPDATE rooms SET state=?, updated=?, ended=? WHERE code=?").run(JSON.stringify(state), Date.now(), state.phase === "ended" ? 1 : 0, code);
      const a = this.db.prepare("INSERT OR REPLACE INTO audit VALUES(?,?,?,?,?,?)");
      for (const e2 of audit) a.run(code, e2.n, e2.wall, e2.actor, e2.action, e2.detail);
      const r = this.db.prepare("INSERT OR REPLACE INTO results VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"), b = this.db.prepare("INSERT OR REPLACE INTO bids VALUES(?,?,?,?,?,?,?,?)");
      for (const x of results) {
        r.run(code, x.lot, x.wall, x.pid, x.name, x.set, x.round, x.outcome, x.team, x.price, +x.manual, +!!x.voided);
        for (const y of x.bids) b.run(code, y.seq, x.lot, y.wall, y.team, y.price, y.by, y.reason ?? null);
      }
    });
  }
  load(code) {
    const r = this.db.prepare("SELECT * FROM rooms WHERE code=?").get(code);
    if (!r) return null;
    const pool = this.db.prepare("SELECT players FROM pools WHERE room=?").get(code);
    const people = this.db.prepare("SELECT * FROM participants WHERE room=?").all(code).map((p) => ({ id: p.id, name: p.name, role: p.role, team: p.team, version: p.version, lastId: p.last_id }));
    const invites = Object.fromEntries(this.db.prepare("SELECT * FROM invites WHERE room=?").all(code).map((i) => [i.team, { v: i.version, person: i.person }]));
    return { code, createdAt: r.created, state: JSON.parse(r.state), pool: pool ? JSON.parse(pool.players) : null, people, invites };
  }
  count(table, code) {
    return this.db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE room=?`).get(code).c;
  }
  prune(olderThan) {
    this.db.prepare("DELETE FROM rooms WHERE updated<?").run(olderThan);
  }
  close() {
    this.db.close();
  }
};

// src/validate.ts
var int = (v, lo = 0, hi = 1e9) => Number.isInteger(v) && v >= lo && v <= hi;
var id = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v);
var isTeam = (v) => TEAM_IDS.includes(v);
var setCode = (v) => typeof v === "string" && v.length > 0 && v.length <= 16;
var flag = (v) => v === void 0 || typeof v === "boolean";
var ids = (v) => Array.isArray(v) && v.length <= 1e3 && v.every(id);
var NAV = {
  hammer: () => true,
  unsold: () => true,
  nextPlayer: () => true,
  nextSet: () => true,
  prep: () => true,
  sold: (o) => isTeam(o.team) && int(o.price, 0, 1e5),
  reset: (o) => o.scope === "lot" || o.scope === "auction",
  selectSet: (o) => setCode(o.set),
  selectPlayer: (o) => id(o.pid)
};
var FREE = {
  bid: (o) => int(o.lot, 1) && int(o.price, 1, 1e5),
  pass: (o) => int(o.lot, 1),
  start: () => true,
  pause: () => true,
  resume: () => true,
  quit: () => true,
  nominate: (o) => id(o.pid),
  unnominate: (o) => id(o.pid),
  accept: (o) => id(o.pid),
  reject: (o) => id(o.pid),
  accelAdd: (o) => ids(o.pids),
  accelRemove: (o) => id(o.pid),
  accelOrder: (o) => ids(o.list),
  accelSave: () => true,
  finalise: () => true,
  reopen: () => true,
  accelStart: () => true,
  purse: (o) => isTeam(o.team) && int(o.lakh, 0, 1e5),
  purseAll: (o) => int(o.lakh, 0, 1e5),
  speed: (o) => int(o.speed, 1, 15),
  seconds: (o) => int(o.seconds, 5, 30)
};
function parseIntent(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v, t = String(o.t);
  if (!flag(o.confirm)) return null;
  if (Object.hasOwn(NAV, t)) return int(o.nav) && NAV[t](o) ? o : null;
  return Object.hasOwn(FREE, t) && FREE[t](o) ? o : null;
}
function parseMessage(raw) {
  let o;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  if (o.t === "hello") return typeof o.token === "string" && o.token.length < 400 ? o : null;
  if (o.t === "ping") return typeof o.c === "number" ? o : null;
  if (!int(o.id, 1, Number.MAX_SAFE_INTEGER)) return null;
  switch (o.t) {
    case "intent": {
      const i = parseIntent(o.i);
      return i && { t: "intent", id: o.id, i };
    }
    case "claim":
      return o.team === null || isTeam(o.team) ? o : null;
    case "assign":
      return id(o.person) && (o.team === null || isTeam(o.team)) ? o : null;
    case "remove":
      return id(o.person) ? o : null;
    case "invite":
      return isTeam(o.team) && flag(o.renew) ? o : null;
    case "records":
      return o;
    default:
      return null;
  }
}

// src/app.ts
var MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json", ".csv": "text/csv; charset=utf-8", ".ico": "image/x-icon" };
var Bucket = class {
  m = /* @__PURE__ */ new Map();
  rate;
  burst;
  constructor(rate, burst) {
    this.rate = rate;
    this.burst = burst;
  }
  take(k) {
    const now2 = Date.now(), b = this.m.get(k) ?? { n: this.burst, t: now2 };
    b.n = Math.min(this.burst, b.n + (now2 - b.t) / 1e3 * this.rate);
    b.t = now2;
    this.m.set(k, b);
    if (this.m.size > 5e3) {
      for (const [x, y] of this.m) if (now2 - y.t > 6e5) this.m.delete(x);
    }
    if (b.n < 1) return false;
    b.n--;
    return true;
  }
};
async function startServer(o) {
  const store = new Store(o.dbPath), publicUrl2 = o.publicUrl.replace(/\/+$/, "");
  const tokens = new Tokens(o.secret || store.secret()), deps = { store, tokens, publicUrl: publicUrl2 };
  const rooms = /* @__PURE__ */ new Map();
  const get = (code) => {
    if (!/^[A-Z2-9]{6}$/.test(code)) return null;
    const r = rooms.get(code);
    if (r) return r;
    const saved = store.load(code);
    if (!saved) return null;
    const room = new Room(saved, deps, true);
    rooms.set(code, room);
    return room;
  };
  const creates = new Bucket(0.1, 10), joins = new Bucket(1, 30);
  const allowed = /* @__PURE__ */ new Set([new URL(publicUrl2).origin, "capacitor://localhost", "https://localhost", "http://localhost", "app://auction", ...o.origins ?? []]);
  const okOrigin = (x) => !x || allowed.has(x) || process.env.NODE_ENV !== "production" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(x);
  const ip = (q) => o.trustProxy && String(q.headers["x-forwarded-for"] ?? "").split(",").pop()?.trim() || q.socket.remoteAddress || "?";
  const json = (s, code, body2) => {
    s.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
    s.end(JSON.stringify(body2));
  };
  const body = (q, limit = 1e6) => new Promise((ok, bad) => {
    let n = 0;
    const parts = [];
    q.on("data", (c) => {
      if ((n += c.length) > limit) {
        bad(new Error("too large"));
        q.destroy();
      } else parts.push(c);
    });
    q.on("end", () => {
      try {
        const v = JSON.parse(Buffer.concat(parts).toString() || "{}");
        v && typeof v === "object" && !Array.isArray(v) ? ok(v) : bad(new Error("bad json"));
      } catch {
        bad(new Error("bad json"));
      }
    });
    q.on("error", bad);
  });
  const passOk = (v) => {
    const h = (x) => createHash("sha256").update(x).digest();
    return timingSafeEqual2(h(String(v ?? "")), h(o.hostPasscode));
  };
  async function api(q, s, path) {
    if (path === "/api/health") return json(s, 200, { ok: true, rooms: rooms.size });
    if (path === "/api/config") return json(s, 200, { publicUrl: publicUrl2, passcode: !!o.hostPasscode });
    if (path === "/api/rooms" && q.method === "POST") {
      if (!creates.take(ip(q))) return json(s, 429, { error: "Too many rooms created. Wait a minute and try again." });
      const b = await body(q);
      if (o.hostPasscode && !passOk(b.passcode)) return json(s, 401, { error: "That host passcode is not right." });
      const mode = b.mode;
      if (mode !== "open" && mode !== "assigned") return json(s, 400, { error: "Choose open lobby or host-assigned." });
      let pool = null;
      if (b.pool === "custom") {
        const p = sanitisePool(b.players);
        if (typeof p === "string") return json(s, 400, { error: p });
        pool = p;
      }
      const seconds = [30, 15, 10, 5].includes(b.seconds) ? b.seconds : 30, team = isTeam(b.team) ? b.team : null;
      const seed = Number.isInteger(b.seed) ? b.seed : Math.floor(Math.random() * 2 ** 31);
      const config = { mode, wisher: b.wisher === true, pool: pool ? "custom" : "official", seconds, speed: 1, seed, allowDuplicate: b.allowDuplicate === true };
      const a = Auction.create(poolDef(pool), config, team ? { [team]: "human" } : {});
      const host = { id: shortId(), name: clean(b.name, 24) || "Host", role: "host", team, version: 1, lastId: 0 };
      let code = roomCode();
      while (store.load(code)) code = roomCode();
      const saved = { code, createdAt: Date.now(), state: a.s, pool, people: [host], invites: Object.fromEntries(TEAM_IDS.filter((t) => t !== team).map((t) => [t, { v: 1, person: null }])) };
      store.create(saved);
      const room2 = new Room(saved, deps);
      rooms.set(code, room2);
      return json(s, 201, { code, token: room2.seatToken(host) });
    }
    const m = path.match(/^\/api\/rooms\/([A-Za-z0-9]{6})(\/join)?$/), room = m && get(m[1].toUpperCase());
    if (m) {
      if (!joins.take(ip(q))) return json(s, 429, { error: "Too many attempts. Wait a moment and try again." });
      if (!room) return json(s, 404, { error: "No room has that code." });
      if (!m[2] && q.method === "GET") return json(s, 200, { code: room.code, mode: room.mode, phase: room.auction.s.phase, pool: room.auction.s.config.pool });
      if (m[2] && q.method === "POST") {
        const b = await body(q, 1e4);
        let p;
        if (b.invite) {
          const c = tokens.verify(String(b.invite));
          if (!c || c.k !== "invite" || c.r !== room.code || !isTeam(c.team)) return json(s, 403, { error: "This invitation link is not valid for this room." });
          p = room.joinInvite(c.team, c.v, String(b.name ?? ""));
        } else p = room.join(String(b.name ?? ""), b.spectator === true);
        return typeof p === "string" ? json(s, 403, { error: p }) : json(s, 200, { code: room.code, token: room.seatToken(p) });
      }
    }
    json(s, 404, { error: "Not found" });
  }
  const web = o.webDir && existsSync(o.webDir) ? resolve(o.webDir) : null;
  const zipped = /* @__PURE__ */ new Map();
  function files(q, s, path) {
    if (!web) return json(s, 404, { error: "Web build not found. Run npm run build." });
    let f = resolve(join(web, normalize(decodeURIComponent(path))));
    const hit = f.startsWith(web) && existsSync(f) && statSync(f).isFile();
    if (!hit) {
      if (extname(path) && !path.startsWith("/room/")) {
        s.writeHead(404).end();
        return;
      }
      f = join(web, "index.html");
    }
    const html = f.endsWith(".html");
    const zip = /\.(html|js|css|json|svg|webmanifest|csv)$/.test(f) && /\bgzip\b/.test(String(q.headers["accept-encoding"] ?? ""));
    if (zip && !zipped.has(f)) zipped.set(f, gzipSync(readFileSync(f)));
    s.writeHead(200, {
      ...zip && { "content-encoding": "gzip" },
      vary: "accept-encoding",
      "content-type": MIME[extname(f)] ?? "application/octet-stream",
      "cache-control": /[/\\]assets[/\\]/.test(f) ? "public, max-age=31536000, immutable" : "no-cache",
      ...html && { "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'" }
    });
    if (q.method === "HEAD") return void s.end();
    if (zip) return void s.end(zipped.get(f));
    createReadStream(f).pipe(s);
  }
  const http = createServer((q, s) => {
    const origin = q.headers.origin, path = (q.url ?? "/").split("?")[0];
    s.setHeader("x-content-type-options", "nosniff");
    s.setHeader("referrer-policy", "no-referrer");
    s.setHeader("x-frame-options", "DENY");
    if (publicUrl2.startsWith("https:")) s.setHeader("strict-transport-security", "max-age=31536000");
    if (path.startsWith("/api/")) {
      if (!okOrigin(origin)) return json(s, 403, { error: "Origin not allowed" });
      if (origin) {
        s.setHeader("access-control-allow-origin", origin);
        s.setHeader("vary", "origin");
        s.setHeader("access-control-allow-headers", "content-type");
      }
      if (q.method === "OPTIONS") {
        s.writeHead(204).end();
        return;
      }
      api(q, s, path).catch((e2) => {
        if (!s.headersSent) json(s, e2.message === "too large" ? 413 : 400, { error: e2.message === "too large" ? "That upload is too large." : "That request could not be read." });
      });
      return;
    }
    if (q.method !== "GET" && q.method !== "HEAD") {
      s.writeHead(405).end();
      return;
    }
    try {
      files(q, s, path);
    } catch {
      s.writeHead(400).end();
    }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });
  http.on("upgrade", (q, sock, head) => {
    if ((q.url ?? "").split("?")[0] !== "/ws" || !okOrigin(q.headers.origin)) {
      sock.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      return sock.destroy();
    }
    wss.handleUpgrade(q, sock, head, (ws) => wss.emit("connection", ws));
  });
  const alive = /* @__PURE__ */ new WeakMap();
  wss.on("connection", (ws) => {
    let room = null, who = null, strikes = 0;
    const limit = new Bucket(15, 40);
    alive.set(ws, true);
    const bye = (reason, code = 4e3) => {
      ws.send(JSON.stringify({ t: "bye", reason }));
      ws.close(code);
    };
    const late = setTimeout(() => {
      if (!who) bye("No sign-in received.", 4002);
    }, 8e3);
    ws.on("pong", () => alive.set(ws, true));
    ws.on("error", () => {
    });
    ws.on("message", (data, bin) => {
      if (!limit.take("x")) {
        if (++strikes > 60) bye("Too many messages.", 4008);
        return;
      }
      const m = bin ? null : parseMessage(String(data));
      if (!m) {
        if (++strikes > 10) bye("Too many invalid messages.", 4008);
        else ws.send(JSON.stringify({ t: "ack", id: 0, ok: false, error: "That message was not understood." }));
        return;
      }
      if (m.t === "hello") {
        if (who) return;
        const c = tokens.verify(m.token), r = c?.k === "seat" ? get(c.r) : null, p = c?.k === "seat" && r ? r.person(c.p) : void 0;
        if (!r || !p || c.v !== p.version) return bye("Your seat in this room is no longer valid.", 4003);
        clearTimeout(late);
        room = r;
        who = p;
        return r.connect(ws, p);
      }
      if (!room || !who) return bye("Sign in first.", 4002);
      if (room.person(who.id) !== who) return bye("The host removed you from this room.", 4003);
      room.handle(ws, who, m);
    });
    ws.on("close", () => {
      clearTimeout(late);
      if (room && who) room.disconnect(ws, who);
    });
  });
  const loop = setInterval(() => {
    for (const [c, r] of rooms) {
      try {
        r.tick();
      } catch (e2) {
        console.error(`room ${c}`, e2);
      }
    }
  }, 100);
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.get(ws)) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, 15e3);
  const sweep = setInterval(() => {
    for (const [c, r] of rooms) if (!r.connected && Date.now() - r.idleSince > 36e5) {
      r.save();
      rooms.delete(c);
    }
    store.prune(Date.now() - (o.ttlDays ?? 30) * 864e5);
  }, 6e5);
  await new Promise((ok) => http.listen(o.port, ok));
  const addr = http.address(), port2 = typeof addr === "object" && addr ? addr.port : o.port;
  return { port: port2, rooms, store, async stop() {
    clearInterval(loop);
    clearInterval(beat);
    clearInterval(sweep);
    for (const r of rooms.values()) r.shutdown();
    for (const c of wss.clients) c.terminate();
    wss.close();
    await new Promise((ok) => http.close(ok));
    store.close();
  } };
}

// src/index.ts
var e = process.env;
var port = Number(e.PORT) || 8787;
if (e.NODE_ENV === "production" && !e.PUBLIC_URL) {
  console.error("PUBLIC_URL must be set in production, for example https://auction.example.com");
  process.exit(1);
}
var publicUrl = e.PUBLIC_URL || `http://localhost:${port}`;
var app = await startServer({
  port,
  publicUrl,
  dbPath: e.DATABASE_PATH || "./data/runtime/auction.sqlite",
  webDir: e.WEB_DIR || fileURLToPath(new URL("../../../apps/web/dist", import.meta.url)),
  secret: e.TOKEN_SECRET,
  hostPasscode: e.HOST_PASSCODE,
  origins: e.ALLOWED_ORIGINS?.split(",").map((x) => x.trim()).filter(Boolean),
  trustProxy: e.TRUST_PROXY === "1",
  ttlDays: Number(e.ROOM_TTL_DAYS) || 30
});
console.log(`IPL Mock Auction server on port ${app.port}, public URL ${publicUrl}`);
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => {
  app.stop().then(() => process.exit(0));
});
