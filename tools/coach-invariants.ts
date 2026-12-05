// ─── FUZZER D'INVARIANTS POKER — 1 000 mains + bancs dédiés ───────────────────────
// Joue 1 000 mains COMPLÈTES (500 Barrel Mastery + 500 Marrakech Turbo Sim, héros qui suit le
// coach ou dévie au hasard pour explorer les branches) et vérifie à CHAQUE décision les 7
// invariants du coach ; + bancs dédiés (outs exacts, JJ/TT sur K-6-3, Turn Projection, mix des
// lignes Barrel Mastery). Sort en code 1 et liste les anomalies règle par règle.
//   npm run bench:fuzz          (inclus dans npm run check)
//   HANDS=… SEED=… pour changer la taille / la graine
import type { Card } from '../src/renderer/src/lib/postflopAdvisor'
import { bestHandScore } from '../src/renderer/src/lib/pokerEngine'
import {
  generateMarrakechScenario, startHand, heroOptions, judge as mkJudge, play as mkPlay, boardAt, opponentsOf, sprOf, handClass, flushDanger,
  isDry, type MScenario, type MState, type MOpt, type Verdict, type MMode,
} from '../src/renderer/src/lib/marrakechSim'
import { generateBarrelSpot, generateBalancedSpot, PLAN_MIX, startBarrel, barrelOptions, judgeBarrel, playBarrel, optimalPlan } from '../src/renderer/src/lib/barrelMastery'
import locFr from '../src/renderer/src/i18n/locales/fr.json'
import { drawOuts, generateTurnSpot, turnImpact, classifyTurn, turnBoxImpact } from '../src/renderer/src/lib/turnProjection'

const HANDS = Number(process.env.HANDS ?? 1000)
const SEED = Number(process.env.SEED ?? 20261205)
function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const rnd = mulberry(SEED)
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)]
const RV: Record<string, number> = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13, A: 14 }
const RANKS = '23456789TJQKA'.split('')
const SUITS = ['♠', '♥', '♦', '♣']
const DECK: Card[] = SUITS.flatMap(s => RANKS.map(r => ({ rank: r, suit: s } as Card)))
const same = (a: Card, b: Card) => a.rank === b.rank && a.suit === b.suit
const cs = (c: Card[]) => c.map(x => x.rank + x.suit).join(' ')
const BETS: MOpt[] = ['bet33', 'bet66', 'bet80', 'bet100', 'shove', 'raise']

// ── the 7 rules ──
const RULES = [
  'R1 multiway → heads-up : la turn / river sont rejugées en HU',
  'R2 doublette basse : pas de 2-barrel bluff (< 6 outs)',
  'R3 outs exacts + gutshot vs STATION / 8+ outs à SPR ≤ 2.5',
  'R4 board couleur sans bloqueur : pas de value bet avec une paire',
  'R5 JJ / TT sur flop sec à une overcard : c-bet 33 % ≥ 70/100',
  'R6 panneaux synchronisés (impact turn ⇄ action, textes non dupliqués)',
  'R7 mix des lignes Barrel Mastery (30/30/20/20)',
]
const checks = RULES.map(() => 0), bad = RULES.map(() => 0)
const samples: string[][] = RULES.map(() => [])
const sub: Record<string, [number, number]> = {}
const chk = (r: number, ok: boolean, what: () => string, part?: string) => {
  checks[r]++
  if (part) { sub[part] ??= [0, 0]; sub[part][0]++; if (!ok) sub[part][1]++ }
  if (!ok) { bad[r]++; if (samples[r].length < 4) samples[r].push(what()) }
}

const MW_KEYS = new Set(['mb.wMwCheck', 'mk.wMwCheck', 'mk.wMwControl', 'mk.wMwValue', 'mk.wMwSemi', 'mk.wMwDrawCheck', 'mk.wMwCallDraw', 'mk.wMwFoldMedium'])
const heroOf = (st: MState) => st.ps.find(p => p.hero)!
const toCallOf = (st: MState) => Math.max(...st.ps.map(p => p.bet)) - heroOf(st).bet
const ownPair = (hole: Card[], board: Card[]) => hole[0].rank === hole[1].rank || hole.some(h => board.some(b => b.rank === h.rank))
/** The profile the judge reads in PRO mode (heads-up = the villain's). */
const proTag = (st: MState) => { const o = opponentsOf(st); return o.some(p => p.tag === 'station') ? 'station' : o.every(p => p.tag === 'nit') ? 'nit' : o[0].tag }
/** The sentence the debrief SHOWS (FR locale, placeholders filled). */
const text = (key: string, p: Record<string, string | number>) => {
  const str = key.split('.').reduce((o: any, k) => o?.[k], locFr as any)
  return typeof str === 'string' ? str.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => String(p[k] ?? '')) : key
}
const dupKeys: Record<string, number> = {}

