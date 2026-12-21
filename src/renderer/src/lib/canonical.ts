/** JSON with sorted keys: Postgres `jsonb` doesn't keep their order. */
export function canonical(v: unknown): string {
  if (v instanceof Date) return canonical(v.toJSON())          // a hand not stored yet has a Date, a stored one its string
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v ?? null)
}
