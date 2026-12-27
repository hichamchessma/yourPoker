// ─── Coach regression bench ────────────────────────────────────────────────
// A self-contained invariant suite for the coach (sizing + made-hand decisions +
// preflop ranges). Run it after EVERY change to the advisor to catch regressions:
//
//   npx esbuild tools/coach-bench.ts --bundle --format=esm --outfile=_b.mjs \
//     --log-level=error && node _b.mjs && rm _b.mjs
//
// Assertions use clear-cut hands (not razor-edge equities) so Monte-Carlo noise can't
// flake them. A failing line prints "❌ <reason>". Green = no behavioural regression.
import { getPostflopAdvice, buildEquityReasoning, monteCarloEquity, pctVs } from '../src/renderer/src/lib/postflopAdvisor'
import { buildRangeMap, buildJamCallMap, handKeyFromCards } from '../src/renderer/src/lib/preflopRanges'
import { coachPreflopPro } from '../src/renderer/src/lib/spotContext'
import { buildSpotContext, liveSnapshot, snapshotFromRecord, coachPreflopMap, coachPostflopAdvice, coachPreflopEquity, coachPreflopSize, coachPostflopSize, isFiveBetJam } from '../src/renderer/src/lib/spotContext'
import { critiqueHeroMove } from '../src/renderer/src/lib/handCritique'
import { profileOf, accumulateHand, classify, emptyCounts } from '../src/renderer/src/lib/playerProfiler'
import { getExploitPreflopRange, expandHands } from '../src/renderer/src/lib/proExploitCoach'
import { generateMarrakechScenario, startHand as mkStart, heroOptions as mkOptions, judge as mkJudge, play as mkPlay, handGrade as mkGrade, type MMode } from '../src/renderer/src/lib/marrakechSim'
import { generateBarrelSpot, generateBalancedSpot, PLAN_MIX, startBarrel, barrelOptions, judgeBarrel, playBarrel, optimalPlan, missedFlop, signatureSpot } from '../src/renderer/src/lib/barrelMastery'
import { handClass as mkHandClass, playWith, opponentsOf } from '../src/renderer/src/lib/marrakechSim'
import { severityOf, evLossOf, reflexOf, debriefHand } from '../src/renderer/src/lib/handDebrief'
import { createHmac } from 'crypto'
import { verifyStripeSignature, statusOf, planOf, periodEndOf, processEvent, REVIEW, type SubRecord, type WebhookDeps } from '../api/_stripe'
import { refundDuplicate, STRIPE_VERSION } from '../api/_refund'
import { createCheckout, checkoutForm, checkoutKey, CHECKOUT_WINDOW_MS, type CheckoutDeps } from '../api/_checkout'
import { checkoutReturn, RETURN_POLL } from '../src/renderer/src/lib/checkoutReturn'
import { authErrorOf, isExistingAccount } from '../src/renderer/src/lib/authErrors'
import { bearerOf, deletionPlan, stripeCancelOk, USER_TABLES } from '../api/_account'
import { broadwayBlock, splitBroadwayMarkers, comboCat, boardCats, hudVisible, rangeNotation, inRange, rangePct, hudLabel, hudStep, hudHoverStyle } from '../src/renderer/src/lib/rangeHud'
import { isAdminEmail, isProRow as adminIsPro, hasLiveStripe, extendPro, isEditableTable, pkOf, cleanPatch, cleanInsert } from '../api/_admin'
import { bearerOf as portalBearerOf, portalEligibility, portalReturnUrl, customerOf, DEFAULT_APP_URL } from '../api/_portal'
import { existsSync } from 'node:fs'
import { startLang } from '../src/renderer/src/i18n/detect'
import { BRAND } from '../src/renderer/src/lib/brand'
import { providersFor, configuredProviders, needsConsentBanner, hasGatedProvider, enqueue, resolveQueue, pixelEventOf, sanitizeProps, QUEUE_CAP, type Queued } from '../src/renderer/src/lib/analyticsCore'
import { canStartHand, consumeHand, liveHandUse, usageOn, handsLeft, dayKey, mergeUsage, canUseMode, canEditChart, streakOf, FREE_DAILY_HANDS, FREE_PREMIUM_TRIALS, PRICE, type TrainerModule } from '../src/renderer/src/lib/freemium'
import locFr from '../src/renderer/src/i18n/locales/fr.json'
import locEn from '../src/renderer/src/i18n/locales/en.json'
import locEs from '../src/renderer/src/i18n/locales/es.json'
import { frontierDistance, borderlineCells, whyFamily, trainerAction } from '../src/renderer/src/lib/borderline'
import { classifyTurn, sprBucket, turnAction, generateTurnSpot, drawOuts, turnImpact, spotMoney, nextPlan, type SpotKind, type TPSpot } from '../src/renderer/src/lib/turnProjection'
import { applyAction, initRange, madeStrength, hasStrongDraw, preflopProbs, preflopStrength, POS_BONUS, HAND_KEYS, handCombos, OPEN_CHARTS } from '../src/renderer/src/lib/rangeEstimator'
import { playTournament } from '../src/renderer/src/lib/simEngine'
import { makeSimDecider } from '../src/renderer/src/lib/simDeciders'

// Suits as the engine writes them (♠♥♦♣) — letters would never block combos nor leave the deck.
const SUIT: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' }
const C = (r: string, s: string) => ({ rank: r, suit: SUIT[s] ?? s })
const H = (s: string) => { const x = s.replace(/\s/g, ''); return [C(x[0], x[1]), C(x[2], x[3])] as any }
const BD = (s: string) => s.split(' ').map(x => C(x[0], x[1])) as any
function A(hole: any, board: any, o: any = {}) {
  return getPostflopAdvice({ hole, board, pot: 1000, toCall: o.toCall ?? 0, heroStack: 9000, effStack: o.eff ?? 9000,
    opponents: o.opp ?? 1, inPosition: o.ip ?? true, aggression: o.aggr ?? (o.toCall ? 0.5 : 0), barrels: o.toCall ? 1 : 0, bb: 50 } as any)
}
const fail: string[] = []; let n = 0
const t = (cond: boolean, msg: string) => { n++; if (!cond) fail.push(msg) }
const bf = (a: any) => a.betFrac ?? 0

// ════ A. SIZING (strong value = set) by texture × street ════
console.log('A. SIZING set par texture:')
const TEX: [string, string, string][] = [
  ['sec-haut', '6s6d', 'Ad Kc 6h'], ['sec-bas', '4s4d', '7d 4c 2h'],
  ['dynam(2t)', '8c8h', 'Ks 8s 3d'], ['connect', 'TsTc', 'Td 9c 8h'], ['mono', '9s9d', 'Ah 9h 4h'],
]
for (const [k, h, b] of TEX) { const a = A(H(h), BD(b)); console.log(`   ${k.padEnd(10)} flop ${a.action} ${bf(a).toFixed(2)}`) }
t(bf(A(H('6s6d'), BD('Ad Kc 6h'))) >= 1, 'set sec-haut HU → overbet (>1)')
t(bf(A(H('8c8h'), BD('Ks 8s 3d'))) >= 1, 'set dynamique-haut HU → overbet')
t(bf(A(H('9s9d'), BD('Ah 9h 4h'))) <= 0.45, 'set monotone → petit (≤0.45)')
t(bf(A(H('TsTc'), BD('Td 9c 8h'))) <= 0.6, 'set connecté → size down (≤0.6)')
t(bf(A(H('4s4d'), BD('7d 4c 2h'))) < 1, 'set sec-BAS → pas overbet (rien à charger)')
t(bf(A(H('6s6d'), BD('Ad Kc 6h'), { opp: 3 })) < 1, 'set multiway → JAMAIS overbet')
// monotone reste petit sur toutes les rues ; top paire ne sur-size pas à la river
t(bf(A(H('9s9d'), BD('Ah 9h 4h 2c 3s'))) <= 0.45, 'set monotone river → petit')
t(bf(A(H('AsKd'), BD('Kc 7h 2d 3s 9c'))) < 0.85, 'top paire river → pas un gros polar bet')

// ════ B. DÉCISIONS checké-à-nous ════
console.log('B. Décisions checké-à-nous:')
t(A(H('7s2d'), BD('Ad Kc 6h')).action !== 'BET', 'air (72) ne value-bet pas')
t(A(H('AsKd'), BD('Ad Kc 6h')).action === 'BET', 'top paire AK value-bet')
t(bf(A(H('6s6d'), BD('Ad Kc 6h'))) >= 1, 'set value-bet (overbet)')
t(A(H('AhKh'), BD('Qh 7h 2h')).action === 'BET', 'flush (on a monotone board) value-bet, pas check')

// ════ C. FACE À UNE MISE ════
console.log('C. Face à une mise (board sec A-9-4):')
t(A(H('7s2d'), BD('Ah 9c 4d'), { toCall: 1000 }).action === 'FOLD', 'air fold vs pot bet')
t(['CALL', 'RAISE'].includes(A(H('9s9d'), BD('Ah 9c 4d'), { toCall: 1000 }).action), 'set continue vs pot')
t(A(H('AdKc'), BD('Ah 9c 4d'), { toCall: 300 }).action !== 'FOLD', 'top paire ne fold pas un petit bet')
t(A(H('2s3s'), BD('Ah 9c 4d'), { toCall: 1000 }).action === 'FOLD', 'air bas fold vs pot')

// ════ D. PRÉFLOP RFI (largeur croissante) ════
console.log('D. Préflop RFI:')
function openPct(pos: string, behind: number) {
  const m = buildRangeMap('rfi', pos, behind, { effBB: 100 }); const R = '23456789TJQKA'; let raise = 0, tot = 0
  for (let hi = 12; hi >= 0; hi--) for (let lo = hi; lo >= 0; lo--) {
    if (hi === lo) { tot += 6; if (m.get(R[hi] + R[hi]) === 'raise') raise += 6 }
    else { tot += 4; if (m.get(R[hi] + R[lo] + 's') === 'raise') raise += 4; tot += 12; if (m.get(R[hi] + R[lo] + 'o') === 'raise') raise += 12 }
  }
  return Math.round(100 * raise / tot)
}
const utg = openPct('UTG', 8), co = openPct('CO', 3), btn = openPct('BTN', 2)
console.log(`   UTG ${utg}%  CO ${co}%  BTN ${btn}%`)
t(utg < co && co < btn, 'RFI croît UTG < CO < BTN')
t(utg >= 11 && utg <= 20, `UTG ${utg}% dans 11-20`)
t(btn >= 38 && btn <= 55, `BTN ${btn}% dans 38-55`)
const rUTG = buildRangeMap('rfi', 'UTG', 8, { effBB: 100 })
t(rUTG.get('AA') === 'raise', 'AA open UTG'); t(rUTG.get('72o') === 'fold', '72o fold UTG'); t(rUTG.get('72s') === 'fold', '72s fold UTG (100bb)')

// ════ E. vs OPEN / 3BET ════
console.log('E. vs open / squeeze:')
const vo = buildRangeMap('vsopen', 'CO', undefined, { effBB: 100, raiseToBB: 2.5, vsOpenerPos: 'MP' })
t(['3bet', 'raise'].includes(vo.get('AA') as string), 'AA 3bet vs open'); t(vo.get('72o') === 'fold', '72o fold vs open')
// squeeze re-jam tightens with cold-callers: A9s folds vs open+2 callers (10bb), jams vs +1
const sq2 = buildRangeMap('squeeze', 'BTN', 2, { effBB: 10, multiway: true, numCallers: 2, raiseToBB: 4 })
const sq1 = buildRangeMap('squeeze', 'BTN', 2, { effBB: 10, multiway: true, numCallers: 1, raiseToBB: 4 })
t(sq2.get('A9s') === 'fold', 'A9s fold le squeeze vs open+2 callers (10bb)')
t(sq1.get('A9s') === 'raise', 'A9s jam le squeeze vs open+1 caller (10bb)')

// vs-3bet MULTIWAY set-mine: a medium pair (99) folds heads-up but CALLS to set-mine when
// a cold-caller adds dead money AND it's deep AND no ICM pressure. Near the bubble or short,
// it folds again (no implied odds). Premiums/JJ-TT are untouched.
const v3 = (o: any) => buildRangeMap('vs3bet', 'UTG+1', undefined, { raiseToBB: 6, reRaiseRatio: 3, ...o })
t(v3({ effBB: 100 }).get('99') === 'fold', '99 fold vs 3-bet HEADS-UP (inchangé)')
t(v3({ effBB: 100, multiway: true, numCallers: 1 }).get('99') === 'call', '99 CALL set-mine en pot 3-bet multiway deep (dead money)')
t(v3({ effBB: 100, multiway: true, numCallers: 1, icmTighten: 0.7 }).get('99') === 'fold', '99 refold le multiway sous pression ICM (bulle)')
t(v3({ effBB: 30, multiway: true, numCallers: 1 }).get('99') === 'fold', '99 refold le multiway en court (pas d’implied odds)')
{ const m = v3({ effBB: 100, multiway: true, numCallers: 1 }); t(m.get('AA') === '4bet' && m.get('JJ') === 'call' && m.get('TT') === 'call', 'premiums/JJ-TT intacts en multiway') }

// ════ F. JAMS short-stack ════
console.log('F. Jams short-stack RFI UTG+1:')
t(buildRangeMap('rfi', 'UTG+1', 6, { effBB: 10 }).get('72s') === 'fold', '72s fold à 10bb')
t(buildRangeMap('rfi', 'UTG+1', 6, { effBB: 1 }).get('72s') === 'raise', '72s jam à 1bb (any two)')
t(buildRangeMap('rfi', 'UTG+1', 6, { effBB: 10 }).get('AA') === 'raise', 'AA jam/open à 10bb')

// ════ G. LECTURE des sizings (estimateur : gros = polarisé, petit = mergé) ════
console.log('G. Lecture des sizings:')
{
  const bd = BD('Kc 8h 3d')
  const base: any = { preflop: false, board: bd, toCall: 0, potOdds: 0, posBonus: 0.85, tier: 2, human: false, mood: 0, priorRaises: 0 }
  const r0 = initRange(bd)
  const small = applyAction(r0, 'aggr', { ...base, betFrac: 0.33 }) as any
  const big = applyAction(r0, 'aggr', { ...base, betFrac: 1.5 }) as any
  const sum = (r: any) => Object.values(r).reduce((a: any, b: any) => a + b, 0) as number
  const wt = (r: any, k: string) => (r[k] ?? 0) / sum(r)
  // medium made hand (2nd pair A8s) : kept after a SMALL bet, CUT after a big one
  t(wt(small, 'A8s') > wt(big, 'A8s') * 1.5, 'A8s (2e paire, medium) coupée par le GROS bet (polarise)')
  // strong value (top set KK) : present at BOTH sizes
  t(wt(big, 'KK') >= wt(small, 'KK') * 0.8, 'KK (set) gardé au gros bet (value polaire)')
  console.log(`   A8s: petit ${(wt(small,'A8s')*100).toFixed(2)}% > gros ${(wt(big,'A8s')*100).toFixed(2)}%  ✓ polarise`)
}

// ════ H. EXPLOIT vs loose/station (Lot 4) ════
console.log('H. Exploit vs station (value up):')
{
  const loose = (h: any, b: any) => getPostflopAdvice({ hole: h, board: b, pot: 1000, toCall: 0, heroStack: 9000,
    effStack: 9000, opponents: 1, inPosition: true, aggression: 0, barrels: 0, bb: 50, villainLoose: true } as any)
  const sTP = bf(A(H('AsKd'), BD('Ad Kc 6h'))), lTP = bf(loose(H('AsKd'), BD('Ad Kc 6h')))
  console.log(`   top paire: std ${sTP.toFixed(2)} → station ${lTP.toFixed(2)}`)
  t(lTP > sTP + 0.08, 'value-bet PLUS GROS vs station')
  t(loose(H('AsKd'), BD('Ad Kc 6h')).action === 'BET', 'value garde BET vs station')
  // air still doesn't bet (don't bluff a station) — exploit must not turn checks into bets
  t(loose(H('7s2d'), BD('Ad Kc 6h')).action !== 'BET', 'air ne se met PAS à bluffer vs station')
}

// ════ I. ÉQUITÉ vs COTE — comparaison & cohérence du texte (anti-bug screenshot) ════
console.log('I. Équité vs cote:')
{
  // Un tirage à ~10 outs (gutshot + 2 surcartes) qui A la cote ne doit JAMAIS folder —
  // c'était le bug : classé "air", cushion trop sévère → fold à 35% vs 23%.
  const gut = A(H('KhQd'), BD('Ts 9c 2d'), { toCall: 250, opp: 1 })   // potOdds ≈ 20%
  console.log(`   gutshot+overs: ${gut.action} eq ${Math.round(gut.equity * 100)}% vs cote ${Math.round(gut.potOdds * 100)}% (${gut.outs.length} outs)`)
  t(gut.outs.length >= 8, 'gutshot + 2 surcartes = un vrai tirage (≥8 outs), pas de l’air')
  t(gut.equity >= gut.potOdds, 'ce tirage a la cote brute (eq ≥ potOdds)')
  t(gut.action !== 'FOLD', 'un tirage qui a la cote ne FOLD pas (call ou raise)')
  // De l’air sans équité reste un FOLD face à une grosse mise
  t(A(H('7s2d'), BD('Ah Kc 6d'), { toCall: 700, opp: 2 }).action === 'FOLD', 'air sans équité fold vs grosse mise')
  // buildEquityReasoning : hasOdds == (eq ≥ potOdds), TOUJOURS — la base de tout le texte
  const r1 = buildEquityReasoning({ hole: H('KhQd'), board: BD('Ts 9c 2d'), pot: 1000, toCall: 250, equity: 0.35, decision: 'call' })!
  t(r1.hasOdds === (0.35 >= r1.potOdds) && r1.hasOdds, 'hasOdds = (eq ≥ potOdds) → vrai à 35% vs ~20%')
  const r2 = buildEquityReasoning({ hole: H('Ah2d'), board: BD('Kh Qc 7d'), pot: 1000, toCall: 700, equity: 0.10, decision: 'fold' })!
  t(!r2.hasOdds && r2.verdict === 'fold', 'sous le prix (10% vs 41%) → PAS la cote, verdict fold')
  // FOLD alors qu’on A la cote (réalisation) → hasOdds reste VRAI → le rendu choisit
  // "vFoldRealize" (jamais "je n'ai PAS la cote" en se contredisant).
  const r3 = buildEquityReasoning({ hole: H('KhQd'), board: BD('Ts 9c 2d'), pot: 1000, toCall: 250, equity: 0.35, decision: 'fold' })!
  t(r3.hasOdds && r3.verdict === 'fold', 'fold AVEC la cote → hasOdds reste vrai (texte realize, pas de contradiction)')
}

// ════ J. COHÉRENCE bots ⇄ estimateur (une seule lecture de main) ════
// Ces 3 familles étaient divergentes : le coach avait été corrigé, les bots et la Range
// Vision non. Elles partagent maintenant madeStrength / hasStrongDraw / priceBB.
console.log("J. Coherence bots <-> estimateur:")
{
  // (1) TIRAGE COULEUR FANTÔME : 4 cartes d une couleur ENTIÈREMENT au board n est pas
  // le tirage de la main — sinon tout le monde "a un tirage" et semi-bluffe à vide.
  t(hasStrongDraw(H('JsJc'), BD('Qh 7h 2h 5h')) === false, "board 4 coeurs + main noire -> PAS de tirage couleur (fantome)")
  t(hasStrongDraw(H('Jh9d'), BD('Qh 7h 2h 5c')) === true, "vrai tirage couleur (3 au board + 1 en main) -> detecte")

  // (2) MAIN 100% BOARD : un brelan que la main ne compose pas est partagé (un kicker),
  // pas de la force → les bots ne doivent plus s envoyer un pot chopé.
  const boardTrips = madeStrength(H('QsTd'), BD('Ah 2c Kd Kh Ks'))
  const realFull = madeStrength(H('AcTd'), BD('Ah 2c Kd Kh Ks'))
  console.log(`   brelan 100% board ${boardTrips.toFixed(2)} vs vrai full ${realFull.toFixed(2)}`)
  t(boardTrips <= 0.2, "brelan entierement au board -> demote (pas de la value)")
  t(realFull >= 0.9, "vrai full (As apparie) -> value maximale (non-regression)")

  // (3) priceBB : un tapis de 100bb est un CALL-OFF, pas un flat-call. La range AFFICHÉE
  // doit se resserrer comme celle du bot (elle restait large avant le câblage).
  const pfCtx = (priceBB: number, toCall: number) => ({
    preflop: true, board: [] as any, toCall, potOdds: toCall / (toCall + 3),
    posBonus: 0.85, tier: 2, human: false, mood: 0, priorRaises: 1, priceBB,
  })
  const callRange = (priceBB: number, toCall: number) => applyAction(initRange(), 'call', pfCtx(priceBB, toCall) as any) as any
  const width = (r: any) => Object.values(r).reduce((a: any, b: any) => a + b, 0) as number
  const openR = callRange(2.5, 2.5), bigR = callRange(18, 18)
  console.log(`   largeur CALL: open 2.5bb ${width(openR).toFixed(0)} combos -> re-raise 18bb ${width(bigR).toFixed(0)}`)
  t((openR['KJo'] ?? 0) > 0, "KJo flat-call un open de 2.5bb")
  t((bigR['KJo'] ?? 0) === 0, "KJo coupe du continue face a un re-raise de 18bb (priceBB cable)")
  t((bigR['AQo'] ?? 0) > 0, "AQo continue encore a 18bb (le coeur de value survit)")
  t(width(bigR) < width(openR) * 0.4, "la range de CALL se resserre fortement quand le prix monte")
  t(((applyAction(initRange(), 'aggr', pfCtx(100, 100) as any) as any)['AA'] ?? 0) > 0, "AA paie toujours le tapis (non-regression)")
  // Garde-fou : une observation que le modele ne sait pas expliquer (ici un CALL que
  // personne n est cense faire face a un tapis de 100bb) ne doit PAS vider la range,
  // sinon la heatmap devient blanche et tout ce qui avait ete appris est perdu.
  t(width(callRange(100, 100)) > 0, "observation inexplicable -> range preservee (heatmap jamais blanche)")
}

// ════ K. 4-BET / 5-BET + CONTEXTE UNIFIÉ (live ⇄ replay) ════
console.log('K. vs 4-bet / 5-bet tapis + parité contexte:')
{
  // ── branche vs-4bet selon la profondeur ──
  const v4 = (eff: number, pos = 'BTN', heroIP?: boolean, icm = 1) => buildRangeMap('vs4bet', pos, undefined, { effBB: eff, heroIP, icmTighten: icm })
  t(v4(30).get('QQ') === '4bet', 'QQ vs 4-bet à 30bb → 5-bet TAPIS (push/fold, pas de flat)')
  t(v4(30).get('AKo') === '4bet' && v4(30).get('JJ') === 'fold', '30bb : AKo tapis, JJ fold')
  t(![...v4(35).values()].includes('call'), '≤40bb : aucun flat-call')
  t(v4(60).get('QQ') === '4bet' && v4(60).get('AKs') === '4bet', '60bb : QQ+ / AKs en 5-bet tapis')
  t(v4(60, 'BTN', true).get('AKo') === 'call' && v4(60, 'SB', false).get('AKo') === 'fold', '60bb : AKo call IP, fold OOP')
  t(v4(100).get('QQ') === 'call', 'QQ vs 4-bet à 100bb en BTN → CALL')
  t(v4(100).get('KK') === '4bet' && v4(100).get('AKs') === '4bet', '100bb : KK+ / AKs en 5-bet tapis')
  t(v4(100, 'BTN', true).get('AKo') === 'call' && v4(100, 'BB', false).get('AKo') === 'fold', '100bb : AKo call seulement IP')
  t(v4(30, 'BTN', true, 0.75).get('QQ') === 'fold' && v4(30, 'BTN', true, 0.75).get('KK') === '4bet', 'ICM forte : QQ sort du tapis, KK reste')
  t(isFiveBetJam({ scenario: 'vs4bet' }, '4bet') && !isFiveBetJam({ scenario: 'vs3bet' }, '4bet'), 'le "4bet" vs un 4-bet = 5-bet ALL-IN (auto-play)')

  // ── face à un 5-bet TAPIS sans lecture du jammeur : KK+ seulement ──
  const j5 = buildJamCallMap(100, 1, 1, false, { raiseLevel: 4 })
  t(j5.get('KK') === 'call' && j5.get('QQ') === 'fold' && j5.get('AKs') === 'fold', '5-bet tapis 100bb (générique) → KK+ seulement')

  // ── une main réelle : BTN héros open / SB 3-bet / héros 4-bet / SB 5-bet TAPIS 100bb ──
  const P = (idx: number, pos: string, isHero: boolean, hole: string, level = 2) =>
    ({ idx, name: isHero ? 'Hero' : 'Bot' + idx, isHero, position: pos, startStack: 1000, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level, seatType: isHero ? 'human' : 'bot' })
  const act = (seatIdx: number, actionType: string, amount: number, potAfter: number, phase = 'preflop', heroIdx = 0) =>
    ({ phase, seatIdx, name: seatIdx === heroIdx ? 'Hero' : 'Bot' + seatIdx, isHero: seatIdx === heroIdx, actionType, amount, potAfter })
  const jamHand = (hero: string, heroMove: string) => ({
    id: 1, handNum: 1, date: new Date(), sb: 5, bb: 10, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    board: [null, null, null, null, null],
    players: [P(0, 'BTN', true, hero), P(1, 'SB', false, 'AhAd'), P(2, 'BB', false, '7c2d'), P(3, 'UTG', false, '8c3d'), P(4, 'HJ', false, '9c4d'), P(5, 'CO', false, 'Tc5d')],
    actions: [act(1, 'SB', 5, 5), act(2, 'BB', 10, 15), act(-1, 'PREFLOP', 0, 15), act(3, 'FOLD', 0, 15), act(4, 'FOLD', 0, 15), act(5, 'FOLD', 0, 15),
      act(0, 'RAISE', 25, 40), act(1, 'RAISE', 90, 125), act(2, 'FOLD', 0, 125), act(0, 'RAISE', 210, 310), act(1, 'ALL-IN', 1000, 1220),
      act(0, heroMove, heroMove === 'CALL' ? 1000 : 0, 1220)],
  }) as any
  const recQQ = jamHand('QsQd', 'CALL')
  const ctxRec = buildSpotContext(snapshotFromRecord(recQQ, 11)!)!
  console.log(`   5-bet tapis: scénario ${ctxRec.scenario}, niveau ${ctxRec.jam.raiseLevel}, cote ${(ctxRec.potOdds * 100).toFixed(0)}%`)
  t(ctxRec.scenario === 'vs4bet' && ctxRec.numAllIn === 1 && ctxRec.jam.raiseLevel === 4, 'le 5-bet tapis est reconnu (vs4bet, 1 tapis, niveau 4)')
  t(ctxRec.jam.jammer?.priorRaises === 3, 'le jammeur faisait face à 3 relances (comptage des bots)')
  const jm = coachPreflopMap(ctxRec)
  t(jm.get('QQ') === 'fold', 'QQ face à un 5-bet tapis de bot à 100bb → FOLD (range réelle AA-KK)')
  t(jm.get('AKs') === 'fold' && jm.get('KK') === 'fold', 'AKs et KK fold aussi vs AA-KK')
  t(jm.get('AA') === 'call', 'AA paie le 5-bet tapis')
  t(critiqueHeroMove(recQQ, 11)?.verdict === 'mistake', 'Juge mon coup : payer QQ = erreur')
  t(critiqueHeroMove(jamHand('AsAc', 'CALL'), 11)?.verdict === 'good', 'Juge mon coup : payer AA = bon')

  // ── PARITÉ : le contexte live (état de table) = le contexte rejoué (record) ──
  const seat = (idx: number, pos: string, isHero: boolean, hole: string, stack: number, bet: number, o: any = {}) =>
    ({ idx, position: pos, isHero, level: o.level ?? 2, isSittingOut: false, isEliminated: false, holeCards: H(hole), isFolded: !!o.folded, isAllIn: !!o.allIn, stack, bet })
  const liveJam = buildSpotContext(liveSnapshot({
    seats: [seat(0, 'BTN', true, 'QsQd', 790, 210), seat(1, 'SB', false, 'AhAd', 0, 1000, { allIn: true }), seat(2, 'BB', false, '7c2d', 990, 10, { folded: true }),
      seat(3, 'UTG', false, '8c3d', 1000, 0, { folded: true }), seat(4, 'HJ', false, '9c4d', 1000, 0, { folded: true }), seat(5, 'CO', false, 'Tc5d', 1000, 0, { folded: true })],
    dealerIdx: 0, phase: 'preflop', community: [null, null, null, null, null], pot: 1220, currentBet: 1000, bb: 10,
    actions: recQQ.actions.slice(0, 11), icmTighten: 1,
  }))!
  t(JSON.stringify(liveJam) === JSON.stringify(ctxRec), 'PARITÉ préflop : contexte live = contexte rejoué (5-bet tapis)')

  // Postflop multiway : héros CO relance, BTN + BB paient ; flop : BB mise, BTN encore derrière.
  const board = BD('Kh 8c 3d 2s 9h')
  const postRec = {
    id: 2, handNum: 2, date: new Date(), sb: 5, bb: 10, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 0.8,
    board,
    players: [P(0, 'BTN', false, 'JcTc', 1), P(1, 'SB', false, '7c2d'), P(2, 'BB', false, 'Kd9s', 1), P(3, 'UTG', false, '8d3c'), P(4, 'HJ', false, '6c4d'), P(5, 'CO', true, 'AhKs')],
    actions: [act(1, 'SB', 5, 5, 'preflop', 5), act(2, 'BB', 10, 15, 'preflop', 5), act(-1, 'PREFLOP', 0, 15, 'preflop', 5), act(3, 'FOLD', 0, 15, 'preflop', 5), act(4, 'FOLD', 0, 15, 'preflop', 5),
      act(5, 'RAISE', 25, 40, 'preflop', 5), act(0, 'CALL', 25, 65, 'preflop', 5), act(1, 'FOLD', 0, 65, 'preflop', 5), act(2, 'CALL', 25, 80, 'preflop', 5),
      act(-1, 'FLOP', 0, 80, 'flop', 5), act(2, 'BET', 40, 120, 'flop', 5), act(5, 'CALL', 40, 160, 'flop', 5)],
  } as any
  const ctxPostRec = buildSpotContext(snapshotFromRecord(postRec, 11)!)!
  const livePost = buildSpotContext(liveSnapshot({
    seats: [seat(0, 'BTN', false, 'JcTc', 975, 0, { level: 1 }), seat(1, 'SB', false, '7c2d', 995, 0, { folded: true }), seat(2, 'BB', false, 'Kd9s', 935, 40, { level: 1 }),
      seat(3, 'UTG', false, '8d3c', 1000, 0, { folded: true }), seat(4, 'HJ', false, '6c4d', 1000, 0, { folded: true }), seat(5, 'CO', true, 'AhKs', 975, 0)],
    dealerIdx: 0, phase: 'flop', community: [...board.slice(0, 3), null, null], pot: 120, currentBet: 40, bb: 10,
    actions: postRec.actions.slice(0, 11), icmTighten: 0.8,
  }))!
  t(JSON.stringify(livePost) === JSON.stringify(ctxPostRec), 'PARITÉ postflop : contexte live = contexte rejoué (multiway, ICM, lecture loose)')
  t(ctxPostRec.inPosition === false, 'CO face au BTN = HORS de position (vrai ordre, plus un label)')
  t(ctxPostRec.notClosing === true && ctxPostRec.villainLoose === true && ctxPostRec.icmTighten === 0.8, 'sandwich + lecture loose + ICM de la main relus du record')
  t(ctxPostRec.iters === 1800 && ctxRec.iters === 1800, 'même budget Monte-Carlo partout (1800)')
}

