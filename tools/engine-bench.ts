// ─── Game-engine regression bench ──────────────────────────────────────────
// Invariant suite for the LIVE engine core (src/renderer/src/lib/pokerEngine.ts):
// hand evaluation, side pots, and bet/raise resolution incl. the incomplete-raise
// rule. These are the EXACT functions GamePage delegates to, so green here = no
// behavioural regression in the live game. Run after every engine change:
//
//   npx esbuild tools/engine-bench.ts --bundle --format=esm --outfile=_e.mjs \
//     --log-level=error && node _e.mjs && rm _e.mjs
//
import { bestHandScore, evalFive, computeSidePots, distributePayouts, resolveAction, isReopened, type BetTable } from '../src/renderer/src/lib/pokerEngine'
import { allInEquity, eval7, best7 } from '../src/renderer/src/lib/allInEquity'
import { preflopProbs, preflopStrength, POS_BONUS } from '../src/renderer/src/lib/rangeEstimator'

const C = (r: string, s: string) => ({ rank: r, suit: s })
const H = (str: string) => str.trim().split(/\s+/).map(x => C(x[0], x[1])) as any   // "Ah Kd Qc" → cards
const fail: string[] = []; let n = 0
const t = (cond: boolean, msg: string) => { n++; if (!cond) fail.push(msg) }
const sc = (str: string) => bestHandScore(H(str)).score
const cat = (str: string) => bestHandScore(H(str)).cat

// ════ A. HAND EVALUATION — category ordering ════
console.log('A. Évaluateur — ordre des catégories:')
const CATS: [string, number, string][] = [
  ['As Ks Qs Js Ts', 8, 'quinte flush'], ['9h 9d 9s 9c 2h', 7, 'carré'],
  ['Kh Kd Ks 4c 4h', 6, 'full'], ['Ah 9h 6h 3h 2h', 5, 'couleur'],
  ['7h 6d 5s 4c 3h', 4, 'quinte'], ['Qh Qd Qs 8c 2h', 3, 'brelan'],
  ['Jh Jd 5s 5c 2h', 2, 'deux paires'], ['Ah Ad 9s 6c 2h', 1, 'paire'],
  ['Ah Kd 9s 6c 2h', 0, 'hauteur'],
]
for (const [hand, expCat, label] of CATS) t(cat(hand) === expCat, `${label} = cat ${expCat} (got ${cat(hand)})`)
// strict monotonic ordering of the example hands
for (let i = 0; i < CATS.length - 1; i++) t(sc(CATS[i][0]) > sc(CATS[i + 1][0]), `${CATS[i][2]} > ${CATS[i + 1][2]}`)

// ════ B. ÉVALUATEUR — départages fins ════
console.log('B. Évaluateur — kickers & cas pièges:')
t(evalFive(H('Ah 5d 4s 3c 2h')) === 4 * 15 ** 5 + 5, 'wheel A-2-3-4-5 = quinte à 5')
t(sc('6h 5d 4s 3c 2h') > sc('Ah 5d 4s 3c 2h'), 'quinte au 6 > wheel (roue = la plus basse)')
t(sc('As Ah Kd Qc Jh') > sc('As Ah Kd Qc Th'), 'paire d’As kicker Q-J > kicker Q-T')
t(sc('Qh Qd Jh Jc 7s') > sc('Qh Qd 5h 5c As'), 'QQJJ7 > QQ55A (2e paire prime sur le kicker)')
t(sc('Kh Kd Ks 2c 2h') > sc('Ah Ad 9s 9c 8h'), 'full (KKK22) > deux paires (AA99)')
t(sc('5h 5d 5s 5c Ah') > sc('Ah Ad As Kc Kh'), 'carré de 5 > full AAA-KK')
t(sc('Ah Ad Ks Qc Jh') === sc('As Ac Kh Qd Jc'), 'mains identiques (couleurs ≠) → égalité parfaite')

