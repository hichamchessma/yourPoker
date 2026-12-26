// In-memory stand-in for src/renderer/src/lib/supabase.ts (swapped in by scripts/storage-bench.cjs).
// It enforces what the isolation relies on: RLS (`auth.uid() = user_id`) judged with the token
// the request LEFT with, the monotonic daily_usage trigger, and answers that can be HELD and
// released in any order. It is a simulation: it proves the client logic, not the real project.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>
import { beginSignIn as realBegin, configureAuthStorage, isRefused as realRefused } from '../../src/renderer/src/lib/authStorage'
configureAuthStorage('sb-test-auth-token', true)      // the app's real adapter instance (its fence is consulted below)

/** A request held on its way: `go` answers it as usual, `fail` throws (fetch failure), `refuse` returns `{ error }`. */
export interface Held { table: string; verb: string; user: string | null; go: () => void; fail: () => void; refuse: () => void }

// timestamptz, like PostgreSQL + PostgREST: compared, keyed and sorted by INSTANT, to the microsecond
// (written independently of the app's lib/instant.ts on purpose), returned in UTC as "…+00:00".
const TIMESTAMPTZ = new Set(['scored_at', 'played_at'])
function micros(v: unknown): number {
  const t = String(v), frac = /\.(\d+)/.exec(t), base = Date.parse(t.replace(/\.\d+/, ''))
  return Number.isNaN(base) ? NaN : base * 1000 + (frac ? Math.round(Number(`0.${frac[1]}`) * 1e6) : 0)
}
function pgText(v: unknown): string {
  const u = micros(v), frac = String(((u % 1e6) + 1e6) % 1e6).padStart(6, '0').replace(/0+$/, '')
  return new Date(Math.floor(u / 1e6) * 1000).toISOString().slice(0, 19) + (frac ? `.${frac}` : '') + '+00:00'
}
const value = (k: string, v: unknown): unknown => (TIMESTAMPTZ.has(k) ? micros(v) : v)

export const isSupabaseConfigured = true

export const srv = {
  /** The account of the client's token (what getSession returns). */
  token: null as string | null,
  db: { sessions: [] as Row[], perf_scores: [] as Row[], daily_usage: [] as Row[], subscriptions: [] as Row[] } as Record<string, Row[]>,
  down: false,
  /** The call throws (fetch failure) instead of returning `{ error }`. */
  throws: false,
  /** timestamptz returned as they were sent instead of PostgREST's "+00:00" text. */
  rawDates: false,
  /** Writes (upsert, delete) that reached the server. */
  writes: 0,
  /** Writes are answered with `{ error }`, nothing is thrown. */
  reject: false,
  /** When each account was created (default: 1 Jan 2026). */
  created: {} as Record<string, string>,
  /** Display names (default: none known). */
  names: {} as Record<string, string>,
  /** How many times the client was signed out, and what main.tsx's listener does then. */
  signOuts: 0,
  onSignedOut: (): void => {},
  /** Password changes: who got which one, whose sessions were revoked, an error to return, and a
   *  gate that keeps the request in flight. */
  passwords: [] as Array<[string | null, string]>,
  revoked: [] as string[],
  pwError: null as Error | null,
  gate: null as Promise<void> | null,
  requests: 0,
  /** Accounts signed out on this device and not signed in again on purpose (see lib/authStorage.ts). */
  fenced: new Set<string>(),
  /** Runs right after a fence dropped the session (another tab signing in at that moment). */
  afterFence: (): void => {},
  /** Remote revocations asked: [account, delivered?]. */
  remote: [] as Array<[string, boolean]>,
  refused: 0,
  /** When set, every new request waits here until released; reads were computed when they left. */
  held: null as Held[] | null,
  reset(): void { this.token = null; this.down = false; this.throws = false; this.rawDates = false; this.writes = 0; this.reject = false; this.created = {}; this.names = {}; this.signOuts = 0; this.passwords = []; this.revoked = []; this.pwError = null; this.gate = null; this.requests = 0; this.refused = 0; this.fenced.clear(); this.remote = []; this.afterFence = () => {}; this.held = null; for (const t of Object.keys(this.db)) this.db[t] = [] },
  hold(): void { this.held = [] },
  /** Stop holding, and hand over what was held: the caller delivers it when (and in the order) it wants. */
  take(): Held[] { const h = this.held ?? []; this.held = null; return h },
}

async function changePassword(user: string | null, password: string): Promise<{ error: Error | null }> {
  if (srv.gate) await srv.gate
  if (!srv.pwError) srv.passwords.push([user, password])
  return { error: srv.pwError }
}

class Query {
  private verb = 'select'; private row: Row = {}; private single = false
  private sort: [string, number] | null = null; private max = Infinity
  private tests: Array<(r: Row) => boolean> = []; private ignore = false; private signal: AbortSignal | null = null
  /** `bound`: the account of a client tied to one token (restFor) — else the shared client's current one. */
  constructor(private table: string, private bound?: string) {}
  select(): this { return this }
  order(k: string, o?: { ascending?: boolean }): this { this.sort = [k, o?.ascending === false ? -1 : 1]; return this }
  limit(n: number): this { this.max = n; return this }
  eq(k: string, v: unknown): this { this.tests.push(r => value(k, r[k]) === value(k, v)); return this }
  in(k: string, vs: unknown[]): this { const set = new Set(vs.map(x => value(k, x))); this.tests.push(r => set.has(value(k, r[k]))); return this }
  gte(k: string, v: string): this { this.tests.push(r => r[k] >= v); return this }
  maybeSingle(): this { this.single = true; return this }
  upsert(row: Row, o?: { ignoreDuplicates?: boolean }): this { this.verb = 'upsert'; this.row = JSON.parse(JSON.stringify(row)); this.ignore = !!o?.ignoreDuplicates; return this }
  abortSignal(s: AbortSignal): this { this.signal = s; return this }
  delete(): this { this.verb = 'delete'; return this }