// ════ L. P1 — INITIATIVE, BOARDS DANGEREUX, RANGES RÉELLES, NIVEAUX DE BOTS ════
console.log('L. Initiative / boards dangereux / ranges réelles / niveaux:')
{
  const AX = (hole: any, board: any, o: any = {}) => getPostflopAdvice({ hole, board, pot: o.pot ?? 1000, toCall: o.toCall ?? 0,
    heroStack: o.stack ?? 9000, effStack: o.stack ?? 9000, opponents: o.opp ?? 1, inPosition: o.ip ?? true,
    aggression: o.aggr ?? (o.toCall ? 0.5 : 0), barrels: o.toCall ? 1 : 0, bb: 50, villainTier: o.tier,
    villainHasInitiative: o.init, villainLevel: o.lvl } as any)

  // ── initiative : QQ hors de position face au 4-betteur, flop 7-4-2 ──
  const qq742 = (init: boolean) => AX(H('QsQd'), BD('7c 4d 2h'), { pot: 430, stack: 790, ip: false, aggr: 0.6, tier: '4bet', init })
  t(qq742(true).action === 'CHECK', 'QQ OOP face au 4-betteur sur 7-4-2 → CHECK (initiative au relanceur)')
  t(qq742(false).action === 'BET', '… sans initiative adverse (on est l agresseur) → on mise')
  const qqVsBet = AX(H('QsQd'), BD('7c 4d 2h'), { pot: 430, stack: 790, ip: false, aggr: 0.6, tier: '4bet', init: true, toCall: 300 })
  t((qqVsBet.action === 'FOLD') === (qqVsBet.equity < qqVsBet.potOdds), 'puis face à sa mise : décision par l équité vs QQ+ (pas de stack-off dominé)')
  const plan = (adv: any) => adv.reasons.find((r: string) => r.includes('initiativeCheck')) ?? ''
  t(plan(qq742(true)).includes(qq742(true).equity >= 0.3 ? 'CheckCall' : 'CheckFold'), 'le plan annoncé après le check suit l équité')

  // … et sur une VRAIE main rejouée : BTN open, héros SB 3-bet, BTN 4-bet, héros paie ; flop 7-4-2.
  const P = (idx: number, pos: string, isHero: boolean, hole: string, level = 2) =>
    ({ idx, name: isHero ? 'Hero' : 'Bot' + idx, isHero, position: pos, startStack: 1000, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number, phase = 'preflop', heroIdx = 1) =>
    ({ phase, seatIdx, name: seatIdx === heroIdx ? 'Hero' : 'Bot' + seatIdx, isHero: seatIdx === heroIdx, actionType, amount, potAfter })
  const pot4 = {
    id: 3, handNum: 3, date: new Date(), sb: 5, bb: 10, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    board: BD('7c 4d 2h Ks 9d'),
    players: [P(0, 'BTN', false, 'KhKd'), P(1, 'SB', true, 'QsQd'), P(2, 'BB', false, '8c3d'), P(3, 'UTG', false, '9c3h'), P(4, 'HJ', false, 'Tc5d'), P(5, 'CO', false, 'Jc6d')],
    actions: [ac(1, 'SB', 5, 5), ac(2, 'BB', 10, 15), ac(-1, 'PREFLOP', 0, 15), ac(3, 'FOLD', 0, 15), ac(4, 'FOLD', 0, 15), ac(5, 'FOLD', 0, 15),
      ac(0, 'RAISE', 25, 40), ac(1, 'RAISE', 90, 125), ac(2, 'FOLD', 0, 125), ac(0, 'RAISE', 210, 310), ac(1, 'CALL', 210, 430),
      ac(-1, 'FLOP', 0, 430, 'flop'), ac(1, 'BET', 300, 730, 'flop')],
  } as any
  const c4 = buildSpotContext(snapshotFromRecord(pot4, 12)!)!
  t(c4.villainHasInitiative && c4.villainTier === '4bet' && !c4.inPosition, 'contexte : le 4-betteur (BTN) garde l initiative, héros hors de position')
  const r4 = c4.villainRanges[0] ?? {}
  t((r4['QQ'] ?? 0) > 0 && (r4['AA'] ?? 0) > 0 && (r4['AKs'] ?? 0) > 0 && !(r4['AKo'] > 0) && !(r4['JJ'] > 0), 'range estimée du 4-betteur bot (Pro) = QQ+ et AKs (pas AKo, pas JJ)')
  const adv4 = coachPostflopAdvice(c4, H('QsQd'))
  console.log(`   QQ vs 4-betteur (range réelle du bot) sur 7-4-2 : ${adv4.action}, équité ${(adv4.equity * 100).toFixed(0)}%`)
  t(adv4.action === 'CHECK', 'coach (contexte rejoué) : QQ checke au 4-betteur')
  t(adv4.equity < 0.3 && plan(adv4).includes('CheckFold'), 'vs la vraie range QQ+ : QQ dominé → check-fold annoncé (pas « check-shove »)')
  t(critiqueHeroMove(pot4, 12)?.verdict !== 'good', 'Juge mon coup : donk-bet QQ dans le 4-betteur ≠ bon coup (même règle)')

  // ── boards dangereux ──
  t(AX(H('5h5c'), BD('5s 6d 7c 8h Ks'), { toCall: 1000 }).action !== 'RAISE', 'brelan sur 5-6-7-8 sans quinte → pas de relance en valeur')
  t(AX(H('3hTc'), BD('Ah Kh 9h 6h Qc'), { toCall: 1000 }).action !== 'RAISE', '3♥ sur board à 4 cœurs → pas de relance')
  t(AX(H('3hTc'), BD('Ah Kh 9h 6h Qc')).action === 'CHECK', '3♥ sur board à 4 cœurs, checké → contrôle du pot')
  t(AX(H('QsQd'), BD('Jh 8h 3h'), { toCall: 1000 }).action !== 'RAISE', 'overpair sur flop monocolore face à une mise → pas de relance (raiseGetsOnlyValue)')
  t(AX(H('4c5d'), BD('6h 7s 8d Kc 2h'), { toCall: 1000 }).action !== 'RAISE', 'quinte par le bas (4-8, 9-T possible) → pas de relance')
  t(AX(H('AhJh'), BD('Kh 7h 2h 7c'), { toCall: 1000 }).action !== 'RAISE', 'couleur sur board pairé (full possible) → pas de relance')
  t(AX(H('9s9d'), BD('9h 7d 5c'), { toCall: 1000 }).action === 'RAISE', 'brelan sur flop anodin 9-7-5 → relance toujours (pas bridé)')
  t(AX(H('AhKh'), BD('Qh 7h 2h')).action === 'BET', 'non-régression : couleur max sur flop monocolore → value-bet')

  // ── équité préflop face à un 4-bet : contre la range réelle, pas au hasard ──
  const pf4 = {
    id: 4, handNum: 4, date: new Date(), sb: 5, bb: 10, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    board: [null, null, null, null, null],
    players: [P(0, 'BTN', true, 'QsQd'), P(1, 'SB', false, '8c3d'), P(2, 'BB', false, '9c3h'), P(3, 'UTG', false, 'KhKd'), P(4, 'HJ', false, 'Tc5d'), P(5, 'CO', false, 'Jc6d')],
    actions: [ac(1, 'SB', 5, 5, 'preflop', 0), ac(2, 'BB', 10, 15, 'preflop', 0), ac(-1, 'PREFLOP', 0, 15, 'preflop', 0), ac(3, 'RAISE', 25, 40, 'preflop', 0),
      ac(4, 'FOLD', 0, 40, 'preflop', 0), ac(5, 'FOLD', 0, 40, 'preflop', 0), ac(0, 'RAISE', 75, 115, 'preflop', 0), ac(1, 'FOLD', 0, 115, 'preflop', 0),
      ac(2, 'FOLD', 0, 115, 'preflop', 0), ac(3, 'RAISE', 180, 270, 'preflop', 0), ac(0, 'CALL', 180, 375, 'preflop', 0)],
  } as any
  const cp = buildSpotContext(snapshotFromRecord(pf4, 10)!)!
  const eqQQ = coachPreflopEquity(cp, H('QsQd')), eqAA = coachPreflopEquity(cp, H('AsAc'))
  const rawQQ = monteCarloEquity(H('QsQd'), [], 1, 1500)
  console.log(`   QQ vs 4-bet: ${(eqQQ.eq * 100).toFixed(0)}% (range réelle) vs ${(rawQQ * 100).toFixed(0)}% (au hasard) · AA ${(eqAA.eq * 100).toFixed(0)}%`)
  t(eqQQ.vsSeat === 3 && eqQQ.eq < 0.35, 'équité préflop QQ face au 4-bet = vs QQ+ (< 35%), pas vs mains au hasard')
  t(rawQQ > 0.75 && eqAA.eq > 0.75, 'cohérence : QQ ~80% au hasard, AA reste favori vs la range de 4-bet')

  // ── niveaux de bots ──
  const v4l = (lvl: number) => buildRangeMap('vs4bet', 'BTN', undefined, { effBB: 100, heroIP: true, raiserLevel: lvl })
  t(v4l(1).get('AKs') === 'fold' && v4l(2).get('AKs') === '4bet', '4-bet d un Amateur = value pure → AKs fold (5-bet vs un Pro)')
  t(v4l(1).get('KK') === '4bet', '… KK+ reste un 5-bet tapis vs Amateur')
  const bluff = (lvl: number) => AX(H('3c2d'), BD('Ah Kh 9h 7s 4d'), { aggr: 0.5, ip: true, lvl }).action
  t(bluff(3) === 'BET' && bluff(1) === 'CHECK', 'river air vs range cappée : bluff vs Expert, JAMAIS vs Amateur')
  t(bf(AX(H('AsKd'), BD('Ad Kc 6h'), { lvl: 1 })) > bf(AX(H('AsKd'), BD('Ad Kc 6h'), { lvl: 2 })) + 0.08, 'value plus grosse vs Amateur')
}

// ════ M. 4-BET PAR NIVEAU, DYNAMIQUE LIVE, PROFILS MASQUÉS, SIMULATION ════
console.log('M. 4-bet par niveau / live Marrakech / profils masqués / simulation:')
{
  const card2 = (key: string) => [{ rank: key[0], suit: '♠' }, { rank: key[1], suit: key.endsWith('s') ? '♠' : '♥' }] as any
  const pp = (key: string, tier: number, priorRaises: number, o: any = {}) => {
    const [a, b] = card2(key)
    return preflopProbs(preflopStrength(a, b), POS_BONUS[o.pos ?? 'CO'] ?? 0.8, priorRaises, tier, o.toCall ?? 1, o.priceBB ?? 3, { key, live: o.live, limpers: o.limpers })
  }
  // 4-bet (face à un 3-bet) par niveau
  t(pp('QQ', 1, 2).aggr === 1 && pp('AKs', 1, 2).aggr === 0, 'Amateur 4-bet : QQ+ pur (pas d AKs)')
  t(pp('AKs', 2, 2).aggr === 1 && pp('AKo', 2, 2).aggr === 0 && pp('JJ', 2, 2).aggr === 0, 'Pro 4-bet : QQ+ et AKs (pas AKo, pas JJ)')
  t(pp('AKo', 3, 2).aggr === 1 && pp('A5s', 3, 2).aggr === 0.5, 'Expert 4-bet : QQ+, AK + A5s polarisé (50%)')
  // l estimateur (Range Vision / coach) lit exactement la même range
  const est = (tier: number) => applyAction(initRange(), 'aggr', { preflop: true, board: [], toCall: 60, potOdds: 0.3, posBonus: 0.88, tier, human: false, mood: 0, priorRaises: 2, priceBB: 6 } as any) as any
  t((est(2)['AKs'] ?? 0) > 0 && !(est(2)['AKo'] > 0) && !(est(1)['AKs'] > 0) && (est(3)['A5s'] ?? 0) > 0, 'estimateur ⇄ bots : mêmes ranges de 4-bet par niveau')

  // dynamique « Marrakech live »
  t(pp('K9o', 1, 0, { pos: 'UTG', live: true }).call > pp('K9o', 1, 0, { pos: 'UTG' }).call, 'live : le récréatif limpe plus large (K9o UTG)')
  t(pp('AKs', 1, 1, { live: true }).aggr === 0 && pp('AKs', 1, 1).aggr === 1, 'live : le récréatif ne 3-bet que des monstres (AKs juste payé)')
  t(pp('QQ', 1, 1, { live: true }).aggr === 1, 'live : … QQ+ reste un 3-bet (sa range de 3-bet = très forte)')
  t(pp('A4o', 1, 1, { pos: 'BB', live: true }).call >= pp('A4o', 1, 1, { pos: 'BB' }).call && pp('A4o', 1, 1, { pos: 'BB', live: true }).call === 1, 'live : il paie les relances large (A4o dominé)')
  t(pp('Q9o', 2, 0, { pos: 'HJ', live: true, limpers: 2 }).aggr === 1 && pp('Q9o', 2, 0, { pos: 'HJ', limpers: 2 }).aggr === 0, 'live : le Reg iso-relance plus large derrière 2 limpers (Q9o HJ)')

  // ── profils masqués : le coach lit tout le monde comme un Reg standard, live = replay ──
  const P = (idx: number, pos: string, isHero: boolean, hole: string, level: number) =>
    ({ idx, name: 'J' + idx, isHero, position: pos, startStack: 1000, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number, phase = 'preflop') =>
    ({ phase, seatIdx, name: 'J' + seatIdx, isHero: seatIdx === 5, actionType, amount, potAfter })
  const fogRec = (hidden: boolean, live: boolean) => ({
    id: 9, handNum: 9, date: new Date(), sb: 5, bb: 10, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    hiddenProfiles: hidden || undefined, tableStyle: live ? 'live' : undefined, board: BD('Kh 8c 3d 2s 9h'),
    players: [P(0, 'BTN', false, 'JcTc', 1), P(1, 'SB', false, '7c2d', 1), P(2, 'BB', false, 'Kd9s', 1), P(3, 'UTG', false, 'Ks9c', 1), P(4, 'HJ', false, '6c4d', 1), P(5, 'CO', true, 'AhKs', 0)],
    actions: [ac(1, 'SB', 5, 5), ac(2, 'BB', 10, 15), ac(-1, 'PREFLOP', 0, 15), ac(3, 'CALL', 10, 25), ac(4, 'FOLD', 0, 25),
      ac(5, 'RAISE', 50, 75), ac(0, 'CALL', 50, 125), ac(1, 'FOLD', 0, 125), ac(2, 'CALL', 50, 165), ac(3, 'CALL', 50, 205),
      ac(-1, 'FLOP', 0, 205, 'flop'), ac(2, 'BET', 100, 305, 'flop'), ac(5, 'CALL', 100, 405, 'flop')],
  }) as any
  const open = buildSpotContext(snapshotFromRecord(fogRec(false, false), 12)!)!
  const fog = buildSpotContext(snapshotFromRecord(fogRec(true, false), 12)!)!
  t(open.villainLoose === true && open.villainLevel === 1, 'profils visibles : le coach exploite les récréatifs (loose, niveau 1)')
  t(fog.villainLoose === false && fog.villainLevel === 2, 'profils MASQUÉS : aucune info de niveau ne fuit vers le coach')
  const seat = (idx: number, pos: string, isHero: boolean, hole: string, stack: number, bet: number, o: any = {}) =>
    ({ idx, position: pos, isHero, level: 1, seatType: 'bot', isSittingOut: false, isEliminated: false, holeCards: H(hole), isFolded: !!o.folded, isAllIn: false, stack, bet })
  const liveFog = buildSpotContext(liveSnapshot({
    seats: [seat(0, 'BTN', false, 'JcTc', 950, 0), seat(1, 'SB', false, '7c2d', 995, 0, { folded: true }), seat(2, 'BB', false, 'Kd9s', 850, 100),
      seat(3, 'UTG', false, 'Ks9c', 950, 0), seat(4, 'HJ', false, '6c4d', 1000, 0, { folded: true }), { ...seat(5, 'CO', true, 'AhKs', 950, 0), level: 0, seatType: 'human' }],
    dealerIdx: 0, phase: 'flop', community: [...BD('Kh 8c 3d'), null, null], pot: 305, currentBet: 100, bb: 10,
    actions: fogRec(true, false).actions.slice(0, 12), icmTighten: 1, hiddenProfiles: true,
  }))!
  t(JSON.stringify(liveFog) === JSON.stringify(fog), 'PARITÉ profils masqués : contexte live = contexte rejoué')
  const liveDyn = buildSpotContext(snapshotFromRecord(fogRec(false, true), 12)!)!
  const nKeys = (r: any) => Object.keys(r ?? {}).length
  t(nKeys(liveDyn.villainRanges[3]) > nKeys(open.villainRanges[3]), 'table live : la range estimée d un limper récréatif est plus large')

  // ── simulation : le coach du simulateur passe par le contexte unifié ──
  const levels = [{ sb: 25, bb: 50, ante: 0 }, { sb: 50, bb: 100, ante: 0 }]
  let simOk = true, simHands = 0
  try {
    const r = playTournament({ players: [{ kind: 'coach', tier: 2 }, { kind: 'bot', tier: 1 }, { kind: 'bot', tier: 2 }, { kind: 'bot', tier: 3 }], startStack: 2000, levels, handsPerLevel: 10, maxHands: 25 }, makeSimDecider)
    simHands = r.hands
  } catch (e) { simOk = false; console.log('   sim error', e) }
  console.log(`   simulation : ${simHands} mains jouées par le coach unifié`)
  t(simOk && simHands > 0, 'simulation : le coach (spotContext) joue un tournoi complet sans erreur')
}

// ════ N. SIZING EXACT DU COACH + PASTILLES DE PROFILAGE ════
console.log('N. Sizing exact (squeeze, all-in, iso, postflop) + pastilles:')
{
  // Le spot de la capture : 9-max 25/50, UTG open 150, UTG+1 et MP+1 paient, héros HJ QQ, 40 BB.
  const P = (idx: number, pos: string, isHero: boolean, hole: string, level = 2) =>
    ({ idx, name: 'J' + idx, isHero, position: pos, startStack: 2000, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number) =>
    ({ phase: 'preflop', seatIdx, name: 'J' + seatIdx, isHero: seatIdx === 7, actionType, amount, potAfter })
  const sq = (o: any = {}) => ({
    id: 20, handNum: 20, date: new Date(), sb: 25, bb: 50, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    hiddenProfiles: o.hidden || undefined, readLevels: o.read, board: [null, null, null, null, null],
    players: [P(0, 'BTN', false, '7c2d', 1), P(1, 'SB', false, '8c3d', 1), P(2, 'BB', false, '9c4h', 1), P(3, 'UTG', false, 'KhJd', 2), P(4, 'UTG+1', false, 'Tc9c', 1),
      P(5, 'MP', false, '6c5d', 1), P(6, 'MP+1', false, 'Ad4d', 1), P(7, 'HJ', true, 'QsQd'), P(8, 'CO', false, 'Jc6d', 1)],
    actions: [ac(1, 'SB', 25, 25), ac(2, 'BB', 50, 75), ac(-1, 'PREFLOP', 0, 75), ac(3, 'RAISE', 150, 225), ac(4, 'CALL', 150, 375),
      ac(5, 'FOLD', 0, 375), ac(6, 'CALL', 150, 525), ac(7, 'RAISE', 750, 1275)],
  }) as any
  const c = buildSpotContext(snapshotFromRecord(sq(), 7)!)!
  const chart = coachPreflopMap(c).get('QQ')!
  const sz = coachPreflopSize(c, chart)
  console.log(`   squeeze : ${c.scenario}, ${c.callersAfterRaise} callers → ${sz.move} ${sz.to} (${sz.to / 50} BB)`)
  t(c.scenario === 'squeeze' && c.callersAfterRaise === 2, 'squeeze reconnu : open + 2 callers')
  t(chart === '3bet' && sz.move === 'raise' && sz.to === 750, 'QQ squeeze = 3× + 1× par caller = 750 DH (15 BB), pas 450')
  t(coachPreflopSize({ ...c, effStack: 1400, heroStack: 1400 }, chart).move === 'allin', 'sizing > 50% du stack effectif → ALL-IN')
  // iso derrière des limpers, et sizing postflop depuis la fraction de pot
  const iso = coachPreflopSize({ ...c, scenario: 'iso', currentBet: 50, toCall: 50, heroBet: 0, limpers: 2, callersAfterRaise: 0 } as any, 'raise')
  t(iso.move === 'raise' && iso.to === 275, 'iso-raise = 3,5 BB + 1 BB par limper (2 limpers → 5,5 BB = 275, au demi-BB près)')
  const post = coachPostflopSize({ ...c, phase: 'flop', pot: 1000, toCall: 0, currentBet: 0, heroBet: 0, heroStack: 1850 } as any, { action: 'BET', betFrac: 0.66 } as any)
  t(post.move === 'bet' && post.to === 650, 'postflop : ⅔ pot de 1000 = 650 (arrondi à la BB)')
  t(coachPostflopSize({ ...c, phase: 'flop', pot: 4000, toCall: 0, currentBet: 0, heroBet: 0, heroStack: 1850 } as any, { action: 'BET', betFrac: 0.66 } as any).move === 'allin',
    'postflop : une mise ≥ tapis restant devient ALL-IN')

  // ── pastilles : sur une table masquée, la note du héros devient le niveau lu par le coach ──
  const masked = buildSpotContext(snapshotFromRecord(sq({ hidden: true }), 7)!)!
  const tagged = buildSpotContext(snapshotFromRecord(sq({ hidden: true, read: { 3: 3, 4: 1, 6: 1 } }), 7)!)!
  t(masked.raiserLevel === 2 && tagged.raiserLevel === 3, 'pastille rouge sur l ouvreur → le coach le lit en Reg agressif (niveau 3)')
  const seat = (idx: number, pos: string, isHero: boolean, hole: string, stack: number, bet: number, o: any = {}) =>
    ({ idx, position: pos, isHero, level: 1, seatType: isHero ? 'human' : 'bot', isSittingOut: false, isEliminated: false, holeCards: H(hole), isFolded: !!o.folded, isAllIn: false, stack, bet })
  const liveTagged = buildSpotContext(liveSnapshot({
    seats: [seat(0, 'BTN', false, '7c2d', 2000, 0), seat(1, 'SB', false, '8c3d', 1975, 25), seat(2, 'BB', false, '9c4h', 1950, 50), seat(3, 'UTG', false, 'KhJd', 1850, 150),
      seat(4, 'UTG+1', false, 'Tc9c', 1850, 150), seat(5, 'MP', false, '6c5d', 2000, 0, { folded: true }), seat(6, 'MP+1', false, 'Ad4d', 1850, 150), seat(7, 'HJ', true, 'QsQd', 2000, 0), seat(8, 'CO', false, 'Jc6d', 2000, 0)],
    dealerIdx: 0, phase: 'preflop', community: [null, null, null, null, null], pot: 525, currentBet: 150, bb: 50,
    actions: sq().actions.slice(0, 7), icmTighten: 1, hiddenProfiles: true, readLevels: { 3: 3, 4: 1, 6: 1 },
  }))!
  t(JSON.stringify(liveTagged) === JSON.stringify(tagged), 'PARITÉ pastilles : contexte live = contexte rejoué')
  t(nKeys2(tagged.villainRanges[4]) !== nKeys2(masked.villainRanges[4]), 'la pastille verte change la range estimée du caller (lu en récréatif)')
}
function nKeys2(r: any): number { return Object.keys(r ?? {}).length }

// ════ O. PROTECTION MULTIWAY SUR BOARD HUMIDE + LECTURE DES RÉCRÉATIFS ════
console.log('O. Protection multiway / récréatifs probables:')
{
  const AO = (hole: any, board: any, o: any = {}) => getPostflopAdvice({ hole, board, pot: 1000, toCall: 0, heroStack: 4000, effStack: 4000,
    opponents: o.opp ?? 3, inPosition: true, aggression: 0, barrels: 0, bb: 50, likelyRecreational: o.rec } as any)
  const qq = AO(H('QsQd'), BD('Kh 6h 4c 7c'))
  console.log(`   QQ à 4 sur K♥6♥4♣7♣, checké : ${qq.action} ${bf(qq).toFixed(2)} (équité ${(qq.equity * 100).toFixed(0)}%)`)
  t(qq.action === 'BET' && bf(qq) >= 0.45 && bf(qq) <= 0.55, 'QQ multiway sur board à deux tirages couleur, checké → BET value/protection ~½ pot')
  t(AO(H('QsQd'), BD('Kh 6h 4c 7c'), { opp: 2 }).action === 'BET', '… aussi à 3 joueurs')
  t(AO(H('QsQd'), BD('Kh 8c 2d'), { opp: 3 }).action === 'CHECK', 'board SEC multiway (pas de tirages) → pas de mise forcée')
  t(AO(H('2s2d'), BD('Kh 6h 4c 7c'), { opp: 3 }).action === 'CHECK', 'petite paire dominée (sans tirage) → pas de « protection »')

  // ── lecture des récréatifs sur une table masquée (Marrakech) ──
  const P = (idx: number, pos: string, isHero: boolean, hole: string, start = 2000) =>
    ({ idx, name: 'J' + idx, isHero, position: pos, startStack: start, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level: 2, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number, phase = 'preflop') =>
    ({ phase, seatIdx, name: 'J' + seatIdx, isHero: seatIdx === 0, actionType, amount, potAfter })
  // UTG limpe, héros BTN relance QQ, SB / BB / UTG paient ; flop K♥6♥4♣ et turn 7♣ checkés jusqu au héros.
  const rec = (read?: any) => ({
    id: 30, handNum: 30, date: new Date(), sb: 25, bb: 50, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    hiddenProfiles: true, readLevels: read, tableStyle: 'live', board: BD('Kh 6h 4c 7c 2s'),
    players: [P(0, 'BTN', true, 'QsQd'), P(1, 'SB', false, 'Ah5h'), P(2, 'BB', false, '8c7d', 1000), P(3, 'UTG', false, 'Tc9c'), P(4, 'HJ', false, '3d2d'), P(5, 'CO', false, 'Jd4s')],
    actions: [ac(1, 'SB', 25, 25), ac(2, 'BB', 50, 75), ac(-1, 'PREFLOP', 0, 75), ac(3, 'CALL', 50, 125), ac(4, 'FOLD', 0, 125), ac(5, 'FOLD', 0, 125),
      ac(0, 'RAISE', 250, 375), ac(1, 'CALL', 250, 600), ac(2, 'CALL', 250, 800), ac(3, 'CALL', 250, 1000),
      ac(-1, 'FLOP', 0, 1000, 'flop'), ac(1, 'CHECK', 0, 1000, 'flop'), ac(2, 'CHECK', 0, 1000, 'flop'), ac(3, 'CHECK', 0, 1000, 'flop'), ac(0, 'CHECK', 0, 1000, 'flop'),
      ac(-1, 'TURN', 0, 1000, 'turn'), ac(1, 'CHECK', 0, 1000, 'turn'), ac(2, 'CHECK', 0, 1000, 'turn'), ac(3, 'CHECK', 0, 1000, 'turn'), ac(0, 'BET', 500, 1500, 'turn')],
  }) as any
  const cx = buildSpotContext(snapshotFromRecord(rec(), 19)!)!
  t(cx.likelyRecreational && cx.recSeats.includes(3), 'profils masqués, sans pastille : le limper (UTG) est lu « récréatif probable »')
  t(cx.recSeats.includes(2) && !cx.recSeats.includes(1), '… ainsi que le joueur parti à 20 BB (BB) ; pas le SB à 40 BB qui n a pas limpé')
  const cxTagged = buildSpotContext(snapshotFromRecord(rec({ 3: 2, 2: 2 }), 19)!)!
  t(!cxTagged.recSeats.includes(3) && !cxTagged.recSeats.includes(2), 'une pastille posée (jaune = Reg) prime sur la déduction')
  const advRec = coachPostflopAdvice(cx, H('QsQd'))
  t(advRec.action === 'BET' && bf(advRec) >= 0.45 && bf(advRec) <= 0.55, 'contexte réel : QQ à 4, checké au turn humide → BET ~½ pot (value/protection)')
  const seat = (idx: number, pos: string, isHero: boolean, hole: string, stack: number, o: any = {}) =>
    ({ idx, position: pos, isHero, level: 2, seatType: isHero ? 'human' : 'bot', isSittingOut: false, isEliminated: false, holeCards: H(hole), isFolded: !!o.folded, isAllIn: false, stack, bet: 0 })
  const liveCx = buildSpotContext(liveSnapshot({
    seats: [seat(0, 'BTN', true, 'QsQd', 1750), seat(1, 'SB', false, 'Ah5h', 1750), seat(2, 'BB', false, '8c7d', 750), seat(3, 'UTG', false, 'Tc9c', 1750),
      seat(4, 'HJ', false, '3d2d', 2000, { folded: true }), seat(5, 'CO', false, 'Jd4s', 2000, { folded: true })],
    dealerIdx: 0, phase: 'turn', community: [...BD('Kh 6h 4c 7c'), null], pot: 1000, currentBet: 0, bb: 50,
    actions: rec().actions.slice(0, 19), icmTighten: 1, hiddenProfiles: true, live: true,
  }))!
  t(JSON.stringify(liveCx) === JSON.stringify(cx), 'PARITÉ lecture des récréatifs : contexte live = contexte rejoué')
}

// ════ P. ARRONDI DES COTES + MISE RIVER RETARDÉE (check/check flop & turn) ════
console.log('P. Arrondi équité/cote + mise river retardée:')
{
  // « Il me faut 26 % et je n'ai que 26 % → je me couche » : à moins de 2 pts, une décimale.
  const [e1, r1] = pctVs(0.2600, 0.2632)
  console.log(`   26,00 % vs 26,32 % → « ${e1} » vs « ${r1} »`)
  t(e1 !== r1 && /\d[.,]\d%/.test(e1) && /\d[.,]\d%/.test(r1), 'équité et cote à < 2 pts → affichées avec 1 décimale (jamais « 26 % vs 26 % »)')
  const [e2, r2] = pctVs(0.41, 0.26)
  t(e2 === '41%' && r2 === '26%', 'écart net → pourcentages entiers')

  // Main #20 : UTG relance, CO et héros (BTN, A♣J♦) paient, BB paie ; flop et turn checkés
  // partout ; river 5♣K♣K♠4♥A♥ : BB et UTG checkent, le CO mise 1 000 dans 1 850.
  const P = (idx: number, pos: string, isHero: boolean, hole: string) =>
    ({ idx, name: 'J' + idx, isHero, position: pos, startStack: 10000, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level: 2, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number, phase = 'preflop') =>
    ({ phase, seatIdx, name: 'J' + seatIdx, isHero: seatIdx === 0, actionType, amount, potAfter })
  const pot = 1850, order = [2, 4, 3, 0]
  const street = (ph: string, betTurn = false) => [ac(-1, ph.toUpperCase(), 0, pot, ph),
    ...(betTurn && ph === 'turn' ? [ac(2, 'CHECK', 0, pot, ph), ac(4, 'CHECK', 0, pot, ph), ac(3, 'BET', 600, pot + 600, ph), ac(0, 'CALL', 600, pot + 1200, ph), ac(2, 'FOLD', 0, pot + 1200, ph), ac(4, 'FOLD', 0, pot + 1200, ph)]
      : order.map(i => ac(i, 'CHECK', 0, pot, ph)))]
  const rec = (betTurn = false) => ({
    id: 40, handNum: 20, date: new Date(), sb: 50, bb: 100, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    board: BD('5c Kc Ks 4h Ah'),
    players: [P(0, 'BTN', true, 'AcJd'), P(1, 'SB', false, '7d2s'), P(2, 'BB', false, '9h8h'), P(3, 'CO', false, 'QhTd'), P(4, 'UTG', false, 'QsQd')],
    actions: [ac(1, 'SB', 50, 50), ac(2, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(4, 'RAISE', 450, 600), ac(3, 'CALL', 450, 1050), ac(0, 'CALL', 450, 1500), ac(1, 'FOLD', 0, 1500), ac(2, 'CALL', 350, 1850),
      ...street('flop'), ...street('turn', betTurn), ac(-1, 'RIVER', 0, pot, 'river'),
      ...(betTurn ? [ac(3, 'BET', 1000, pot + 2200, 'river')] : [ac(2, 'CHECK', 0, pot, 'river'), ac(4, 'CHECK', 0, pot, 'river'), ac(3, 'BET', 1000, pot + 1000, 'river')]),
      ac(0, 'CALL', 1000, pot + 2000, 'river')],
  }) as any
  const r = rec(), step = r.actions.length - 1
  const cx = buildSpotContext(snapshotFromRecord(r, step)!)!
  const adv = coachPostflopAdvice(cx, H('AcJd'))
  console.log(`   AJ sur K-K-5-4-A, mise river retardée : ${adv.action} (équité ${(adv.equity * 100).toFixed(1)} % vs cote ${(cx.potOdds * 100).toFixed(1)} %)`)
  t(cx.delayedBet && !cx.donkLead, 'flop + turn checkés puis 1re mise à la river = mise RETARDÉE, pas un « lead » value-lourd')
  t(adv.action === 'CALL' && adv.equity >= cx.potOdds + 0.05, 'top paire bon kicker face à la mise retardée → CALL (bluff-catch), pas fold')
  t(critiqueHeroMove(r, step)?.verdict !== 'mistake', '« Juge mon coup » : payer cette mise n’est pas une erreur')
  const cxB = buildSpotContext(snapshotFromRecord(rec(true), rec(true).actions.length - 1)!)!
  t(!cxB.delayedBet, 'mise turn + river (deux barils) → PAS une mise retardée')
}

// ════ Q. TOP PAIR EN MULTIWAY : JAMAIS DE CHECK PASSIF (value & protection) ════
console.log('Q. Top paire multiway (flop dynamique / river après check-check):')
{
  // Main #35 : héros UTG relance A♦9♦, HJ / CO / BB paient (4-way) ; board Q♠A♥2♥ K♠ 8♣ checké.
  const P = (idx: number, pos: string, isHero: boolean, hole: string) =>
    ({ idx, name: 'J' + idx, isHero, position: pos, startStack: 10000, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level: 2, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number, phase = 'preflop') =>
    ({ phase, seatIdx, name: 'J' + seatIdx, isHero: seatIdx === 0, actionType, amount, potAfter })
  const pre = [ac(1, 'SB', 50, 50), ac(2, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(0, 'RAISE', 250, 400), ac(3, 'CALL', 250, 650), ac(4, 'CALL', 250, 900), ac(1, 'FOLD', 0, 900), ac(2, 'CALL', 150, 1050)]
  const pot = 1050
  const st = (ph: string, toHero = false) => [ac(-1, ph.toUpperCase(), 0, pot, ph), ac(2, 'CHECK', 0, pot, ph), ...(toHero ? [] : [ac(0, 'CHECK', 0, pot, ph), ac(3, 'CHECK', 0, pot, ph), ac(4, 'CHECK', 0, pot, ph)])]
  const advAt = (hole: string, board: string, street: 'flop' | 'turn' | 'river') => {
    const streets = ['flop', 'turn', 'river'] as const
    const i = streets.indexOf(street)
    const r: any = { id: 50, handNum: 35, date: new Date(), sb: 50, bb: 100, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1, board: BD(board),
      players: [P(0, 'UTG', true, hole), P(1, 'SB', false, '7d2s'), P(2, 'BB', false, 'Qc7c'), P(3, 'HJ', false, 'QdJh'), P(4, 'CO', false, 'KcTc')],
      actions: [...pre, ...streets.slice(0, i).flatMap(p => st(p)), ...st(street, true), ac(0, 'CHECK', 0, pot, street)] }
    return coachPostflopAdvice(buildSpotContext(snapshotFromRecord(r, r.actions.length - 1)!)!, H(hole))
  }
  const B = 'Qs Ah 2h Ks 8c'
  const flop = advAt('Ad9d', B, 'flop'), river = advAt('Ad9d', B, 'river')
  console.log(`   A♦9♦ 4-way : flop ${flop.action} ${bf(flop).toFixed(2)} · river (après check-check) ${river.action} ${bf(river).toFixed(2)}`)
  t(flop.action === 'BET' && bf(flop) >= 0.33 && bf(flop) <= 0.5, 'main #35 : top paire A9 PFR, flop Q♠A♥2♥ à 4 → C-BET value/protection 33-50 % (plus de check)')
  t(river.action === 'BET' && bf(river) >= 0.4 && bf(river) <= 0.6, '… river brique 8♣ après flop + turn checkés → VALUE BET 40-60 % pot')
  t(advAt('Qd9c', B, 'flop').action === 'CHECK', '2e paire (Q9) multiway → check passif conservé')
  t(advAt('Ad3c', B, 'flop').action === 'CHECK', 'top paire kicker faible (A3) → pas de c-bet forcé multiway')
  t(advAt('Ad9d', 'Qs Ah 2h Ks 8h', 'river').action === 'CHECK', 'river qui complète la couleur (3e cœur) → pas de value bet automatique')
}

// ════ R. MODE EXPLOIT : PROFILER + DÉVIATIONS DU COACH ════
console.log('R. Mode EXPLOIT (profiler + déviations):')
{
  // ── profiler : priors par niveau, classement, comptage d'une main ──
  t(profileOf(undefined, 1).tag === 'station' && profileOf(undefined, 2).tag === 'reg' && profileOf(undefined, 3).tag === 'reg',
    'priors : Amateur → STATION, Pro / Expert → REG (avant toute main observée)')
  t(profileOf({ ...emptyCounts(), hands: 40, vpip: 5, pfr: 4 }, 2).tag === 'nit', '40 mains à 12 % VPIP → NIT (le prior s’efface)')
  t(profileOf({ ...emptyCounts(), hands: 40, vpip: 20, pfr: 16 }, 2).tag === 'maniac', '40 mains à 50 % VPIP / 40 % PFR → MANIAC')
  t(classify(0.4, 0.06, 0.25) === 'station' && classify(0.22, 0.17, 0.02) === 'reg', 'classement : loose-passif → STATION, TAG → REG')
  const counts: Record<string, any> = {}
  const pl = (idx: number, isHero = false, foldedAtEnd = false) => ({ idx, isHero, dealt: true, foldedAtEnd })
  const ac0 = (seatIdx: number, actionType: string, amount: number, phase = 'preflop') => ({ phase, seatIdx, name: '', isHero: seatIdx === 0, actionType, amount, potAfter: 0 })
  // seat 1 limpe, seat 2 relance, seat 1 paie ; flop : c-bet du seat 2, le seat 1 folde.
  accumulateHand(counts, i => 's' + i, [pl(0, true, true), pl(1, false, true), pl(2)], [
    ac0(1, 'CALL', 100), ac0(2, 'RAISE', 400), ac0(0, 'FOLD', 0), ac0(1, 'CALL', 400),
    { phase: 'flop', seatIdx: -1, name: '', isHero: false, actionType: 'FLOP', amount: 0, potAfter: 0 }, ac0(2, 'BET', 300, 'flop'), ac0(1, 'FOLD', 0, 'flop')] as any, 100)
  t(counts.s1.limp === 1 && counts.s1.vpip === 1 && counts.s1.pfr === 0 && counts.s1.cbetFaced === 1 && counts.s1.cbetFolded === 1,
    'une main comptée : limp + VPIP, c-bet affronté puis foldé (seat 1)')
  t(counts.s2.pfr === 1 && counts.s2.vpip === 1 && !counts.s0, 'le relanceur compte en PFR ; le héros n’est jamais profilé')

  // ── déviations postflop (même spot, GTO vs EXPLOIT) ──
  const AX = (hole: string, board: string, o: any = {}) => getPostflopAdvice({ hole: H(hole), board: BD(board), pot: 1000, toCall: o.toCall ?? 0, heroStack: 9000, effStack: 9000,
    opponents: 1, inPosition: o.ip ?? true, aggression: o.aggr ?? (o.toCall ? 0.5 : 0), barrels: o.toCall ? 1 : 0, bb: 50, cappedRange: o.capped, facingRaise: o.raise,
    heroPFR: o.pfr, exploit: o.ex ? { tag: o.ex, name: 'Salma' } : undefined } as any)
  const g1 = AX('AdKc', 'Kh 7c 2d'), e1 = AX('AdKc', 'Kh 7c 2d', { ex: 'station' })
  console.log(`   top paire vs STATION : GTO ${g1.action} ${bf(g1).toFixed(2)} → EXPLOIT ${e1.action} ${bf(e1).toFixed(2)} · « ${e1.exploit?.note.slice(0, 60)}… »`)
  t(e1.action === 'BET' && bf(e1) >= 0.75 && bf(e1) > bf(g1), 'vs STATION : top paire misée plus gros (75-100 % pot)')
  t(!!e1.exploit?.deviated && e1.reasons[0] === e1.exploit.note && !g1.exploit, 'la note « Exploit vs Salma [STATION] » mène les raisons ; rien en GTO')
  t(AX('Ad7s', 'Kh 7c 2d').action === 'CHECK' && AX('Ad7s', 'Kh 7c 2d', { ex: 'station' }).action === 'BET', 'vs STATION : bonne 2e paire value-bet (GTO checke)')
  t(AX('QsJd', 'Kh 7c 2d', { pfr: true }).action === 'CHECK' && bf(AX('QsJd', 'Kh 7c 2d', { pfr: true, ex: 'nit' })) === 0.3, 'vs NIT : c-bet 30 % avec de l’air sur flop sec (GTO checke)')
  t(AX('AdKc', 'Kh 7c 2d 5s', { toCall: 300, raise: true, aggr: 0.4 }).action === 'CALL' && AX('AdKc', 'Kh 7c 2d 5s', { toCall: 300, raise: true, aggr: 0.4, ex: 'nit' }).action === 'FOLD',
    'vs NIT : top paire face à une relance turn → over-fold (GTO paie)')
  t(AX('Ad9s', 'Kh 7c 2d 5s 9h', { toCall: 700, aggr: 0.7 }).action === 'FOLD' && AX('Ad9s', 'Kh 7c 2d 5s 9h', { toCall: 700, aggr: 0.7, ex: 'maniac' }).action === 'CALL',
    'vs MANIAC : 2e paire bluff-catch la mise river (GTO folde)')
  t(bf(AX('KsQs', 'Kd Qh 4c 8s', { capped: true })) < 1 && bf(AX('KsQs', 'Kd Qh 4c 8s', { capped: true, ex: 'reg' })) === 1.2, 'vs REG plafonné après check-back : overbet 120 % à la turn')
  t(AX('9s8s', 'Ts 7s 2h', { toCall: 400, ip: false }).action === 'CALL' && AX('9s8s', 'Ts 7s 2h', { toCall: 400, ip: false, ex: 'reg' }).action === 'RAISE',
    'vs REG : check-raise semi-bluff du gros tirage sur flop connecté (GTO paie)')

  // ── déviations préflop (contexte complet) + parité live ⇄ replay ──
  const P = (idx: number, pos: string, isHero: boolean, hole: string) =>
    ({ idx, name: 'J' + idx, isHero, position: pos, startStack: 10000, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level: 2, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number) => ({ phase: 'preflop', seatIdx, name: 'J' + seatIdx, isHero: seatIdx === 0, actionType, amount, potAfter })
  const R = (tag: string) => ({ tag, name: 'V', vpip: 0.4, pfr: 0.08 })
  const rec = (players: any[], actions: any[], ex?: any) => ({ id: 60, handNum: 1, date: new Date(), sb: 50, bb: 100, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    board: [null, null, null, null, null], players, actions, coachMode: ex ? 'exploit' : 'gto', exploitProfiles: ex }) as any
  const isoP = [P(0, 'BTN', true, 'AsTd'), P(1, 'SB', false, '7d2s'), P(2, 'BB', false, '9h8h'), P(3, 'UTG', false, 'QhTd')]
  const isoA = [ac(1, 'SB', 50, 50), ac(2, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(3, 'CALL', 100, 250), ac(0, 'RAISE', 600, 850)]
  const isoEx = { 1: R('reg'), 2: R('reg'), 3: R('station') }
  const cG = buildSpotContext(snapshotFromRecord(rec(isoP, isoA), 4)!)!, cE = buildSpotContext(snapshotFromRecord(rec(isoP, isoA, isoEx), 4)!)!
  { const to = coachPreflopSize(cE, 'raise').to
    t(cE.exploitPre?.kind === 'isoStation' && coachPreflopMap(cE).get('ATo') === 'raise' && to >= 400 && to <= 600 && coachPreflopSize(cG, 'raise').to <= to,
      'iso vs limper STATION : range mergée, taille PRO 4-5,5 BB (≥ GTO)') }
  const f3P = [P(0, 'UTG', true, 'TsTd'), P(1, 'BTN', false, '7d2s'), P(2, 'SB', false, '9h8h'), P(3, 'BB', false, 'QhTd')]
  const f3A = [ac(2, 'SB', 50, 50), ac(3, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(0, 'RAISE', 250, 400), ac(1, 'RAISE', 800, 1200), ac(2, 'FOLD', 0, 1200), ac(3, 'FOLD', 0, 1200), ac(0, 'CALL', 800, 1750)]
  const m3G = coachPreflopMap(buildSpotContext(snapshotFromRecord(rec(f3P, f3A), 7)!)!), m3E = coachPreflopMap(buildSpotContext(snapshotFromRecord(rec(f3P, f3A, { 1: R('nit'), 2: R('reg'), 3: R('reg') }), 7)!)!)
  t(m3G.get('TT') === 'call' && m3E.get('TT') === 'fold' && m3E.get('QQ') === m3G.get('QQ'), 'vs 3-bet d’un NIT hors de position : TT folde (GTO paie), QQ+ inchangé')
  const seat = (idx: number, pos: string, isHero: boolean, hole: string, stack: number, bet: number) =>
    ({ idx, position: pos, isHero, level: 2, seatType: isHero ? 'human' : 'bot', isSittingOut: false, isEliminated: false, holeCards: H(hole), isFolded: false, isAllIn: false, stack, bet })
  const liveE = buildSpotContext(liveSnapshot({
    seats: [seat(0, 'BTN', true, 'AsTd', 10000, 0), seat(1, 'SB', false, '7d2s', 9950, 50), seat(2, 'BB', false, '9h8h', 9900, 100), seat(3, 'UTG', false, 'QhTd', 9900, 100)],
    dealerIdx: 0, phase: 'preflop', community: [null, null, null, null, null], pot: 250, currentBet: 100, bb: 100,
    actions: isoA.slice(0, 4), icmTighten: 1, exploit: isoEx,
  } as any))!
  t(JSON.stringify(liveE) === JSON.stringify(cE), 'PARITÉ exploit : contexte live = contexte rejoué (« Juge mon coup » lit les profils de la main)')
}

// ════ S. COACH 🔥 PRO EXPLOIT (accumulation : préflop, SPR, c-bet, lecture turn, 3-barrel) ════
console.log('S. Coach PRO EXPLOIT:')
{
  const P = (idx: number, pos: string, isHero: boolean, hole: string, stack = 10000) =>
    ({ idx, name: 'J' + idx, isHero, position: pos, startStack: stack, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level: 2, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number, phase = 'preflop') =>
    ({ phase, seatIdx, name: 'J' + seatIdx, isHero: seatIdx === 0, actionType, amount, potAfter })
  const rec = (players: any[], board: string, actions: any[], pro: boolean, ex: any = {}) => ({ id: 70, handNum: 1, date: new Date(), sb: 50, bb: 100, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    board: [...(board ? BD(board) : []), null, null, null, null, null].slice(0, 5), players, actions, coachMode: pro ? 'exploit' : 'gto', exploitProfiles: pro ? ex : undefined }) as any
  const ctx = (r: any) => buildSpotContext(snapshotFromRecord(r, r.actions.length - 1)!)!   // the LAST action = the hero's decision
  // Heads-up: héros BTN relance 250, BB paie (pot 550). Chaque spot se termine par l'action du héros.
  const hu = (hole: string, board: string, streets: any[], pro: boolean, ex: any = {}) =>
    rec([P(0, 'BTN', true, hole), P(1, 'SB', false, '7d2s'), P(2, 'BB', false, 'QsJs')], board,
      [ac(1, 'SB', 50, 50), ac(2, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(0, 'RAISE', 250, 400), ac(1, 'FOLD', 0, 400), ac(2, 'CALL', 250, 550), ...streets], pro, ex)
  const adv = (mk: (pro: boolean) => any, hole: string, pro: boolean) => coachPostflopAdvice(ctx(mk(pro)), H(hole))
  const both = (mk: (pro: boolean) => any, hole: string) => [adv(mk, hole, false), adv(mk, hole, true)]
  const st = (ph: string, pot: number, ...xs: any[]) => [ac(-1, ph.toUpperCase(), 0, pot, ph), ...xs]
  const ck = (i: number, pot: number, ph: string) => ac(i, 'CHECK', 0, pot, ph)
  const cbetCalled = [...st('flop', 550, ck(2, 550, 'flop'), ac(0, 'BET', 200, 750, 'flop'), ac(2, 'CALL', 200, 950, 'flop'))]
  const turnBarrel = [...st('turn', 950, ck(2, 950, 'turn'), ac(0, 'BET', 600, 1550, 'turn'), ac(2, 'CALL', 600, 2150, 'turn'))]

  const [g1, p1] = both(p => hu('Qd9c', 'Kh 8c 3d', st('flop', 550, ck(2, 550, 'flop'), ck(0, 550, 'flop')), p), 'Qd9c')
  console.log(`   flop sec K♥8♣3♦, air : GTO ${g1.action} → PRO ${p1.action} ${bf(p1).toFixed(2)} · « ${(p1.pro?.notes[0] ?? '').slice(0, 40)}… »`)
  t(g1.action === 'CHECK' && p1.action === 'BET' && bf(p1) >= 0.3 && bf(p1) <= 0.35, 'flop SEC en PFR : c-bet ~33 % même sans rien (GTO checke)')
  t(!!p1.pro?.notes.some(n => n.startsWith('pro.spr')) && p1.reasons[0] === p1.pro?.notes[0] && !g1.pro, 'le plan SPR est annoncé au flop, en tête des raisons ; rien en GTO')
  {
    const mk = (pro: boolean) => rec([P(0, 'BTN', true, 'Qd9c'), P(1, 'SB', false, '7d2s'), P(2, 'BB', false, '5s4s'), P(3, 'CO', false, 'AsKs')], 'Kh 8c 3d',
      [ac(1, 'SB', 50, 50), ac(2, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(3, 'RAISE', 250, 400), ac(0, 'CALL', 250, 650), ac(1, 'FOLD', 0, 650), ac(2, 'FOLD', 0, 650),
        ...st('flop', 650, ck(3, 650, 'flop'), ck(0, 650, 'flop'))], pro)
    const [g, p] = both(mk, 'Qd9c')
    t(g.action === 'CHECK' && p.action === 'BET' && bf(p) === 0.5, 'checké jusqu’au héros EN POSITION (pas PFR) : stab ½ pot avec de l’air')
  }
  const turnSpot = (hole: string, board: string) => (p: boolean) => hu(hole, board, [...cbetCalled, ...st('turn', 950, ck(2, 950, 'turn'), ck(0, 950, 'turn'))], p)
  const pT = (hole: string, board: string) => adv(turnSpot(hole, board), hole, true)
  t(pT('Jd9c', '8h 6c 3d Ks').action === 'BET' && bf(pT('Jd9c', '8h 6c 3d Ks')) === 0.7, 'turn OVERCARD (K) après c-bet payé : 2e barrel 70 %')
  t(pT('QdJs', '8h 6h 3c 2h').action === 'CHECK', 'turn qui COMPLÈTE la couleur, sans toucher : stop bluff (check)')
  t(bf(pT('QdJs', '8h 6c 3d 8s')) === 0.65, 'turn PAIRÉE : 2e barrel ~65 %')
  t(pT('JcTc', '9h 8d 3s 2c').action === 'BET' && bf(pT('JcTc', '9h 8d 3s 2c')) === 0.65, 'turn qui donne un tirage (OESD) : 2e barrel semi-bluff 65 %')
  const riverSpot = (hole: string, board: string) => (p: boolean) => hu(hole, board, [...cbetCalled, ...turnBarrel, ...st('river', 2150, ck(2, 2150, 'river'), ck(0, 2150, 'river'))], p)
  const [gR, pR] = both(riverSpot('QdJc', '8h 6h 3c Kd 2s'), 'QdJc')
  t(gR.action === 'CHECK' && pR.action === 'BET' && bf(pR) >= 0.85 && bf(pR) <= 1.1, 'river : tirages ratés, on ne les bloque pas → 3e barrel ~95 % (GTO abandonne)')
  t(adv(riverSpot('QhJc', '8h 6h 3c Kd 2s'), 'QhJc', true).action === 'CHECK', '… mais pas si on BLOQUE le tirage couleur raté (Q♥)')
  t(adv(riverSpot('AhJc', '8h 6h 3c Kd 2h'), 'AhJc', true).action === 'BET', 'river qui complète la couleur + bloqueur MAX (A♥) → 3e barrel')
  const nitRiver = (tag: string) => (p: boolean) => hu('Kd8c', 'Kh 8d 3s 2c 5h', [...st('flop', 550, ck(2, 550, 'flop'), ck(0, 550, 'flop')), ...st('turn', 550, ck(2, 550, 'turn'), ck(0, 550, 'turn')),
    ...st('river', 550, ac(2, 'BET', 500, 1050, 'river'), ac(0, 'FOLD', 0, 1050, 'river'))], p, { 2: { tag, name: 'Nina', vpip: 0.12, pfr: 0.1 } })
  const [gN, pN] = both(nitRiver('nit'), 'Kd8c')
  t(gN.action !== 'FOLD' && pN.action === 'FOLD', 'grosse mise river d’un NIT : over-fold même avec deux paires (GTO continue)')
  t(adv(nitRiver('station'), 'Kd8c', true).action === 'FOLD', '… idem face à une STATION passive qui mise gros')
  t(adv(nitRiver('maniac'), 'Kd8c', true).action !== 'FOLD', 'pas d’over-fold face à un MANIAC')

  // ── préflop ──
  const pf = (pl: any[], acts: any[], pro: boolean) => ctx(rec(pl, '', acts, pro))
  const isoPl = [P(0, 'CO', true, 'Ks9s'), P(1, 'SB', false, '7d2s'), P(2, 'BB', false, '5s4s'), P(3, 'UTG', false, 'AsKs'), P(4, 'BTN', false, '6c6d')]
  const isoAc = [ac(1, 'SB', 50, 50), ac(2, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(3, 'CALL', 100, 250), ac(0, 'RAISE', 500, 750)]
  const mG = coachPreflopMap(pf(isoPl, isoAc, false)), cP = pf(isoPl, isoAc, true), mP = coachPreflopMap(cP)
  const isoTo = coachPreflopSize(cP, 'raise').to
  t(['K9s', 'A5o', '87s', '22'].every(k => mG.get(k) === 'fold' && mP.get(k) === 'raise') && mP.get('K8s') === 'fold',
    'iso des limpers en position : A5o+, K9s+, 87s+, 22+ relancent (GTO folde), K8s reste fold')
  t(isoTo >= 400 && isoTo <= 600, `iso à 4-5,5 BB (+ arrondi à la BB) : ${isoTo / 100} BB`)
  const rsPl = [P(0, 'BTN', true, 'As4s', 4000), P(1, 'SB', false, '7d2s', 4000), P(2, 'BB', false, '5s4s', 4000), P(3, 'CO', false, 'AsKs', 4000)]
  const rsAc = [ac(1, 'SB', 50, 50), ac(2, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(3, 'RAISE', 250, 400), ac(0, 'RAISE', 800, 1200)]
  const rG = coachPreflopMap(pf(rsPl, rsAc, false)), rP = coachPreflopMap(pf(rsPl, rsAc, true))
  t(['A9s', 'KTs', 'QJs', 'JTs'].every(k => rG.get(k) === 'call' && rP.get(k) === '3bet'), '40 BB, open du CO, héros BTN : resteal 3-bet light A2s-A9s / KTs+ / QJs / JTs (GTO flat)')
  const imPl = [P(0, 'BTN', true, '6s5s', 4500), P(1, 'SB', false, '7d2s', 4500), P(2, 'BB', false, '5s4s', 4500), P(3, 'CO', false, 'AsKs', 4500)]
  const imAc = [ac(1, 'SB', 50, 50), ac(2, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(3, 'RAISE', 250, 400), ac(0, 'CALL', 250, 650)]
  const iP = coachPreflopMap(pf(imPl, imAc, true))
  t(['54s', '65s', '98s', '22', '66'].every(k => iP.get(k) === 'call' || iP.get(k) === '3bet'), '45 BB en position : connecteurs assortis et petites paires continuent (implied odds)')
  // « Juge mon coup » en PRO sur une main jouée en GTO : la c-bet de 33 % sur flop sec est jugée bonne.
  const judgeRec = hu('Qd9c', 'Kh 8c 3d', st('flop', 550, ck(2, 550, 'flop'), ac(0, 'BET', 200, 750, 'flop')), false)
  const asPro = { ...judgeRec, coachMode: 'exploit', exploitProfiles: {} }
  t(critiqueHeroMove(asPro, judgeRec.actions.length - 1)?.verdict === 'good', '« Juge mon coup » en 🔥 PRO : la c-bet sur flop sec est validée (main jouée en GTO, rejugée)')
}

// ════ T. RANGES PRÉFLOP PRO EXPLOIT (open / iso / défense vs open / vs 3-bet) ════
console.log('T. Ranges préflop PRO EXPLOIT:')
{
  t(expandHands('A2s-A8s').length === 7 && expandHands('22-66').join() === '22,33,44,55,66' && expandHands('K7s+').length === 6 && expandHands('97s+').join() === '97s,98s',
    'notations : A2s-A8s, 22-66, K7s+, 97s+ correctement développées')
  const G = (sc: string, pos: string, o: any = {}) => buildRangeMap(sc as any, pos, o.behind ?? 5, { effBB: o.bb ?? 100, raiseToBB: o.raiseTo ?? 2.5, vsOpenerPos: o.opener, threeBettorIP: o.tbIP, closingAction: o.closing })
  const X = (sc: string, pos: string, o: any = {}) => getExploitPreflopRange(G(sc, pos, o), { scenario: sc, position: pos, effBB: o.bb ?? 100, heroIP: o.ip ?? true,
    raiserPos: o.opener, raiserTag: o.tag, blindTags: o.blinds ?? [], limpers: o.limpers ?? 0 })
  const utg1 = X('rfi', 'UTG+1', { bb: 102, behind: 7 })
  console.log(`   UTG+1 à 102 BB : GTO 66 = ${G('rfi', 'UTG+1', { bb: 102, behind: 7 }).get('66')} → PRO ${utg1.map.get('66')} · « ${utg1.label} »`)
  t(G('rfi', 'UTG+1', { bb: 102, behind: 7 }).get('66') === 'fold' && ['22', '66', 'A9s', 'ATo', 'KTs', 'QTs', 'JTs', 'T9s'].every(k => utg1.map.get(k) === 'raise'),
    'open UTG+1 ≥ 35 BB : 22-66, A9s+, ATo+, KTs+, QTs+, JTs, T9s (GTO folde 66)')
  t(['A2s', 'K9s', 'Q9s', '87s', 'KJo'].every(k => X('rfi', 'HJ', { behind: 3 }).map.get(k) === 'raise'), 'open MP/HJ : + A2s-A8s, K9s+, Q9s+, J9s+, 98s, 87s, KJo+')
  const coReg = X('rfi', 'CO', { behind: 3, blinds: ['nit', 'reg'] })
  t(['A2o', 'K7s', 'K9o', 'QTo', '54s', '86s'].every(k => coReg.map.get(k) === 'raise') && /rngOpenLate/.test(coReg.label ?? ''), 'open CO vs blindes NIT / REG : très large (A2o+, K7s+, K9o+, QTo+, 54s…)')
  t(X('rfi', 'CO', { behind: 3, blinds: ['station'] }).map.get('A2o') !== 'raise', '… pas si une STATION est en blinde (elle paie)')
  t(['A2s', 'K8s', 'KTo'].every(k => X('rfi', 'HJ', { bb: 22, behind: 3 }).map.get(k) === 'raise'), '15-30 BB : opens élargis avec bloqueurs (A2s+, K8s+, KTo+)')
  const iso = X('iso', 'BTN', { limpers: 2 })
  t(['22', 'A5o', 'KTo', 'QJo', 'T8s', '87s'].every(k => iso.map.get(k) === 'raise') && iso.iso, 'iso-raise large en position vs limpers (22+, A5o+, KTo+, QJo, T8s+, 87s…)')
  const vsSt = X('vsopen', 'BTN', { opener: 'CO', tag: 'station', ip: true })
  t(['99', 'AJs', 'AQo', 'KQs', 'ATs', 'KJs'].every(k => vsSt.map.get(k) === '3bet' || vsSt.map.get(k) === '4bet') && vsSt.map.get('A5s') !== '3bet' && vsSt.map.get('22') === 'call',
    'vs open d’une STATION : 3-bet mergé (99+, AJs+, AQo+, KQs, ATs, KJs), plus de bluff A5s, défense IP (22) en call')
  const vsNit = X('vsopen', 'BB', { opener: 'UTG', tag: 'nit', ip: false, closing: true })
  t(['AJo', 'KQo', 'KJs', '99', '77'].every(k => vsNit.map.get(k) === 'fold') && vsNit.map.get('QQ') === '3bet' && [...vsNit.map.values()].filter(a => a === '3bet').length <= 5,
    'vs open d’un NIT hors de position : fold AJo / KQo / KJs / 77-99, 3-bet QQ+/AK seulement')
  const vsReg = X('vsopen', 'BB', { opener: 'BTN', tag: 'reg', ip: false, closing: true })
  t(['A3s', 'K9s', 'QTs', 'J9s', 'T9s'].every(k => vsReg.map.get(k) === '3bet'), 'vs REG qui ouvre BTN : 3-bet light depuis la BB (A2s-A5s, K9s-KTs, QTs, J9s, T9s)')
  const shove = X('vsopen', 'BB', { bb: 25, opener: 'BTN', tag: 'reg', ip: false })
  t(shove.shove && shove.map.get('66') === '3bet' && shove.map.get('ATo') === '3bet', '25 BB vs open tardif : 3-bet SHOVE (66+, A8s+, ATo+, KJs+, KQo)')
  const f3 = X('vs3bet', 'UTG', { tag: 'nit', ip: false, tbIP: true })
  t(['AQs', 'AJo', 'KQs', 'TT', 'JJ'].every(k => f3.map.get(k) === 'fold'), 'vs 3-bet d’un NIT / STATION hors de position : over-fold AQs, AJo, KQs, TT, JJ')
  const m4 = X('vs3bet', 'CO', { tag: 'maniac', ip: true, tbIP: false })
  t(['A5s', 'A4s', 'KQs', 'QQ', 'AKo'].every(k => m4.map.get(k) === '4bet'), 'vs 3-bet d’un MANIAC : 4-bets élargis (QQ+, AK, A5s, A4s, KQs)')

  // Intégration : le coach ET la grille lisent la même range ; GTO inchangé.
  const P = (idx: number, pos: string, isHero: boolean, hole: string) =>
    ({ idx, name: 'J' + idx, isHero, position: pos, startStack: 10200, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level: 2, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number) => ({ phase: 'preflop', seatIdx, name: 'J' + seatIdx, isHero: seatIdx === 0, actionType, amount, potAfter })
  // seats in table order: hero UTG+1 = 0, then MP … CO, BTN = 5, SB = 6, BB = 7, UTG = 8
  const players = [P(0, 'UTG+1', true, '6s6d'), P(1, 'MP', false, '6c5d'), P(2, 'MP+1', false, 'Ad4d'), P(3, 'HJ', false, 'QsQd'), P(4, 'CO', false, 'Jc6d'),
    P(5, 'BTN', false, '7d2s'), P(6, 'SB', false, '8c3d'), P(7, 'BB', false, '9c4h'), P(8, 'UTG', false, 'KhJd')]
  const rec = (pro: boolean) => ({ id: 80, handNum: 1, date: new Date(), sb: 50, bb: 100, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1, board: [null, null, null, null, null],
    players, actions: [ac(6, 'SB', 50, 50), ac(7, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(8, 'FOLD', 0, 150), ac(0, 'RAISE', 250, 400)],
    coachMode: pro ? 'exploit' : 'gto', exploitProfiles: pro ? {} : undefined }) as any
  const cG = buildSpotContext(snapshotFromRecord(rec(false), 4)!)!, cP = buildSpotContext(snapshotFromRecord(rec(true), 4)!)!
  t(coachPreflopMap(cG).get('66') === 'fold' && coachPreflopMap(cP).get('66') === 'raise' && /rngOpenDeep/.test(coachPreflopPro(cP)?.label ?? '') && !coachPreflopPro(cG),
    'UTG+1 102 BB : 66 fold en GTO → OPEN en PRO EXPLOIT (coach + grille), avec le sous-titre de l’adaptation')
}

// ════ U. LES 12 SCÉNARIOS « PRO EXPLOIT » (action + sizing + grille, contraste GTO) ════
console.log('U. 12 scénarios PRO EXPLOIT:')
{
  // Table builder: seats in TABLE order (BTN, SB, BB, UTG, …); the pot is accumulated
  // from the actions, so the snapshot sees real pots / stacks. The last action is the hero's.
  const ORDER9 = ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'MP+1', 'HJ', 'CO']
  const hand = (o: { hero: string; hole: string; stackBB?: number; board?: string; tags?: Record<string, string>; acts: [string, string, number, string?][]; pro: boolean }) => {
    const bb = 100, start = (o.stackBB ?? 100) * bb
    const idx = (pos: string) => ORDER9.indexOf(pos)
    const players = ORDER9.map((pos, i) => ({ idx: i, name: pos, isHero: pos === o.hero, position: pos, startStack: start, endStack: 0,
      holeCards: pos === o.hero ? H(o.hole) : H('2c3d'), isFolded: false, isWinner: false, level: 2, seatType: pos === o.hero ? 'human' : 'bot' }))
    let pot = 0, street = 'preflop'
    const bets: Record<number, number> = {}
    const actions: any[] = []
    for (const [pos, type, amt, ph] of [['SB', 'SB', 50], ['BB', 'BB', 100], ['-', 'PREFLOP', 0, 'preflop'], ...o.acts] as any[]) {
      const phase = ph ?? street
      if (pos === '-') { street = phase; for (const k in bets) bets[k] = 0; actions.push({ phase, seatIdx: -1, name: '', isHero: false, actionType: type, amount: 0, potAfter: pot }); continue }
      const i = idx(pos)
      if (type !== 'FOLD' && type !== 'CHECK') { pot += Math.max(0, amt - (bets[i] ?? 0)); bets[i] = amt }
      actions.push({ phase: street, seatIdx: i, name: pos, isHero: pos === o.hero, actionType: type, amount: amt, potAfter: pot })
    }
    const ex: Record<number, any> = {}
    for (const pos of ORDER9) if (pos !== o.hero) ex[idx(pos)] = { tag: o.tags?.[pos] ?? 'reg', name: pos, vpip: 0.25, pfr: 0.18 }
    const rec: any = { id: 90, handNum: 1, date: new Date(), sb: 50, bb, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
      board: [...(o.board ? BD(o.board) : []), null, null, null, null, null].slice(0, 5), players, actions, coachMode: o.pro ? 'exploit' : 'gto', exploitProfiles: o.pro ? ex : undefined }
    return buildSpotContext(snapshotFromRecord(rec, actions.length - 1)!)!
  }
  const pre = (o: any, hole: string) => {
    const c = hand({ ...o, hole }), key = handKeyFromCards(H(hole)[0], H(hole)[1])
    const chart = coachPreflopMap(c).get(key) ?? 'fold'
    return { chart, size: coachPreflopSize(c, chart), grid: coachPreflopMap(c).get(key), c }
  }
  const both = (o: any, hole: string) => [pre({ ...o, pro: false }, hole), pre({ ...o, pro: true }, hole)]
  const fold = (pos: string): [string, string, number] => [pos, 'FOLD', 0]

  // 1. Open profond UTG+1 (100 BB), table de REG : 66 et T9s
  const s1 = { hero: 'UTG+1', acts: [fold('UTG'), ['UTG+1', 'RAISE', 250]] }
  for (const h of ['6s6d', 'Th9h']) {
    const [g, p] = both(s1, h)
    // (GTO already opens T9s UTG+1 — the contrast is on 66)
    t((h === 'Th9h' || g.chart === 'fold') && p.chart === 'raise' && p.grid === 'raise' && p.size.to >= 220 && p.size.to <= 250,
      `1. UTG+1 100 BB ${h} : GTO ${g.chart} → PRO OPEN 2,2-2,5 BB (${p.size.to / 100} BB), allumé dans la grille`)
  }
  // 2. Iso de 2 limpers STATION au BTN (80 BB) : K9s et A7o
  const s2 = { hero: 'BTN', stackBB: 80, tags: { UTG: 'station', HJ: 'station' }, acts: [['UTG', 'CALL', 100], fold('UTG+1'), fold('MP'), fold('MP+1'), ['HJ', 'CALL', 100], fold('CO'), ['BTN', 'RAISE', 500]] }
  for (const h of ['Ks9s', 'As7d']) {
    const [g, p] = both(s2, h)
    t(g.chart !== 'raise' && p.chart === 'raise' && p.size.to === 500, `2. iso BTN vs 2 limpers STATION ${h} : GTO ${g.chart} → PRO ISO-RAISE 5 BB`)
  }
  // 3. 3-bet mergé vs STATION qui ouvre CO : AJo, KJs → 3-bet ; 74s jamais
  const s3 = { hero: 'BTN', tags: { CO: 'station' }, acts: [fold('UTG'), fold('UTG+1'), fold('MP'), fold('MP+1'), fold('HJ'), ['CO', 'RAISE', 250], ['BTN', 'RAISE', 750]] }
  for (const h of ['AsJd', 'KsJs']) t(pre({ ...s3, pro: true }, h).chart === '3bet', `3. vs open CO d’une STATION, ${h} : PRO 3-BET value (mergé)`)
  t(pre({ ...s3, pro: true }, '7s4s').chart !== '3bet', '3. … 74s n’est jamais 3-bet en bluff')
  // 4. Discipline vs NIT qui ouvre UTG, héros SB : AJo / KQo → fold
  const s4 = { hero: 'SB', tags: { UTG: 'nit' }, acts: [['UTG', 'RAISE', 250], fold('UTG+1'), fold('MP'), fold('MP+1'), fold('HJ'), fold('CO'), fold('BTN'), ['SB', 'CALL', 250]] }
  const g4 = ['AsJd', 'KsQd'].map(h => pre({ ...s4, pro: false }, h).chart), p4 = ['AsJd', 'KsQd'].map(h => pre({ ...s4, pro: true }, h).chart)
  t(p4.every(a => a === 'fold'), `4. vs open UTG d’un NIT, SB AJo / KQo : PRO FOLD (GTO : ${g4.join(' / ')})`)
  // 5. Over-fold vs 3-bet de NIT (90 BB) : héros CO open AQs / TT, BB 3-bet
  const s5 = { hero: 'CO', stackBB: 90, tags: { BB: 'nit' }, acts: [fold('UTG'), fold('UTG+1'), fold('MP'), fold('MP+1'), fold('HJ'), ['CO', 'RAISE', 250], fold('BTN'), fold('SB'), ['BB', 'RAISE', 1000], ['CO', 'CALL', 1000]] }
  for (const h of ['AsQs', 'TsTd']) {
    const p = pre({ ...s5, pro: true }, h)
    t(p.chart === 'fold' && !!coachPreflopPro(p.c)?.notes.includes('pro.whyFold3b'), `5. vs 3-bet BB d’un NIT, CO ${h} : PRO FOLD (« sa range c’est QQ+/AK »)`)
  }
  // 6. 4-bet élargi vs MANIAC : héros BTN open A5s / KQs, SB 3-bet
  const s6 = { hero: 'BTN', tags: { SB: 'maniac' }, acts: [fold('UTG'), fold('UTG+1'), fold('MP'), fold('MP+1'), fold('HJ'), fold('CO'), ['BTN', 'RAISE', 250], ['SB', 'RAISE', 1000], fold('BB'), ['BTN', 'RAISE', 2300]] }
  for (const h of ['As5s', 'KsQs']) t(pre({ ...s6, pro: true }, h).chart === '4bet', `6. vs 3-bet SB d’un MANIAC, BTN ${h} : PRO 4-BET`)
  // 7. 3-bet shove (22 BB) : REG ouvre CO 2,2 BB, héros BB A5s / 88
  const s7 = { hero: 'BB', stackBB: 22, acts: [fold('UTG'), fold('UTG+1'), fold('MP'), fold('MP+1'), fold('HJ'), ['CO', 'RAISE', 220], fold('BTN'), fold('SB'), ['BB', 'ALL-IN', 2200]] }
  for (const h of ['As5s', '8s8d']) { const p = pre({ ...s7, pro: true }, h); t(p.size.move === 'allin' && p.grid === '3bet', `7. 22 BB vs open CO, BB ${h} : PRO ALL-IN (3-bet shove)`) }

  // Postflop : héros BTN ouvre 250, la BB paie (SB folde) → pot 550.
  const post = (o: { hole: string; board: string; tag: string; stackBB?: number; streets: [string, string, number, string?][] }, pro: boolean) => {
    const c = hand({ hero: 'BTN', hole: o.hole, board: o.board, stackBB: o.stackBB, pro, tags: { BB: o.tag },
      acts: [fold('UTG'), fold('UTG+1'), fold('MP'), fold('MP+1'), fold('HJ'), fold('CO'), ['BTN', 'RAISE', 250], fold('SB'), ['BB', 'CALL', 250], ...o.streets] as any })
    return coachPostflopAdvice(c, H(o.hole))
  }
  const F = (...xs: [string, string, number][]) => [['-', 'FLOP', 0, 'flop'], ...xs] as [string, string, number, string?][]
  const T = (...xs: [string, string, number][]) => [['-', 'TURN', 0, 'turn'], ...xs] as [string, string, number, string?][]
  const R = (...xs: [string, string, number][]) => [['-', 'RIVER', 0, 'river'], ...xs] as [string, string, number, string?][]
  // 8. C-bet sec vs NIT (SPR ~6) : 86s sur K♠7♦2♣
  const o8 = { hole: '8h6h', board: 'Ks 7d 2c', tag: 'nit', stackBB: 35.5, streets: F(['BB', 'CHECK', 0], ['BTN', 'BET', 180]) }
  const g8 = post(o8, false), p8 = post(o8, true)
  console.log(`   8. 86s sur K♠7♦2♣ vs NIT : GTO ${g8.action} → PRO ${p8.action} ${bf(p8).toFixed(2)} · ${p8.pro?.notes.join(' + ')}`)
  t(p8.action === 'BET' && bf(p8) >= 0.28 && bf(p8) <= 0.36 && g8.action !== 'BET' && !!p8.pro?.notes.includes('pro.spr3'),
    '8. c-bet sec ~30 % avec de l’air vs NIT (GTO checke), plan SPR annoncé')
  // 9. 2-barrel sur A♥ turn
  const p9 = post({ ...o8, board: 'Ks 7d 2c Ah', streets: [...F(['BB', 'CHECK', 0], ['BTN', 'BET', 180], ['BB', 'CALL', 180]), ...T(['BB', 'CHECK', 0], ['BTN', 'BET', 600])] }, true)
  t(p9.action === 'BET' && bf(p9) >= 0.65 && bf(p9) <= 0.75 && !!p9.pro?.notes.includes('pro.turnOvercard'), '9. turn A♥ après c-bet payée : 2-BARREL 65-75 % (l’As dévalorise ses 77-TT)')
  // 10. Stop bluff : A♠K♦, 9♥8♥4♣ puis 7♥
  const p10 = post({ hole: 'AsKd', board: '9h 8h 4c 7h', tag: 'reg', streets: [...F(['BB', 'CHECK', 0], ['BTN', 'BET', 180], ['BB', 'CALL', 180]), ...T(['BB', 'CHECK', 0], ['BTN', 'CHECK', 0])] }, true)
  t(p10.action === 'CHECK' && !!p10.pro?.notes.includes('pro.turnCompletes'), '10. turn 7♥ (couleur + quinte rentrées), AK sans rien : CHECK / abandon')
  // 11. Value max vs STATION sur 3 streets : A♠J♦ sur A♣8♦3♠ (5♥, 2♦)
  const v11 = (board: string, streets: any[]) => post({ hole: 'AsJd', board, tag: 'station', streets }, true)
  const fl11 = v11('Ac 8d 3s', F(['BB', 'CHECK', 0], ['BTN', 'BET', 440]))
  const tu11 = v11('Ac 8d 3s 5h', [...F(['BB', 'CHECK', 0], ['BTN', 'BET', 440], ['BB', 'CALL', 440]), ...T(['BB', 'CHECK', 0], ['BTN', 'BET', 1100])])
  const ri11 = v11('Ac 8d 3s 5h 2d', [...F(['BB', 'CHECK', 0], ['BTN', 'BET', 440], ['BB', 'CALL', 440]), ...T(['BB', 'CHECK', 0], ['BTN', 'BET', 1100], ['BB', 'CALL', 1100]), ...R(['BB', 'CHECK', 0], ['BTN', 'BET', 3000])])
  const big = (a: any) => a.action === 'BET' && bf(a) >= 0.75 && bf(a) <= 0.9
  t(big(fl11) && big(tu11) && big(ri11), `11. top paire vs STATION : value 75-90 % sur 3 streets (${[fl11, tu11, ri11].map(a => bf(a).toFixed(2)).join(' / ')})`)
  // 12. 3-barrel river avec le bloqueur max : A♠Q♦ sur K♠9♠4♦2♣6♠
  const p12 = post({ hole: 'AsQd', board: 'Ks 9s 4d 2c 6s', tag: 'reg', streets: [...F(['BB', 'CHECK', 0], ['BTN', 'BET', 180], ['BB', 'CALL', 180]),
    ...T(['BB', 'CHECK', 0], ['BTN', 'BET', 600], ['BB', 'CALL', 600]), ...R(['BB', 'CHECK', 0], ['BTN', 'BET', 2000])] }, true)
  t(p12.action === 'BET' && bf(p12) >= 0.85 && !!p12.pro?.notes.includes('pro.riverBlocker'), '12. river 6♠ (couleur rentrée) avec A♠ : 3-BARREL / overbet (bloqueur max)')
}

// ════ V. PRO EXPLOIT À LA TABLE : profiler rapide + agression postflop marquée ════
console.log('V. Profiler rapide + agression PRO:')
{
  const c0 = emptyCounts()
  t(profileOf({ ...c0, hands: 2, vpip: 1, limp: 1 }, 2).tag === 'station', 'profiler : UN seul limp → STATION d’emblée (au lieu de REG pendant 20 mains)')
  t(profileOf({ ...c0, hands: 3, cbetFaced: 2, cbetFolded: 2 }, 2).tag === 'nit', '… deux check-folds face à la c-bet → NIT / fit-or-fold')
  t(profileOf({ ...c0, hands: 4 }, 2).tag === 'nit' && profileOf({ ...c0, hands: 3 }, 2).tag === 'reg', '… 4 mains sans mettre un jeton → NIT (3 mains : encore trop tôt)')
  t(profileOf({ ...c0, hands: 30, vpip: 7, pfr: 5, limp: 1 }, 2).tag !== 'station', '… après 20 mains, ce sont les stats mélangées qui décident (un vieux limp ne suffit plus)')

  const P = (idx: number, pos: string, isHero: boolean, hole: string) =>
    ({ idx, name: 'J' + idx, isHero, position: pos, startStack: 10000, endStack: 0, holeCards: H(hole), isFolded: false, isWinner: false, level: 2, seatType: isHero ? 'human' : 'bot' })
  const ac = (seatIdx: number, actionType: string, amount: number, potAfter: number, phase = 'preflop') =>
    ({ phase, seatIdx, name: 'J' + seatIdx, isHero: seatIdx === 0, actionType, amount, potAfter })
  const rec = (pl: any[], board: string, acts: any[], tag: string, pro = true) => ({ id: 95, handNum: 1, date: new Date(), sb: 50, bb: 100, finalPot: 0, heroProfit: 0, winnerNames: [], icmTighten: 1,
    board: [...BD(board), null, null, null, null, null].slice(0, 5), players: pl, actions: acts, coachMode: pro ? 'exploit' : 'gto',
    exploitProfiles: pro ? { 1: { tag, name: 'V', vpip: .2, pfr: .15 }, 2: { tag, name: 'V', vpip: .2, pfr: .15 } } : undefined }) as any
  const adv = (r: any, hole: string) => coachPostflopAdvice(buildSpotContext(snapshotFromRecord(r, r.actions.length - 1)!)!, H(hole))
  // héros BTN relance, BB paie (SB folde) ; flop connecté et bicolore J♥T♥4♣, checké jusqu'au héros
  const huPl = [P(0, 'BTN', true, 'Ad3c'), P(1, 'SB', false, '7d2s'), P(2, 'BB', false, 'QsJs')]
  const huPre = [ac(1, 'SB', 50, 50), ac(2, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(0, 'RAISE', 250, 400), ac(1, 'FOLD', 0, 400), ac(2, 'CALL', 250, 550)]
  const wet = (tag: string, pro = true) => adv(rec(huPl, 'Jh Th 4c', [...huPre, ac(-1, 'FLOP', 0, 550, 'flop'), ac(2, 'CHECK', 0, 550, 'flop'), ac(0, 'CHECK', 0, 550, 'flop')], tag, pro), 'Ad3c')
  t(wet('reg').action === 'BET' && bf(wet('reg')) === 0.33 && wet('reg', false).action === 'CHECK', 'c-bet ~33 % aussi sur flop NON sec (J♥T♥4♣) vs REG en tête-à-tête (GTO checke)')
  t(wet('station').action !== 'BET' || bf(wet('station')) >= 0.75, '… mais jamais de c-bet bluff vs STATION (A-high sans rien)')
  // stab du relanceur à la turn quand ça checke jusqu'à lui en position (flop checké derrière)
  const turnStab = adv(rec(huPl, 'Ks 8d 3c 2h', [...huPre, ac(-1, 'FLOP', 0, 550, 'flop'), ac(2, 'CHECK', 0, 550, 'flop'), ac(0, 'CHECK', 0, 550, 'flop'),
    ac(-1, 'TURN', 0, 550, 'turn'), ac(2, 'CHECK', 0, 550, 'turn'), ac(0, 'CHECK', 0, 550, 'turn')], 'reg'), 'Qd9c')
  t(turnStab.action === 'BET' && bf(turnStab) === 0.5, 'turn checkée jusqu’au héros EN POSITION : stab ½ pot (même PFR)')
  // check-raise 3× semi-bluff vs REG : héros BB avec 9♠8♠ sur T♠7♦2♠ face à une c-bet
  const xrPl = [P(0, 'BB', true, '9s8s'), P(1, 'BTN', false, 'AhKd'), P(2, 'SB', false, '7c2c')]
  const xr = adv(rec(xrPl, 'Ts 7d 2s', [ac(2, 'SB', 50, 50), ac(0, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(1, 'RAISE', 250, 400), ac(2, 'FOLD', 0, 400), ac(0, 'CALL', 250, 550),
    ac(-1, 'FLOP', 0, 550, 'flop'), ac(0, 'CHECK', 0, 550, 'flop'), ac(1, 'BET', 200, 750, 'flop'), ac(0, 'RAISE', 600, 1350, 'flop')], 'reg'), '9s8s')
  const to = coachPostflopSize(buildSpotContext(snapshotFromRecord(rec(xrPl, 'Ts 7d 2s', [ac(2, 'SB', 50, 50), ac(0, 'BB', 100, 150), ac(-1, 'PREFLOP', 0, 150), ac(1, 'RAISE', 250, 400), ac(2, 'FOLD', 0, 400), ac(0, 'CALL', 250, 550),
    ac(-1, 'FLOP', 0, 550, 'flop'), ac(0, 'CHECK', 0, 550, 'flop'), ac(1, 'BET', 200, 750, 'flop'), ac(0, 'RAISE', 600, 1350, 'flop')], 'reg'), 9)!)!, xr).to
  t(xr.action === 'RAISE' && to >= 550 && to <= 650, `check-raise semi-bluff 3× vs REG avec le combo-draw (relance à ${to} sur une mise de 200)`)
  // 2e barrel sur un VALET à la turn (overcard J+)
  const jTurn = adv(rec(huPl, '8h 6c 3d Jc', [...huPre, ac(-1, 'FLOP', 0, 550, 'flop'), ac(2, 'CHECK', 0, 550, 'flop'), ac(0, 'BET', 180, 730, 'flop'), ac(2, 'CALL', 180, 910, 'flop'),
    ac(-1, 'TURN', 0, 910, 'turn'), ac(2, 'CHECK', 0, 910, 'turn'), ac(0, 'CHECK', 0, 910, 'turn')], 'nit'), 'Qd9s')
  t(jTurn.action === 'BET' && bf(jTurn) === 0.7, 'turn J (overcard J+) après c-bet payée : 2e barrel 70 %')
}

// ════ W. HAND TRAINER : tirage borderline + TURN PROJECTION & SPR ════
console.log('W. Hand Trainer borderline + Turn Projection:')
{
  // frontière : distance de Manhattan à la case d'action différente la plus proche
  const g = [['open', 'open', 'fold'], ['open', 'fold', 'fold'], ['fold', 'fold', 'fold']]
  const d = frontierDistance(g)
  t(d[0][0] === 2 && d[0][1] === 1 && d[2][2] === 3 && d[1][1] === 1, 'distance à la frontière (Manhattan) correcte sur une mini-grille')
  // sur une vraie range (open UTG 100 BB) : les mains tirées sont collées à la frontière, jamais 72o ni AA
  const R = 'AKQJT98765432'
  const key = (i: number, j: number) => i === j ? R[i] + R[j] : i < j ? R[i] + R[j] + 's' : R[j] + R[i] + 'o'
  const utg = buildRangeMap('rfi', 'UTG', undefined, { effBB: 100 })
  const grid = Array.from({ length: 13 }, (_, i) => Array.from({ length: 13 }, (__, j) => utg.get(key(i, j)) === 'raise' ? 'open' : 'fold'))
  const near = borderlineCells(grid, 2).map(([i, j]) => key(i, j))
  console.log(`   open UTG : ${near.length} mains borderline sur 169 (ex. ${near.slice(0, 6).join(', ')})`)
  t(near.length > 15 && near.length < 110 && !near.includes('72o') && !near.includes('AA'), 'borderline UTG : ni poubelle (72o) ni évidence (AA) — seulement les mains au bord de la range')
  { const m22 = buildRangeMap('vsopen', 'BB', undefined, { vsOpenerPos: 'CO', raiseToBB: 2.5, effBB: 22 })
    t(trainerAction('vsopen', m22.get('AKo')) === '3bet' && trainerAction('vsopen', m22.get('72o')) === 'fold',
      'Hand Trainer 22 BB vs open CO : AKo = 3-BET (le shove de la range courte), pas FOLD') }
  t(whyFamily('55') === 'smallPair' && whyFamily('A5s') === 'axs' && whyFamily('AJo') === 'broadwayOff' && whyFamily('87s') === 'suitedConn', 'familles d’explication (petite paire, As assorti, broadway dépareillée, connecteur)')

  // Turn Projection : les exemples de l'énoncé
  const flopA = BD('Js 7d 3c'), heroA = H('KdQc')
  t(classifyTurn(heroA, flopA, C('A', 'h')).cat === 'aggro' && classifyTurn(heroA, flopA, C('A', 'h')).why === 'overcard', 'J♠7♦3♣ : A♥ = carte d’agression (overcard)')
  t(classifyTurn(heroA, flopA, C('2', 'd')).cat === 'neutral', '… 2♦ = brique')
  t(classifyTurn(heroA, flopA, C('7', 's')).why === 'pairedMid', '… 7♠ = doublette de la carte du milieu')
  const flopB = BD('Th 8h 4c'), heroB = H('AsKd')
  t(classifyTurn(heroB, flopB, C('9', 'h')).cat === 'stop', 'T♥8♥4♣ : 9♥ complète couleur et quinte → STOP')
  t(classifyTurn(heroB, flopB, C('3', 'd')).cat === 'neutral' && classifyTurn(heroB, flopB, C('K', 'c')).cat === 'aggro', '… 3♦ brique, K♣ (tu touches) agression')
  t(classifyTurn(H('9h7h'), flopB, C('2', 'h')).why === 'improve', 'la couleur rentre mais c’est TOI qui l’as → value, pas stop')
  t(sprBucket(97.5 / 5.5) === 'deep' && sprBucket(17.5 / 5.5) === 'short' && sprBucket(37.5 / 5.5) === 'mid', 'SPR : 100 BB → profond, 20 BB → 2 streets, 40 BB → 3 streets géométrique')
  t(turnAction(H('Qd6c'), flopA, C('A', 'h'), 4, 'reg') === 'barrel' && turnAction(H('Qd6c'), flopA, C('A', 'h'), 4, 'station') === 'checkfold', 'overcard : 2-barrel vs REG, mais pas de bluff vs STATION')
  t(turnAction(heroA, flopA, C('A', 'h'), 1.7, 'nit') === 'shove', 'SPR turn ≤ 2 : overbet shove')
  t(turnAction(heroB, flopB, C('9', 'h'), 4, 'reg') === 'checkfold', 'turn STOP sans rien : check / fold')
  // outs EXACTS : gutshot 4 ≠ OESD 8 ≠ tirage couleur 9
  const fl567 = BD('5c 6h 7h'), tJ = C('J', 's')
  t(drawOuts(H('Td9h'), [...fl567, tJ]) === 4, 'T♦9♥ sur 5♣6♥7♥ J♠ : 4 outs (seul le 8) — gutshot, pas 8')
  t(turnAction(H('Td9h'), fl567, tJ, 1.7, 'station') === 'checkfold', 'gutshot seul vs STATION (SPR 1.7) : check / fold')
  t(turnImpact({ turnCat: classifyTurn(H('Td9h'), fl567, tJ).cat, answer: 'checkfold' }) === 'blocked', '… et la boîte 3 dit « agression bloquée », pas « 2-barrel »')
  t(drawOuts(H('9d8c'), [...BD('6s 7h 2c'), C('K', 'd')]) === 8 && turnAction(H('9d8c'), BD('6s 7h 2c'), C('K', 'd'), 1.7, 'station') === 'shove', 'OESD (8 outs) SPR ≤ 2.5 : shove même vs STATION')
  t(drawOuts(H('KhTh'), [...BD('7h 2h 3c'), C('J', 'c')]) === 9 && turnAction(H('KhTh'), BD('7h 2h 3c'), C('J', 'c'), 1.7, 'station') === 'shove', 'tirage couleur (9 outs) SPR ≤ 2.5 : shove même vs STATION')
  t(turnAction(H('KhTh'), BD('7h 2h 3c'), C('J', 'c'), 6, 'station') === 'checkfold', '… mais SPR profond vs STATION : pas de semi-bluff')
  const q75 = BD('Qc 7d 5s'), ak = H('AhKd'), jt = H('JhTc')
  t(classifyTurn(ak, q75, C('Q', 'h')).why === 'pairedTop' && turnAction(ak, q75, C('Q', 'h'), 4, 'reg') === 'barrel' && turnAction(ak, q75, C('Q', 'h'), 4, 'station') === 'checkfold', 'Q-7-5 → Q (doublette haute) : 2-barrel vs REG, check air vs STATION')
  t(classifyTurn(ak, q75, C('7', 'h')).why === 'pairedMid' && turnAction(ak, q75, C('7', 'h'), 4, 'reg') === 'barrel' && turnAction(jt, q75, C('7', 'h'), 4, 'reg') === 'checkfold', 'Q-7-5 → 7 (doublette milieu) : barrel avec 2 overcards, sinon abandon')
  t(classifyTurn(ak, q75, C('5', 'h')).why === 'pairedLow' && turnAction(ak, q75, C('5', 'h'), 4, 'reg') === 'checkfold', 'Q-7-5 → 5 (doublette basse, avantage BB) : plus de bluff sans 8 outs')
  // 5 structures → 3 familles de SPR en cash 100 BB
  const sprOf = (k: SpotKind) => spotMoney(k, 100).spr
  console.log(`   SPR cash : SRP ${sprOf('srp').toFixed(1)} · iso ${sprOf('iso').toFixed(1)} · 3-bet ${sprOf('3bp').toFixed(1)} · 4-bet ${sprOf('4bp').toFixed(1)} · check-raise ${sprOf('xr').toFixed(1)}`)
  t(Math.abs(sprOf('srp') - 17.7) < 0.2 && sprBucket(sprOf('iso')) === 'mid' && Math.abs(sprOf('3bp') - 4.9) < 0.2
    && Math.abs(sprOf('4bp') - 1.7) < 0.2 && sprBucket(sprOf('xr')) === 'mid', 'cash 100 BB : SRP 17.7 (> 8) · iso / 3-bet / check-raise 4–7 · 4-bet 1.7 (≤ 3)')
  for (const f of ['cash', 'mtt'] as const) {
    // 200 sessions of 10 spots: every one balanced, never the same structure twice in a row
    let ok = true, worst = ''
    for (let r = 0; r < 200 && ok; r++) {
      const seq: { kind: SpotKind; spr: number }[] = []
      for (let k = 0; k < 10; k++) seq.push(nextPlan(f, seq))
      const n = (b: string) => seq.filter(x => sprBucket(x.spr) === b).length
      ok = n('short') >= 3 && n('mid') >= 3 && n('deep') >= 3 && seq.every((x, i) => i === 0 || x.kind !== seq[i - 1].kind)
      if (!ok) worst = `${n('short')}/${n('mid')}/${n('deep')} ${seq.map(x => x.kind).join(',')}`
    }
    t(ok, `${f} : 200 sessions de 10 spots → SPR ≤ 3 / 4–7 / > 8 équilibrés, jamais 2 fois la même structure${worst ? ' — ' + worst : ''}`)
  }
  let consistent = true
  const recentTP: TPSpot[] = []
  for (let k = 0; k < 300; k++) {
    const sp = generateTurnSpot(k % 2 ? 'cash' : 'mtt', Math.random, recentTP)
    const cat = (c: any) => classifyTurn(sp.hole, sp.flop, c).cat
    if (sp.q2.filter(c => cat(c) === 'aggro').length !== 1 || sp.q3.filter(c => cat(c) === 'stop').length !== 1
      || sp.answer !== turnAction(sp.hole, sp.flop, sp.turn, sp.sprTurn, sp.tag)
      || ((turnImpact(sp) === 'aggro' || turnImpact(sp) === 'semi') !== (sp.answer === 'barrel' || sp.answer === 'shove'))) { consistent = false; break }
    recentTP.push(sp)
  }
  t(consistent, '300 spots générés : Q2 a UNE carte d’agression, Q3 UNE carte stop, et la réponse finale suit les règles')
}

// ════ X. MARRAKECH TURBO SIM : main complète à embranchements ════
console.log('X. Marrakech Turbo Sim:')
{
  const LOC: unknown[] = [locFr, locEn, locEs]
  const get = (o: any, k: string) => k.split('.').reduce((x, y) => x?.[y], o)
  const ids = new Set<string>(), archs = new Set<number>(), whyKeys = new Map<string, Set<string>>()
  let sane = true, bestOffered = true, grades = true, mwHands = 0, mwFlops = 0, grids = true
  const hit: Record<string, number> = {}
  for (let k = 0; k < 1500; k++) {
    const scn = generateMarrakechScenario({ avoidArch: (k % 12) + 1 })
    ids.add(scn.id); archs.add(scn.arch)
    for (const mode of ['gto', 'pro'] as MMode[]) {
      let st = mkStart(scn), n = 0
      while (!st.over && n++ < 14) {
        const v = mkJudge(scn, st, mode)
        if (!mkOptions(scn, st).includes(v.best)) bestOffered = false
        if (st.street === 'pre' && (!v.grid || Object.keys(v.grid).length !== 169)) grids = false
        if (!whyKeys.has(v.why.key)) whyKeys.set(v.why.key, new Set())
        Object.keys(v.why.p).forEach(x => whyKeys.get(v.why.key)!.add(x))
        hit[`${scn.arch}:${v.why.key}`] = (hit[`${scn.arch}:${v.why.key}`] ?? 0) + 1
        // alternate the best line and a random line → every branch gets played
        const opts = mkOptions(scn, st)
        st = mkPlay(scn, st, k % 3 === 0 ? opts[(k + n) % opts.length] : v.best, mode)
        if (st.pot < -1e-6 || st.ps.some(x => x.stack < -1e-6 || x.inv < -1e-6)) sane = false
      }
      if (!st.over) sane = false
      else {
        const heroSeat = scn.seats.find(x => x.role === 'hero')!
        const villStacks = scn.seats.filter(x => x.role === 'vill').reduce((a, x) => a + x.stack0, 0)
        if (st.over.net < -heroSeat.stack0 - 1e-6 || st.over.net > villStacks + 6) sane = false
        // chips are conserved: what the hero wins is what the others put in (+ the dead blinds)
        const villInv = st.ps.filter(x => !x.hero).reduce((a, x) => a + x.inv, 0)
        if (st.over.how !== 'heroFold' && st.over.net > villInv + st.dead + 1e-6) sane = false
      }
      if (scn.multiway) mwHands++
      if (st.steps.some(x => x.street !== 'pre' && x.opps >= 2)) mwFlops++
      const g = mkGrade(st)
      if (g.score < 0 || g.score > 100 || st.steps.some(x => x.score < 0 || x.score > 100)) grades = false
    }
  }
  console.log(`   ${ids.size} spots uniques sur 1500 · ${archs.size} archétypes · ${whyKeys.size} explications distinctes · multiway ${Math.round(mwHands / 30)} % des mains, ${mwFlops} flops à 3+`)
  t(ids.size >= 1000 && archs.size === 16, 'générateur : 1 000+ spots uniques, les 16 archétypes')
  t(mwHands / 3000 > 0.25 && mwHands / 3000 < 0.45 && mwFlops > 100, 'environ 35 % de spots multiway, et de vrais flops à 3 ou 4 joueurs')
  t(grids, 'chaque décision préflop porte sa grille 13×13 (169 mains)')
  t(sane, 'chaque main se termine (fold / abattage), pot et tapis jamais négatifs, gain ≤ tapis adverse + pot mort')
  t(bestOffered, 'le coup optimal fait toujours partie des choix proposés')
  t(grades, 'notes de 0 à 100 par décision et par main')
  const placeholders = (str: string) => [...str.matchAll(/\{\{\s*(\w+)/g)].map(m => m[1])
  const bad: string[] = []
  for (const [key, prov] of whyKeys) for (const L of LOC) {
    const str = get(L, key)
    if (typeof str !== 'string') { bad.push(key); continue }
    for (const ph of placeholders(str)) if (!prov.has(ph)) bad.push(`${key} {{${ph}}}`)
  }
  t(bad.length === 0, `chaque explication existe en FR / EN / ES avec ses variables${bad.length ? ' — ' + [...new Set(bad)].slice(0, 4).join(', ') : ''}`)
  const seen = (arch: number, key: string) => (hit[`${arch}:${key}`] ?? 0) > 0
  t(seen(5, 'mk.wXRSemi'), 'archétype 5 : défense BB → check-raise semi-bluff au flop')
  t(seen(6, 'mk.wCbetDry'), 'archétype 6 : petite c-bet sur flop sec')
  t(seen(7, 'mk.wValueMax'), 'archétype 7 : value max vs STATION (PRO)')
  t(seen(9, 'mk.wTurnStop'), 'archétype 9 : la turn complète les tirages → stop bluff')
  t(seen(10, 'mk.wRiverBlocker') && seen(10, 'mk.wRiverNoBlocker'), 'archétype 10 : 3-barrel avec le bloqueur max, abandon sans')
  t(seen(12, 'mk.wHeroFold'), 'archétype 12 : hero-fold river vs la relance d’un profil passif')
  t(seen(11, 'mk.wPre_vsopen_shove'), 'archétype 11 : resteal 3-bet shove à 15–24 BB')
  t(seen(14, 'mk.wPre_sq_threeBet') || seen(14, 'mk.wPre_sq_shove'), 'archétype 14 : squeeze depuis les blindes')
  t(seen(15, 'mk.wMwCheck') && seen(15, 'mk.wMwValue'), 'archétype 15 : pot 3-way en relanceur → check-back sans équité, value chère avec top paire+')
  t(seen(13, 'mk.wPre_iso_iso') && seen(16, 'mk.wPre_sq_call'), 'archétypes 13 / 16 : iso du pot limpé, défense multiway en position')
  // the reported spot: A♥J♦ on J♣ 4♠ 6♠ | 8♠ | T♠ vs a BB NIT holding 8♣8♦
  {
    const scn = generateMarrakechScenario({ arch: 12 })
    scn.hole = H('AhJd'); scn.board = BD('Jc 4s 6s 8s Ts')
    scn.seats.forEach(x => { if (x.role === 'hero') x.hole = scn.hole; if (x.role === 'vill') { x.hole = H('8c8d'); x.tag = 'nit' } })
    scn.seats.find(x => x.role === 'hero')!.stack0 = 60; scn.seats.find(x => x.role === 'vill')!.stack0 = 60
    let st = mkStart(scn)
    const verdicts: Record<string, string> = {}
    let n = 0
    while (!st.over && n++ < 10) {
      const v = mkJudge(scn, st, 'pro')
      verdicts[st.street] ??= v.best
      if (st.street === 'turn') verdicts.turnCheckScore = String(v.alts.check ?? (v.best === 'check' ? 100 : 0))
      // the reported line: c-bet 33 % on the flop, check the turn
      const opts = mkOptions(scn, st)
      const c = st.street === 'flop' && opts.includes('bet33') ? 'bet33' : st.street === 'turn' && opts.includes('check') ? 'check' : v.best
      st = mkPlay(scn, st, c, 'pro')
    }
    t(verdicts.turn === 'check', `A♥J♦ turn 8♠ (3 piques, sans pique) vs NIT : check / contrôle du pot (verdict : ${verdicts.turn})`)
    t(!verdicts.river || verdicts.river === 'check' || verdicts.river === 'fold', `… river T♠ (4 piques) : jamais de value bet — check-back ou fold (verdict : ${verdicts.river ?? '—'})`)
    t(st.events.some(e => e.street === 'river' && !e.hero && (e.act === 'bet' || e.act === 'allin')), '… le NIT qui a touché brelan mise la river quand on a checké la turn')
    // the rule itself: no value bet with top pair and no card of the suit on a 4-flush board, whoever the villain
    let ok = true
    for (const tg of ['station', 'reg', 'nit', 'maniac'] as const) {
      const s2 = generateMarrakechScenario({ arch: 7 })
      s2.hole = H('AhJd'); s2.board = BD('Jc 4s 6s 8s Ts')
      s2.seats.forEach(x => { if (x.role === 'hero') x.hole = s2.hole; if (x.role === 'vill') { x.hole = H('QcQd'); x.tag = tg } })
      let st2 = mkStart(s2), m = 0
      while (!st2.over && m++ < 10) {
        if (st2.street === 'river' && Math.max(...st2.ps.map(x => x.bet)) === 0 && ['bet33', 'bet66', 'bet80', 'shove'].includes(mkJudge(s2, st2, 'pro').best)) ok = false
        const o2 = mkOptions(s2, st2), b2 = mkJudge(s2, st2, 'pro').best
        st2 = mkPlay(s2, st2, st2.street === 'flop' && o2.includes('bet33') ? 'bet33' : st2.street === 'turn' && o2.includes('check') ? 'check' : b2 === 'fold' ? 'call' : b2, 'pro')
      }
    }
    t(ok, 'board 4-flush sans carte de la couleur : jamais de value bet river, quel que soit le profil')
  }
  // MY RANGES: the user's chart decides the preflop verdict (an all-fold chart → fold, an all-open chart → open)
  {
    const mk = (a: 'open' | 'fold') => { const pos: Record<string, Record<string, 'open' | 'fold'>> = {}; for (const p of ['UTG', 'MP', 'HJ', 'CO', 'BTN', 'SB', 'BB']) { pos[p] = {}; for (const k of expandHands('22+, A2s+, K2s+, Q2s+, J2s+, T2s+, 92s+, 82s+, 72s+, 62s+, 52s+, 42s+, 32s, A2o+, K2o+, Q2o+, J2o+, T2o+, 92o+, 82o+, 72o+, 62o+, 52o+, 42o+, 32o')) pos[p][k] = a } return { open: pos, vsopen: pos } }
    let mineOk = true, fallbackOk = true
    for (let k = 0; k < 60; k++) {
      const scn = generateMarrakechScenario({ arch: 6 })
      const st = mkStart(scn)
      if (mkJudge(scn, st, 'mine', { myRanges: mk('open') }).best !== 'open' || mkJudge(scn, st, 'mine', { myRanges: mk('fold') }).best !== 'fold') mineOk = false
      if (!mkJudge(scn, st, 'mine', { myRanges: null }).fallback) fallbackOk = false
    }
    t(mineOk && fallbackOk, '👤 MY RANGES : le verdict préflop suit la range perso ; sans range enregistrée → repli GTO signalé')
  }
  // the PRO label never contradicts the verdict (no "wider defence: call" under a 3-bet)
  {
    let ok = true
    for (let k = 0; k < 400 && ok; k++) {
      const scn = generateMarrakechScenario({ arch: [3, 5, 11, 4][k % 4] })
      const st = mkStart(scn)
      const gto = mkJudge(scn, st, 'gto'), pro = mkJudge(scn, st, 'pro')
      if (pro.best === gto.best && (pro.why.extra?.length ?? 0) > 0) ok = false
    }
    t(ok, 'PRO EXPLOIT : la note de range n’apparaît que si PRO change vraiment le coup de cette main')
  }
  // GTO and PRO really judge differently somewhere (profile-blind vs profile-aware)
  let diverge = 0
  for (let k = 0; k < 300; k++) {
    const scn = generateMarrakechScenario({ avoidArch: (k % 12) + 1 })
    const st = mkStart(scn)
    if (mkJudge(scn, st, 'gto').best !== mkJudge(scn, st, 'pro').best) diverge++
  }
  console.log(`   préflop : GTO ≠ PRO sur ${diverge}/300 spots`)
  t(diverge >= 20, 'GTO et 🔥 PRO EXPLOIT divergent sur une part réelle des spots')
}

// ════ Y. BARREL MASTERY : la premium ratée, 1 / 2 / 3 barrels ════
console.log('Y. Barrel Mastery:')
{
  const get = (o: any, k: string) => k.split('.').reduce((x, y) => x?.[y], o)
  const LOC: unknown[] = [locFr, locEn, locEs]
  let pfr = true, capped = true, missed = true, flop = true, offered = true, ends = true, mw = 0
  const ids = new Set<string>(), whyKeys = new Map<string, Set<string>>(), plans: Record<string, number> = {}
  const depths = new Set<number>()
  for (let k = 0; k < 600; k++) {
    const scn = generateBarrelSpot({ format: (['mixed', 'mtt', 'cash'] as const)[k % 3] })
    ids.add(scn.id); depths.add(scn.seats.find(x => x.role === 'hero')!.stack0)
    if (scn.multiway) mw++
    if (!missedFlop(scn.hole, scn.board.slice(0, 3))) missed = false
    let st = startBarrel(scn)
    if (st.street !== 'flop' || st.over || st.ps.some(p => p.folded)) flop = false
    // the hero is the only preflop raiser; the villains only called
    const pre = st.events.filter(e => e.street === 'pre' && (e.act === 'raiseTo' || e.act === 'allin'))
    if (pre.length !== 1 || !pre[0].hero) pfr = false
    if (st.ps.some(p => !p.hero && p.raisedPre)) capped = false
    const mode = k % 2 ? 'gto' as const : 'pro' as const
    if (k < 200) { const pl = optimalPlan(scn, st, mode); plans[pl.plan] = (plans[pl.plan] ?? 0) + 1 }
    let n = 0
    while (!st.over && n++ < 12) {
      const v = judgeBarrel(scn, st, mode)
      if (!barrelOptions(scn, st).includes(v.best)) offered = false
      if (!whyKeys.has(v.why.key)) whyKeys.set(v.why.key, new Set())
      Object.keys(v.why.p).forEach(x => whyKeys.get(v.why.key)!.add(x))
      const o = barrelOptions(scn, st)
      st = playBarrel(scn, st, k % 3 === 0 ? o[(k + n) % o.length] : v.best, mode)
    }
    if (!st.over) ends = false
  }
  console.log(`   ${ids.size} spots uniques · ${Math.round(mw / 6)} % en 3-way · profondeurs ${[...depths].filter(d => [22, 35, 55, 100, 150].includes(d)).sort((a, b) => a - b).join('/')} · plans ${JSON.stringify(plans)}`)
  t(pfr && capped, 'le héros est TOUJOURS le seul relanceur préflop, les adversaires ont seulement payé (jamais de 3-bet)')
  t(missed && flop, 'chaque spot démarre au flop avec une premium qui a raté (ou JJ/TT sous un A/K), tous les payeurs dans le coup')
  t(mw / 600 > 0.25 && mw / 600 < 0.45, '~35 % de spots 3-way')
  t([22, 35, 55, 100, 150].every(d => depths.has(d)), 'profondeurs MTT 22 / 35 / 55 BB et cash 100 / 150 BB')
  t(offered && ends, 'le coup optimal est toujours proposé, chaque main se termine')
  t(['mb.plan1', 'mb.planCheckMw'].every(p => (plans[p] ?? 0) > 0), 'les plans optimaux varient (1 barrel, check-back 3-way…)')
  const bad: string[] = []
  for (const [key, prov] of whyKeys) for (const L of LOC) {
    const str = get(L, key)
    if (typeof str !== 'string') { bad.push(key); continue }
    for (const m of str.matchAll(/\{\{\s*(\w+)/g)) if (!prov.has(m[1])) bad.push(`${key} {{${m[1]}}}`)
  }
  t(bad.length === 0, `chaque explication Barrel Mastery existe en FR / EN / ES avec ses variables${bad.length ? ' — ' + [...new Set(bad)].slice(0, 4).join(', ') : ''}`)

  // balanced optimal lines: 1 barrel 30 % · 2 barrels 30 % · 3 barrels 20 % · 3-way check-back 20 %
  {
    const got: Record<string, number> = {}
    let hits = 0
    const N = 120
    for (let k = 0; k < N; k++) {
      const r = generateBalancedSpot({ format: (['mixed', 'mtt', 'cash'] as const)[k % 3], mode: k % 2 ? 'gto' : 'pro' })
      if (r.hit) { hits++; got[r.target] = (got[r.target] ?? 0) + 1 }
    }
    console.log(`   lignes optimales tirées : ${PLAN_MIX.map(([p, w]) => `${p.replace('mb.', '')} ${Math.round((got[p] ?? 0) / N * 100)} % (cible ${w * 100})`).join(' · ')}`)
    t(hits / N >= 0.9 && PLAN_MIX.every(([p, w]) => (got[p] ?? 0) / N >= w - 0.12), 'répartition des lignes optimales ≈ 30 / 30 / 20 / 20 (1, 2, 3 barrels, check-back 3-way), chaque spot rejoué pour vérifier sa ligne')
  }
  // scripted lines on a fixed board: AK on 9♦ 6♣ 2♠, BB calls with T9 (top pair)
  const fixed = (tag: 'nit' | 'reg' | 'station', vill: string, board: string, mwVill?: string) => {
    const scn = generateBarrelSpot({ format: 'cash', multiway: !!mwVill })
    scn.hole = H('AsKd'); scn.board = BD(board)
    const vs = scn.seats.filter(x => x.role === 'vill')
    scn.seats.forEach(x => { if (x.role === 'hero') { x.hole = scn.hole; x.stack0 = 100 } })
    vs[0].hole = H(vill); vs[0].tag = tag; vs[0].stack0 = 100
    if (mwVill && vs[1]) { vs[1].hole = H(mwVill); vs[1].tag = 'station'; vs[1].stack0 = 100 }
    return scn
  }
  // a dry flop heads-up vs a REG → small c-bet; an overcard turn → 2nd barrel 66 %, never 33 %
  {
    const scn = fixed('reg', 'Th9h', '9d 6c 2s Jc 3h')
    let st = startBarrel(scn)
    const v1 = judgeBarrel(scn, st, 'gto')
    st = playBarrel(scn, st, 'bet33', 'gto')
    const v2 = st.over ? null : judgeBarrel(scn, st, 'gto')
    t(v1.best === 'bet33' && v2?.best === 'bet66' && (v2?.alts.bet33 ?? 0) < 50, 'AK sur 9♦6♣2♠ vs REG : c-bet 33 %, turn J♣ (overcard) → 2e barrel 66 % (33 % trop petit)')
  }
  // a big turn barrel on an overcard folds a REG's middle pair; a 33 % lets it call
  {
    const go = (size: 'bet33' | 'bet66') => {
      const scn = fixed('reg', '8c8h', '9d 6c 2s Jc 3h')
      let st = startBarrel(scn)
      st = playBarrel(scn, st, 'bet33', 'gto')
      if (st.over) return 'flopFold'
      st = playBarrel(scn, st, size, 'gto')
      return st.over?.how === 'villFold' ? 'fold' : 'continue'
    }
    t(go('bet66') === 'fold' && go('bet33') === 'continue', 'turn J♣ : le REG avec 88 folde sur 66 %, paie sur 33 %')
  }
  // 3-way on a connected flop with a STATION in: disciplined check (no automatic c-bet)
  {
    const scn = fixed('reg', '7c7d', 'Jh Th 8s 2c 4d', '9c9d')
    const st = startBarrel(scn)
    const v = judgeBarrel(scn, st, 'pro')
    t(scn.multiway && v.best === 'check' && v.why.key === 'mb.wMwCheck', '3-way sur J♥T♥8♠ (REG + STATION) avec AK : check-back discipliné obligatoire')
  }
  // he flops a set and raises the c-bet → the hero lets go
  {
    const scn = fixed('reg', '6h6d', '9d 6c 2s Jc 3h')
    let st = startBarrel(scn), folded = false
    for (let n = 0; n < 8 && !st.over; n++) {
      const facing = Math.max(...st.ps.map(p => p.bet)) > st.ps.find(p => p.hero)!.bet
      const v = judgeBarrel(scn, st, 'gto')
      if (facing && mkHandClass(scn.hole, scn.board.slice(0, st.street === 'flop' ? 3 : st.street === 'turn' ? 4 : 5)) === 'air' && v.best === 'fold') folded = true
      st = playBarrel(scn, st, facing ? v.best : (st.street === 'flop' ? 'bet33' : v.best), 'gto')
    }
    t(folded, 'il touche brelan et relance / mise : le héros sait folder sans s’entêter')
  }
}

// ════ Z. BILAN QUANTIFIÉ (gravité, coût en BB, erreur clé, réflexe) ════
console.log('Z. Bilan quantifié:')
{
  const step = (o: any) => ({ street: 'turn', choice: 'bet66', best: 'check', score: 0, spr: 4, pot: 20, opps: 1, why: { key: 'x', p: {} }, mode: 'gto', amts: { check: 0, bet66: 13.2 }, ...o }) as any
  t(severityOf(100) === 'optimal' && severityOf(80) === 'light' && severityOf(50) === 'moderate' && severityOf(10) === 'major', 'gravité : 100 optimal · ≥ 70 légère · ≥ 40 modérée · < 40 spew')
  t(evLossOf(step({})) === 13.2 && evLossOf(step({ score: 100, choice: 'check' })) === 0 && evLossOf(step({ choice: 'bet33', best: 'bet66', score: 75, amts: { bet33: 6.6, bet66: 13.2 } })) === 2.5,
    'coût estimé = écart × max(½ pot, différence de mise) : bluff 66 % au lieu de check sur 20 BB → −13.2 BB, sizing 33 vs 66 → −2.5 BB')
  t(reflexOf(step({})) === 'rxNoStory' && reflexOf(step({ opps: 2 })) === 'rxMwBluff' && reflexOf(step({ choice: 'call', best: 'fold' })) === 'rxHeroCall'
    && reflexOf(step({ choice: 'bet33', best: 'bet66' })) === 'rxSizing' && reflexOf(null) === 'rxClean', 'le réflexe suit l’erreur clé (bluff sans histoire, multiway, hero-call, sizing)')
  const d = debriefHand([step({ street: 'flop', choice: 'bet33', best: 'bet33', score: 100 }), step({}), step({ street: 'river', choice: 'check', best: 'bet100', score: 30, amts: { check: 0, bet100: 30 }, pot: 30 })])
  t(d.align === 43 && d.worst?.street === 'river' && d.evLoss === 34.2, 'l’erreur clé = la plus coûteuse en BB (river 100 % manquée), alignement = moyenne des scores')
  // the landing page's live demo: what it promises must stay true
  const scn = signatureSpot(), st0 = startBarrel(scn), v = judgeBarrel(scn, st0, 'pro')
  const sc = (o: 'check' | 'bet33' | 'shove') => playWith(scn, st0, o, v, 'pro', ['check', 'bet33', 'shove']).steps[0].score
  t(st0.street === 'flop' && opponentsOf(st0).length === 2 && v.best === 'check' && v.why.key === 'mb.wMwCheck' && sc('check') === 100 && sc('bet33') === 0 && sc('shove') === 0,
    'démo landing : A♦J♣ sur 9♥8♥5♠ en 3-way (STATION) → PRO EXPLOIT check-back (c-bet 33 % et tapis = 0/100)')
}

// ════ AA. FREEMIUM : les droits GRATUIT vs MEMBRE PRO ════
console.log('AA. Freemium (gratuit vs PRO):')
{
  const day = '2026-12-05'
  let u = usageOn(null, day)
  // 8 hands a day, of which at most 2 in Barrel Mastery / Marrakech
  const played: string[] = []
  for (const mod of ['barrel', 'marrakech', 'barrel', 'spotread', 'decision', 'turnproj', 'spotread', 'decision', 'spotread', 'decision'] as TrainerModule[]) {
    const b = canStartHand(false, mod, u)
    played.push(b ?? 'ok')
    if (!b) u = consumeHand(u, mod)
  }
  t(played.join(',') === 'ok,ok,premium,ok,ok,ok,ok,ok,ok,quota' && u.hands === FREE_DAILY_HANDS && u.premium === FREE_PREMIUM_TRIALS,
    'gratuit : 8 mains / jour, dont 2 d’essai Barrel Mastery / Marrakech (la 3e est bloquée, la 9e main aussi)')
  t(canStartHand(true, 'barrel', { day, hands: 500, premium: 300 }) === null && handsLeft(true, u) === Infinity, 'PRO : illimité partout')
  t(usageOn(u, '2026-12-06').hands === 0 && canStartHand(false, 'barrel', usageOn(u, '2026-12-06')) === null, 'le quota repart à zéro le lendemain (minuit local)')
  t(dayKey(new Date(2026, 11, 5, 23, 59)) === '2026-12-05' && dayKey(new Date(2026, 11, 6, 0, 1)) === '2026-12-06', 'le jour du quota = le calendrier LOCAL du joueur')
  t(mergeUsage({ day, hands: 2, premium: 0 }, { day, hands: 7, premium: 2 }).hands === 7 && mergeUsage({ day, hands: 5, premium: 1 }, { day, hands: 3, premium: 0 }).hands === 5,
    'fusion local ⇄ cloud : les compteurs ne font que monter (navigateur vidé ≠ quota neuf)')
  t(!canUseMode(false, 'pro') && !canUseMode(false, 'exploit') && canUseMode(false, 'gto') && canUseMode(false, 'mine') && canUseMode(true, 'pro'),
    '🔥 PRO EXPLOIT réservé au PRO ; GTO et MY RANGES restent gratuits')
  t(canEditChart(false, [], 'open:BTN') && canEditChart(false, ['open:BTN'], 'open:BTN') && !canEditChart(false, ['open:BTN'], 'vsopen:BB') && canEditChart(true, ['open:BTN', 'open:CO'], 'vsopen:BB'),
    'My Ranges : 1 seule chart modifiable en gratuit (celle déjà changée reste éditable), toutes en PRO')
  t(streakOf(['2026-12-03', '2026-12-04', '2026-12-05'], day) === 3 && streakOf(['2026-12-03', '2026-12-04'], day) === 2 && streakOf(['2026-12-01', '2026-12-05'], day) === 1 && streakOf([], day) === 0,
    'série 🔥 : jours consécutifs jusqu’à aujourd’hui (ou hier tant qu’aujourd’hui n’est pas joué)')
  t(Math.round((1 - PRICE.yearly / (PRICE.monthly * 12)) * 100) === 51 && Math.round(PRICE.yearly / 12 * 100) / 100 === 7.42, 'tarifs : 14,99 €/mois · 89 €/an = −51 %, soit 7,42 €/mois')
  // live table: same daily counter; a started tournament is never cut
  const full = { day, hands: FREE_DAILY_HANDS, premium: 0 }, seven = { day, hands: 7, premium: 0 }
  t(liveHandUse(false, seven, false).block === null && liveHandUse(false, seven, false).next.hands === 8 && liveHandUse(false, full, false).block === 'quota' &&
    liveHandUse(false, full, true).block === null && liveHandUse(false, full, true).next.hands === FREE_DAILY_HANDS && liveHandUse(false, { day, hands: 7, premium: 2 }, false).block === null &&
    liveHandUse(true, full, false).block === null,
    'table live : 1 main cash = 1 crédit (9e bloquée), inscription MTT = 1 crédit, un tournoi commencé n’est jamais coupé, PRO illimité')
  // Stripe webhook (api/_stripe.ts): signature + subscription mapping
  const whsec = 'whsec_bench', body = Buffer.from('{"type":"checkout.session.completed"}'), ts = 1_800_000_000
  const sig = (b: Buffer, at: number) => 'v1=' + createHmac('sha256', whsec).update(`${at}.`).update(b).digest('hex')
  t(verifyStripeSignature(body, `t=${ts},${sig(body, ts)}`, whsec, ts + 10) &&
    verifyStripeSignature(body, `t=${ts},v1=${'0'.repeat(64)},${sig(body, ts)}`, whsec, ts) &&
    !verifyStripeSignature(Buffer.from('{"type":"forged"}'), `t=${ts},${sig(body, ts)}`, whsec, ts) &&
    !verifyStripeSignature(body, `t=${ts},${sig(body, ts)}`, 'whsec_other', ts) &&
    !verifyStripeSignature(body, `t=${ts},${sig(body, ts)}`, whsec, ts + 301) &&
    !verifyStripeSignature(body, '', whsec, ts),
    'webhook Stripe : signature v1 valide acceptée ; corps modifié, mauvais secret, rejeu > 5 min ou en-tête vide refusés')
  const subOf = (status: string, cancel = false, interval = 'month') => ({ status, cancel_at_period_end: cancel, items: { data: [{ price: { recurring: { interval } }, current_period_end: ts }] } })
  t(statusOf(subOf('active')) === 'active' && statusOf(subOf('active', true)) === 'cancelled' && statusOf(subOf('past_due')) === 'active' &&
    statusOf(subOf('canceled')) === 'expired' && statusOf(subOf('unpaid')) === 'expired' && statusOf(subOf('incomplete_expired')) === 'expired',
    'webhook Stripe : active → active, annulé en fin de période → cancelled, canceled / unpaid → expired')
  t(planOf(subOf('active', false, 'year')) === 'yearly' && planOf(subOf('active')) === 'monthly' &&
    periodEndOf(subOf('active')) === new Date(ts * 1000).toISOString() && periodEndOf({ current_period_end: ts }) === new Date(ts * 1000).toISOString(),
    'webhook Stripe : plan monthly / yearly + fin de période lue sur l’abonnement OU sur son item')
  // Webhook events (api/_stripe.ts processEvent) on an in-memory database + Stripe: the state is always read LIVE
  {
    const rows: SubRecord[] = [], live: Record<string, any> = {}, cancelled: string[] = [], refunded: string[] = []
    // the database's compare-and-swap, as PostgreSQL does it (UPDATE … WHERE ls_subscription_id = expected / INSERT … ON CONFLICT DO NOTHING)
    const swapIn = (tbl: SubRecord[]) => async (u: string, exp: string | null, f: Omit<SubRecord, 'user_id'>) => {
      const r = tbl.find(x => x.user_id === u)
      if ((r?.ls_subscription_id ?? null) !== exp) return false
      if (r) Object.assign(r, f); else tbl.push({ user_id: u, ...f })
      return true
    }
    const d: WebhookDeps = {
      rowOfUser: async u => rows.find(r => r.user_id === u) ?? null,
      rowOfSub: async s => rows.find(r => r.ls_subscription_id === s) ?? null,
      swap: swapIn(rows),
      getSub: async s => (live[s] ? JSON.parse(JSON.stringify(live[s])) : 'gone'),
      cancelSub: async s => { if (live[s]) live[s].status = 'canceled'; cancelled.push(s); return true },
      refundSub: async s => { refunded.push(s); return { state: 'refunded' as const, detail: '' } },
    }
    const mk = (id: string, status = 'active', o: object = {}) => { live[id] = { id, status, cancel_at_period_end: false, metadata: {}, items: { data: [{ price: { recurring: { interval: 'month' } }, current_period_end: ts }] }, ...o } }
    const ev = (type: string, object: object) => processEvent({ type, data: { object } }, d)
    const paid = (u: string, s: string) => ev('checkout.session.completed', { mode: 'subscription', client_reference_id: u, subscription: s })
    const upd = (s: string, stale: object = {}) => ev('customer.subscription.updated', { id: s, ...stale })      // the payload is never trusted
    const st = (u: string) => { const r = rows.find(x => x.user_id === u); return r ? `${r.status}:${r.ls_subscription_id}` : 'none' }
    mk('sub_A'); await paid('A', 'sub_A'); await paid('A', 'sub_A'); await upd('sub_A')
    t(st('A') === 'active:sub_A' && !cancelled.length && !refunded.length, 'Stripe : paiement → PRO ; le même événement 2× (et son updated) → rien de plus, aucune résiliation')
    live.sub_A.status = 'unpaid'; await upd('sub_A'); const unpaid = st('A')
    live.sub_A.status = 'active'; await upd('sub_A', { status: 'unpaid' })
    t(unpaid === 'expired:sub_A' && st('A') === 'active:sub_A', 'Stripe (I1) : impayé → FREE, facture régularisée → PRO rétabli (même si l’événement reçu dit encore unpaid)')
    live.sub_A.status = 'paused'; await ev('customer.subscription.paused', { id: 'sub_A' }); const paused = st('A')
    live.sub_A.status = 'active'; await ev('customer.subscription.resumed', { id: 'sub_A' })
    t(paused === 'expired:sub_A' && st('A') === 'active:sub_A', 'Stripe (I1) : abonnement mis en pause → FREE, repris → PRO')
    live.sub_A.status = 'canceled'; await ev('customer.subscription.deleted', { id: 'sub_A' }); await upd('sub_A', { status: 'active' }); await paid('A', 'sub_A')
    t(st('A') === 'expired:sub_A', 'Stripe : résilié → FREE ; un ancien « updated: active » ou le checkout rejoués APRÈS ne le ressuscitent pas (état lu en direct)')
    delete live.sub_A; await upd('sub_A'); t(st('A') === 'expired:sub_A', 'Stripe : abonnement inconnu de Stripe (404) → FREE')
    // out of order: the subscription's own events before its checkout
    mk('sub_B', 'active', { cancel_at_period_end: true }); const early = await upd('sub_B'); await paid('B', 'sub_B')
    t(/not linked/.test(early) && st('B') === 'cancelled:sub_B', 'Stripe : updated reçu AVANT le checkout → ignoré, puis le checkout lit l’état réel (résiliation en fin de période conservée)')
    // I3 duplicates
    mk('sub_C1'); await paid('C', 'sub_C1'); mk('sub_C2'); const dup = await paid('C', 'sub_C2'); await paid('C', 'sub_C2'); await upd('sub_C2'); await ev('customer.subscription.deleted', { id: 'sub_C2' })
    t(/duplicate/.test(dup) && st('C') === 'active:sub_C1' && live.sub_C2.status === 'canceled' && live.sub_C1.status === 'active' && cancelled.filter(s => s === 'sub_C2').length >= 1 && !cancelled.includes('sub_C1') &&
      refunded.includes('sub_C2') && !refunded.includes('sub_C1'),
      'Stripe (I3) : 2e abonnement alors que le 1er facture encore → le 2e est REMBOURSÉ puis résilié, la référence existante est GARDÉE (même avec les événements rejoués)')
    mk('sub_D1', 'active', { cancel_at_period_end: true }); await paid('D', 'sub_D1'); mk('sub_D2'); await paid('D', 'sub_D2')
    t(st('D') === 'active:sub_D2' && live.sub_D1.status === 'active' && !cancelled.includes('sub_D1') && !cancelled.includes('sub_D2'), 'Stripe (I3) : l’ancien se termine en fin de période → le nouveau est lié, l’ancien n’est pas touché (déjà payé)')
    mk('sub_E1', 'unpaid'); await paid('E', 'sub_E1'); mk('sub_E2'); await paid('E', 'sub_E2')
    t(st('E') === 'active:sub_E2' && live.sub_E1.status === 'canceled', 'Stripe (I3) : l’ancien est impayé (pourrait reprendre) → résilié, le nouveau est lié')
    mk('sub_F1', 'canceled'); rows.push({ user_id: 'F', status: 'expired', plan: 'monthly', ls_subscription_id: 'sub_F1', current_period_end: null }); mk('sub_F2'); await paid('F', 'sub_F2')
    t(st('F') === 'active:sub_F2', 'Stripe : réabonnement après résiliation → le nouveau est lié')
    // the checkout event lost: the subscription's own event links it (its metadata was written at creation, server-side)
    mk('sub_G1', 'active', { metadata: { user_id: 'G' } }); await ev('customer.subscription.created', { id: 'sub_G1' })
    t(st('G') === 'active:sub_G1', 'Stripe : checkout.session.completed jamais reçu → customer.subscription.created (metadata posée à la création) lie l’abonnement')
    mk('sub_K1', 'active', { metadata: { user_id: 'K' } }); const wrong = await paid('Z', 'sub_K1')
    t(/another account/.test(wrong) && st('Z') === 'none' && !cancelled.includes('sub_K1'), 'Stripe : checkout dont l’abonnement a été créé pour un AUTRE compte → jamais rattaché au mauvais compte')
    // a world where several webhooks run AT THE SAME TIME: each one reads, then the others run (the read is stale when it writes)
    const world = () => {
      const tbl: SubRecord[] = [], lv: Record<string, any> = {}, can: string[] = [], ref: string[] = []
      const pause = () => new Promise(z => setTimeout(z, 3))
      const dd: WebhookDeps = {
        rowOfUser: async u => { const r = tbl.find(x => x.user_id === u); const seen = r ? { ...r } : null; await pause(); return seen },
        rowOfSub: async s => { const r = tbl.find(x => x.ls_subscription_id === s); const seen = r ? { ...r } : null; await pause(); return seen },
        swap: swapIn(tbl),
        getSub: async s => { const v = lv[s] ? JSON.parse(JSON.stringify(lv[s])) : 'gone'; await pause(); return v },
        cancelSub: async (s, why) => { if (lv[s]) { lv[s].status = 'canceled'; lv[s].cancellation_details = { comment: why } } can.push(s); return true },
        refundSub: async s => { ref.push(s); return { state: 'refunded' as const, detail: '' } },
      }
      const sub = (id: string, owner: string | null, interval = 'month') => { lv[id] = { id, status: 'active', cancel_at_period_end: false, metadata: owner ? { user_id: owner } : {}, items: { data: [{ price: { recurring: { interval } }, current_period_end: ts }] } } }
      const billingNow = () => Object.values(lv).filter((x: any) => x.status === 'active').map((x: any) => x.id)
      const refOf = (u: string) => tbl.find(r => r.user_id === u)?.ls_subscription_id ?? null
      const run = (type: string, object: object) => processEvent({ type, data: { object } }, dd)
      return { tbl, lv, can, ref, dd, sub, billingNow, refOf, run }
    }
    // Codex's case: two checkout.session.completed for one account processed AT THE SAME TIME, no metadata to catch it afterwards
    {
      const w = world(); w.sub('sub_H1', null); w.sub('sub_H2', null)
      await Promise.all(['sub_H1', 'sub_H2'].map(s => w.run('checkout.session.completed', { mode: 'subscription', client_reference_id: 'H', subscription: s })))
      for (const s of ['sub_H1', 'sub_H2']) await w.run('customer.subscription.updated', { id: s })
      const b = w.billingNow(), other = b[0] === 'sub_H1' ? 'sub_H2' : 'sub_H1'
      t(b.length === 1 && b[0] === w.refOf('H') && w.ref.includes(other) && w.can.includes(other) && !w.ref.includes(b[0]),
        `Stripe (I3) : deux checkouts SIMULTANÉS pour un compte, sans metadata → un seul abonnement facture et c'est celui enregistré, l'autre est remboursé + résilié (facturés : ${b.join(',')}, enregistré : ${w.refOf('H')})`)
    }
    // the same with ALL their events at once (2 checkouts + 2 created + 2 updated), in every order
    {
      let ok = 0
      for (let k = 0; k < 6; k++) {
        const w = world(); w.sub('sub_J1', 'J'); w.sub('sub_J2', 'J', 'year')
        const evs: [string, object][] = [
          ['checkout.session.completed', { mode: 'subscription', client_reference_id: 'J', subscription: 'sub_J1' }],
          ['checkout.session.completed', { mode: 'subscription', client_reference_id: 'J', subscription: 'sub_J2' }],
          ['customer.subscription.created', { id: 'sub_J1' }], ['customer.subscription.created', { id: 'sub_J2' }],
          ['customer.subscription.updated', { id: 'sub_J1' }], ['customer.subscription.updated', { id: 'sub_J2' }],
        ]
        const order = evs.map((e, i) => [e, (i * 7 + k * 5) % 11] as const).sort((x, y) => x[1] - y[1]).map(x => x[0])
        await Promise.all(order.map(([ty, o]) => w.run(ty, o)))
        const b = w.billingNow()
        if (b.length === 1 && b[0] === w.refOf('J') && w.ref.length >= 1 && !w.ref.includes(b[0])) ok++
      }
      t(ok === 6, `Stripe (I3) : 2 abonnements d'un compte, leurs 6 événements traités en même temps (6 ordres) → toujours UN abonnement facturé, enregistré, l'autre remboursé (${ok}/6)`)
    }
    // a refund that fails: error → Stripe retries the event → refunded THEN cancelled (never cancelled without refund)
    {
      const w = world(); w.sub('sub_L1', 'L'); w.sub('sub_L2', 'L')
      await w.run('checkout.session.completed', { mode: 'subscription', client_reference_id: 'L', subscription: 'sub_L1' })
      let fails = 1, threw = false
      const dd: WebhookDeps = { ...w.dd, refundSub: async s => { if (fails-- > 0) throw new Error('stripe 500'); w.ref.push(s); return { state: 'refunded' as const, detail: '' } } }
      try { await processEvent({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', client_reference_id: 'L', subscription: 'sub_L2' } } }, dd) } catch { threw = true }
      const afterFail = w.lv.sub_L2.status
      await processEvent({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', client_reference_id: 'L', subscription: 'sub_L2' } } }, dd)
      t(threw && afterFail === 'active' && w.ref.includes('sub_L2') && w.lv.sub_L2.status === 'canceled' && w.refOf('L') === 'sub_L1',
        'Stripe (I3) : remboursement du doublon en échec → erreur (Stripe réessaie), le doublon n’est pas résilié avant d’être remboursé')
    }
    {
      let threw = false; const dd: WebhookDeps = { ...d, swap: async () => false }
      mk('sub_M1'); try { await processEvent({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', client_reference_id: 'M', subscription: 'sub_M1' } } }, dd) } catch { threw = true }
      t(threw && st('M') === 'none', 'Stripe : la ligne change sans cesse sous le webhook → erreur 500 (Stripe réessaie), jamais une écriture aveugle')
    }
    {
      const w = world(); w.sub('sub_Q1', 'Q'); await w.run('checkout.session.completed', { mode: 'subscription', client_reference_id: 'Q', subscription: 'sub_Q1' })
      w.lv.sub_Q1.cancel_at_period_end = true
      let lose = 1; const dd: WebhookDeps = { ...w.dd, swap: async (u, e, f) => (lose-- > 0 ? false : w.dd.swap(u, e, f)) }
      await processEvent({ type: 'customer.subscription.updated', data: { object: { id: 'sub_Q1' } } }, dd)
      t(w.tbl.find(r => r.user_id === 'Q')?.status === 'cancelled', 'Stripe : la ligne a changé entre la lecture et l’écriture d’un événement → relue et réécrite, jamais une mise à jour perdue')
    }
    // The REAL refund path (api/_refund.ts refundDuplicate) against a simulated Stripe, behind fetch
    {
      const DAY = 86400, T = 1_800_000_000
      const stripe = () => {
        const S = {
          invoices: {} as Record<string, any[]>, refunds: {} as Record<string, any[]>, posts: 0, idem: {} as Record<string, any>,
          nextStatus: 'succeeded', fail: null as null | ((path: string, method: string) => any), badHeaders: 0, page: 2,
        }
        const res = (status: number, body: any) => ({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(JSON.stringify(body)) })
        const fetchFn = async (url: string, init: any = {}) => {
          const u = new URL(url), method = init.method ?? 'GET', h = init.headers ?? {}
          if (h.Authorization !== 'Bearer rk_test' || h['Stripe-Version'] !== STRIPE_VERSION || (method === 'POST' && !h['Idempotency-Key'])) S.badHeaders++
          const forced = S.fail?.(u.pathname, method); if (forced) return forced
          const q = u.searchParams, lim = Math.min(Number(q.get('limit') ?? 10), S.page)
          const page = (all: any[]) => { const i = q.get('starting_after') ? all.findIndex(x => x.id === q.get('starting_after')) + 1 : 0; return res(200, { data: all.slice(i, i + lim), has_more: i + lim < all.length }) }
          if (method === 'GET' && u.pathname === '/v1/invoices') return page((S.invoices[q.get('subscription')!] ?? []).filter(i => i.status === q.get('status')))
          if (method === 'GET' && u.pathname === '/v1/refunds') return page(S.refunds[q.get('charge')!] ?? [])
          if (method === 'POST' && u.pathname === '/v1/refunds') {
            if (S.idem[h['Idempotency-Key']]) return res(200, S.idem[h['Idempotency-Key']])
            const f = new URLSearchParams(init.body), ch = f.get('charge')!
            const r = { id: `re_${++S.posts}`, charge: ch, amount: Object.values(S.invoices).flat().find(i => i.charge === ch)?.amount_paid ?? 0, status: S.nextStatus, metadata: { invoice: f.get('metadata[invoice]') } }
            ;(S.refunds[ch] ??= []).push(r); S.idem[h['Idempotency-Key']] = JSON.parse(JSON.stringify(r)); return res(200, r)      // a replay returns the ORIGINAL response, as Stripe does
          }
          return res(404, { error: { code: 'resource_missing' } })
        }
        return { S, fetchFn }
      }
      const inv = (id: string, start: number, end: number, o: object = {}) => ({ id, status: 'paid', amount_paid: 1499, charge: `ch_${id}`, lines: { data: [{ type: 'subscription', period: { start, end } }], has_more: false }, ...o })
      // a webhook world whose refundSub is the REAL refundDuplicate over the simulated Stripe
      const rw = () => {
        const w = world(), st = stripe()
        w.dd.refundSub = (id, kept) => refundDuplicate(st.fetchFn as any, 'rk_test', id, kept)
        w.sub('sub_K', 'R'); w.lv.sub_K.start_date = T; w.sub('sub_D', 'R'); w.lv.sub_D.start_date = T - 3
        return { w, ...st }
      }
      const link = (w: ReturnType<typeof world>) => w.run('checkout.session.completed', { mode: 'subscription', client_reference_id: 'R', subscription: 'sub_K' })
      const dup = (w: ReturnType<typeof world>) => w.run('checkout.session.completed', { mode: 'subscription', client_reference_id: 'R', subscription: 'sub_D' })
      const tryRun = async (p: Promise<string>) => { try { return await p } catch (e: any) { return `THROW ${e?.message}` } }
      // nominal: the duplicate's checkout payment → refunded (Stripe says succeeded), then cancelled; replay → nothing more
      {
        const { w, S } = rw(); await link(w); S.invoices.sub_D = [inv('in_D1', T - 3, T - 3 + 30 * DAY)]
        const r1 = await dup(w), again = await tryRun(w.run('customer.subscription.deleted', { id: 'sub_D' }))
        t(/refunded and cancelled sub_D/.test(r1) && w.lv.sub_D.status === 'canceled' && S.posts === 1 && S.refunds.ch_in_D1[0].status === 'succeeded' && /refunded/.test(again) && S.posts === 1 && S.badHeaders === 0 && w.refOf('R') === 'sub_K',
          'remboursement réel (fetch simulé) : le paiement du doublon remboursé (succeeded confirmé), puis résilié ; rejoué → aucun 2e remboursement ; version Stripe épinglée + Idempotency-Key')
      }
      // defect 1: a paid invoice without a charge → billing stopped, said MANUAL REVIEW, never "refunded"
      {
        const { w, S } = rw(); await link(w); S.invoices.sub_D = [inv('in_D1', T - 3, T + 30 * DAY, { charge: null })]
        const r = await tryRun(dup(w))
        t(r.startsWith(REVIEW) && !/refunded and/.test(r) && w.lv.sub_D.status === 'canceled' && String(w.lv.sub_D.cancellation_details.comment).includes(REVIEW) && S.posts === 0,
          `remboursement réel : facture payée SANS charge → doublon résilié (plus de facturation) mais « ${REVIEW} », jamais un faux succès`)
      }
      // defect 2: a pending refund is not a success → error (Stripe retries), re-checked without a 2nd refund, success only once Stripe says succeeded
      {
        const { w, S } = rw(); await link(w); S.invoices.sub_D = [inv('in_D1', T - 3, T + 30 * DAY)]; S.nextStatus = 'pending'
        const r1 = await tryRun(dup(w)), stopped = w.lv.sub_D.status
        const r2 = await tryRun(w.run('customer.subscription.deleted', { id: 'sub_D' }))
        S.refunds.ch_in_D1[0].status = 'succeeded'
        const r3 = await tryRun(dup(w))
        t(r1.startsWith('THROW') && /pending/.test(r1) && stopped === 'canceled' && r2.startsWith('THROW') && S.posts === 1 && /refunded and cancelled/.test(r3) && S.posts === 1,
          'remboursement réel : remboursement « pending » → erreur (Stripe réessaie), doublon déjà résilié, re-vérifié sans 2e remboursement ; succès seulement une fois « succeeded »')
      }
      // defect 3: several paid invoices → only the one(s) billed while the kept subscription ran; the older ones untouched
      {
        const { w, S } = rw(); w.lv.sub_D.start_date = T - 90 * DAY; await link(w)
        S.invoices.sub_D = [inv('in_O1', T - 90 * DAY, T - 60 * DAY), inv('in_O2', T - 60 * DAY, T - 30 * DAY), inv('in_O3', T - 30 * DAY, T), inv('in_N1', T + 2, T + 30 * DAY)]
        const r = await dup(w)
        t(/refunded and cancelled/.test(r) && S.posts === 1 && S.refunds.ch_in_N1?.length === 1 && !S.refunds.ch_in_O1 && !S.refunds.ch_in_O2 && !S.refunds.ch_in_O3,
          'remboursement réel : plusieurs factures payées (et pagination) → SEULE celle facturée pendant l’abonnement gardé est remboursée, les anciennes intactes')
        const x = rw(); await link(x.w); x.S.invoices.sub_D = [inv('in_S1', T - 10 * DAY, T + 20 * DAY)]
        const rs = await tryRun(dup(x.w))
        t(rs.startsWith(REVIEW) && x.S.posts === 0 && x.w.lv.sub_D.status === 'canceled', `remboursement réel : facture à cheval sur le début de l’abonnement gardé → pas de remboursement automatique, « ${REVIEW} »`)
      }
      // transient failure (Stripe 500 on the refund) → nothing cancelled, the retry refunds once
      {
        const { w, S } = rw(); await link(w); S.invoices.sub_D = [inv('in_D1', T - 3, T + 30 * DAY)]
        let n = 1; S.fail = (_p, m) => (m === 'POST' && n-- > 0 ? { ok: false, status: 500, json: async () => ({}) } : null)
        const r1 = await tryRun(dup(w)), active = w.lv.sub_D.status
        const r2 = await dup(w)
        t(r1.startsWith('THROW') && active === 'active' && /refunded and cancelled/.test(r2) && S.posts === 1,
          'remboursement réel : Stripe 500 pendant le remboursement → erreur, rien résilié ; la reprise rembourse une seule fois')
      }
      // refund failed / refused / partly refunded / already refunded in the dashboard
      {
        const a = rw(); await link(a.w); a.S.invoices.sub_D = [inv('in_D1', T - 3, T + 30 * DAY)]; a.S.nextStatus = 'failed'
        const ra = await tryRun(dup(a.w))
        const b2 = rw(); await link(b2.w); b2.S.invoices.sub_D = [inv('in_D1', T - 3, T + 30 * DAY)]; b2.S.fail = (_p, m) => (m === 'POST' ? { ok: false, status: 400, json: async () => ({ error: { code: 'charge_disputed' } }) } : null)
        const rb = await tryRun(dup(b2.w))
        const c = rw(); await link(c.w); c.S.invoices.sub_D = [inv('in_D1', T - 3, T + 30 * DAY)]; c.S.refunds.ch_in_D1 = [{ id: 're_x', status: 'succeeded', amount: 500 }]
        const rc = await tryRun(dup(c.w))
        const e2 = rw(); await link(e2.w); e2.S.invoices.sub_D = [inv('in_D1', T - 3, T + 30 * DAY)]; e2.S.refunds.ch_in_D1 = [{ id: 're_y', status: 'succeeded', amount: 1499 }]
        const re = await tryRun(dup(e2.w))
        t(ra.startsWith(REVIEW) && rb.startsWith(REVIEW) && rc.startsWith(REVIEW) && c.S.posts === 0 && /refunded and cancelled/.test(re) && e2.S.posts === 0,
          `remboursement réel : remboursement échoué / refusé / déjà partiel → « ${REVIEW} » ; déjà remboursé (tableau de bord) → constaté, aucun 2e remboursement`)
      }
      // Stripe unreachable while listing invoices → error, nothing cancelled
      {
        const { w, S } = rw(); await link(w); S.invoices.sub_D = [inv('in_D1', T - 3, T + 30 * DAY)]; S.fail = p => { if (p === '/v1/invoices') throw new Error('ECONNRESET'); return null }
        const r = await tryRun(dup(w))
        t(r.startsWith('THROW') && w.lv.sub_D.status === 'active' && S.posts === 0, 'remboursement réel : Stripe injoignable → erreur (Stripe réessaie), doublon pas résilié sans décision')
      }
    }
    // Checkout created SERVER-SIDE (api/_checkout.ts) + two devices buying at the same time, end to end
    {
      const w = world()
      const users: Record<string, { id: string; email: string }> = { tokA1: { id: 'A2', email: 'a@x.test' }, tokA2: { id: 'A2', email: 'a@x.test' }, tokB: { id: 'B2', email: 'b@x.test' } }
      const sessions: Record<string, { id: string; url: string; form: Record<string, string> }> = {}, byKey: Record<string, { form: string; id: string }> = {}
      let created = 0, stripeCalls = 0
      const cd: CheckoutDeps = {
        userOf: async tk => users[tk] ?? null,
        rowOfUser: async u => w.tbl.find(r => r.user_id === u) ?? null,
        getSub: async s => (w.lv[s] ? JSON.parse(JSON.stringify(w.lv[s])) : 'gone'),
        createSession: async (key, form) => {             // Stripe's Idempotency-Key: same key + same parameters → the same session
          stripeCalls++; await new Promise(z => setTimeout(z, 2))
          const k = byKey[key]
          if (k) return k.form === JSON.stringify(form) ? sessions[k.id] : null
          const id = `cs_${++created}`; byKey[key] = { form: JSON.stringify(form), id }
          sessions[id] = { id, url: `https://checkout.stripe.test/${id}`, form }; return sessions[id]
        },
      }
      const env = (now: number) => ({ prices: { monthly: 'price_M', yearly: 'price_Y' }, appUrl: 'https://app.test', now })
      const T0 = 1_800_000_000_000 - (1_800_000_000_000 % CHECKOUT_WINDOW_MS) + 60_000
      const ask = (tok: string | null, cycle: string, now = T0, body: object = {}) => createCheckout({ authorization: tok ? `Bearer ${tok}` : undefined, body: { cycle, ...body }, origin: 'https://evil.test' }, env(now), cd)
      // Stripe "pays" a session: the subscription is born with subscription_data[metadata], then the webhooks run
      let subN = 0
      const pay = async (sid: string): Promise<Promise<string>[]> => {
        if (!sessions[sid]) return []
        const f = sessions[sid].form, id = `sub_P${++subN}`
        w.lv[id] = { id, status: 'active', cancel_at_period_end: false, metadata: { user_id: f['subscription_data[metadata][user_id]'] }, items: { data: [{ price: { recurring: { interval: f['line_items[0][price]'] === 'price_Y' ? 'year' : 'month' } }, current_period_end: ts }] } }
        return [w.run('customer.subscription.created', { id }), w.run('checkout.session.completed', { mode: 'subscription', client_reference_id: f.client_reference_id, subscription: id })]
      }
      const r401 = await ask(null, 'monthly'), r401b = await ask('tokNope', 'monthly'), r400 = await ask('tokA1', 'weekly')
      const r503 = await createCheckout({ authorization: 'Bearer tokA1', body: { cycle: 'yearly' }, origin: null }, { prices: { monthly: 'price_M' }, now: T0 }, cd)
      t(r401.status === 401 && r401b.status === 401 && r400.status === 400 && r503.status === 503 && created === 0,
        'checkout serveur : sans jeton / jeton invalide → 401, cycle inconnu → 400, prix non configuré → 503, aucune session créée')
      // device 1 and device 2 of the SAME account, same cycle, at the same time (and a forged user id in the body)
      const [d1, d2] = await Promise.all([ask('tokA1', 'monthly', T0, { user_id: 'B2', client_reference_id: 'B2' }), ask('tokA2', 'monthly', T0 + 9 * 60_000)])
      const s1 = sessions[String(d1.body.url).split('/').pop()!]
      t(d1.status === 200 && d2.status === 200 && d1.body.url === d2.body.url && created === 1 &&
        s1.form.client_reference_id === 'A2' && s1.form['metadata[user_id]'] === 'A2' && s1.form['subscription_data[metadata][user_id]'] === 'A2' &&
        s1.form.customer_email === 'a@x.test' && s1.form.success_url === 'https://app.test/profile?checkout=success' && s1.form['line_items[0][price]'] === 'price_M',
        'checkout serveur : deux appareils du MÊME compte, même cycle, en même temps → la MÊME session (payable une seule fois) ; compte = celui du jeton (un id dans le corps est ignoré), retour sur APP_URL')
      const exp = Number(s1.form.expires_at) * 1000, edge = checkoutForm({ userId: 'u', cycle: 'monthly', price: 'price_M', origin: 'https://app.test', now: T0 - 60_000 + CHECKOUT_WINDOW_MS - 1 })
      t(exp - (T0 + 9 * 60_000) >= 30 * 60_000 && exp - T0 <= 24 * 3600_000 && Number(edge.expires_at) * 1000 - (T0 - 60_000 + CHECKOUT_WINDOW_MS - 1) > 30 * 60_000 &&
        checkoutKey('u', 'monthly', T0) === checkoutKey('u', 'monthly', T0 + 20 * 60_000) && checkoutKey('u', 'monthly', T0) !== checkoutKey('u', 'yearly', T0) && checkoutKey('u', 'monthly', T0) !== checkoutKey('v', 'monthly', T0),
        'checkout serveur : expiration ≥ 30 min (exigence Stripe) même en fin de fenêtre ; clé = compte + cycle + fenêtre de 30 min')
      // the account's other device picks the OTHER cycle at the same moment → a second session; both are paid simultaneously
      const d3 = await ask('tokA2', 'yearly', T0 + 60_000)
      t(d3.status === 200 && d3.body.url !== d1.body.url && created === 2, 'checkout serveur : autre cycle sur l’autre appareil → une 2e session (le choix reste possible)')
      await Promise.all([...await pay(s1.id), ...await pay(String(d3.body.url).split('/').pop()!)])
      const bn = w.billingNow()
      t(bn.length === 1 && bn[0] === w.refOf('A2') && new Set(w.ref).size === 1 && w.ref[0] !== bn[0] && w.can.includes(w.ref[0]),
        `achats SIMULTANÉS depuis deux appareils (deux cycles, deux paiements) → un seul abonnement facturé et enregistré sur le bon compte, l'autre remboursé + résilié (facturés : ${bn.join(',')})`)
      // now PRO: a third attempt is refused BEFORE any payment
      const before = stripeCalls, d4 = await ask('tokA1', 'yearly', T0 + 2 * CHECKOUT_WINDOW_MS)
      t(d4.status === 409 && d4.body.error === 'already_pro' && stripeCalls === before, 'checkout serveur : compte déjà facturé → 409 already_pro, AUCUNE session créée (prévention avant encaissement)')
      // another account at the same time never gets A's session, and its payment lands on its own row
      const db2 = await ask('tokB', 'monthly', T0)
      await Promise.all(await pay(String(db2.body.url).split('/').pop()!))
      t(db2.status === 200 && db2.body.url !== d1.body.url && w.refOf('B2') !== null && w.refOf('B2') !== w.refOf('A2') && w.billingNow().length === 2,
        'checkout serveur : un autre compte au même moment → sa propre session, son paiement sur SA ligne')
      // the subscription ended → buying again is allowed
      w.lv[w.refOf('A2')!].status = 'canceled'; const d5 = await ask('tokA1', 'monthly', T0 + 3 * CHECKOUT_WINDOW_MS)
      t(d5.status === 200, 'checkout serveur : abonnement terminé → nouvel achat possible')
    }
    t(/no client_reference_id/.test(await ev('checkout.session.completed', { mode: 'subscription', subscription: 'sub_X' })) && /ignored/.test(await ev('invoice.paid', {})),
      'Stripe : paiement sans compte → ignoré (à rattacher à la main) ; événement non suivi → ignoré')
    let threw = false; const d2: WebhookDeps = { ...d, getSub: async () => { throw new Error('stripe 500') } }
    try { await processEvent({ type: 'customer.subscription.updated', data: { object: { id: 'sub_C1' } } }, d2) } catch { threw = true }
    t(threw && st('C') === 'active:sub_C1', 'Stripe : Stripe injoignable → erreur (500 → Stripe réessaie), rien d’écrit')
  }
  // I2: back from the payment
  t(checkoutReturn('https://app.example/profile?checkout=success&x=1#h') === '/profile?x=1#h' && checkoutReturn('https://app.example/profile') === null &&
    checkoutReturn('https://app.example/?checkout=cancel') === null && RETURN_POLL.everyMs * RETURN_POLL.tries >= 60_000,
    'retour de paiement (I2) : ?checkout=success reconnu puis retiré de l’URL, statut PRO relu ~1 min')
  // Sign-up (lib/authErrors.ts): every Supabase Auth error → a translated key that exists in the 3 locales
  const ae = (e: unknown) => authErrorOf(e)
  const keys = [ae({ code: 'weak_password', status: 422, message: 'Password should be at least 6 characters.' }).key,
    ae({ code: 'email_address_invalid', message: 'Email address "x@example.com" is invalid' }).key,
    ae({ code: 'user_already_exists', message: 'User already registered' }).key,
    ae({ code: 'over_email_send_rate_limit', status: 429, message: 'For security purposes, you can only request this after 42 seconds.' }).key,
    ae({ code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' }).key,
    ae({ code: 'email_not_confirmed', message: 'Email not confirmed' }).key,
    ae({ code: 'over_email_send_rate_limit', status: 429, message: 'email rate limit exceeded' }).key,
    ae(new TypeError('Failed to fetch')).key, ae({ status: 500, message: 'Database error saving new user' }).key]
  t(keys.join() === 'errPwLen,errEmail,errExists,errRate,errCredentials,errNotConfirmed,errMailQuota,errNetwork,errServer' &&
    ae({ code: 'over_email_send_rate_limit', message: 'only request this after 42 seconds' }).seconds === 42 &&
    keys.every(k => [locFr, locEn, locEs].every(l => typeof (l as any).auth?.[k as string] === 'string')),
    'inscription : erreurs Supabase (mdp court, e-mail invalide / déjà pris, quota par adresse / quota global d’e-mails, identifiants, non confirmé, réseau, 5xx) → message traduit FR/EN/ES, délai du quota lu')
  t(isExistingAccount({ identities: [] }) && !isExistingAccount({ identities: [{ id: 'x' }] }) && !isExistingAccount(null) && !isExistingAccount({}),
    'inscription : un signUp sans identité (adresse déjà inscrite, réponse anti-énumération) est reconnu comme « e-mail déjà utilisé »')
  // Admin back office (api/_admin.ts): who is admin, PRO grants, editor allow-list
  t(isAdminEmail('Boss@Mail.com ', ' boss@mail.com') && !isAdminEmail('boss@mail.com', '') && !isAdminEmail('boss@mail.com', undefined) &&
    !isAdminEmail('', '') && !isAdminEmail('other@mail.com', 'boss@mail.com') && !isAdminEmail('boss@mail.com.evil', 'boss@mail.com'),
    'admin : e-mail EXACT d’ADMIN_EMAIL (casse/espaces ignorés) ; variable absente ou vide → personne n’est admin')
  {
    const now = new Date('2027-01-10T00:00:00Z'), day = 86_400_000
    const g1 = extendPro(null, 30, now), g2 = extendPro({ status: 'active', plan: 'admin', current_period_end: new Date(+now + 10 * day).toISOString() }, 30, now)
    const g3 = extendPro({ status: 'expired', plan: 'admin', current_period_end: new Date(+now - 5 * day).toISOString() }, 7, now)
    const live = { status: 'active', plan: 'monthly', ls_subscription_id: 'sub_ABC', current_period_end: new Date(+now + 20 * day).toISOString() }
    t(g1.ok && +new Date(g1.row.current_period_end) === +now + 30 * day && g2.ok && +new Date(g2.row.current_period_end) === +now + 40 * day &&
      g3.ok && +new Date(g3.row.current_period_end) === +now + 7 * day && g1.ok && g1.row.plan === 'admin' && g1.row.ls_subscription_id === null,
      'admin PRO offert : +N jours depuis maintenant, ou depuis la fin actuelle si déjà PRO (prolongation)')
    const bad = [extendPro(null, 0, now), extendPro(null, 4000, now), extendPro(null, 1.5, now), extendPro(live, 30, now)]
    t(bad.map(x => !x.ok && x.error).join() === 'bad_days,bad_days,bad_days,stripe_managed' && hasLiveStripe(live, now) &&
      !hasLiveStripe({ ...live, plan: 'admin' }, now) && !hasLiveStripe({ ...live, current_period_end: new Date(+now - day).toISOString() }, now) &&
      adminIsPro({ status: 'cancelled', current_period_end: new Date(+now + day).toISOString() }, now) && !adminIsPro({ status: 'cancelled', current_period_end: null }, now),
      'admin : durée hors 1–3650 j refusée ; un abonnement Stripe vivant n’est jamais écrasé par un PRO offert (stripe_managed)')
    t(isEditableTable('subscriptions') && isEditableTable('sessions') && !isEditableTable('auth.users') && !isEditableTable('__proto__') && !isEditableTable('toString') &&
      JSON.stringify(pkOf('daily_usage', { user_id: 'u', day: '2027-01-01', hands: 3 })) === '{"user_id":"u","day":"2027-01-01"}' && pkOf('daily_usage', { user_id: 'u' }) === null &&
      JSON.stringify(cleanPatch('subscriptions', { user_id: 'x', status: 'active', evil: 1 })) === '{"status":"active"}' &&
      cleanInsert('perf_scores', { user_id: 'u', kind: 'cash' }) === null && JSON.stringify(cleanInsert('daily_usage', { user_id: 'u', day: 'd', hands: 2, x: 1 })) === '{"user_id":"u","day":"d","hands":2}',
      'admin éditeur : liste blanche de tables, clé primaire complète exigée, clés jamais modifiables, colonnes inconnues ignorées')
  }
  // Account deletion (api/_account.ts)
  {
    t(bearerOf('Bearer abc.def') === 'abc.def' && bearerOf('bearer xyz') === 'xyz' && bearerOf('') === null && bearerOf(undefined) === null && bearerOf('Basic abc') === null,
      'suppression de compte : jeton lu sur « Authorization: Bearer … » uniquement')
    const p1 = deletionPlan(null, true), p2 = deletionPlan({ status: 'active', ls_subscription_id: null }, false)
    const p3 = deletionPlan({ status: 'expired', ls_subscription_id: 'sub_1' }, false)
    t(p1.ok && p1.cancelStripe === null && p2.ok && p2.cancelStripe === null && p3.ok && p3.cancelStripe === null,
      'suppression : pas d’abonnement / grant admin / abonnement expiré → rien à annuler')
    const p4 = deletionPlan({ status: 'active', ls_subscription_id: 'sub_A' }, true), p5 = deletionPlan({ status: 'cancelled', ls_subscription_id: 'sub_C' }, true)
    t(p4.ok && p4.cancelStripe === 'sub_A' && p5.ok && p5.cancelStripe === 'sub_C',
      'suppression : abonnement actif ou résilié en fin de période → annulé IMMÉDIATEMENT sur Stripe avant l’effacement')
    const p6 = deletionPlan({ status: 'active', ls_subscription_id: 'sub_A' }, false), p7 = deletionPlan({ status: 'cancelled', ls_subscription_id: 'sub_C' }, false)
    t(!p6.ok && p6.error === 'active_subscription' && p7.ok && p7.cancelStripe === null,
      'suppression sans clé Stripe : un abonnement actif (qui se renouvellerait) est refusé, un résilié passe')
    t(stripeCancelOk(200) && stripeCancelOk(404) && !stripeCancelOk(400) && !stripeCancelOk(500),
      'annulation Stripe : 2xx ou 404 (déjà supprimé) = OK, sinon on n’efface pas le compte')
    t(['sessions', 'perf_scores', 'daily_usage', 'subscriptions'].every(x => (USER_TABLES as readonly string[]).includes(x)),
      'suppression : les 4 tables utilisateur sont vidées explicitement')
  }
  // Customer portal (api/_portal.ts): auth header, eligibility, return URL
  t(portalBearerOf('Bearer abc.def') === 'abc.def' && portalBearerOf('bearer  xyz ') === 'xyz' && portalBearerOf('') === null &&
    portalBearerOf(undefined) === null && portalBearerOf('Basic abc') === null && portalBearerOf('Bearer') === null && portalBearerOf('Bearer a b') === null,
    'portail Stripe : jeton Bearer extrait ; en-tête absent, vide, Basic ou malformé → null (401)')
  const pe = (row: any) => portalEligibility(row)
  const okSub = pe({ plan: 'monthly', ls_subscription_id: 'sub_1Abc' })
  t(okSub.ok && okSub.subscriptionId === 'sub_1Abc' && pe({ plan: 'yearly', ls_subscription_id: ' sub_9 ' }).ok &&
    !pe(null).ok && !pe(undefined).ok && !pe({ plan: 'admin', ls_subscription_id: 'sub_1Abc' }).ok &&
    !pe({ plan: 'monthly', ls_subscription_id: null }).ok && !pe({ plan: 'monthly', ls_subscription_id: '' }).ok &&
    !pe({ plan: 'monthly', ls_subscription_id: 'sub_1/../customers' }).ok && !pe({ plan: 'monthly', ls_subscription_id: 'cus_1' }).ok,
    'portail Stripe : un sub_… payé ouvre le portail ; pas de ligne, grant admin, id vide / invalide → no_subscription (404)')
  t(portalReturnUrl('https://your-poker.app/', 'https://evil.example') === 'https://your-poker.app/profile' &&
    portalReturnUrl(undefined, 'https://preview-x.vercel.app') === 'https://preview-x.vercel.app/profile' &&
    portalReturnUrl('', 'http://evil.example') === DEFAULT_APP_URL + '/profile' &&
    portalReturnUrl(undefined, 'javascript:alert(1)') === DEFAULT_APP_URL + '/profile' &&
    portalReturnUrl(undefined, undefined) === DEFAULT_APP_URL + '/profile' &&
    portalReturnUrl(undefined, 'http://localhost:5173') === 'http://localhost:5173/profile' &&
    portalReturnUrl('not a url', 'https://a.vercel.app/x?y=1') === 'https://a.vercel.app/profile',
    'portail Stripe : retour = APP_URL, sinon l’Origin https (ou localhost), sinon la prod — toujours /profile, jamais de chemin venu de la requête')
  t(customerOf({ customer: 'cus_ABC1' }) === 'cus_ABC1' && customerOf({ customer: { id: 'cus_X9' } }) === 'cus_X9' &&
    customerOf({}) === null && customerOf({ customer: 'sub_1' }) === null && customerOf(null) === null,
    'portail Stripe : client lu sur l’abonnement (id ou objet développé), sinon null (stripe_error)')
  // Brand & default language
  t(startLang(null, 'fr-FR', false) === 'en' && startLang('', 'es', false) === 'en' && startLang('de', 'de-DE', true) === 'en' &&
    startLang('fr', 'en-US', false) === 'fr' && startLang('es-ES', 'fr-FR', true) === 'es' && startLang('en', 'fr-FR', true) === 'en' &&
    startLang(null, 'fr-FR', true) === 'fr' && startLang(null, 'es-MX', true) === 'es' && startLang(null, 'de-DE', true) === 'en',
    'langue : le choix enregistré gagne toujours ; nouveau visiteur → anglais ; appareil déjà utilisé sans choix → la langue qu’il voyait')
  t(DEFAULT_APP_URL === 'https://pokerbrio.com' && BRAND.name === 'PokerBrio' && BRAND.email === 'contact@pokerbrio.com' && Object.values(BRAND.logo).every(l => existsSync('src/renderer/public' + l.src)) &&
    [locFr, locEn, locEs].every(l => !/your ?poker/i.test(JSON.stringify(l))),
    'marque : PokerBrio (constantes, 3 langues sans ancien nom), logos présents, domaine et adresse officiels')
  // Analytics & consent (lib/analyticsCore.ts)
  // ════ AA-bis. ANALYTICS & CONSENTEMENT : qui reçoit quoi, quand ════
  {
    const none = {}, pl = { plausibleDomain: 'yourpoker.app' }, ph = { posthogKey: 'phc_x' }, px = { metaPixelId: '123' }
    const all = { ...pl, ...ph, ...px }
    // aucune variable → aucun fournisseur, aucun bandeau
    t(configuredProviders(none).length === 0 && providersFor(none, 'granted').length === 0, 'analytics : sans env, aucun fournisseur')
    t(!needsConsentBanner(none, 'unknown'), 'bandeau : rien de configuré → pas de bandeau')
    // Plausible (sans cookie) tourne sans consentement, et SEUL il ne déclenche pas le bandeau
    t(providersFor(pl, 'unknown').join() === 'plausible' && providersFor(pl, 'denied').join() === 'plausible', 'Plausible tourne sans consentement (cookieless)')
    t(!hasGatedProvider(pl) && !needsConsentBanner(pl, 'unknown'), 'bandeau : Plausible seul → rien à consentir → pas de bandeau')
    // PostHog / Pixel : UNIQUEMENT après « Accepter »
    for (const c of ['unknown', 'denied'] as const) t(providersFor(all, c).join() === 'plausible', `PostHog/Pixel coupés tant que consentement = ${c}`)
    t(providersFor(all, 'granted').join() === 'plausible,posthog,pixel', 'consentement accordé → les 3 fournisseurs')
    t(needsConsentBanner(ph, 'unknown') && needsConsentBanner(px, 'unknown'), 'bandeau : PostHog OU Pixel configuré + choix ouvert → bandeau')
    t(!needsConsentBanner(all, 'granted') && !needsConsentBanner(all, 'denied'), 'bandeau : choix déjà fait → plus de bandeau')
    t(configuredProviders({ posthogKey: '   ' }).length === 0, 'une variable vide / espaces = non configurée')
    // la file d'attente avant le choix
    let q: Queued[] = []
    for (let i = 0; i < QUEUE_CAP + 20; i++) q = enqueue(q, { event: 'landing_view', at: i })
    t(q.length === QUEUE_CAP && q[0].at === 0, `file plafonnée à ${QUEUE_CAP} (les premiers événements gardés)`)
    const g = resolveQueue(q, 'granted'), d = resolveQueue(q, 'denied'), u = resolveQueue(q, 'unknown')
    t(g.flush.length === QUEUE_CAP && g.keep.length === 0, 'accepté → la file part aux fournisseurs')
    t(d.flush.length === 0 && d.keep.length === 0, 'refusé → la file est jetée, rien n\'est envoyé')
    t(u.flush.length === 0 && u.keep.length === QUEUE_CAP, 'pas encore de choix → la file attend')
    // Meta Pixel : les événements standards
    t(pixelEventOf('signup_completed').name === 'CompleteRegistration' && pixelEventOf('signup_completed').kind === 'track', 'Pixel : signup → CompleteRegistration')
    t(pixelEventOf('checkout_started').name === 'InitiateCheckout' && pixelEventOf('landing_view').name === 'PageView', 'Pixel : checkout → InitiateCheckout, landing → PageView')
    t(pixelEventOf('demo_completed').kind === 'trackCustom' && pixelEventOf('daily_limit_reached').name === 'daily_limit_reached', 'Pixel : le reste en trackCustom')
    // jamais de données personnelles
    const s = sanitizeProps({ cycle: 'yearly', email: 'a@b.co', user_id: 'u1', userId: 'u2', note: 'moi@x.fr', score: 72, bad: NaN, obj: { a: 1 } as unknown })
    t(JSON.stringify(s) === JSON.stringify({ cycle: 'yearly', score: 72 }), 'props : e-mail, ids, valeurs non primitives retirés')
    t(sanitizeProps({ email: 'x' }) === undefined && sanitizeProps(undefined) === undefined, 'props : rien de propre → undefined')
  }
}

// ════ AB. LIVE RANGE HUD (lib/rangeHud.ts) : notation, libellés, règles des bulles ════
console.log('\nAB. Live Range HUD:')
{
  const S = (a: string[]) => new Set(a)
  t(rangeNotation(S(['AA', 'KK', 'QQ', 'JJ', 'TT', '99', '88', '77', 'AKs', 'AQs', 'AJs', 'ATs', 'KQs', 'KJs', 'AKo', 'AQo'])) === '77+, AK(o)Q(o), ATs+, KJs+' &&
    rangeNotation(S(['77', '88', '99', 'TT', 'JJ', 'AQs', 'KQs'])) === '77-JJ, AQs, KQs' &&
    rangeNotation(S(['22', 'A5s', 'A4s', 'A3s', 'KTo'])) === '22, A5s-A3s, KTo' && rangeNotation(S([])) === '—',
    'HUD : notation classique — paires, puis assorties, puis dépareillées ; « + » jusqu’au meilleur kicker, sinon intervalle')
  {
    const wide = S(['22', '33', '44', '55', '66', '77', '88', '99', 'TT', 'JJ', 'QQ', 'KK', 'AA', 'A2s', 'A3s', 'A4s', 'A5s', 'A6s', 'A7s', 'A8s', 'A9s', 'ATs', 'AJs', 'AQs', 'AKs',
      'K9s', 'KTs', 'KJs', 'KQs', 'Q9s', 'QTs', 'QJs', 'J9s', 'JTs', 'T9s', '98s', '87s', 'ATo', 'AJo', 'AQo', 'AKo', 'KJo', 'KQo', 'QJo', 'JTo', '76s', '65s'])
    const txt = rangeNotation(wide)
    t(txt.split(', ').length <= 6 && txt.length <= 90 && !txt.includes('…') && txt.startsWith('22+') && txt.includes('A2s+') && txt.includes('JTs-65s'),
      `HUD préflop concis : ≤ 6 familles, ≤ 90 caractères, les plus grosses gardées (${txt})`)
  }
  t(rangeNotation(S(['K9s', 'K7s', 'K6s', 'K5s', '99', '77']), S(['K8s', '88'])) === '77-99, K9s-K5s' &&
    rangeNotation(S(['K9s', 'K7s']), S([])) === 'K9s, K7s' && rangeNotation(S(['K9s', 'K6s']), S(['K8s', 'K7s'])) === 'K9s, K6s',
    'HUD : un trou d’UNE classe jouée à fréquence réelle referme l’intervalle (K9s-K5s) ; jamais un trou absent ni un trou de 2')
  const r: Record<string, number> = {}; for (const k of ['AA', 'AKs', 'AKo', '72o']) r[k] = 0
  r.AA = 6; r.AKs = 4; r.AKo = 3; r['72o'] = 12 * 0.2
  const inn = inRange(r)
  t(inn.has('AA') && inn.has('AKs') && !inn.has('AKo') && !inn.has('72o') && rangePct({ AA: 6, KK: 6 }) === 1,
    'HUD : « dans la range » = fréquence par combo (poids ÷ combos) ≥ la moitié de la meilleure — jamais le poids brut')
  t([hudLabel('RAISE', 'preflop', 0), hudLabel('RAISE', 'preflop', 0, 2), hudLabel('RAISE', 'preflop', 1), hudLabel('RAISE', 'preflop', 2), hudLabel('CALL', 'preflop', 0),
    hudLabel('CALL', 'preflop', 1), hudLabel('CALL', 'preflop', 2), hudLabel('CHECK', 'preflop', 0), hudLabel('BET', 'flop', 0), hudLabel('RAISE', 'turn', 1),
    hudLabel('CALL', 'river', 1), hudLabel('ALL-IN', 'preflop', 1), hudLabel('ALL-IN', 'flop', 0)].join('|') ===
    'Open|Iso|3-Bet|4-Bet|Limp|Call|Call 3B|Check|Flop Bet|Turn Raise|River Call|All-in|Flop All-in',
    'HUD : libellés Open / Iso / 3-Bet / 4-Bet / Limp / Call / Call 3B / Check BB, puis « Flop Bet », « Turn Raise »…')
  const rg = { AA: 6, KK: 6 }
  const first = hudStep(undefined, 'RAISE', 'Open', rg), foldFirst = hudStep(undefined, 'FOLD', 'Fold', rg), foldLater = hudStep([first!.line], 'FOLD', 'Fold', rg)
  t(!!first && first.pop && first.line.text === 'KK+' && foldFirst === null && !!foldLater && !foldLater.pop && !!foldLater.line.fold,
    'HUD : action volontaire → ligne + bulle ; fold d’entrée → rien ; fold après avoir misé → ligne « Fold » SILENCIEUSE (pas de bulle)')
  t(hudHoverStyle([first!.line], false) === 'active' && hudHoverStyle([first!.line, foldLater!.line], true) === 'folded' &&
    hudHoverStyle(undefined, true) === null && hudHoverStyle([], false) === null,
    'HUD survol : en jeu → bulle normale ; couché après avoir investi → bulle grisée ; couché sans rien investir → aucune bulle')
}

{
  // Iso-raise over limpers: tighter than the raise-first-in, by position (estimator ⇄ live bots share preflopProbs).
  const rep2 = (k: string) => [{ rank: k[0], suit: 'h' }, { rank: k[1], suit: k[2] === 's' ? 'h' : 'd' }] as unknown as Parameters<typeof preflopStrength>
  const width = (pos: string, limpers: number) => { let w = 0; for (const k of HAND_KEYS) { const [a, b] = rep2(k); w += handCombos(k) * preflopProbs(preflopStrength(a, b), POS_BONUS[pos], 0, 2, 1, 1, { key: k, limpers }).aggr } return w / 1326 * 100 }
  const isoHas = (pos: string, k: string) => { const [a, b] = rep2(k); return preflopProbs(preflopStrength(a, b), POS_BONUS[pos], 0, 2, 1, 1, { key: k, limpers: 1 }).aggr > 0 }
  const co = width('CO', 1), hj = width('HJ', 1), btn = width('BTN', 1)
  t(co >= 17 && co <= 26 && hj >= 15 && hj <= 25 && btn >= 24 && btn <= 33 && btn < width('BTN', 0) && width('CO', 2) <= co &&
    !isoHas('BTN', '32s') && !isoHas('BTN', '65o') && isoHas('CO', 'AJo') && isoHas('CO', 'KTs') && isoHas('HJ', '77'),
    `HUD / bots : iso-raise vs limpers réaliste — HJ ${hj.toFixed(0)} %, CO ${co.toFixed(0)} %, BTN ${btn.toFixed(0)} % (< open), plus serré à 2 limpers, jamais 32s / 65o`)
  const any: Record<string, number> = {}; for (const k of HAND_KEYS) any[k] = handCombos(k)
  const atc = hudStep(undefined, 'CALL', 'Limp', any)
  t(!!atc && !!atc.line.all && atc.line.text === '' && atc.line.pct >= 95 && !hudStep(undefined, 'RAISE', 'Open', { AA: 6, KK: 6 })!.line.all,
    'HUD : range ≥ 95 % des combos → « Toutes les mains (ATC) » sur une ligne, jamais 25 intervalles')
}

{
  // Postflop HUD: families on the board, not combos.
  const C = (r: string, su: string) => ({ rank: r, suit: su }) as unknown as Parameters<typeof comboCat>[1][number]
  const board = [C('9', '♦'), C('7', '♣'), C('2', '♦')]
  const k = (a: string, b: string) => comboCat([C(a[0], a[1]), C(b[0], b[1])], board)
  t(k('A♠', '9♣').k === 'top' && k('A♠', '9♣').r === '9' && k('Q♠', 'Q♣').k === 'over' && k('7♠', '7♥').k === 'set' && k('9♠', '7♥').k === 'two' &&
    k('8♠', '7♥').k === 'mid' && k('A♦', 'K♦').k === 'fd' && k('A♦', 'K♦').r === '♦' && k('T♠', '8♥').k === 'sd' && k('A♠', 'K♣').k === 'air' && k('3♠', '2♣').k === 'low',
    'HUD postflop : top paire (9x), overpair, brelan, double paire, paire moy., tirage couleur ♦, tirage quinte, air, petite paire')
  const cats = boardCats({ AA: 6, KK: 6, '99': 6, AKs: 4 }, board)
  t(cats.length >= 2 && cats.length <= 4 && cats.every(c => c.p >= 7) && cats[0].p >= cats[cats.length - 1].p && cats.some(c => c.k === 'over') && cats.some(c => c.k === 'set'),
    'HUD postflop : familles pondérées par combos vivants, triées, ≥ 7 %, 4 au plus')
  const l = (label: string) => ({ label, text: 'x', pct: 10 })
  t(hudVisible([l('Open'), l('Flop Bet'), l('Turn Bet'), l('River Bet')]).map(x => x.label).join('|') === 'Flop Bet|Turn Bet|River Bet' &&
    !!hudStep(undefined, 'BET', 'Flop Bet', { AA: 6 }, board)!.line.cats && hudStep(undefined, 'BET', 'Flop Bet', { AA: 6 }, board)!.line.text === '',
    'HUD : 3 lignes au plus (la dernière détaillée) ; postflop la ligne porte des familles, jamais des combos')
}

{
  // Suited connectors / gappers: valued above the medium offsuit hands, and always shown (diagonal notation).
  const rep3 = (k: string) => [{ rank: k[0], suit: '♥' }, { rank: k[1], suit: k[2] === 's' ? '♥' : '♦' }] as unknown as Parameters<typeof preflopStrength>
  const ps = (k: string) => preflopStrength(...rep3(k))
  const isoSet = (pos: string) => { const set = new Set<string>(); for (const k of HAND_KEYS) if (preflopProbs(ps(k), POS_BONUS[pos], 0, 2, 1, 1, { key: k, limpers: 1 }).aggr > 0) set.add(k); return set }
  const co = isoSet('CO')
  const hj = new Set<string>(); for (const k of HAND_KEYS) if (preflopProbs(ps(k), POS_BONUS.HJ, 0, 2, 1, 1, { key: k }).aggr > 0) hj.add(k)
  t(['JTs', 'T9s', '98s', '87s', '76s', 'T8s', 'J9s'].every(k => hj.has(k)) && !hj.has('J9o') && !hj.has('T9o') && hj.has('KJo') &&
    ['JTs', 'T9s', '98s', '87s', '76s', '65s', 'T8s', '97s', 'QJs', 'KJs'].every(k => co.has(k)) && !co.has('J9o') && !co.has('Q9o') && !co.has('K9o'),
    'préflop (open / iso) : suited connectors / gappers devant J9o / T9o / Q9o / K9o — open HJ et iso CO les contiennent, pas les offsuit moyens')
  const txt = rangeNotation(co)
  t(/JTs-[0-9]{2}s/.test(txt) && /J9s-[0-9]{2}s/.test(txt) && txt.split(', ').length <= 6 && txt.length <= 90 &&
    rangeNotation(new Set(['AA', 'KK', 'AKs', 'AKo', 'AQo', 'AJo', 'ATo', 'KQo', 'KJo', 'QJo', 'JTo', 'T9s', '98s', '87s'])).includes('T9s-87s'),
    `HUD : connecteurs / gappers suited en diagonale (JTs-65s, J9s-86s), toujours dans les 6 familles (${txt})`)
}

{
  // RAISE-FIRST-IN charts by position (8-9 max): no small suited aces from early position.
  const rep4 = (k: string) => [{ rank: k[0], suit: '♥' }, { rank: k[1], suit: k[2] === 's' ? '♥' : '♦' }] as unknown as Parameters<typeof preflopStrength>
  const openOf = (pos: string, tier = 2) => { const set = new Set<string>(); let w = 0
    for (const k of HAND_KEYS) { const a = preflopProbs(preflopStrength(...rep4(k)), POS_BONUS[pos], 0, tier, 1, 1, { key: k }).aggr; if (a > 0) { set.add(k); w += a * handCombos(k) } }
    return { set, pct: w / 13.26 } }
  const utg = openOf('UTG'), mp = openOf('MP'), hj = openOf('HJ'), co = openOf('CO'), btn = openOf('BTN')
  t(!utg.set.has('A2s') && !utg.set.has('A8s') && utg.pct >= 11 && utg.pct <= 16 && utg.set.has('ATs') && utg.set.has('77') && utg.set.has('KJs') && utg.set.has('JTs'),
    `open UTG : pas de A2s ni A8s, ATs+ / 77+ / KJs / JTs, ${utg.pct.toFixed(1)} % (11-16 %)`)
  t(!mp.set.has('A8s') && mp.set.has('A9s') && !mp.set.has('A2s') && hj.set.has('A2s') && co.set.has('A2s') && btn.set.has('A2s') &&
    mp.pct >= 16 && mp.pct <= 19 && hj.pct >= 20 && hj.pct <= 24 && co.pct >= 27 && co.pct <= 31 && btn.pct >= 42 && btn.pct <= 48 && utg.pct < openOf('UTG+1').pct,
    `opens par position : MP ${mp.pct.toFixed(0)} % (A9s+), HJ ${hj.pct.toFixed(0)} %, CO ${co.pct.toFixed(0)} %, BTN ${btn.pct.toFixed(0)} % — A2s+ seulement à partir du HJ`)
}

{
  // Broadway compression « AKQ(2o)J(o)T »: letters = all suited broadways among them; (No) after a
  // card = also played offsuit with the N cards above it (from the ace).
  const S = (a: string) => new Set(a.split(' '))
  const SUITED_AKQJT = 'AKs AQs AJs ATs KQs KJs KTs QJs QTs JTs'
  const bw = (a: string) => broadwayBlock(S(a))
  t(bw(SUITED_AKQJT)?.s === 'AKQJT' && bw(SUITED_AKQJT + ' ATo')?.s === 'AKQJT(o)' && bw(SUITED_AKQJT + ' ATo KTo')?.s === 'AKQJT(2o)' &&
    bw(SUITED_AKQJT + ' AQo KQo AJo')?.s === 'AKQ(2o)J(o)T' && bw(SUITED_AKQJT + ' AKo AQo KQo AJo KJo QJo ATo KTo QTo JTo')?.s === 'AK(o)Q(2o)J(3o)T(4o)',
    'Broadway : AKQJT / AKQJT(o) = ATo / AKQJT(2o) = ATo KTo / AKQ(2o)J(o)T = AQo KQo AJo / tout offsuit = AK(o)Q(2o)J(3o)T(4o)')
  t(bw('AKs AQs KQs AJs')?.s === 'AKQ' && bw('AKs AQs AJs ATs KQs KJs QJs')?.s === 'AKQJ' && bw('AQs AJs KQs') === null &&
    bw(SUITED_AKQJT + ' KJo')?.s === 'AKQJT' && !bw(SUITED_AKQJT + ' KJo')!.covered.has('KJo') && bw(SUITED_AKQJT + ' ATo')!.covered.has('ATo'),
    'Broadway : bloc = le plus grand A…X dont TOUS les assortis sont joués ; un offsuit hors préfixe (KJo sans AJo) n’est pas annoncé couvert')
  const hj = rangeNotation(OPEN_CHARTS.HJ)
  t(hj === '44+, AK(o)Q(2o)J(3o)T(4o), A8s+, A5s-A2s, JTs-76s, J9s-T8s' && rangeNotation(S('AA KK AKs AQs AJs ATs A9s A8s KQs KJs QJs')) === 'KK+, AKQJ, A8s+',
    `notation complète : bloc broadway + « A8s+ » qui court jusqu’au meilleur kicker (open HJ : ${hj})`)
  t(JSON.stringify(splitBroadwayMarkers('AK(o)Q(2o)T, KJo').map(p => p.mark ? p.t : '_')) === JSON.stringify(['_', '(o)', '_', '(2o)', '_']),
    'Broadway : seuls les marqueurs « (o) » / « (2o) » sont stylés (jamais le « o » de KJo)')
}

console.log('\n' + '═'.repeat(52))
console.log(fail.length === 0 ? `✅ ${n} INVARIANTS — TOUS PASSENT` : `⚠️  ${fail.length}/${n} ÉCHEC(S):\n  - ` + fail.join('\n  - '))
if (fail.length) process.exit(1)