// best-of-7 picks the best five
t(bestHandScore(H('Ah Kh Qh Jh Th 2c 3d')).cat === 8, 'best-of-7 trouve la quinte flush')
t(bestHandScore(H('As Ad Ah Kc Kd 2h 7s')).cat === 6, 'best-of-7 trouve le full AAAKK (pas juste le brelan)')

// ════ C. SIDE POTS ════
console.log('C. Side pots:')
const sp = (xs: [number, number, boolean][]) => computeSidePots(xs.map(([idx, totalBet, isFolded]) => ({ idx, totalBet, isFolded })))
{
  // 3 joueurs, mêmes mises → un seul pot, tous éligibles
  const p = sp([[0, 100, false], [1, 100, false], [2, 100, false]])
  t(p.length === 1 && p[0].amount === 300 && p[0].eligible.length === 3, '3× mises égales → 1 pot de 300')
}
{
  // un short all-in (50) + 2 à 200 → pot principal 150 (tous), side 300 (les deux gros)
  const p = sp([[0, 50, false], [1, 200, false], [2, 200, false]])
  t(p.length === 2, 'short all-in → 2 pots')
  t(p[0].amount === 150 && p[0].eligible.length === 3, 'pot principal 150, 3 éligibles')
  t(p[1].amount === 300 && p[1].eligible.join(',') === '1,2', 'side pot 300, éligibles 1 & 2')
}
{
  // un folder a mis 200 puis fold : ses jetons restent (dead money) mais il n’est pas éligible
  const p = sp([[0, 200, true], [1, 200, false], [2, 200, false]])
  t(p.length === 1 && p[0].amount === 600 && !p[0].eligible.includes(0), 'folder = dead money, non éligible, jetons comptés')
}
{
  // deux all-ins de tailles différentes → main + 2 sides ; conservation des jetons
  const contribs: [number, number, boolean][] = [[0, 30, false], [1, 70, false], [2, 120, false], [3, 120, false]]
  const p = sp(contribs)
  const total = p.reduce((a, b) => a + b.amount, 0)
  t(total === 30 + 70 + 120 + 120, 'somme des pots = somme des mises (conservation)')
  t(p.length === 3, 'deux all-ins inégaux → 3 pots')
}

// ════ D. RÉSOLUTION DES MISES + RÈGLE DE RÉOUVERTURE (le fix main #124) ════
console.log('D. Résolution mises + réouverture:')
type S = { bet: number; stack: number; totalBet: number; actedLevel: number; isFolded: boolean; isAllIn: boolean }
const seat = (stack: number, bet = 0): S => ({ bet, stack, totalBet: bet, actedLevel: -1, isFolded: false, isAllIn: false })
// driver: applique une action au siège contre la table partagée (comme executeAction)
function act(seats: S[], table: BetTable, idx: number, action: string, amount = 0) {
  const r = resolveAction(seats[idx], action, amount, table)
  seats[idx] = { ...seats[idx], bet: r.bet, stack: r.stack, totalBet: r.totalBet, actedLevel: r.actedLevel, isFolded: r.isFolded, isAllIn: r.isAllIn }
  table.currentBet = r.currentBet; table.minRaise = r.minRaise; table.raiseLevel = r.raiseLevel
  return r
}

