// ─── PRO EXPLOIT divergence diagnostic ─────────────────────────────────────
// How differently does the 🔥 PRO EXPLOIT coach really play from the GTO coach AT THE
// TABLE — with the bots' styles HIDDEN (the coach only knows what the live profiler has
// seen, starting from zero)? Plays HANDS cash hands (100 BB, 9-max, stations / nits /
// regs / maniacs) in each mode and reports:
//   · % of preflop decisions where PRO's action ≠ GTO's (same spot, counterfactual),
//   · % of postflop decisions where PRO's action OR size ≠ GTO's,
//   · VPIP / PFR / aggression factor of each coach.
//   npm run bench:diverge        (HANDS=500 ITERS=120)
import { playHand, type HandState, type SimSeat, type SimDecision } from '../src/renderer/src/lib/simEngine'
import { coachDecision, makeSimDecider, type ReadsOf } from '../src/renderer/src/lib/simDeciders'
import { accumulateHand, profileOf, type ProfileCounts } from '../src/renderer/src/lib/playerProfiler'
import type { HistoryAction } from '../src/renderer/src/lib/handTypes'

const HANDS = Number(process.env.HANDS ?? 500)
const ITERS = Number(process.env.ITERS ?? 120)
const BB = 100, STACK = 100 * BB
const STYLES: SimSeat['style'][] = ['station', 'station', 'nit', 'nit', 'reg', 'reg', 'maniac', 'reg']

interface Tally { pre: number; preDiff: number; post: number; postDiff: number; hands: number; vpip: number; pfr: number; aggr: number; calls: number }

function run(mode: 'gto' | 'pro'): Tally {
  const seats: SimSeat[] = Array.from({ length: 9 }, (_, i): SimSeat => ({ id: i, stack: STACK, kind: i === 0 ? 'coach' : 'bot', tier: 2,
    style: i === 0 ? undefined : STYLES[(i - 1) % STYLES.length], hole: null, bet: 0, totalBet: 0, folded: false, allIn: false, position: '', inHand: true }))
  // The LIVE profiler: what the coach has seen of each bot so far (no hidden style).
  const counts: Record<string, ProfileCounts> = {}
  const readsOf: ReadsOf = s => { const p = profileOf(counts['S' + s.id], 2); return { tag: p.tag, vpip: p.vpip, pfr: p.pfr } }
  const tally: Tally = { pre: 0, preDiff: 0, post: 0, postDiff: 0, hands: 0, vpip: 0, pfr: 0, aggr: 0, calls: 0 }
  let handVpip = false, handPfr = false
  const same = (a: SimDecision, b: SimDecision, sizing: boolean) => a.action === b.action && (!sizing || Math.abs((a.to ?? 0) - (b.to ?? 0)) <= BB / 2)
  const base = makeSimDecider(seats, mode, ITERS, readsOf)
  const decider = (id: number, hs: HandState): SimDecision => {
    const d = base(id, hs)
    const seat = seats.find(s => s.id === id)!
    if (seat.kind !== 'coach' || !seat.hole) return d
    const other = coachDecision(seat, hs, mode === 'pro' ? 'gto' : 'pro', ITERS, readsOf)
    const pre = hs.board.length < 3
    if (pre) {
      tally.pre++; if (!same(d, other, false)) tally.preDiff++
      // spot kind (for the breakdown): raises / limps before us, our seat
      let top = hs.bb, raises = 0, limps = 0
      for (const a of hs.actions) if (a.street === 'preflop') { if (a.amount > top) { raises++; top = a.amount } else if (a.type === 'CALL' && !raises) limps++ }
      const kind = raises === 0 ? (limps ? 'iso' : 'rfi') : raises === 1 ? 'vsopen' : raises === 2 ? 'vs3bet' : 'vs4bet+'
      const k = kind + (kind === 'rfi' || kind === 'vsopen' ? ':' + seat.position : '')
      const b = (BREAK[mode][k] ??= { n: 0, diff: 0 }); b.n++; if (!same(d, other, false)) b.diff++
    } else {
      tally.post++; if (!same(d, other, true)) tally.postDiff++
      const k = hs.street + (hs.currentBet - seat.bet > 0 ? ':facing' : ':checked')
      const b = (BREAK[mode]['post ' + k] ??= { n: 0, diff: 0 }); b.n++; if (!same(d, other, true)) b.diff++
    }
    if (pre && (d.action === 'call' || d.action === 'raise' || d.action === 'bet' || d.action === 'allin')) handVpip = true
    if (pre && (d.action === 'raise' || d.action === 'bet' || d.action === 'allin')) handPfr = true
    if (!pre) { if (d.action === 'bet' || d.action === 'raise' || d.action === 'allin') tally.aggr++; else if (d.action === 'call') tally.calls++ }
    return d
  }
  let button = 0
  for (let h = 0; h < HANDS; h++) {
    for (const s of seats) { s.stack = STACK; s.inHand = true }      // cash: everyone reloads to 100 BB
    button = (button + 1) % seats.length
    handVpip = false; handPfr = false
    const hs = playHand(seats, button, BB / 2, BB, 0, decider)
    if (!hs) continue
    tally.hands++; if (handVpip) tally.vpip++; if (handPfr) tally.pfr++
    // feed the profiler with this hand (the coach reads it from the NEXT hand on)
    const acts: HistoryAction[] = hs.actions.map(a => ({ phase: a.street, seatIdx: hs.seats.findIndex(s => s.id === a.id), name: '', isHero: a.id === 0, actionType: a.type, amount: a.amount, potAfter: 0 }))
    const sawFlop = hs.board.length >= 3
    if (sawFlop) acts.splice(acts.findIndex(a => a.phase !== 'preflop') < 0 ? acts.length : acts.findIndex(a => a.phase !== 'preflop'), 0, { phase: 'flop', seatIdx: -1, name: '', isHero: false, actionType: 'FLOP', amount: 0, potAfter: 0 })
    accumulateHand(counts, i => 'S' + hs.seats[i].id,
      hs.seats.map((s, i) => ({ idx: i, isHero: s.kind === 'coach', dealt: !!s.hole, foldedAtEnd: s.folded })), acts, BB)
  }
  return tally
}

