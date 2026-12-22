// ─────────────────────────────────────────────────────────────────────────────
// ONE rule for "when did it happen". An instant is an ISO 8601 date-time WITH its offset, read to the
// MICROSECOND (the precision of PostgreSQL's timestamptz): two texts are the same instant when they name
// the same microsecond, however they are written (Z, +00:00, +01:00, .000000…).
// Date.parse is not used: it stops at the millisecond (.123001 and .123999 would be one instant) and
// reads a text without offset in the device's time zone.
// Anything else is NOT an instant (null). It equals nothing, not even itself: an unreadable date never
// makes two events one.
// ─────────────────────────────────────────────────────────────────────────────
const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(Z|z|[+-]\d{2}(?::?\d{2})?)$/

/** Microseconds since 1970-01-01T00:00:00Z, or null. Beyond 6 decimals: rounded, as PostgreSQL stores it. */
export function instantOf(text: unknown): number | null {
  if (typeof text !== 'string') return null
  const m = ISO.exec(text.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, s = '0', frac = '', off] = m
  const Y = +y, M = +mo, D = +d, H = +h, I = +mi, S = +s
  if (M < 1 || M > 12 || D < 1 || H > 23 || I > 59 || S > 59) return null
  const t = new Date(0)
  t.setUTCFullYear(Y, M - 1, D)
  if (t.getUTCMonth() !== M - 1 || t.getUTCDate() !== D) return null           // 2026-02-30
  t.setUTCHours(H, I, S, 0)
  let offset = 0
  if (off !== 'Z' && off !== 'z') {
    const oh = +off.slice(1, 3), om = off.length > 3 ? +off.slice(-2) : 0
    if (oh > 23 || om > 59) return null
    offset = (off[0] === '-' ? -1 : 1) * (oh * 60 + om)
  }
  const micro = +(frac + '000000').slice(0, 6) + (frac.length > 6 && +frac[6] >= 5 ? 1 : 0)
  const out = (t.getTime() - offset * 60_000) * 1000 + micro
  return Number.isSafeInteger(out) ? out : null
}

/** Same microsecond? False as soon as one of them is not an instant. */
export function sameInstant(a: unknown, b: unknown): boolean {
  const x = instantOf(a)
  return x !== null && x === instantOf(b)
}