/** Every postflop decision of the hero (no bet to face → the barrel question). */
function auditDecision(trainer: 'BM' | 'MK', scn: MScenario, st: MState, v: Verdict, mode: MMode) {
  const board = boardAt(scn, st.street), flop = board.slice(0, 3)
  const opps = opponentsOf(st)
  const free = toCallOf(st) <= 0
  const where = () => `${trainer} ${mode} ${st.street} ${cs(scn.hole)} | ${cs(board)} | ${opps.length + 1} joueurs → ${v.best} (${v.why.key})`
  // R1 — a heads-up decision never reads a multiway explanation
  if (opps.length === 1) chk(0, !MW_KEYS.has(v.why.key), where)
  if (!free) return
  const hi = st.ps.findIndex(p => p.hero)
  const heroAgg = st.aggressor === hi
  const outs = st.street === 'river' ? 0 : drawOuts(scn.hole, board)
  const pair = ownPair(scn.hole, board)
  const fires = BETS.includes(v.best)
  // R2 — bottom card paired on the turn after a flop c-bet: no pure bluff (< 6 outs)
  if (st.street === 'turn' && heroAgg && st.heroBarrels.includes('flop') && new Set(flop.map(c => c.rank)).size === 3 && !pair && outs < 6) {
    const low = Math.min(...flop.map(c => RV[c.rank]))
    if (RV[board[3].rank] === low) chk(1, !fires, where)
  }
  // R3 — vs a STATION (PRO): ≤ 4 outs → check ; 8+ outs at SPR ≤ 2.5 as the aggressor → fire
  if (mode === 'pro' && opps.length === 1 && proTag(st) === 'station' && bestHandScore([...scn.hole, ...board]).cat === 0 && st.street !== 'river') {
    if (outs <= 4 && handClass(scn.hole, board) !== 'draw') chk(2, !fires, where)
    if (outs >= 8 && sprOf(st) <= 2.5 && heroAgg && st.street === 'turn') chk(2, fires, () => where() + ` · ${outs} outs SPR ${sprOf(st).toFixed(2)}`)
  }
  // R4 — a flush board (4 of a suit · or 3 vs a NIT on turn / river), ONE pair without a card of the suit → check
  if (st.street !== 'flop' && pair && bestHandScore([...scn.hole, ...board]).cat === 1) {
    const fd = flushDanger(scn.hole, board)
    const nitHU = mode === 'pro' && opps.length === 1 && proTag(st) === 'nit'
    if (fd === 4 || (fd === 3 && nitHU)) chk(3, v.best === 'check', where)
  }
  // R6a — the turn box never shows "aggression" when the advice is check / fold
  if (st.street === 'turn') {
    const box = turnBoxImpact(scn.hole, flop, board[3], v.best)
    chk(5, !(box === 'aggro' && !fires), () => where() + ` · encadré ${classifyTurn(scn.hole, flop, board[3]).why}`, 'R6 encadré « impact turn » ⇄ action (BM / MK)')
  }
}

/** R6b — no explanation repeated word for word on two streets (the board changed in between). */
function auditTexts(trainer: string, scn: MScenario, st: MState) {
  const post = st.steps.filter(s => s.street !== 'pre')
  if (post.length < 2) return
  const seen = new Map<string, string>()
  let dup = ''
  for (const s of post) {
    const k = (s.why.again && s.why.key === s.why.base ? text('mk.againPrefix', s.why.p) + ' ' : '') + text(s.why.key, s.why.p)
    if (seen.has(k) && seen.get(k) !== s.street) { dup = `${trainer} ${cs(scn.hole)} | ${cs(scn.board)} : « ${s.why.key} » ${seen.get(k)} = ${s.street}`; dupKeys[s.why.key] = (dupKeys[s.why.key] ?? 0) + 1 }
    seen.set(k, seen.get(k) ?? s.street)
  }
  chk(5, !dup, () => dup, 'R6 textes dupliqués d’une street à l’autre')
}