const BREAK: Record<string, Record<string, { n: number; diff: number }>> = { gto: {}, pro: {} }
const t0 = Date.now()
const gto = run('gto'), pro = run('pro')
const pct = (a: number, b: number) => `${b ? ((a / b) * 100).toFixed(1) : '0.0'} %`
const af = (t: Tally) => (t.calls ? t.aggr / t.calls : t.aggr).toFixed(2)
const line = (l: string, g: string, p: string) => console.log(`  ${l.padEnd(40)}${g.padStart(10)}${p.padStart(12)}`)
console.log(`\nDivergence PRO EXPLOIT vs GTO — ${HANDS} mains par mode, profils CACHÉS (profiler en direct)`)
console.log('  ' + '─'.repeat(62))
line('', 'GTO', '🔥 PRO')
line('Décisions préflop ≠ autre mode', pct(gto.preDiff, gto.pre), pct(pro.preDiff, pro.pre))
line('Décisions postflop ≠ (action ou taille)', pct(gto.postDiff, gto.post), pct(pro.postDiff, pro.post))
line('VPIP', pct(gto.vpip, gto.hands), pct(pro.vpip, pro.hands))
line('PFR', pct(gto.pfr, gto.hands), pct(pro.pfr, pro.hands))
line('Aggression factor postflop', af(gto), af(pro))
line('Décisions (pré / post)', `${gto.pre}/${gto.post}`, `${pro.pre}/${pro.post}`)
console.log('  ' + '─'.repeat(62) + `\n  ${((Date.now() - t0) / 1000).toFixed(1)} s`)
if (process.env.BREAKDOWN) {
  console.log('  Par spot (run PRO) : décisions / différentes du GTO')
  for (const [k, v] of Object.entries(BREAK.pro).sort((a, b) => b[1].n - a[1].n)) console.log(`    ${k.padEnd(16)} ${String(v.n).padStart(4)}  ${String(v.diff).padStart(4)}`)
}
