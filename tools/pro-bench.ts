// ─── PRO EXPLOIT headless benchmark ────────────────────────────────────────
// N MTTs following the GTO coach vs N MTTs following the 🔥 PRO EXPLOIT coach, against
// the same bot pool (STATION / NIT / REG / MANIAC styles), fully in memory (no UI):
//   npm run bench:pro            (N=100 per mode; N=… / ITERS=… / SEED-free, Math.random)
// Prints ITM %, final-table %, average stack at level 8 (BB, busts count as 0) and the
// red line (chips won / lost WITHOUT showdown, in BB per tournament).
import { playMTT, type BlindLevel, type MTTConfig } from '../src/renderer/src/lib/simEngine'
import { makeSimDecider } from '../src/renderer/src/lib/simDeciders'
import { fieldRemaining, placesPaid } from '../src/renderer/src/lib/tournament'

const N = Number(process.env.N ?? 100)
const ITERS = Number(process.env.ITERS ?? 120)   // coach Monte-Carlo budget per decision (speed)
const TABLE = 9, TABLES = 12, START = 5000, HPL = 10, PAID_PCT = 15
const FIELD = TABLE * TABLES, PAID = placesPaid(FIELD, PAID_PCT)

function genLevels(startStack: number): BlindLevel[] {
  const lv: BlindLevel[] = []
  let bb = Math.max(2, Math.round(startStack / 75 / 5) * 5 || 2)
  for (let i = 0; i < 24; i++) { lv.push({ sb: Math.max(1, Math.round(bb / 2)), bb, ante: i >= 2 ? Math.max(1, Math.round(bb / 8)) : 0 }); bb = Math.max(bb + 5, Math.round((bb * 1.4) / 5) * 5) }
  return lv
}

interface Row { itm: number; ft: number; l8: number; red: number; hands: number; ms: number }
function run(mode: 'gto' | 'pro'): Row {
  const t0 = Date.now()
  let itm = 0, ft = 0, l8sum = 0, red = 0, hands = 0
  for (let k = 0; k < N; k++) {
    let l8: number | null = null
    const cfg: MTTConfig = {
      tableSize: TABLE, numTables: TABLES, startStack: START, levels: genLevels(START), handsPerLevel: HPL, botTier: 2,
      fieldShrink: fieldRemaining, maxHands: 4000, botStyles: ['station', 'station', 'nit', 'reg', 'reg', 'maniac'],
      probe: e => {
        if (l8 === null && e.hands >= 8 * HPL) l8 = e.after / e.bb
        if (!e.showdown) red += (e.after - e.before) / e.bb
      },
    }
    const r = playMTT(cfg, s => makeSimDecider(s, mode, ITERS))
    if (r.place <= PAID) itm++
    if (r.place <= TABLE) ft++
    l8sum += l8 ?? 0
    hands += r.hands
  }
  return { itm: itm / N, ft: ft / N, l8: l8sum / N, red: red / N, hands: hands / N, ms: Date.now() - t0 }
}

const gto = run('gto'), pro = run('pro')
const pct = (x: number) => `${(x * 100).toFixed(1)} %`
const line = (label: string, g: string, p: string) => console.log(`  ${label.padEnd(34)}${g.padStart(12)}${p.padStart(14)}`)
console.log(`\nPRO EXPLOIT vs GTO — ${N} MTT par mode · ${FIELD} joueurs · ${PAID} payés · bots STATION/NIT/REG/MANIAC`)
console.log('  ' + '─'.repeat(60))
line('', 'GTO', '🔥 PRO')
line('ITM (places payées)', pct(gto.itm), pct(pro.itm))
line('Tables finales', pct(gto.ft), pct(pro.ft))
line('Stack moyen au niveau 8 (BB)', gto.l8.toFixed(1), pro.l8.toFixed(1))
line('Red line (gain sans showdown, BB)', gto.red.toFixed(1), pro.red.toFixed(1))
line('Mains jouées / tournoi', gto.hands.toFixed(0), pro.hands.toFixed(0))
line('Durée', `${(gto.ms / 1000).toFixed(1)} s`, `${(pro.ms / 1000).toFixed(1)} s`)
console.log('  ' + '─'.repeat(60))
const ok = pro.itm >= gto.itm && pro.l8 >= gto.l8
console.log(ok ? '✅ PRO EXPLOIT ≥ GTO (ITM et stack au niveau 8)' : '⚠️  PRO EXPLOIT sous GTO sur ITM ou stack niveau 8')
if (!ok && process.env.STRICT) process.exit(1)