const choose = (opts: MOpt[], best: MOpt) => rnd() < 0.6 && opts.includes(best) ? best : pick(opts)
const t0 = Date.now()
let mwStarts = 0, mwToHU = 0
// ── 1 000 hands ──
for (let k = 0; k < HANDS; k++) {
  const mode: MMode = k % 2 ? 'gto' : 'pro'
  if (k % 2 === 0) {
    const scn = generateBarrelSpot({ format: (['mixed', 'mtt', 'cash'] as const)[k % 3], rnd })
    let st = startBarrel(scn)
    if (scn.multiway) mwStarts++
    for (let n = 0; n < 14 && !st.over; n++) {
      const v = judgeBarrel(scn, st, mode as 'gto' | 'pro')
      auditDecision('BM', scn, st, v, mode)
      if (scn.multiway && opponentsOf(st).length === 1) mwToHU++
      st = playBarrel(scn, st, choose(barrelOptions(scn, st), v.best), mode as 'gto' | 'pro')
    }
    auditTexts('BM', scn, st)
  } else {
    const scn = generateMarrakechScenario({ rnd })
    let st = startHand(scn)
    if (scn.multiway) mwStarts++
    for (let n = 0; n < 20 && !st.over; n++) {
      const v = mkJudge(scn, st, mode)
      if (st.street !== 'pre') {
        auditDecision('MK', scn, st, v, mode)
        if (scn.multiway && opponentsOf(st).length === 1) mwToHU++
      }
      st = mkPlay(scn, st, choose(heroOptions(scn, st), v.best), mode)
    }
    auditTexts('MK', scn, st)
  }
}

// ── R3 bis : the exact outs, recounted independently (straights / flushes by hand) ──
const isStraight = (c: Card[]) => { const v = new Set(c.map(x => RV[x.rank])); if (v.has(14)) v.add(1); for (let lo = 1; lo <= 10; lo++) if ([0, 1, 2, 3, 4].every(d => v.has(lo + d))) return true; return false }
const isFlush = (c: Card[]) => SUITS.some(s => c.filter(x => x.suit === s).length >= 5)
const sf = (c: Card[]) => isFlush(c) ? 5 : isStraight(c) ? 4 : 0
for (let k = 0; k < HANDS; k++) {
  const d = [...DECK].sort(() => rnd() - 0.5)
  const hole = d.slice(0, 2), b4 = d.slice(2, 6)
  const all = [...hole, ...b4]
  if (new Set(all.map(c => c.rank)).size < 6 || sf(all) > 0) { k--; continue }
  let outs = 0
  for (const c of d.slice(6)) if (sf([...all, c]) > sf([...b4, c])) outs++
  chk(2, drawOuts(hole, b4) === outs, () => `${cs(hole)} | ${cs(b4)} : drawOuts ${drawOuts(hole, b4)} ≠ ${outs}`)
}
{
  const C = (s: string) => s.split(' ').map(x => ({ rank: x[0], suit: ({ s: '♠', h: '♥', d: '♦', c: '♣' } as Record<string, string>)[x[1]] } as Card))
  chk(2, drawOuts(C('Th 9h'), C('5c 6d 7s Kc')) === 4, () => 'T9 sur 5-6-7-K : gutshot ≠ 4 outs')
  chk(2, drawOuts(C('Th 9h'), C('7c 8d 2s Kc')) === 8, () => 'T9 sur 7-8-2-K : OESD ≠ 8 outs')
}