// — Scénario EXACT de la main #124 (bb 1500) : open 9000, call, all-in 9777 (+777 incomplet) —
{
  const bb = 1500
  const table: BetTable = { currentBet: bb, minRaise: bb, raiseLevel: 0 }   // pré-flop : BB déjà posté
  const seats = [seat(36880), seat(60000), seat(9777)]   // 0=héros(UTG) 1=Steve 2=Pat(court)
  act(seats, table, 0, 'RAISE', 9000)                    // héros ouvre à 9000 (relance complète)
  t(table.raiseLevel === 1, 'open = relance complète → raiseLevel 1')
  act(seats, table, 1, 'CALL')                           // Steve suit
  const pat = act(seats, table, 2, 'ALL-IN')             // Pat tapis 9777 (+777)
  t(pat.isAllIn && table.currentBet === 9777, 'Pat tapis → currentBet 9777')
  t(table.raiseLevel === 1, 'tapis incomplet (+777 < min-raise) NE rouvre PAS (raiseLevel reste 1)')
  const heroTry = act(seats, table, 0, 'ALL-IN', 36880)  // héros tente de re-tapis
  t(heroTry.action === 'CALL', '✅ re-tapis du héros DÉMOTÉ en CALL (relance bloquée)')
  t(table.currentBet === 9777 && seats[0].bet === 9777, 'héros suit juste à 9777, ne relance pas')
  t(!seats[0].isAllIn, 'héros n’est pas all-in (il lui reste des jetons)')
}
// — Contrôle : une relance COMPLÈTE rouvre bien l’action —
{
  const table: BetTable = { currentBet: 1500, minRaise: 1500, raiseLevel: 0 }
  const seats = [seat(80000), seat(80000), seat(80000)]
  act(seats, table, 0, 'RAISE', 9000)
  act(seats, table, 1, 'CALL')
  act(seats, table, 2, 'RAISE', 20000)                   // relance complète (incrément 11000 ≥ 7500)
  t(table.raiseLevel === 2, 'relance complète → raiseLevel 2')
  const heroReraise = act(seats, table, 0, 'RAISE', 45000)
  t(heroReraise.action === 'RAISE' && table.currentBet === 45000, '✅ re-relance du héros AUTORISÉE après relance complète')
}
// — Un siège FRAIS (actedLevel -1 : début de coup/rue, ex. SB qui n'a que posté la blinde)
//   peut TOUJOURS (re)relancer face à une mise. Garde la régression "bouton RAISE bloqué"
//   où un actedLevel périmé de la main précédente survivait au nouveau coup. —
{
  const table: BetTable = { currentBet: 2000, minRaise: 1500, raiseLevel: 1 }   // une relance complète a eu lieu
  const sb = seat(40000, 250)                                                    // SB, n'a fait que poster (actedLevel -1)
  const r = act([sb], table, 0, 'RAISE', 6000)
  t(isReopened({ currentBet: 2000, minRaise: 1500, raiseLevel: 1 }, { bet: 250, stack: 40000, totalBet: 250, actedLevel: -1 }), 'siège frais : action ré-ouverte')
  t(r.action === 'RAISE' && table.currentBet === 6000, '✅ siège frais peut 3-bet face à une relance (pas de blocage périmé)')
}
// — Check-raise autorisé (postflop) —
{
  const table: BetTable = { currentBet: 0, minRaise: 100, raiseLevel: 0 }
  const seats = [seat(10000), seat(10000)]               // 0 = OOP, 1 = IP
  act(seats, table, 0, 'CHECK')
  act(seats, table, 1, 'BET', 300)
  t(table.raiseLevel === 1, 'open bet postflop → raiseLevel 1')
  const cr = act(seats, table, 0, 'RAISE', 1000)
  t(cr.action === 'RAISE' && table.currentBet === 1000, '✅ check-raise autorisé')
}
// — Clamps : relance sous le minimum remontée ; relance au-dessus du tapis plafonnée —
{
  const table: BetTable = { currentBet: 200, minRaise: 200, raiseLevel: 1 }
  const seats = [seat(10000, 0)]
  const tiny = act(seats, table, 0, 'RAISE', 250)         // < minTo (400) → remonté à 400
  t(tiny.bet === 400, 'relance sous le min remontée au min légal (400)')
}
{
  const table: BetTable = { currentBet: 200, minRaise: 200, raiseLevel: 1 }
  const seats = [seat(500, 0)]                            // stack 500 → ne peut pas atteindre 9999
  const capped = act(seats, table, 0, 'RAISE', 9999)
  t(capped.bet === 500 && capped.isAllIn, 'relance au-dessus du tapis plafonnée au tapis (all-in 500)')
}
// — Call all-in pour ≤ le call : reste un all-in, PAS démoté —
{
  const table: BetTable = { currentBet: 9777, minRaise: 7500, raiseLevel: 1 }
  const seats = [seat(4000, 0)]                           // ne peut que suivre partiellement → all-in court
  seats[0].actedLevel = 1                                 // a déjà agi (non rouvert)
  const callAllin = act(seats, table, 0, 'ALL-IN')
  t(callAllin.action === 'ALL-IN' && callAllin.bet === 4000 && table.currentBet === 9777, 'call all-in ≤ call : reste all-in, ne relève pas currentBet')
}