  private async run(): Promise<{ data: any; error: any }> {
    const user = this.bound ?? srv.token, rows = srv.db[this.table]
    srv.requests++
    const mine = (r: Row): boolean => r.user_id === user && this.tests.every(t => t(r))
    const hits = rows.filter(mine)
    // sorted BEFORE the limit, as the database does
    if (this.sort) { const [k, d] = this.sort; hits.sort((a, b) => { const x = value(k, a[k]) as number, y = value(k, b[k]) as number; return x < y ? -d : x > y ? d : 0 }) }
    const found: Row[] = JSON.parse(JSON.stringify(hits.slice(0, this.max)))
    if (!srv.rawDates) for (const r of found) for (const k of TIMESTAMPTZ) if (k in r && r[k] != null) r[k] = pgText(r[k])
    const down = srv.down, throws = srv.throws
    let outcome = 'go' as 'go' | 'fail' | 'refuse'
    if (srv.held) await new Promise<void>(r => srv.held!.push({ table: this.table, verb: this.verb, user, go: () => r(), fail: () => { outcome = 'fail'; r() }, refuse: () => { outcome = 'refuse'; r() } }))
    else await Promise.resolve()
    if (this.signal?.aborted) return { data: null, error: { message: 'AbortError: aborted', code: '' } }      // as postgrest-js reports it
    if (throws || outcome === 'fail') throw new TypeError('Failed to fetch')
    if (outcome === 'refuse') return { data: null, error: { message: 'network' } }
    if (down) return { data: null, error: { message: 'network' } }
    if (this.verb !== 'select') srv.writes++
    if (this.verb === 'select') return { data: this.single ? found[0] ?? null : found, error: null }
    if (this.verb === 'delete') { srv.db[this.table] = srv.db[this.table].filter(r => !mine(r)); return { data: null, error: null } }
    if (user === null || this.row.user_id !== user) { srv.refused++; return { data: null, error: { message: 'RLS', code: '42501' } } }
    if (srv.reject) return { data: null, error: { message: 'value too large', code: '22001' } }
    const pk = this.table === 'sessions' ? ['user_id', 'id'] : this.table === 'daily_usage' ? ['user_id', 'day'] : ['user_id', 'kind', 'scored_at']
    const old = srv.db[this.table].find(r => pk.every(k => value(k, r[k]) === value(k, this.row[k])))
    if (!old) srv.db[this.table].push(this.row)
    else if (this.ignore) { /* ON CONFLICT DO NOTHING */ }
    else if (this.table === 'daily_usage') { old.hands = Math.max(old.hands, this.row.hands); old.premium = Math.max(old.premium, this.row.premium) }
    else Object.assign(old, this.row)
    return { data: null, error: null }
  }
  then(ok: (v: any) => any, ko?: (e: any) => any): Promise<any> { return this.run().then(ok, ko) }
}

export const supabase: any = {
  auth: {
    getSession: async () => ({ data: { session: srv.token ? { user: { id: srv.token, created_at: srv.created[srv.token] ?? '2026-01-01T00:00:00Z', user_metadata: { full_name: srv.names[srv.token] } }, access_token: `token-${srv.token}` } : null }, error: null }),
    // like auth-js: acts on whoever is stored when it runs
    updateUser: ({ password }: { password: string }) => changePassword(srv.token, password),
    // like auth-js: drops whatever session is stored, whoever it belongs to, then tells the listeners
    signOut: async () => { await Promise.resolve(); srv.signOuts++; srv.token = null; srv.onSignedOut(); return { error: null } },
  },
  from: (table: string) => new Query(table),
}

// lib/authStorage.ts semantics, on the fake's single stored session (`srv.token`)
export const peekSession = (): { user: { id: string }; access_token: string } | null => (srv.token ? { user: { id: srv.token }, access_token: `token-${srv.token}` } : null)
/** Drops the stored session only if it is still `owner`'s; then tells the listeners, like a SIGNED_OUT. */
export const fenceSession = (owner: string): boolean => {
  srv.fenced.add(owner)
  if (srv.token !== owner) return false
  srv.signOuts++; srv.token = null; srv.afterFence(); return true
}
// the fence of THE REAL adapter (the app's instance) is consulted too: a session fenced there by its identity is refused here
export const isRefused = (s: { user?: { id?: string } } | null | undefined): boolean => (!!s?.user?.id && srv.fenced.has(s.user.id)) || realRefused(s as never)
export const beginSignIn = (): void => { srv.fenced.clear(); realBegin() }
export const revokeRemotely = async (s: { user: { id: string } }): Promise<boolean> => { await Promise.resolve(); srv.remote.push([s.user.id, !srv.down]); return !srv.down }
export const isAuthStorageKey = (k: string): boolean => k === 'sb-fake-auth-token'
export const authPersistence = (): 'durable' | 'volatile' => 'durable'
export const onAuthPersistence = (): (() => void) => () => {}

/** Database calls with ONE token (lib/supabase.ts restFor): judged as its account, whoever signs in meanwhile. */
export const restFor = (token: string): any => ({ from: (table: string) => new Query(table, token.replace(/^token-/, '')) })

/** A client tied to ONE session, whatever the shared one becomes. */
export const clientFor = async (s: { user: { id: string } }): Promise<any> => ({
  auth: {
    updateUser: ({ password }: { password: string }) => changePassword(s.user.id, password),
    signOut: async () => { srv.revoked.push(s.user.id); return { error: null } },
  },
})