// ── R5 : JJ / TT on a dry flop with ONE overcard (K-6-3 rainbow), hero = PFR ──
for (let k = 0, made = 0; made < HANDS / 4 && k < HANDS * 10; k++) {
  const scn = generateBarrelSpot({ format: (['mtt', 'cash'] as const)[k % 2], multiway: k % 3 === 0, rnd })
  const r = pick(['J', 'T'])
  const dead = scn.seats.filter(s => s.role === 'vill').flatMap(s => s.hole!)
  const [s1, s2] = SUITS.filter(s => !dead.some(c => c.rank === r && c.suit === s)).sort(() => rnd() - 0.5)
  if (!s2) continue
  const hole: [Card, Card] = [{ rank: r, suit: s1 } as Card, { rank: r, suit: s2 } as Card]
  const free = DECK.filter(c => !dead.some(x => same(x, c)) && !hole.some(x => same(x, c)))
  const over = free.filter(c => RV[c.rank] > RV[r]), under = free.filter(c => RV[c.rank] < RV[r] - 1)
  const flop = [pick(over), pick(under), pick(under)]
  if (!isDry(flop) || new Set(flop.map(c => c.rank)).size < 3 || flop.some(c => c.rank === r)) continue
  const rest = free.filter(c => !flop.some(x => same(x, c))).sort(() => rnd() - 0.5)
  scn.hole = hole; scn.board = [...flop, rest[0], rest[1]]
  scn.seats.forEach(s => { if (s.role === 'hero') s.hole = hole })
  const st = startBarrel(scn)
  if (st.over || st.street !== 'flop' || toCallOf(st) > 0) continue
  made++
  for (const mode of ['gto', 'pro'] as const) {
    for (const [name, v] of [['BM', judgeBarrel(scn, st, mode)], ['MK', mkJudge(scn, st, mode)]] as const) {
      const sc = v.best === 'bet33' ? 100 : v.alts.bet33 ?? (BETS.includes(v.best) ? 25 : 0)
      chk(4, sc >= 70, () => `${name} ${mode} ${cs(hole)} | ${cs(flop)} | ${opponentsOf(st).length + 1} joueurs (${proTag(st)}) → ${v.best} (${v.why.key}), c-bet 33 % = ${sc}/100`)
    }
  }
}

// ── R4 bis : one pair on a 4-flush river (or a 3-flush turn / river vs a NIT), no card of the suit ──
for (let k = 0, made = 0; made < HANDS / 4 && k < HANDS * 20; k++) {
  const scn = generateBarrelSpot({ format: (['mtt', 'cash'] as const)[k % 2], multiway: false, rnd })
  const vill = scn.seats.find(s => s.role === 'vill')!
  const four = k % 2 === 0
  if (!four) vill.tag = 'nit'
  const X = pick(SUITS)
  const dead = [...vill.hole!]
  const free = () => DECK.filter(c => !dead.some(x => same(x, c)))
  // the board: 4 (river) or 3 (turn / river) cards of X, the hero pairs a board card off-suit
  const xs = free().filter(c => c.suit === X).sort(() => rnd() - 0.5).slice(0, four ? 4 : 3)
  const others = free().filter(c => c.suit !== X && !xs.some(x => x.rank === c.rank)).sort(() => rnd() - 0.5)
  if (xs.length < (four ? 4 : 3) || new Set(xs.map(c => c.rank)).size < xs.length) continue
  const board = four ? [xs[0], xs[1], others[0], xs[2], xs[3]] : [xs[0], others[0], xs[1], xs[2], others[1]]
  if (new Set(board.map(c => c.rank)).size < 5) continue
  const pr = board[(k >> 1) % 5]
  const h1 = free().find(c => c.rank === pr.rank && c.suit !== X && !board.some(b => same(b, c)))
  const h2 = free().find(c => c.suit !== X && !board.some(b => b.rank === c.rank) && c.rank !== pr.rank && RV[c.rank] >= 10)
  if (!h1 || !h2) continue
  scn.hole = [h1, h2]; scn.board = board
  scn.seats.forEach(s => { if (s.role === 'hero') s.hole = scn.hole })
  let st = startBarrel(scn)
  for (let n = 0; n < 6 && !st.over; n++) {
    const target = four ? 'river' : 'turn'
    const board5 = boardAt(scn, st.street)
    if ((st.street === target || (!four && st.street === 'river')) && toCallOf(st) <= 0 && bestHandScore([...scn.hole, ...board5]).cat === 1 && flushDanger(scn.hole, board5) > 0) {
      made++
      for (const mode of ['gto', 'pro'] as const) {
        const nit = mode === 'pro'
        if (flushDanger(scn.hole, board5) === 3 && !nit) continue
        for (const [name, v] of [['BM', judgeBarrel(scn, st, mode)], ['MK', mkJudge(scn, st, mode)]] as const)
          chk(3, v.best === 'check', () => `${name} ${mode} ${st.street} ${cs(scn.hole)} | ${cs(board5)} (${vill.tag}) → ${v.best} (${v.why.key})`)
      }
    }
    st = playBarrel(scn, st, toCallOf(st) > 0 ? 'call' : 'check', 'gto')
  }
}

