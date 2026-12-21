// In-memory stand-in for src/renderer/src/lib/supabase.ts (swapped in by scripts/storage-bench.cjs).
// It enforces what the isolation relies on: RLS (`auth.uid() = user_id`) judged with the token
// the request LEFT with, the monotonic daily_usage trigger, and answers that can be HELD and
// released in any order. It is a simulation: it proves the client logic, not the real project.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>
import { beginSignIn as realBegin, configureAuthStorage, isRefused as realRefused } from '../../src/renderer/src/lib/authStorage'
configureAuthStorage('sb-test-auth-token', true)      // the app's real adapter instance (its fence is consulted below)

export interface Held { table: string; verb: string; user: string | null; go: () => void }

export const isSupabaseConfigured = true

export const srv = {
  /** The account of the client's token (what getSession returns). */
  token: null as string | null,
  db: { sessions: [] as Row[], perf_scores: [] as Row[], daily_usage: [] as Row[], subscriptions: [] as Row[] } as Record<string, Row[]>,
  down: false,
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
  reset(): void { this.token = null; this.down = false; this.reject = false; this.created = {}; this.names = {}; this.signOuts = 0; this.passwords = []; this.revoked = []; this.pwError = null; this.gate = null; this.requests = 0; this.refused = 0; this.fenced.clear(); this.remote = []; this.afterFence = () => {}; this.held = null; for (const t of Object.keys(this.db)) this.db[t] = [] },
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
  private tests: Array<(r: Row) => boolean> = []
  constructor(private table: string) {}
  select(): this { return this }
  order(k: string, o?: { ascending?: boolean }): this { this.sort = [k, o?.ascending === false ? -1 : 1]; return this }
  limit(n: number): this { this.max = n; return this }
  eq(k: string, v: unknown): this { this.tests.push(r => r[k] === v); return this }
  in(k: string, vs: unknown[]): this { const n = (x: unknown) => (k === 'scored_at' ? Date.parse(String(x)) : x); const set = new Set(vs.map(n)); this.tests.push(r => set.has(n(r[k]))); return this }
  gte(k: string, v: string): this { this.tests.push(r => r[k] >= v); return this }
  maybeSingle(): this { this.single = true; return this }
  upsert(row: Row): this { this.verb = 'upsert'; this.row = JSON.parse(JSON.stringify(row)); return this }
  delete(): this { this.verb = 'delete'; return this }

  private async run(): Promise<{ data: any; error: any }> {
    const user = srv.token, rows = srv.db[this.table]
    srv.requests++
    const mine = (r: Row): boolean => r.user_id === user && this.tests.every(t => t(r))
    const hits = rows.filter(mine)
    if (this.sort) { const [k, d] = this.sort; hits.sort((a, b) => (a[k] < b[k] ? -d : a[k] > b[k] ? d : 0)) }
    const found: Row[] = JSON.parse(JSON.stringify(hits.slice(0, this.max)))
    const down = srv.down
    if (srv.held) await new Promise<void>(go => srv.held!.push({ table: this.table, verb: this.verb, user, go }))
    else await Promise.resolve()
    if (down) return { data: null, error: { message: 'network' } }
    if (this.verb === 'select') return { data: this.single ? found[0] ?? null : found, error: null }
    if (this.verb === 'delete') { srv.db[this.table] = srv.db[this.table].filter(r => !mine(r)); return { data: null, error: null } }
    if (user === null || this.row.user_id !== user) { srv.refused++; return { data: null, error: { message: 'RLS' } } }
    if (srv.reject) return { data: null, error: { message: 'value too large' } }
    const pk = this.table === 'sessions' ? ['user_id', 'id'] : this.table === 'daily_usage' ? ['user_id', 'day'] : ['user_id', 'kind', 'scored_at']
    const old = srv.db[this.table].find(r => pk.every(k => r[k] === this.row[k]))
    if (!old) srv.db[this.table].push(this.row)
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

/** A client tied to ONE session, whatever the shared one becomes. */
export const clientFor = async (s: { user: { id: string } }): Promise<any> => ({
  auth: {
    updateUser: ({ password }: { password: string }) => changePassword(s.user.id, password),
    signOut: async () => { srv.revoked.push(s.user.id); return { error: null } },
  },
})