// ════ E. DISTRIBUTION DES GAINS AU SHOWDOWN (conservation, ante BB, odd-chip) ════
console.log('E. Distribution des gains:')
const dp = (pots: { amount: number; eligible: number[] }[], dead: number, contenders: number[], scores: Record<number, number>, dealer: number, nS: number) =>
  distributePayouts(pots, dead, contenders, (i) => scores[i] ?? 0, dealer, nS)
const sum = (o: Record<number, number>) => Object.values(o).reduce((a, b) => a + b, 0)
{
  // Conservation : Σ gains = Σ pots (main + side) ; le meilleur score rafle les deux
  const pay = dp([{ amount: 150, eligible: [0, 1, 2] }, { amount: 300, eligible: [1, 2] }], 0, [0, 1, 2], { 0: 10, 1: 30, 2: 20 }, 0, 3)
  t(sum(pay) === 450, 'conservation : Σ gains = Σ pots (450)')
  t(pay[1] === 450 && !pay[0] && !pay[2], 'meilleur score rafle main + side')
}
{
  // Ante BB (dead money) : la BB (siège 2) PERD → l’ante va au gagnant, PAS remboursée (le bug fixé)
  const pay = dp([{ amount: 600, eligible: [0, 1, 2] }], 50, [0, 1, 2], { 0: 100, 1: 20, 2: 20 }, 0, 3)
  t(sum(pay) === 650, 'ante BB : dead money distribué (650), pas détruit')
  t(pay[0] === 650, 'ante mort → au gagnant, PAS remboursée à la BB')
  t(!pay[2], 'la BB qui perd ne récupère rien de son ante')
}
{
  // Odd-chip : pot 200 partagé à 3 → 200 entièrement distribué (0 jeton détruit)
  const pay = dp([{ amount: 200, eligible: [0, 1, 2] }], 0, [0, 1, 2], { 0: 50, 1: 50, 2: 50 }, 2, 3)
  t(sum(pay) === 200, 'chop 3-way indivisible : 0 jeton détruit')
  t(pay[0] === 67 && pay[1] === 67 && pay[2] === 66, 'reste (2) aux premiers gagnants à gauche du bouton')
}
{
  // Égalité 2-way → 50/50 exact ; fallback sans side pots (tout dead money) → partagé, pas de scoop
  const even = dp([{ amount: 100, eligible: [0, 1] }], 0, [0, 1], { 0: 80, 1: 80 }, 0, 2)
  t(even[0] === 50 && even[1] === 50, 'égalité 2-way → 50/50')
  const deadOnly = dp([], 100, [0, 1], { 0: 40, 1: 40 }, 0, 2)
  t(sum(deadOnly) === 100 && deadOnly[0] === 50 && deadOnly[1] === 50, 'dead-money seul → partagé entre égalités (pas de scoop)')
}