// ── Turn Projection : the decision map stays in sync with the exact size ──
for (let k = 0; k < HANDS; k++) {
  const s = generateTurnSpot((['cash', 'mtt'] as const)[k % 2], rnd)
  const fires = s.answer === 'barrel' || s.answer === 'shove'
  const where = () => `TP ${cs(s.hole)} | ${cs(s.flop)} ${s.turn.rank}${s.turn.suit} (${s.turnWhy}) ${s.tag} SPR ${s.sprTurn.toFixed(1)} ${s.outs} outs → ${s.answer}`
  chk(5, !(turnImpact(s) === 'aggro' && !fires), where, 'R6 Decision Map Turn Projection (case 3 ⇄ case 4)')
  if (s.turnWhy === 'pairedLow' && s.outs < 6) chk(1, !fires, where)
  if (s.tag === 'station' && s.outs <= 4 && s.turnWhy !== 'improve') chk(2, !fires, where)
  if (s.tag === 'station' && s.outs >= 8 && s.sprTurn <= 2.5 && s.turnCat !== 'stop') chk(2, fires, where)
}

// ── R7 : the Barrel Mastery line mix over 500 spots ──
const N7 = Math.max(100, Math.round(HANDS / 2))
const lines: Record<string, number> = {}
for (let k = 0; k < N7; k++) {
  const mode = k % 2 ? 'gto' as const : 'pro' as const
  const { scn } = generateBalancedSpot({ format: (['mixed', 'mtt', 'cash'] as const)[k % 3], mode, rnd })
  const pl = optimalPlan(scn, startBarrel(scn), mode).plan
  lines[pl] = (lines[pl] ?? 0) + 1
}
for (const [plan, w] of PLAN_MIX) {
  const share = (lines[plan] ?? 0) / N7
  chk(6, Math.abs(share - w) <= 0.08, () => `${plan} ${Math.round(share * 100)} % (cible ${w * 100} %)`)
}
const offPlan = N7 - PLAN_MIX.reduce((a, [p]) => a + (lines[p] ?? 0), 0)
chk(6, offPlan / N7 <= 0.08, () => `${offPlan} spots hors des 4 lignes cibles`)

// ── report ──
const pct = (a: number, b: number) => b ? (a / b * 100).toFixed(1) : '0.0'
console.log(`\nFUZZER — ${HANDS} mains (seed ${SEED}) · ${mwStarts} pots multiway au départ, ${mwToHU} décisions après passage en HU · ${((Date.now() - t0) / 1000).toFixed(1)} s\n`)
RULES.forEach((r, i) => {
  console.log(`${bad[i] ? '❌' : '✅'} ${r}\n     ${checks[i]} vérifications · ${bad[i]} anomalies (${pct(bad[i], checks[i])} %)`)
  Object.entries(sub).filter(([k]) => k.startsWith(`R${i + 1} `)).forEach(([k, [c, b]]) => console.log(`     ↳ ${k.slice(3)} : ${b} / ${c} (${pct(b, c)} %)`))
  samples[i].forEach(s => console.log('       · ' + s))
})
if (Object.keys(dupKeys).length) console.log('\nTextes dupliqués par clé : ' + Object.entries(dupKeys).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ×${n}`).join(' · '))
const lineTxt = Object.entries(lines).sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p.replace('mb.', '')} ${Math.round(n / N7 * 100)} %`).join(' · ')
console.log(`\nLignes Barrel Mastery (${N7} spots) : ${lineTxt}`)
const totC = checks.reduce((a, b) => a + b, 0), totB = bad.reduce((a, b) => a + b, 0)
console.log(`\n${'═'.repeat(52)}\n${totB ? '❌' : '✅'} CONFORMITÉ ${pct(totC - totB, totC)} % — ${totC} vérifications, ${totB} anomalies`)
if (totB) process.exit(1)
