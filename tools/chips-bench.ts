// Unit checks for the Casino Table V2 dynamic chip breakdown engine.
import { getTableDenominations, getChipBreakdown, buildChipColumns, formatDenomShort } from '../src/renderer/src/lib/chipsV2'

let passed = 0
function ok(cond: boolean, label: string) {
  if (!cond) { console.error(`✗ ${label}`); process.exit(1) }
  passed++
}

// 1. Exact sum conservation across stakes
for (const [bb, amount] of [
  [1, 0], [1, 1], [1, 37], [2, 150], [2, 489],
  [10, 1255], [25, 3425], [100, 18750], [500, 245500], [5000, 1_450_000],
]) {
  const denoms = getTableDenominations(bb, amount)
  const br = getChipBreakdown(amount, denoms)
  const sum = br.reduce((a, b) => a + b.denom * b.count, 0)
  ok(sum === amount, `conservation bb=${bb} amount=${amount} (got ${sum})`)
  ok(br.every(e => e.count > 0 && e.denom > 0), `positive entries for amount=${amount}`)
}

// 2. Column & height caps strictly respected
for (const amount of [1, 5, 150, 999, 12500, 888888]) {
  const denoms = getTableDenominations(25, amount)
  const cols = buildChipColumns(amount, { denominations: denoms, maxCols: 3, maxPerCol: 10 })
  ok(cols.length <= 3, `maxCols <= 3 for amount=${amount}`)
  ok(cols.every(c => c.visible >= 1 && c.visible <= 10), `maxPerCol in [1,10] for amount=${amount}`)
  // Descending denomination order
  for (let i = 1; i < cols.length; i++) {
    ok(cols[i - 1].denom > cols[i].denom, `descending denom order for amount=${amount}`)
  }
}

// 3. Denomination scaling adapts from micro-stakes to high-stakes
ok(getTableDenominations(1, 100).includes(1), 'micro stakes include 1')
ok(getTableDenominations(100, 10000).includes(25) && !getTableDenominations(100, 10000).includes(1), 'high stakes start at 25+')
ok(getTableDenominations(100, 500_000_000)[0] > 100_000, 'ultra high stakes auto-scale upward')

// 4. Short labels
ok(formatDenomShort(25) === '25', 'format 25')
ok(formatDenomShort(2500) === '2.5k', 'format 2500')
ok(formatDenomShort(25000) === '25k', 'format 25000')
ok(formatDenomShort(1000000) === '1M', 'format 1M')

console.log(`✅ ${passed} chipsV2 invariants passed`)
