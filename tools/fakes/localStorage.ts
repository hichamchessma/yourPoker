// A Map-backed localStorage for the benches running in Node. Imported FIRST: the stores read it
// as soon as they load. `Object.keys(localStorage)` lists the keys, as in a browser.
const data = new Map<string, string>()
/** Make the disk misbehave: `full` = nothing can be written, `stuck` = nothing can be removed. */
export const disk = { full: false, /** Every access throws (blocked by the browser). */ blocked: false, stuck: false, /** Runs before each write; may throw (= the write fails). */ before: null as ((k: string, v: string) => void) | null }
const guard = (): void => { if (disk.blocked) throw new Error('SecurityError') }
const api: Record<string, unknown> = {
  getItem: (k: string) => { guard(); return data.get(k) ?? null },
  setItem: (k: string, v: string) => { guard(); if (disk.full) throw new Error('QuotaExceededError'); disk.before?.(k, v); data.set(k, String(v)) },
  removeItem: (k: string) => { guard(); if (disk.stuck || (globalThis as { __rmFail?: (k: string) => boolean }).__rmFail?.(k)) throw new Error('storage blocked'); data.delete(k) },
  clear: () => data.clear(),
  key: (i: number) => { guard(); return [...data.keys()][i] ?? null },
}
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: new Proxy({}, {
    get: (_t, p) => (p === 'length' ? data.size : api[String(p)]),
    ownKeys: () => [...data.keys()],
    getOwnPropertyDescriptor: (_t, p) => (data.has(String(p)) ? { enumerable: true, configurable: true, value: data.get(String(p)) } : undefined),
  }),
})
