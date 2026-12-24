import { pref } from './platform.ts'
let ctx: AudioContext | null = null
export const sound = {
  on: pref.get('sound') === '1',
  set(v: boolean) { this.on = v; pref.set('sound', v ? '1' : null); if (v) { ctx ??= new AudioContext(); void ctx.resume(); this.tick() } },
  tone(f: number, at: number, len: number, type: OscillatorType = 'sine', vol = 0.15) {
    if (!this.on) return
    try { ctx ??= new AudioContext(); if (ctx.state !== 'running') void ctx.resume(); const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain(); o.type = type; o.frequency.value = f; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + len); o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + len) } catch { /* the browser refused audio */ }
  },
  tick() { this.tone(1100, 0, 0.05, 'square', 0.05) },
  gavel() { this.tone(170, 0, 0.12, 'triangle', 0.5); this.tone(120, 0.16, 0.2, 'triangle', 0.5) },
  sold() { this.gavel(); [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.35 + i * 0.11, 0.3, 'triangle', 0.14)) },
  unsold() { this.gavel(); this.tone(220, 0.35, 0.3, 'sine', 0.14); this.tone(165, 0.55, 0.45, 'sine', 0.14) },
}