// ════ F. ÉQUITÉ DE LA CINÉMATIQUE ALL-IN (allInEquity / eval7) ════
console.log('F. Équité all-in (runout exact) :')
{
  // l'app joue avec des couleurs en symboles (♠♥♦♣) : l'équité indexe les couleurs
  const HS = (str: string) => H(str).map((c: any) => C(c.rank, ({ s: '♠', h: '♥', d: '♦', c: '♣' } as any)[c.suit]))
  // eval7 (rapide, sur entiers) = MÊME score que le meilleur evalFive des 21 sous-mains
  const SU = { '♠': 0, '♥': 1, '♦': 2, '♣': 3 } as Record<string, number>
  const RK = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13, A: 14 } as Record<string, number>
  const deck = 'shdc'.split('').flatMap(su => '23456789TJQKA'.split('').map(r => C(r, ({ s: '♠', h: '♥', d: '♦', c: '♣' } as any)[su])))
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  let bad = 0
  for (let k = 0; k < 3000; k++) {
    const d = [...deck]
    for (let i = 0; i < 7; i++) { const j = i + Math.floor(rnd() * (d.length - i)); [d[i], d[j]] = [d[j], d[i]] }
    const seven = d.slice(0, 7) as any
    if (eval7(seven.map((c: any) => RK[c.rank] * 4 + SU[c.suit])) !== best7(seven).score) bad++
  }
  t(bad === 0, `eval7 ≡ evalFive sur 3000 mains de 7 cartes aléatoires (${bad} écart)`)
  t(best7(HS('Ah Kh Qh Jh Th 2c 3d')).five.every((c: any) => c.suit === '♥'), 'best7 rend les 5 cartes de la combinaison (quinte flush royale)')

  // Référence indépendante (énumération via best7/evalFive) → l'équité exacte doit coïncider.
  const ref = (holes: any[], board: any[]) => {
    const used = new Set([...holes.flat(), ...board].map((c: any) => c.rank + c.suit))
    const rest = deck.filter(c => !used.has(c.rank + c.suit))
    const acc = holes.map(() => 0); let tot = 0
    const go = (b: any[]) => {
      const scs = holes.map(h => best7([...h, ...b]).score); const m = Math.max(...scs); const w = scs.filter(x => x === m).length
      scs.forEach((x, i) => { if (x === m) acc[i] += 1 / w }); tot++
    }
    if (board.length === 4) rest.forEach(c => go([...board, c]))
    else for (let i = 0; i < rest.length; i++) for (let j = i + 1; j < rest.length; j++) go([...board, rest[i], rest[j]])
    return acc.map(a => a / tot)
  }
  const close = (a: number[], b: number[]) => a.every((x, i) => Math.abs(x - b[i]) < 1e-9)
  const flop = [HS('Ah Ad'), HS('Ks Kc'), HS('9h 8h')], fb = HS('Kh 7h 2d')
  t(close(allInEquity(flop, fb), ref(flop, fb)), 'flop 3-way (AA / set de K / tirage couleur) : équité EXACTE = énumération de référence')
  const tb = HS('Kh 7h 2d 3c')
  t(close(allInEquity(flop, tb), ref(flop, tb)), 'turn 3-way : équité EXACTE = énumération de référence')
  const dead = allInEquity([HS('Ac Kc'), HS('8h 8c')], HS('8s 8d 2h 3h'))
  t(dead[0] === 0 && dead[1] === 1, 'carré au turn → l’adversaire est drawing dead (0 % / 100 %)')
  const chop = allInEquity([HS('Ac Kd'), HS('As Kh')], HS('Qh Jd Tc 2s'))
  t(Math.abs(chop[0] - 0.5) < 1e-9 && Math.abs(chop[1] - 0.5) < 1e-9, 'même quinte servie → pot partagé 50/50')
  const pf = allInEquity([HS('Ah As'), HS('Kh Ks')], [], 3000, rnd)
  console.log(`   AA vs KK préflop (Monte-Carlo 3000) : ${(pf[0] * 100).toFixed(1)} %`)
  t(pf[0] > 0.78 && pf[0] < 0.86 && Math.abs(pf[0] + pf[1] - 1) < 1e-9, 'AA vs KK préflop ≈ 82 % (somme des parts = 100 %)')
  const t0 = performance.now(); allInEquity([HS('Ah Kd'), HS('Qs Qc'), HS('Jh Th'), HS('7c 7d'), HS('As 5s'), HS('9d 8d')], HS('Qh 9h 2c'))
  const ms = performance.now() - t0
  console.log(`   flop 6-way exact : ${ms.toFixed(1)} ms`)
  t(ms < 60, 'runout exact au flop à 6 joueurs en quelques ms (borne large : < 60 ms)')
}

// ════ G. BOTS PRÉFLOP : AK / QQ+ NE FOLDENT JAMAIS UN 4-BET TAPIS (pot-committed) ════
console.log('G. Bots vs 4-bet / 3-bet tapis (premiums + cote du pot) :')
{
  // La main #20 (cash 75/150) : Solid Steve (Pro) 3-bet à 1 500 avec AKo, ~46 BB, puis 4-bet
  // all-in en face → il reste 5 425 à payer dans un pot de ~8 500 (cote ≈ 39 %).
  const bb = 150
  const spot = (hand: string, tier: number, o: { raises?: number; toCall?: number; pot?: number; effBB?: number } = {}) => {
    const cards = H(hand)
    const key = (() => {
      const R = '23456789TJQKA', [a, b] = cards.map((c: any) => c.rank).sort((x: string, y: string) => R.indexOf(y) - R.indexOf(x))
      return a === b ? a + b : a + b + (cards[0].suit === cards[1].suit ? 's' : 'o')
    })()
    const toCall = o.toCall ?? 5425, pot = o.pot ?? 8500
    return preflopProbs(preflopStrength(cards[0], cards[1]), POS_BONUS['CO'], o.raises ?? 3, tier, toCall, toCall / bb,
      { key, potOdds: toCall / (pot + toCall), effBB: o.effBB ?? 46 })
  }
  const noFold = (pp: any) => pp.fold === 0
  t(spot('As Kc', 2).call === 1, 'main #20 : Solid (Pro) 3-bet AKo à 46 BB → CALL le 4-bet tapis (plus de fold)')
  for (const tier of [1, 2, 3]) {
    for (const h of ['As Kc', 'As Ks', 'Qs Qd', 'Ks Kd', 'Ah Ad']) {
      t(noFold(spot(h, tier)), `niveau ${tier} : ${h} ne folde jamais un 4-bet tapis à 46 BB`)
      t(noFold(spot(h, tier, { toCall: 13500, pot: 16000, effBB: 100 })), `niveau ${tier} : ${h} ne folde jamais un 4-bet tapis à 100 BB`)
      t(noFold(spot(h, tier, { raises: 2, toCall: 5800, pot: 6800 })), `niveau ${tier} : ${h} ne folde jamais un 3-bet tapis après avoir ouvert`)
    }
  }
  t(spot('As Kc', 2, { toCall: 21000, pot: 24000, effBB: 150 }).fold === 1, '150 BB effectifs (> 120) : le verrou premium ne s’applique plus à AKo')
  // cote du pot : la value du tier suivant paie un gros tapis, les bluffs de 3-bet foldent
  t(spot('Ts Td', 2).call === 1, 'TT à 46 BB face au 4-bet tapis (cote 39 %, équité ~40 %) → CALL (pot-committed)')
  t(spot('As Qs', 2).call === 1, 'AQs idem → CALL')
  t(spot('As 5s', 3).fold === 1, 'A5s (bluff de 3-bet) → FOLD face au 4-bet tapis')
  t(spot('Kc Jd', 2).fold === 1, 'KJo (bluff) → FOLD')
  t(spot('Ts Td', 2, { toCall: 13500, pot: 9000, effBB: 100 }).fold === 1, 'TT à 100 BB, mauvaise cote (60 %) → FOLD')
  t(spot('Ts Td', 2, { toCall: 1950, pot: 3300, effBB: 100 }).fold === 1, 'un 4-bet NON tapis (13 BB à payer) reste une décision de range : TT folde')
}

console.log('\n' + '═'.repeat(52))
console.log(fail.length === 0 ? `✅ ${n} INVARIANTS MOTEUR — TOUS PASSENT` : `⚠️  ${fail.length}/${n} ÉCHEC(S):\n  - ` + fail.join('\n  - '))
if (fail.length) process.exit(1)
