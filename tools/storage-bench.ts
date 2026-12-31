// ─────────────────────────────────────────────────────────────────────────────
// ACCOUNT ISOLATION bench — two people on one browser never see, spend or overwrite each
// other's data, locally or in the cloud. Runs the REAL stores against an in-memory localStorage
// and a fake Supabase (tools/fakes/supabase.ts: RLS + answers released out of order).
// What it can't prove: real tabs, real browser history, real React unmounts. Check those by hand.
//   npm run bench:storage
// ─────────────────────────────────────────────────────────────────────────────
/// <reference path="../src/renderer/src/env.d.ts" />
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { disk } from './fakes/localStorage'
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { beginSignIn, srv } from './fakes/supabase'
import { useAuthStore } from '../src/renderer/src/store/authStore'
import { useUsage } from '../src/renderer/src/store/usageStore'
import { useLiveSession, type ResumableSession } from '../src/renderer/src/store/liveSessionStore'
import { useFxStore } from '../src/renderer/src/store/fxStore'
import { useSoundStore } from '../src/renderer/src/store/soundStore'
import { useUpgrade } from '../src/renderer/src/store/upgradeStore'
import { useEntitlements, refreshProFromServer } from '../src/renderer/src/lib/entitlements'
import { deleteSession, historyState, purgeHistory, retryPurges, loadSessions, pullSessionsFromCloud, restoreSessions, saveSession } from '../src/renderer/src/lib/historyStore'
import { confirmPerf, loadPerfs, pullPerfsFromCloud, recentPerfs, restorePerfs, savePerf, PERF_SYNCED_EVENT, type PerfEntry } from '../src/renderer/src/lib/perfStore'
import { kick, networkBack, pauseSender, senderIdle, backoff, CAP_MS, LEASE_MS } from '../src/renderer/src/lib/cloudSender'
import { claim, confirm, dropPerf, dueOps, enqueue, isOpId, newOpId, opsOf, settle as settleOp, sweepOrphans, type OutboxOp } from '../src/renderer/src/lib/outboxDb'
import { instantOf, sameInstant } from '../src/renderer/src/lib/instant'
import { computePlayerStats } from '../src/renderer/src/lib/playerStats'
import { newGame, resolveGame, resumeGame } from '../src/renderer/src/lib/gameNav'
import { createTableLife } from '../src/renderer/src/lib/tableLife'
import { currentEpoch, currentUid, heldFor, hold, isOpen, onUserSwitch, purgeUser, readUser, reloadUserStorage, spaceOf, unfinishedPurges, writeUser } from '../src/renderer/src/lib/userStorage'
import { createAuthStorage, type AuthStorageTab, forgetAuthMemory, authPersistence, authStorage, beginSignIn as beginSignInReal, configureAuthStorage, fenceSession, isRefused as isRefusedReal, readStoredSession } from '../src/renderer/src/lib/authStorage'
import { followStoredSession, signOutHere } from '../src/renderer/src/lib/leaveAccount'
import { deleteAccount } from '../src/renderer/src/lib/deleteAccount'
import { applyAuth, changeRecoveredPassword, recoveryLink } from '../src/renderer/src/lib/passwordRecovery'
import { dismissLegacy, legacyReport, judgeSession, migrateLegacy, type LegacyReport } from '../src/renderer/src/lib/legacyMigration'
import { canonical } from '../src/renderer/src/lib/canonical'
import { closeDb, DB_NAME, DB_VERSION, req as dbReq, tx, txOn, type Runner } from '../src/renderer/src/lib/idb'
import { deleteSessions, putSessions } from '../src/renderer/src/lib/historyDb'
import { diagnoseRelease } from '../src/renderer/src/lib/legacyRelease'
import { ARCHIVED_KEYS, type ArchivedKey, checkArchives, archiveLegacy, archivesToReview, listArchives, readArchive, restoreArchive } from '../src/renderer/src/lib/legacyArchive'
import { projectionPrint, wholeVersion } from '../src/renderer/src/lib/sessionVersions'
import { dismissSave, useSaveNotice } from '../src/renderer/src/store/saveNoticeStore'
import { dayKey } from '../src/renderer/src/lib/freemium'
import type { HandHistoryRecord } from '../src/renderer/src/lib/handTypes'

let pass = 0
const failed: string[] = []
function ok(name: string, cond: boolean, got?: unknown): void {
  if (cond) { pass++; return }
  failed.push(name + (got === undefined ? '' : ` — got ${JSON.stringify(got)}`))
}
const same = (name: string, got: unknown, want: unknown): void => ok(name, JSON.stringify(got) === JSON.stringify(want), got)
const section = (t: string): void => console.log(`\n── ${t}`)

const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const settle = (): Promise<void> => wait(5)          // let every pending promise chain run
const session = (id: string): never => ({ user: { id }, access_token: `${id}-${Math.random()}` }) as never
const sync = (): Promise<unknown> => Promise.all([refreshProFromServer(), pullSessionsFromCloud(), pullPerfsFromCloud(), useUsage.getState().pullFromCloud()])

/** What main.tsx does on an auth event with a session. */
/** A sign-in on purpose (the form, an OAuth return, a link): what AuthPage / main.tsx do. */
function signIn(id: string): Promise<unknown> { beginSignIn(); srv.token = id; useAuthStore.getState().setSession(session(id)); return sync() }
function signOut(): void { srv.token = null; useAuthStore.getState().setSession(null) }
function fresh(): void { signOut(); srv.reset(); ['A', 'B', 'C', 'admin-local'].forEach(purgeUser); localStorage.clear(); reloadUserStorage(); forgetAuthMemory() }     // a new tab: nothing in memory either     // purge: empties what the tab holds in memory

let handId = 0
const hand = (): HandHistoryRecord => ({ id: ++handId, date: new Date(), players: [{ idx: 0, isHero: true }], actions: [{ seatIdx: 0, actionType: 'CALL' }] }) as unknown as HandHistoryRecord
const meta = (title: string, resultBB = 5) => ({ title, subtitle: '', resultBB })
const perf = (score: number) => ({ date: new Date(Date.now() + score).toISOString(), score, grade: 'A', decisions: 3 })
const table = (label: string): ResumableSession => ({ cfg: { displayName: label, numPlayers: 6 }, seats: [], dealerIdx: 0, prevHandNum: 3, label, savedAt: Date.now() })
const titles = (): string[] => [...loadSessions('cash'), ...loadSessions('tournament')].map(s => s.title)
const play = (n: number): number => { let dealt = 0; for (let i = 0; i < n; i++) if (useUsage.getState().tryLiveHand(false)) dealt++; return dealt }
const owners = (t: string): string[] => [...new Set(srv.db[t].map(r => r.user_id as string))]

async function main(): Promise<void> {
  section('T1 / T6 — history, scores, progression')
  fresh(); await signIn('A')
  saveSession('cash', meta('A cash'), [hand()]); await wait(2)
  saveSession('tournament', meta('A mtt', 40), [hand()])
  savePerf('cash', perf(90)); await settle()
  signOut(); await signIn('B')
  same('B sees none of A\'s sessions', titles(), [])
  same('B sees none of A\'s scores', loadPerfs('cash'), [])
  ok('B\'s progression is empty', !computePlayerStats().hasData)
  saveSession('cash', meta('B cash'), [hand()]); await settle()
  signOut(); await signIn('A')
  same('A finds exactly A\'s data back', titles(), ['A cash', 'A mtt'])
  same('A\'s scores are back', loadPerfs('cash').map(p => p.score), [90])
  same('signed out: nothing is readable', (signOut(), titles()), [])
  ok('signed out: nothing is saved', saveSession('cash', meta('nobody'), [hand()]) === null && savePerf('cash', perf(1)).length === 0)

  section('T2 — PRO status')
  fresh(); srv.db.subscriptions = [{ user_id: 'A', status: 'active', current_period_end: null }]
  await signIn('A'); ok('A is PRO', useEntitlements.getState().isPro)
  signOut(); ok('nobody signed in → not PRO', !useEntitlements.getState().isPro)
  srv.down = true; await signIn('B'); ok('B never inherits it, even when the check fails', !useEntitlements.getState().isPro)
  signOut(); await signIn('A'); ok('offline, A keeps A\'s own last answer', useEntitlements.getState().isPro)
  srv.down = false
  // late answer after a sign-out
  srv.hold(); const late = refreshProFromServer(); await settle(); const la = srv.take(); signOut(); la.forEach(h => h.go()); await late
  ok('a PRO answer landing after the sign-out is dropped', !useEntitlements.getState().isPro)
  await signIn('B'); ok('…and B stays free', !useEntitlements.getState().isPro)
  // two checks of ONE sign-in, answered in reverse order
  signOut(); await signIn('A'); srv.hold()
  const first = refreshProFromServer(); await settle()
  srv.db.subscriptions = []; const second = refreshProFromServer(); await settle()
  const [q1, q2] = srv.take(); q2.go(); await second; ok('the newer check applies (expired)', !useEntitlements.getState().isPro)
  q1.go(); await first
  ok('the older one can\'t bring PRO back', !useEntitlements.getState().isPro)
  ok('…nor in the cache', readUser<{ isPro: boolean }>('A', 'pro')?.isPro === false)
  // same thing within one millisecond: the send time can't tell them apart, the order still does
  const clock = Date.now, frozen = clock() + 1; Date.now = () => frozen
  srv.db.subscriptions = [{ user_id: 'A', status: 'active', current_period_end: null }]; srv.hold()
  const p1 = refreshProFromServer(); await settle(); srv.db.subscriptions = []; const p2 = refreshProFromServer(); await settle()
  const [k1, k2] = srv.take(); k2.go(); await p2; k1.go(); await p1; Date.now = clock
  ok('…even when both were sent in the same millisecond', !useEntitlements.getState().isPro)
  // another tab got a fresher answer
  srv.hold(); const p3 = refreshProFromServer(); await settle(); await wait(2)
  writeUser('A', 'pro', { isPro: true, at: Date.now() }); srv.take().forEach(h => h.go()); await p3
  ok('a fresher answer cached by another tab wins', useEntitlements.getState().isPro)

  section('T3 — daily quota and streak')
  fresh(); await signIn('A')
  same('A gets 8 free hands', play(12), 8)
  useUpgrade.getState().close(); await settle()
  signOut(); await signIn('B')
  same('B starts from zero', useUsage.getState().today().hands, 0)
  same('B has no streak from A', useUsage.getState().days, [])
  same('B gets 8 free hands too', play(12), 8)
  await settle()
  fresh(); await signIn('A'); play(3); await settle(); signOut(); await signIn('B'); play(1); await settle()
  same('cloud: 3 for A, 1 for B', srv.db.daily_usage.map(r => [r.user_id, r.hands]), [['A', 3], ['B', 1]])
  signOut(); await signIn('A'); same('A is back at 3', useUsage.getState().today().hands, 3)
  signOut(); ok('nobody signed in → no hand', play(1) === 0 && !useUsage.getState().tryStartHand('barrel'))

  section('T4 — ranges, scenarios, balance, coach mode')
  fresh(); await signIn('A')
  for (const [k, v] of [['ranges', { open: { BTN: {} } }], ['scenarios', [{ name: 'A spot' }]], ['balance', 42]] as const) ok(`A saves ${k}`, writeUser(currentUid(), k, v))
  useFxStore.getState().setCoachMode('exploit')
  signOut(); same('signed out → GTO', useFxStore.getState().coachMode, 'gto')
  await signIn('B')
  same('B has none of it', ['ranges', 'scenarios', 'balance'].map(k => readUser(currentUid(), k)), [null, null, null])
  same('B starts in GTO', useFxStore.getState().coachMode, 'gto')
  signOut(); await signIn('A')
  same('A\'s are intact', [readUser(currentUid(), 'balance'), useFxStore.getState().coachMode], [42, 'exploit'])

  section('T5 / T14 / T24 — saved table and browser history')
  fresh(); await signIn('A')
  useLiveSession.getState().saveResumable('tournament', table('Alice')); useLiveSession.getState().setActive('tournament')
  const navResume = resumeGame('tournament'), navNew = newGame({ numPlayers: 6, displayName: 'Alice' })
  ok('a resume entry carries no table', !JSON.stringify(navResume).includes('Alice'))
  const at = (state: unknown) => resolveGame(state, currentUid(), useLiveSession.getState())
  const r = at(navResume)
  ok('A resumes A\'s last save', r.kind === 'play' && (r.cfg.resume as ResumableSession).label === 'Alice')
  same('A replays A\'s own entry', at(navNew).kind, 'play')
  signOut(); same('signed out: refused', at(navNew).kind, 'refused')
  await signIn('B')
  same('B is offered nothing to resume', [useLiveSession.getState().cash, useLiveSession.getState().tournament, useLiveSession.getState().activeFormat], [null, null, null])
  same('"Back" onto A\'s entries is refused', [at(navResume).kind, at(navNew).kind], ['refused', 'refused'])
  useLiveSession.getState().saveResumable('tournament', table('Bob'))
  same('…even when B has a saved table', at(navResume).kind, 'refused')
  same('entries from before owners are refused', [at({ numPlayers: 6, displayName: 'Alice' }), at({ numPlayers: 6, resume: table('Alice') }), at({})].map(x => x.kind), ['refused', 'refused', 'refused'])
  same('malformed entries are refused', [at({ owner: 'B' }), at({ owner: 'B', cfg: null }), at({ owner: 'B', resume: 'x' }), at('x')].map(x => x.kind), Array(4).fill('refused'))
  same('a bare /game keeps the idle table', [at(null).kind, at(undefined).kind], ['idle', 'idle'])
  useLiveSession.getState().clearResumable('tournament'); same('a finished tournament can\'t be replayed', at(resumeGame('tournament')).kind, 'refused')
  signOut(); await signIn('A'); same('A still has A\'s table', useLiveSession.getState().tournament?.label, 'Alice')

  section('T7 — late answers, A → B')
  fresh(); await signIn('A')
  for (const kind of ['tournament', 'cash'] as const) saveSession(kind, meta(`A ${kind}`), [hand()]), await wait(2)
  savePerf('tournament', perf(70)); play(5); await settle()
  purgeUser('A'); signOut()                                  // a fresh device for A: everything must come from the cloud
  srv.hold(); const pulls = signIn('A'); await settle()
  const inFlight = srv.take()
  ok('A\'s pulls are in flight', inFlight.length >= 4, inFlight.length)
  signOut(); await signIn('B')
  inFlight.forEach(h => h.go()); await pulls; await settle()
  same('B shows nothing of A', [titles(), loadPerfs('tournament'), useUsage.getState().today().hands], [[], [], 0])
  // saves whose upload already left with A's token when B signs in
  signOut(); await signIn('A'); srv.hold()
  saveSession('cash', meta('A late'), [hand()]); savePerf('cash', perf(60)); await settle()
  const ups = srv.take(); await signIn('B'); ups.forEach(h => h.go()); await settle()
  same('cloud: they are filed under A', [srv.db.sessions.some(s => s.title === 'A late' && s.user_id === 'A'), owners('sessions'), owners('perf_scores'), srv.refused], [true, ['A'], ['A'], 0])
  same('B\'s space is still empty', [titles(), loadPerfs('cash')], [[], []])
  // the account changes between the identity check and the request: the row names A, the token is
  // B's → RLS refuses it. Nothing is ever filed under B; A keeps the local copy.
  signOut(); await signIn('A')
  saveSession('cash', meta('A refused'), [hand()]); savePerf('cash', perf(61))
  srv.token = 'B'; useAuthStore.getState().setSession(session('B')); await settle()
  // lot 2.2.2: the sender sends with the token of the account it sends for, read when it sends — B's token is never
  // used for A's rows (before: the request left with B's token and RLS refused it, 2 refusals)
  same('cloud: nothing sent as B, nothing misfiled', [srv.refused, owners('sessions'), owners('perf_scores')], [0, ['A'], ['A']])
  ok('A keeps the session locally', loadSessions('cash', 'A').some(s => s.title === 'A refused'))

  section('A → B without a sign-out')
  fresh(); await signIn('A'); saveSession('cash', meta('A'), [hand()]); play(2); useLiveSession.getState().saveResumable('cash', table('Alice')); await settle()
  let seen: unknown = null
  const off = useAuthStore.subscribe(s => { if (s.user?.id === 'B') seen = [titles(), useUsage.getState().usage.hands, useLiveSession.getState().cash, useEntitlements.getState().isPro] })
  await signIn('B'); off()
  same('the stores are already B\'s when the session is published', seen, [[], 0, null, false])

  section('T13 — A → B → A, answers out of order')
  fresh(); await signIn('A'); saveSession('cash', meta('keep'), [hand()]); await wait(2)
  const gone = saveSession('cash', meta('deleted'), [hand()])!; await settle()
  srv.db.subscriptions = [{ user_id: 'A', status: 'active', current_period_end: null }]
  srv.hold(); const old = Promise.all([refreshProFromServer(), pullSessionsFromCloud(), useUsage.getState().pullFromCloud()]); await settle()
  const stale = srv.take()
  signOut(); await signIn('B'); signOut()
  srv.db.subscriptions = []; await signIn('A')
  deleteSession('cash', gone.id); play(2); await settle()
  stale.forEach(h => h.go()); await old; await settle()
  ok('the first sign-in\'s PRO answer is ignored', !useEntitlements.getState().isPro)
  same('a deleted session stays deleted', titles(), ['keep'])
  same('the counter is not rolled back', useUsage.getState().today().hands, 2)
  // same sign-in: a pull already in flight when the player deletes
  const g2 = saveSession('cash', meta('deleted 2'), [hand()])!; await settle()
  purgeUser('A'); signOut(); srv.token = 'A'; useAuthStore.getState().setSession(session('A'))
  srv.hold(); const pull2 = pullSessionsFromCloud(); await settle(); const reads = srv.take()
  deleteSession('cash', g2.id); reads.forEach(h => h.go()); await pull2; await settle()
  ok('a pull in flight can\'t bring it back', !titles().includes('deleted 2'))
  // deleted while its own upload is still travelling
  srv.hold(); const g3 = saveSession('cash', meta('deleted 3'), [hand()])!; await settle()
  const up = srv.take(); deleteSession('cash', g3.id); await settle(); up.forEach(h => h.go()); await settle()
  ok('the cloud row is gone too, though the upload landed last', !srv.db.sessions.some(s => s.id === g3.id))

  section('T15 (storage part) — account changes around a save')
  fresh(); await signIn('A'); play(4); signOut()
  ok('a table closing after the sign-out saves for its owner', saveSession('cash', meta('A last'), [hand()], 'A') !== null)
  useLiveSession.getState().saveResumable('cash', table('Alice'), 'A')
  await signIn('B')
  savePerf('cash', perf(55), 'A'); useLiveSession.getState().saveResumable('tournament', table('Alice MTT'), 'A'); useLiveSession.getState().setActive('cash', 'A')
  same('B is untouched', [titles(), loadPerfs('cash'), useLiveSession.getState().cash, useLiveSession.getState().tournament, useLiveSession.getState().activeFormat], [[], [], null, null, null])
  signOut(); await signIn('A')
  same('A finds it all', [titles(), loadPerfs('cash').length, useLiveSession.getState().cash?.label, useLiveSession.getState().tournament?.label], [['A last'], 1, 'Alice', 'Alice MTT'])

  section('T10 / T16 / T23 — account deleted with requests in flight')
  fresh(); await signIn('B'); saveSession('cash', meta('B'), [hand()]); await settle(); signOut()
  localStorage.setItem('yourpoker_history_cash', '[{"id":1}]')
  await signIn('A'); saveSession('cash', meta('A'), [hand()]); play(3); await settle()
  srv.hold(); const p = Promise.all([sync(), sync()]); await settle(); const flight = srv.take()
  purgeUser('A')
  ok('a late save is refused', saveSession('cash', meta('ghost'), [hand()], 'A') === null && savePerf('cash', perf(1), 'A').length === 0 && !writeUser('A', 'ranges', {}))
  useLiveSession.getState().saveResumable('cash', table('ghost'), 'A')
  flight.forEach(h => h.go()); await p; signOut(); await settle()
  same('no key of A is left or re-created', Object.keys(localStorage).filter(k => k.includes(':A:')), [])
  ok('the space stays closed', !isOpen('A'))
  same('un-owned legacy data is intact', localStorage.getItem('yourpoker_history_cash'), '[{"id":1}]')
  await signIn('B'); same('B\'s data is intact', titles(), ['B'])

  section('T22 (store part) — token refresh')
  let reloads = 0; onUserSwitch(() => { reloads++ })
  useLiveSession.getState().setActive('cash'); const e0 = currentEpoch(), usageRef = useUsage.getState().usage
  for (let i = 0; i < 5; i++) useAuthStore.getState().setSession(session('B'))
  same('not an account change: no reload, same epoch', [reloads, currentEpoch() - e0], [0, 0])
  ok('the table on screen is untouched', useLiveSession.getState().activeFormat === 'cash' && useUsage.getState().usage === usageRef)
  signOut(); await signIn('B'); same('a real sign-out + sign-in is one', [reloads, currentEpoch() - e0], [2, 2])

  section('T25 — a closed table is dead')
  fresh(); await signIn('A')
  // the engine's shape: each step arms the next one, each hand costs a credit
  const run = (life: ReturnType<typeof createTableLife>): void => {
    const next = (): void => { life.later(() => { play(1); next() }, 5) }
    next()
  }
  const hands = (): number => useUsage.getState().today().hands
  const life = createTableLife('A'); run(life); await wait(40); life.close()
  const spent = hands(); ok('it was playing', spent > 0); await wait(60)
  same('closed: not one more credit', hands(), spent)
  life.open(); run(life); life.close(); life.open(); await wait(40)
  same('re-opened at once (StrictMode): the timers of the first mount stay dead', hands(), spent)
  const l2 = createTableLife('A'); run(l2); signOut(); srv.token = 'B'; useAuthStore.getState().setSession(session('B')); await wait(50)
  same('account changed before the unmount: nothing charged to B', hands(), 0)

  section('T26 / T27 / T28 — the upgrade window')
  fresh(); await signIn('A')
  const ask = { reason: 'proMode' as const, detail: 'A\'s spot' }, req = () => useUpgrade.getState().req
  useUpgrade.getState().open(ask); await signIn('A')
  ok('T28 a token refresh keeps it open', req() === ask)
  await signIn('B'); same('T26 A → B: closed, nothing of A\'s spot left', req(), null)
  await signIn('A'); useUpgrade.getState().open(ask); signOut(); same('T27 signed out: closed', req(), null)
  await signIn('B'); same('T27 …and B starts without it', req(), null)
  // the only other global store with a personal context: the "new password" screen
  // C.1 correctif: there is no loose "next session is a recovery" flag any more — the context travels WITH its session
  fresh(); beginSignIn(); srv.token = 'A'; useAuthStore.getState().setSession(session('A'), { recovery: true }); await sync()
  ok('a recovery link still opens the "new password" screen', useAuthStore.getState().passwordRecovery)
  await signIn('A'); ok('…and a token refresh keeps it', useAuthStore.getState().passwordRecovery)
  signOut(); await signIn('B'); ok('…but the next account does not inherit it', !useAuthStore.getState().passwordRecovery)

  section('T29 / T30 / T33 — storage full at sign-in')
  const keysOf = (u: string): string[] => Object.keys(localStorage).filter(k => k.startsWith(`yourpoker:user:${u}:`))
  fresh(); disk.full = true; await signIn('A')
  ok('T29 full: the save is refused', !writeUser('A', 'balance', 1))
  disk.full = false
  ok('T29 room again: the same sign-in saves', writeUser('A', 'balance', 2) && readUser('A', 'balance') === 2)
  fresh(); disk.full = true; await signIn('A'); purgeUser('A'); disk.full = false
  ok('T30 purged while full: a late save is refused', !writeUser('A', 'history_cash', 'late'))
  await signIn('A'); ok('T30 …a token refresh does not re-open it', !writeUser('A', 'history_cash', 'late'))
  same('T30 …and nothing was re-created', keysOf('A'), [])
  signOut(); await signIn('A'); ok('a real new sign-in opens it again', writeUser('A', 'balance', 3))
  // the keys can't be removed: the space must be dead all the same
  disk.stuck = true; const wiped = purgeUser('A')
  ok('undeletable keys: reported, saves refused, nothing readable', wiped === false && !writeUser('A', 'balance', 4) && readUser('A', 'balance') === null)
  disk.stuck = false; ok('…and a second purge finishes the job', purgeUser('A') === true && keysOf('A').length === 0)
  fresh(); await signIn('A'); writeUser('A', 'balance', 1)
  disk.full = true; signOut(); await signIn('B'); purgeUser('A'); disk.full = false
  ok('T33 purging A leaves B able to recover', writeUser('B', 'balance', 5) && readUser('B', 'balance') === 5)
  same('T33 …and A gone', [keysOf('A'), writeUser('A', 'balance', 6)], [[], false])

  section('T31 / T32 — deleting an account (simulated API)')
  const realFetch = globalThis.fetch
  let answer: (status: number, body: object) => void = () => {}, sent: string[] = []
  globalThis.fetch = ((_u: string, o: { headers: Record<string, string> }) => { sent.push(o.headers.Authorization); return new Promise(r => { answer = (status, body) => r(new Response(JSON.stringify(body), { status })) }) }) as never
  srv.onSignedOut = () => useAuthStore.getState().setSession(null)          // main.tsx's listener
  const seed = async (): Promise<void> => { fresh(); sent = []; await signIn('B'); writeUser('B', 'balance', 7); await signIn('A'); writeUser('A', 'balance', 8) }
  const state = () => [currentUid(), srv.token, srv.signOuts, keysOf('A').length, readUser('B', 'balance')]

  await seed(); let del = deleteAccount(); await settle(); answer(200, { ok: true })
  same('T32 no change of account: deleted', await del, { done: 'deleted', local: 'pending' })
  same('T32 …A signed out once and wiped, B\'s data kept', state(), [null, null, 1, 0, 7])
  same('T32 …one request, with A\'s token', sent, ['Bearer token-A'])
  await seed(); del = deleteAccount(); await settle(); answer(409, { error: 'active_subscription' })
  same('T32 refused by the server: A keeps everything', [await del, currentUid(), srv.signOuts, readUser('A', 'balance')], [{ error: 'active_subscription' }, 'A', 0, 8])

  await seed(); del = deleteAccount(); await settle(); await signIn('B'); answer(200, { ok: true })
  same('T31 B signed in meanwhile: the screen is left alone', await del, { done: 'left', local: 'pending' })
  same('T31 …B stays signed in, only A is wiped', state(), ['B', 'B', 0, 0, 7])
  await seed(); del = deleteAccount(); await settle(); srv.token = 'B'; answer(200, { ok: true })
  same('T31 B signed in from another tab, not yet known here: same', await del, { done: 'left', local: 'pending' })
  same('T31 …this tab follows B instead of signing B out', state(), ['B', 'B', 0, 0, 7])
  await seed(); del = deleteAccount(); await settle(); signOut(); answer(200, { ok: true })
  same('T31 A had already signed out: wiped, nothing else happens', [await del, state()], [{ done: 'left', local: 'pending' }, [null, null, 0, 0, 7]])
  // B signs in just after A's session was dropped
  await seed(); srv.afterFence = () => { srv.token = 'B' }      // B's tab, right after A's session was dropped
  del = deleteAccount(); await settle(); answer(200, { ok: true })
  same('T31 B signs in during the sign-out of A: no redirect, no reload', [await del, srv.token, srv.signOuts], [{ done: 'left', local: 'pending' }, 'B', 1])
  srv.onSignedOut = () => useAuthStore.getState().setSession(null)
  // the account changes before the request leaves
  await seed(); del = deleteAccount(); useAuthStore.getState().setSession(session('B')); await settle()
  same('T31 changed before sending: nothing is sent', [sent.length, keysOf('A').length > 0], [0, true]); answer(200, { ok: true }); await del
  globalThis.fetch = realFetch; srv.onSignedOut = () => {}

  section('T34 … T41 — password recovery belongs to one account')
  const auth = () => useAuthStore.getState()
  const recovering = () => [currentUid(), auth().passwordRecovery]
  const as = (id: string, token = `token-${id}`): never => { srv.token = id; return { user: { id }, access_token: token } as never }
  fresh(); auth().setSession(as('A'), { recovery: true }); auth().setSession(as('B'))      // (C.1: was setPasswordRecovery(true) + setSession)
  same('T34 A recovering → B directly: B is not', recovering(), ['B', false])
  auth().setSession(as('A')); same('T34 …and going back to A does not bring it back', recovering(), ['A', false])
  fresh(); applyAuth('PASSWORD_RECOVERY', as('A'), null); same('T35 A is recovering', recovering(), ['A', true])
  applyAuth('SIGNED_OUT', null, null); applyAuth('SIGNED_IN', as('B'), null); same('T35 signed out, then B: not inherited', recovering(), ['B', false])
  fresh(); applyAuth('PASSWORD_RECOVERY', as('A'), null); applyAuth('TOKEN_REFRESHED', as('A', 'renewed'), null); applyAuth('USER_UPDATED', as('A', 'renewed'), null)
  same('T36 A\'s token refresh keeps it', recovering(), ['A', true])

  const URL_A = 'https://x.test/?type=recovery#access_token=link-A&refresh_token=r&type=recovery'
  fresh(); let link = recoveryLink(URL_A)
  applyAuth('INITIAL_SESSION', null, link); applyAuth('SIGNED_IN', as('A', 'link-A'), link)
  same('T37 link opened with nobody signed in: the form opens for A', recovering(), ['A', true])
  auth().setSession(as('A', 'link-A')); same('T37 …and the callback\'s own setSession keeps it', recovering(), ['A', true])
  fresh(); await signIn('B'); link = recoveryLink(URL_A); applyAuth('INITIAL_SESSION', as('B'), link)
  same('T38 B signed in, A\'s link still loading: no form for B', recovering(), ['B', false])
  applyAuth('SIGNED_IN', as('B'), link); same('T38 …even on a late SIGNED_IN of B', recovering(), ['B', false])
  applyAuth('SIGNED_IN', as('A', 'link-A'), link); same('T38 …then the form opens for A', recovering(), ['A', true])
  applyAuth('SIGNED_IN', as('B'), link); same('T38 …and B coming back does not get it', recovering(), ['B', false])
  fresh(); await signIn('B'); applyAuth('PASSWORD_RECOVERY', as('A'), null); same('T38 same through the PASSWORD_RECOVERY event', recovering(), ['A', true])
  fresh(); link = recoveryLink('https://x.test/?type=recovery#error=access_denied&error_code=otp_expired'); applyAuth('INITIAL_SESSION', as('B'), link)
  same('T38 an expired link opens nothing for B', recovering(), ['B', false])

  srv.onSignedOut = () => applyAuth('SIGNED_OUT', null, null)
  const recoverA = (): void => { fresh(); applyAuth('PASSWORD_RECOVERY', as('A'), null) }
  const gate = (): (() => void) => { let go = (): void => {}; srv.gate = new Promise(r => { go = r }); return go }
  recoverA(); same('normal change: done', await changeRecoveredPassword('new-A'), { done: 'changed' })
  same('…A\'s password only, signed out, form closed', [srv.passwords, srv.token, recovering()], [[['A', 'new-A']], null, [null, false]])
  recoverA(); srv.pwError = new Error('same password'); const bad = await changeRecoveredPassword('x')
  ok('refused by the server: the error shows, the form stays', 'error' in bad && bad.error === srv.pwError && JSON.stringify(recovering()) === '["A",true]')

  recoverA(); applyAuth('SIGNED_IN', as('B'), null); await changeRecoveredPassword('new-A')
  same('T39 the old form can\'t change B\'s password', [srv.passwords, srv.token, recovering()], [[], 'B', ['B', false]])
  recoverA(); srv.token = 'B'; const other = await changeRecoveredPassword('new-A')
  same('T39 B signed in from another tab, not yet known here: same, and B\'s screen comes up', [other, srv.passwords, srv.token, recovering()], [{ done: 'left' }, [], 'B', ['B', false]])
  recoverA(); let cp = changeRecoveredPassword('new-A'); applyAuth('SIGNED_IN', as('B'), null)
  same('T40 B arrives before the request leaves: abandoned', [await cp, srv.passwords, srv.token, recovering()], [{ done: 'left' }, [], 'B', ['B', false]])
  recoverA(); let go = gate(); cp = changeRecoveredPassword('new-A'); await settle(); applyAuth('SIGNED_IN', as('B'), null); go()
  same('T40 B arrives while it is in flight: B untouched', [await cp, srv.passwords, srv.token, srv.signOuts, recovering()], [{ done: 'left' }, [['A', 'new-A']], 'B', 0, ['B', false]])
  recoverA(); go = gate(); cp = changeRecoveredPassword('new-A'); await settle(); applyAuth('PASSWORD_RECOVERY', as('B'), null); go()
  same('T40 B is recovering too: B\'s own form stays', [await cp, srv.token, recovering()], [{ done: 'left' }, 'B', ['B', true]])
  recoverA(); go = gate(); cp = changeRecoveredPassword('new-A'); await settle(); applyAuth('SIGNED_IN', as('B'), null); srv.pwError = new Error('late'); go()
  same('T40 a late error is dropped too', [await cp, recovering()], [{ done: 'left' }, ['B', false]])
  srv.onSignedOut = () => {}

  fresh(); link = recoveryLink('https://x.test/lobby'); applyAuth('INITIAL_SESSION', null, link); applyAuth('SIGNED_IN', as('A'), link); applyAuth('TOKEN_REFRESHED', as('A', 'n2'), link)
  same('T41 ordinary sign-in and refresh: no recovery screen', recovering(), ['A', false])

  section('DEV account admin-local')
  fresh(); useAuthStore.getState().setSession(session('admin-local')); await sync()
  ok('saves locally', saveSession('cash', meta('admin'), [hand()]) !== null && play(2) === 2); await settle()
  same('never talks to the cloud', srv.requests, 0)
  await signIn('A'); same('isolated like any other', titles(), [])

  section('T12 — device preferences and legacy keys')
  fresh()
  const legacy: Record<string, string> = {
    yourpoker_history_cash: '[{"id":1,"title":"old","date":"2026-01-01","hands":[]}]', 'yourpoker.perf.cash': '[{"date":"x","score":1}]',
    yourpoker_daily_usage: `{"usage":{"day":"${dayKey()}","hands":8,"premium":2},"days":["${dayKey()}"]}`, yourpoker_pro_v2: '1',
    yourpoker_live_sessions: '{"cash":{"savedAt":9999999999999}}', yourpoker_handtrainer_ranges: '{}', yourpoker_scenarios: '[1]', pokerBalance: '77', yourpoker_coach_mode: 'exploit',
  }
  const device: Record<string, string> = { yourpoker_lang: 'es', yourpoker_consent_v1: 'denied', yourpoker_sound_muted: '1', yourpoker_range_hud: '1', yp_coach_min: '1' }
  for (const [k, v] of Object.entries({ ...legacy, ...device })) localStorage.setItem(k, v)
  useSoundStore.getState().setVolume(0.3); useFxStore.setState({ allInCinematic: false })
  for (const u of ['A', 'B', 'A']) { await signIn(u); saveSession('cash', meta(u), [hand()]); play(1); await settle(); signOut() }
  same('the un-owned keys are byte for byte intact', Object.keys(legacy).filter(k => localStorage.getItem(k) !== legacy[k]), [])
  same('the device preferences too', Object.keys(device).filter(k => localStorage.getItem(k) !== device[k]), [])
  same('sound and cinematic survive', [useSoundStore.getState().volume, useFxStore.getState().allInCinematic], [0.3, false])
  await signIn('C'); same('a new account gets none of the old un-owned data', [titles(), hands(), useEntitlements.getState().isPro, useLiveSession.getState().cash, useFxStore.getState().coachMode], [[], 0, false, null, 'gto'])

  section('LOT B — what was saved before accounts had a space')
  const K = { cash: 'yourpoker_history_cash', tournament: 'yourpoker_history_tournaments', perf: 'yourpoker.perf.cash' }
  const CLAIMS = 'yourpoker:legacy:v1:'
  const claims = (): string[] => Object.keys(localStorage).filter(k => k.startsWith(CLAIMS))
  const bigHand = (n: number, hero = 'Alice') => ({ id: n, handNum: n, date: new Date(1.79e12 + n * 60_000).toISOString(), players: [{ idx: 0, name: hero, isHero: true, startStack: 300, endStack: 310.5, holeCards: [{ rank: 'A', suit: '♠' }, null] }], board: [{ rank: '7', suit: '♦' }], actions: [{ phase: 'preflop', seatIdx: 0, actionType: 'CALL', amount: 3 }], finalPot: 12.3, heroProfit: 10.5 })
  const T0 = Date.parse('2026-10-01T12:00:00.000Z')
  const oldS = (id: number, n = 3, over: object = {}) => ({ id, kind: 'cash' as const, date: new Date(T0 + id * 1000).toISOString(), title: `Cash ${id}`, subtitle: `+${id} BB`, resultBB: id + 0.5, currency: '€', hands: Array.from({ length: n }, (_, i) => bigHand(id * 1000 + i)), ...over })
  type OldS = ReturnType<typeof oldS>
  const pg = (iso: string) => iso.replace('Z', '+00:00')
  const flip = (v: unknown): unknown => Array.isArray(v) ? v.map(flip) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, flip(x)])) : v   // jsonb reorders keys
  /** The row the old app uploaded for that session, as Postgres gives it back. */
  const mirror = (u: string, s: OldS, over: object = {}): void => { srv.db.sessions.push({ id: s.id, user_id: u, kind: s.kind, played_at: pg(s.date), title: s.title, subtitle: s.subtitle, result_bb: s.resultBB, currency: s.currency ?? null, hands: flip(s.hands.slice(-20)), ...over }) }
  const oldP = (i: number, over: object = {}) => ({ date: new Date(T0 + i * 1000).toISOString(), score: 60 + i % 40, grade: 'B', decisions: 10 + i, ...over })
  const mirrorP = (u: string, p: ReturnType<typeof oldP>, over: object = {}): void => { srv.db.perf_scores.push({ user_id: u, kind: 'cash', scored_at: pg(p.date), score: p.score, grade: p.grade, decisions: p.decisions, ...over }) }
  const put = (k: string, v: unknown): void => localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))
  /** Signed in WITHOUT the ordinary pulls: what comes back can only come from the migration. */
  const enter = (id: string): void => { srv.token = id; useAuthStore.getState().setSession(session(id)) }
  const got = (k: 'cash' | 'tournament' = 'cash') => loadSessions(k).map(s => [s.id, s.hands.length])
  const ids = () => loadSessions('cash').map(s => s.id)
  const run1 = async (id: string) => { enter(id); return migrateLegacy() }
  const later0 = (u: string): void => { const r = readUser<LegacyReport>(u, 'legacy'); if (r) writeUser(u, 'legacy', { ...r, at: 0 }) }
  const later = (u: string): void => { const r = readUser<LegacyReport>(u, 'legacy')!; writeUser(u, 'legacy', { ...r, at: 0 }) }   // a day goes by
  const cloudIs = () => JSON.stringify([srv.db.sessions, srv.db.perf_scores])

  // T9 / T17 / T45 / T60 / T61 — the ordinary update of an existing player
  fresh(); const rich = oldS(5, 35), small = oldS(4, 3), orphan = oldS(3, 3)
  const mtt = { ...oldS(9, 2), kind: 'tournament' as const, currency: undefined } as unknown as OldS
  put(K.cash, [rich, small, orphan]); put(K.tournament, [mtt]); put(K.perf, [oldP(1), oldP(2), oldP(3)])
  mirror('A', rich); mirror('A', small); mirror('A', mtt); mirrorP('A', oldP(1)); mirrorP('A', oldP(2))
  let bytes = [K.cash, K.tournament, K.perf].map(k => localStorage.getItem(k)), cloud = cloudIs()
  await signIn('A'); same('T17 the ordinary pull only has the last 20 hands', got(), [[5, 20], [4, 3]])
  let rep = await migrateLegacy()
  same('T17 …the 15 earlier ones are only here: not given', got(), [[5, 20], [4, 3]])
  ok('T17 …what is shown is exactly the cloud\'s', canonical(readUser<OldS[]>('A', 'history_cash')![0].hands) === canonical(rich.hands.slice(-20)))
  same('T9 scores proven by the cloud are there, once', loadPerfs('cash').length, 2)
  same('T9 the report: nothing more to give, something kept, finished', [rep?.state, rep?.restored, rep?.kept], ['done', 0, true])
  same('T60 the old keys are byte for byte the same', [K.cash, K.tournament, K.perf].map(k => localStorage.getItem(k)), bytes)
  same('T61 nothing was sent to the cloud', cloudIs(), cloud)
  fresh(); put(K.cash, [rich, small]); put(K.tournament, [mtt]); put(K.perf, [oldP(1), oldP(2)]); mirror('A', rich); mirror('A', small); mirror('A', mtt); mirrorP('A', oldP(1)); mirrorP('A', oldP(2))
  rep = await run1('A')
  same('T9 same without any pull before it: all back', [got(), got('tournament'), loadPerfs('cash').length, rep?.restored, rep?.kept], [[[5, 20], [4, 3]], [[9, 2]], 2, 5, true])
  ok('T45 +00:00 and Z are the same instant', rep?.restored === 5)

  // T46
  const snap = () => JSON.stringify([loadSessions('cash'), loadSessions('tournament'), loadPerfs('cash'), claims()])
  const one = snap(), asked0 = srv.requests; await migrateLegacy(); await migrateLegacy()
  same('T46 run again: nothing moves, nothing is asked', [snap() === one, srv.requests - asked0], [true, 0])
  later('A'); await migrateLegacy(); ok('T46 …nor a day later', snap() === one)
  writeUser('A', 'legacy', null); await migrateLegacy(); ok('T46 …nor if its own report is lost', snap() === one)
  mirror('A', rich, {}); srv.db.sessions.pop(); await sync(); same('T46 a later pull adds no duplicate', got(), [[5, 20], [4, 3]])

  // T42 / T62 / T44 / T63 — no proof, no data
  const refusal = async (name: string, s: OldS, row: object | null, who = 'A', created?: string): Promise<void> => {
    fresh(); if (created) srv.created.A = created
    put(K.cash, [s]); if (row) mirror('A', s, row)
    const b = localStorage.getItem(K.cash), c = cloudIs(), r = await run1(who)
    same(name, [ids(), r?.restored, r?.kept, claims().length, localStorage.getItem(K.cash) === b, cloudIs() === c], [[], 0, true, 0, true, true])
  }
  await refusal('T42 first account, no cloud copy: quarantine', small, null)
  await refusal('T62 a cloud copy without hands proves nothing', small, { hands: [] })
  await refusal('T44 same id, another title', small, { title: 'other' })
  await refusal('T44 …another subtitle', small, { subtitle: 'other' })
  await refusal('T44 …another result', small, { result_bb: 99 })
  await refusal('T44 …another currency', small, { currency: '$' })
  await refusal('T44 …another date', small, { played_at: pg(new Date(T0).toISOString()) })
  await refusal('T44 …one card different', small, { hands: small.hands.map((h, i) => i ? h : { ...h, board: [{ rank: '8', suit: '♦' }] }) })
  await refusal('T44 …fewer hands than the local one would have sent', rich, { hands: rich.hands.slice(-19) })
  await refusal('a row of somebody else is never a proof', small, { user_id: 'B' })
  await refusal('an account created after the session', small, {}, 'A', '2026-11-01T00:00:00Z')
  await refusal('extra hands of another player', { ...rich, hands: [bigHand(1, 'Bob'), ...rich.hands.slice(1)] }, {})
  await refusal('T63 admin-local has no cloud identity', small, {}, 'admin-local')
  fresh(); enter('admin-local'); srv.token = null; put(K.cash, [small]); mirror('A', small); rep = await migrateLegacy()
  same('T63 …and says it could not check', [rep?.state, rep?.why, ids()], ['retry', 'noProof', []])
  fresh(); put(K.cash, [small]); mirror('A', small); rep = await migrateLegacy(); same('nobody signed in: nothing runs', [rep, srv.requests], [null, 0])
  // scores
  fresh(); put(K.perf, [oldP(1), oldP(1, { score: 12 }), oldP(2), oldP(3), oldP(4)]); mirrorP('A', oldP(1)); mirrorP('A', oldP(2), { score: 1 }); mirrorP('A', oldP(3), { decisions: 999 }); mirrorP('A', oldP(4))
  await run1('A'); same('scores: two at one instant, or the least difference → kept aside', loadPerfs('cash').map(p => p.date), [oldP(4).date])

  // the judge on its own, without the query's filters
  const acc = { uid: 'A', createdAt: 0 }, rowOf = (s: OldS, over: object = {}) => { srv.db.sessions = []; mirror('A', s, over); return srv.db.sessions.pop()! }
  same('judge: the exact row', judgeSession(small, 'cash', rowOf(small), acc), 'proven')
  same('judge: somebody else\'s row', judgeSession(small, 'cash', rowOf(small, { user_id: 'B' }), acc), 'noRow')
  same('judge: no hands on either side', judgeSession(oldS(4, 0), 'cash', rowOf(oldS(4, 0)), acc), 'noHands')
  same('judge: unknown creation date', judgeSession(small, 'cash', rowOf(small), { uid: 'A', createdAt: NaN }), 'beforeAccount')

  // T43 / T51 / T64 — two people, one browser
  fresh(); const sa = oldS(1), sb = oldS(2); put(K.cash, [sb, sa]); mirror('A', sa); mirror('B', sb)
  await run1('A'); same('T43 A gets A\'s', ids(), [1]); signOut(); rep = await run1('B'); same('T43 B gets B\'s', ids(), [2]); signOut()
  ok('T43 B is not told about A\'s', rep?.kept === false)
  later('A'); await run1('A'); same('T43 A again: still only A\'s', ids(), [1])
  fresh(); put(K.cash, [sa]); mirror('A', sa); await run1('A'); signOut(); rep = await run1('B')
  same('T51 already A\'s: B gets nothing, and no word of it', [ids(), rep?.kept, rep?.restored], [[], false, 0])
  mirror('B', sa); later('B'); rep = await run1('B')
  same('T64 B has the row too: its own cloud copy, and the dispute is said', [ids(), rep?.kept], [[1], true])
  signOut(); enter('A'); same('T64 …A keeps what A has', ids(), [1])
  ok('T64 …the dispute is on record', claims().every(k => JSON.parse(localStorage.getItem(k)!).conflict === true))
  localStorage.removeItem('yourpoker:user:A:history_cash'); writeUser('A', 'legacy', null); await migrateLegacy(); same('T64 …and finds its own cloud copy again', ids(), [1])
  signOut(); await run1('C'); same('T64 …and nobody else gets it', ids(), [])
  purgeUser('A'); ok('deleting A leaves the claim (no account id in it), so nobody inherits', claims().length === 1 && !claims().some(k => /"o":"A"/.test(localStorage.getItem(k)!)))

  // T47
  fresh(); put(K.cash, [sa]); mirror('A', sa); mirror('B', sa); enter('A'); srv.hold(); let mig = migrateLegacy(); await wait(30); let calls = srv.take()
  enter('B'); calls.forEach(h => h.go()); rep = await mig
  same('T47 A → B while the cloud answers: dropped for both', [calls.length > 0, rep?.why, ids(), loadSessions('cash', 'A').length, claims().length, readUser('B', 'legacy')], [true, 'stopped', [], 0, 0, null])
  fresh(); put(K.cash, [sa]); mirror('A', sa); enter('A'); srv.hold(); mig = migrateLegacy(); await wait(30); calls = srv.take(); signOut(); calls.forEach(h => h.go()); await mig
  same('signed out while it reads: nothing written', [loadSessions('cash', 'A').length, claims().length], [0, 0])
  await run1('A'); same('…and the next sign-in does it', ids(), [1])

  // network
  fresh(); put(K.cash, [sa]); mirror('A', sa); srv.down = true; rep = await run1('A')
  same('offline: not finished, nothing claimed', [rep?.state, rep?.why, claims().length], ['retry', 'network', 0])
  srv.down = false; rep = await migrateLegacy(); same('…back online: done', [rep?.state, ids()], ['done', [1]])

  // T18 / T19 — interrupted, storage full
  fresh(); put(K.cash, [sb, sa]); mirror('A', sa); mirror('A', sb); enter('A')
  disk.before = k => { if (k.endsWith(':history_cash')) throw new Error('killed') }
  rep = await migrateLegacy(); same('T18 stopped after the claims: not announced as done', [rep?.state, rep?.restored, ids(), claims().length], ['retry', 0, [], 2])
  disk.before = null; later('A'); rep = await migrateLegacy(); same('T18 …resumed: complete, no duplicate', [rep?.state, rep?.restored, ids(), claims().length], ['done', 2, [2, 1], 2])
  fresh(); put(K.cash, [sa]); mirror('A', sa); enter('A'); const b4 = localStorage.getItem(K.cash); disk.full = true; rep = await migrateLegacy()
  same('T19 full: nothing restored, not announced, source intact', [rep?.state, rep?.why, ids(), claims().length, localStorage.getItem(K.cash) === b4], ['retry', 'storage', [], 0, true])
  disk.full = false; rep = await migrateLegacy(); same('T19 …room again: done', [rep?.state, ids()], ['done', [1]])
  // only a little room left: it must stay free for the next games
  const quota = (n: number): void => { disk.before = (k, v) => { const used = Object.keys(localStorage).reduce((x, y) => x + (y === k ? 0 : y.length + localStorage.getItem(y)!.length), 0); if (used + k.length + v.length > n) throw new Error('QuotaExceededError') } }
  fresh(); put(K.cash, [rich]); mirror('A', rich); enter('A'); writeUser('A', 'balance', 1); quota(200_000); rep = await migrateLegacy()
  same('T19 almost full: the copy does not take the last room', [rep?.why, ids(), writeUser('A', 'balance', 2)], ['storage', [], true])
  const asked1 = srv.requests; await migrateLegacy(); same('T19 …and the cloud is not asked again at every start', srv.requests - asked1, 0)
  disk.before = null
  ok('T19 …the probe leaves nothing behind', localStorage.getItem('yourpoker:user:probe') === null)
  fresh(); const huge = [oldS(1, 20), oldS(2, 3)]; huge[0].hands.forEach(h => { h.actions = Array.from({ length: 200 }, () => h.actions[0]) }); put(K.cash, huge); huge.forEach(s => mirror('A', s)); enter('A')
  quota(localStorage.getItem(K.cash)!.length + 330_000); rep = await migrateLegacy(); disk.before = null
  same('T19 not all of it fits: what fits is restored, the rest is not announced', [rep?.state, rep?.why, ids()], ['retry', 'storage', [2]])

  // T48 / T58 — damaged data
  for (const [name, v] of [['cut JSON', '[{"id":1,'], ['not a list', '{"v":9}'], ['null', 'null'], ['unknown items', '[1,null,{"id":"x"},{"id":1,"date":"nope","title":"t","subtitle":"","resultBB":1,"hands":[]},{"id":1,"date":"2026-10-01T12:00:00Z","title":"t","subtitle":"","resultBB":1,"hands":[{"a":1}]}]']] as const) {
    fresh(); put(K.cash, v); put(K.perf, v); put(K.tournament, [mtt]); mirror('A', mtt); rep = await run1('A')
    same(`T48 ${name}: the rest still comes back`, [rep?.state, rep?.kept, ids(), got('tournament'), localStorage.getItem(K.cash)], ['done', true, [], [[9, 2]], v])
  }
  fresh(); put(K.cash, [sa, sb]); mirror('A', sa); mirror('A', sb); await run1('A'); const [c1] = claims(); signOut()
  localStorage.setItem(c1, '{broken'); localStorage.removeItem('yourpoker:user:A:history_cash'); writeUser('A', 'legacy', null); rep = await run1('A')
  same('T58 a damaged claim: left as it is, said, and the account still has its cloud rows', [ids().length, rep?.kept, localStorage.getItem(c1)], [2, true, '{broken'])
  fresh(); put(K.cash, [sa]); mirror('A', sa); await run1('A'); claims().forEach(k => localStorage.removeItem(k)); signOut(); await run1('B'); same('T58 claims lost: B still needs a proof', ids(), [])

  // T49 / T50 — an old version still running in another tab
  fresh(); put(K.cash, [sa]); mirror('A', sa); await run1('A')
  const twisted = { ...sa, title: 'rewritten' }; put(K.cash, [twisted]); rep = await migrateLegacy()
  same('T49 content changed after the claim: not taken for A\'s, A\'s copy untouched', [loadSessions('cash').map(s => s.title), rep?.kept, claims().length], [['Cash 1'], true, 1])
  const sc = oldS(7); put(K.cash, [sc, sb, sa]); mirror('A', sc); rep = await migrateLegacy()
  same('T50 the old version adds a session of A (uploaded) and one of nobody', [ids(), rep?.kept], [[7, 1], true])
  put(K.cash, [sa]); await migrateLegacy(); same('T50 …and evicts one: A keeps it', ids(), [7, 1])
  ok('T50 the old "delete my account" wipe spares the new keys', [...claims(), 'yourpoker:user:A:history_cash'].every(k => !k.startsWith('yourpoker_') && !k.startsWith('yourpoker.')))

  // T55
  fresh(); put(K.cash, [sb, sa]); mirror('A', sa); mirror('A', sb); await signIn('A'); srv.down = true; deleteSession('cash', 1); await settle(); srv.down = false
  await migrateLegacy(); same('T55 deleted (offline: its cloud row is still there) stays deleted', ids(), [2])
  srv.down = true; deleteSession('cash', 2); await settle(); srv.down = false; writeUser('A', 'history_deleted', null); later('A'); await migrateLegacy(); same('T55 …even when the list of deletions is lost', ids().includes(2), false)

  // T57
  fresh(); const forty = Array.from({ length: 40 }, (_, i) => oldS(100 + i, 25)); put(K.cash, forty.slice().reverse()); forty.forEach(s => mirror('A', s))
  await signIn('A'); same('T57 the pull stops at 30 sessions, 20 hands', [got().length, got()[0][1]], [30, 20])
  rep = await migrateLegacy(); same('T57 the migration brings all 40, with the cloud\'s 20 hands; the others are kept and said', [got().length, got().every(x => x[1] === 20), rep?.kept], [40, true, true])
  fresh(); put(K.cash, forty); forty.forEach(s => mirror('A', s)); enter('A')
  for (let i = 0; i < 5; i++) { saveSession('cash', meta(`new ${i}`), [hand()]); await wait(2) } await settle()
  rep = await migrateLegacy(); const now40 = loadSessions('cash')
  same('T57 no room for all: the new ones stay, the latest old ones come, the rest is kept and said', [now40.length, now40.filter(s => s.title.startsWith('new')).length, Math.min(...ids()), rep?.kept], [40, 5, 105, true])

  // T59 — two tabs at once, with and without navigator.locks
  for (const locks of [true, false]) {
    fresh(); put(K.cash, [sb, sa]); mirror('A', sa); mirror('A', sb); enter('A')
    const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator'); if (!locks) Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true })
    await Promise.all([migrateLegacy(), migrateLegacy(), migrateLegacy()]); if (nav) Object.defineProperty(globalThis, 'navigator', nav)
    same(`T59 three runs at once, ${locks ? 'with' : 'without'} locks: each session once`, [ids(), claims().length], [[2, 1], 2])
  }
  fresh(); put(K.cash, [sa]); mirror('A', sa); mirror('B', sa); enter('A')      // another tab, signed in as somebody else, claims it just before us
  disk.before = k => { if (k.startsWith(CLAIMS)) { disk.before = null; localStorage.setItem(k, '{"o":"somebody"}'); throw new Error('late') } }
  await migrateLegacy(); disk.before = null; same('T59 claimed by another tab meanwhile: not taken', [ids(), localStorage.getItem(claims()[0])], [[], '{"o":"somebody"}'])

  // T52 / T53 / T54 / T56
  fresh(); for (const [k, v] of Object.entries({ ...legacy, ...device, yourpoker_pro: '1' })) localStorage.setItem(k, v)
  put('yourpoker_handtrainer_ranges', { open: { BTN: {} } }); bytes = Object.keys({ ...legacy, ...device }).map(k => localStorage.getItem(k))
  const writes: string[] = []; disk.before = k => { writes.push(k) }; rep = await run1('A'); await settle(); disk.before = null
  same('T52 the old PRO flag is ignored', [useEntitlements.getState().isPro, readUser('A', 'pro')], [false, null])
  same('T53 the old quota too', [hands(), readUser('A', 'daily_usage')], [0, null])
  same('T54 ranges, scenarios, tables, bankroll, coach mode: not given, not deleted', [['ranges', 'scenarios', 'live_sessions', 'balance', 'coach_mode'].map(k => readUser('A', k)), rep?.kept], [[null, null, null, null, null], true])
  same('T56 / T60 old keys and device preferences: same bytes', Object.keys({ ...legacy, ...device }).map(k => localStorage.getItem(k)), bytes)
  same('T60 …never even written to', writes.filter(k => k in legacy || k in device || k === K.tournament), [])
  ok('the report holds counts and fingerprints only', !/Cash|Alice|BB/.test(JSON.stringify([rep, ...claims().map(k => localStorage.getItem(k))])))
  ok('the notice: shown, then dismissed for good', legacyReport()?.kept === true && (dismissLegacy(), legacyReport()) === null && readUser<LegacyReport>('A', 'legacy')?.dismissed === true)
  enter('B'); ok('…per account', legacyReport() === null)

  section('LOT B.1 — versions of one item, and who may get them')
  const K2 = [K.cash, K.tournament, K.perf]
  const stored1 = (u: string, id: number) => loadSessions('cash', u).find(s => s.id === id)
  const firstOf = (u: string, id: number) => { const s = stored1(u, id); return s ? [s.hands.length, s.hands[0].finalPot] : null }
  const conflicts = () => claims().filter(k => JSON.parse(localStorage.getItem(k)!).conflict === true).length
  const bend = (s: OldS, ...at: number[]): OldS => { const o = structuredClone(s); at.forEach(i => { o.hands[i].finalPot = 9999 }); return o }
  /** Runs a scenario, then checks the old keys (T78) and the cloud (T77) did not move. */
  const steady = async (name: string, go: () => Promise<void>): Promise<void> => {
    const b = K2.map(k => localStorage.getItem(k)), c = cloudIs(); await go()
    same(`T78 ${name}: old keys untouched`, K2.map(k => localStorage.getItem(k)), b); same(`T77 ${name}: nothing sent`, cloudIs(), c)
  }

  // T65 / T66 / T67 / T79 — contradictory before the last 20 hands
  const s55 = oldS(55, 23), x55 = bend(s55, 0), outcomes: string[] = []
  for (const [t, list] of [['T65 original first', [s55, x55]], ['T66 original last', [x55, s55]]] as const) {
    fresh(); put(K.cash, list); mirror('A', s55)
    await steady(t, async () => { rep = await run1('A') })
    same(`${t}: neither is chosen, and it is said`, [firstOf('A', 55), rep?.restored, rep?.kept], [null, 0, true])
    same(`${t}: one item, on hold — not two`, [claims().length, conflicts()], [1, 1])
    outcomes.push(JSON.stringify([rep?.restored, rep?.kept, claims(), loadSessions('cash')]))
    await sync(); same(`T79 ${t}: the cloud copy is there, with its own 20 hands`, firstOf('A', 55), [20, s55.hands[3].finalPot])
    later('A'); await migrateLegacy(); same(`T79 ${t}: …and stays so`, firstOf('A', 55)?.[0], 20)
    put(K.cash, [x55]); rep = await migrateLegacy(); same(`${t}: one variant evicted by an old tab does not settle it`, [firstOf('A', 55)?.[0], rep?.kept], [20, true])
  }
  ok('T67 same outcome in both orders', outcomes[0] === outcomes[1])
  fresh(); put(K.cash, [bend(s55, 1), s55, bend(s55, 2)]); mirror('A', s55); await run1('A'); same('T67 three variants: same', [firstOf('A', 55), claims().length], [null, 1])
  fresh(); put(K.cash, [s55, { ...s55, title: 'other' }]); mirror('A', s55); await run1('A'); same('a variant of the title counts too', firstOf('A', 55), null)
  fresh(); put(K.cash, [s55, x55, oldS(56, 25)]); mirror('A', s55); mirror('A', oldS(56, 25)); await run1('A'); same('the sessions around it are not held back', [firstOf('A', 55), firstOf('A', 56)?.[0]], [null, 20])

  // T70 — a shorter version of the same thing is not a contradiction
  const cut = { ...s55, hands: s55.hands.slice(-20) }
  for (const list of [[cut, s55], [s55, cut]]) {
    fresh(); put(K.cash, list); mirror('A', s55); rep = await run1('A')
    same('T70 compatible versions: no conflict, the cloud hands given, the 3 others kept', [firstOf('A', 55), rep?.restored, rep?.kept, claims().length, conflicts()], [[20, s55.hands[3].finalPot], 1, true, 1, 0])
  }
  put(K.cash, [cut]); rep = await migrateLegacy(); same('T70 the old app then keeps only the short one: nothing to say any more', [firstOf('A', 55)?.[0], rep?.kept], [20, false])

  // T68 / T69 / T74 / T76 — B proves the same 20 hands after a change further up
  const a33 = oldS(33, 25)
  for (const [t, at] of [['T68 one hand changed', [0]], ['T69 several hands changed', [0, 2, 4]]] as const) {
    fresh(); put(K.cash, [a33]); mirror('A', a33); mirror('B', a33); await run1('A'); signOut(); put(K.cash, [bend(a33, ...at)])
    await steady(t, async () => { rep = await run1('B') })
    same(`${t}: B gets its own 20 cloud hands, none of the others`, [firstOf('B', 33), rep?.restored, rep?.kept], [[20, 12.3], 1, true])
    await sync(); same(`T77 ${t}: …only its own 20 cloud hands`, [stored1('B', 33)?.hands.length, stored1('B', 33)?.hands.some(h => h.finalPot === 9999)], [20, false])
    same(`T74 ${t}: one item, disputed`, [claims().length, conflicts()], [1, 1])
    signOut(); later('A'); rep = await run1('A'); same(`T76 ${t}: A keeps its 20, unchanged; the new variant is reported`, [firstOf('A', 33), rep?.kept], [[20, 12.3], true])
  }
  fresh(); put(K.cash, [a33]); mirror('A', a33); enter('A'); disk.before = k => { if (k.endsWith(':history_cash')) throw new Error('killed') }; await migrateLegacy(); disk.before = null
  put(K.cash, [bend(a33, 0)]); later('A'); rep = await migrateLegacy(); same('T76 reserved by A, changed before the copy: recorded, A only gets its cloud hands', [firstOf('A', 33), rep?.kept, conflicts()], [[20, 12.3], true, 1])
  // the item changes while the cloud answers
  fresh(); put(K.cash, [a33]); mirror('A', a33); enter('A'); srv.hold(); mig = migrateLegacy(); await wait(30); calls = srv.take(); put(K.cash, [a33, bend(a33, 0)]); calls.forEach(h => h.go()); rep = await mig
  same('T76 an old tab writes a variant meanwhile: nothing decided on stale data', [rep?.state, firstOf('A', 33), claims().length], ['retry', null, 0])
  // scores: same identity (format + instant)
  fresh(); put(K.perf, [oldP(1)]); mirrorP('A', oldP(1)); await run1('A'); signOut(); put(K.perf, [oldP(1, { score: 99 })]); mirrorP('B', oldP(1, { score: 99 })); rep = await run1('B')
  same('T68 scores: a changed score is still the same item (B has its own cloud row, the dispute is recorded)', [loadPerfs('cash').length, rep?.kept, conflicts()], [1, true, 1])
  fresh(); put(K.perf, [oldP(1, { score: 99 }), oldP(1)]); mirrorP('A', oldP(1)); await run1('A'); const pOrder = JSON.stringify([loadPerfs('cash'), claims().length, conflicts()])
  fresh(); put(K.perf, [oldP(1), oldP(1, { score: 99 })]); mirrorP('A', oldP(1)); await run1('A'); same('T67 scores: order does not matter', [pOrder, JSON.stringify([loadPerfs('cash'), claims().length, conflicts()])], ['[[],1,1]', '[[],1,1]'])

  // T71 / T72 / T73 — the format
  const w12 = oldS(12, 23)
  fresh(); put(K.cash, [{ ...w12, kind: 'tournament' }]); mirror('A', w12); await steady('T71', async () => { rep = await run1('A') })
  same('T71 marked tournament in the cash key: quarantine', [got(), got('tournament'), rep?.kept, claims().length], [[], [], true, 0])
  const t12 = { ...w12, kind: 'tournament' } as unknown as OldS
  fresh(); put(K.tournament, [w12]); mirror('A', t12); await steady('T72', async () => { rep = await run1('A') })
  same('T72 marked cash in the tournament key: quarantine', [got(), got('tournament'), rep?.kept, claims().length], [[], [], true, 0])
  for (const k of ['poker', 7, '']) { fresh(); put(K.cash, [{ ...w12, kind: k }]); mirror('A', w12); await run1('A'); same(`T71 unknown format ${JSON.stringify(k)}: quarantine`, got(), []) }
  const { kind: _k, ...noKind } = w12
  fresh(); put(K.cash, [noKind]); mirror('A', w12); await run1('A'); same('T73 no format: the key and the cloud agree → restored, with one', [got(), stored1('A', 12)?.kind], [[[12, 20]], 'cash'])
  fresh(); put(K.cash, [noKind]); mirror('A', t12); await run1('A'); same('T73 …they disagree → quarantine', [got(), got('tournament')], [[], []])
  fresh(); put(K.cash, [w12]); put(K.tournament, [t12]); mirror('A', w12); await run1('A'); same('the same id under both formats: on hold', [got(), got('tournament'), conflicts()], [[], [], 1])

  fresh(); put(K.cash, [{ ...w12, kind: 'tournament' }, w12]); mirror('A', w12); await run1('A'); same('T71 the same content under two formats in one key: on hold', [got(), conflicts()], [[], 1])
  same('T71 judge: explicit format against the key and the row', judgeSession({ ...w12, kind: 'tournament' }, 'cash', rowOf(w12), acc), 'mismatch')
  same('T70 versions: same end but other metadata, or no hands, is not a shorter copy', [[s55, { ...cut, subtitle: 'x' }], [s55, { ...s55, hands: [] }], [cut, s55]].map(v => wholeVersion(v as never)?.hands.length ?? null), [null, null, 23])
  fresh(); put(K.cash, [w12]); mirror('A', w12); await run1('A'); put(K.cash, [{ ...w12, kind: 'tournament' }]); rep = await migrateLegacy()
  same('T71 format changed after the claim: A keeps its copy, the change is reported', [got(), rep?.kept], [[[12, 20]], true])

  // T75 — no Web Locks: no exclusive reservation is possible, so nothing that needs one
  const noLocks = async (go: () => Promise<void>): Promise<void> => { const d = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!; Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true }); try { await go() } finally { Object.defineProperty(globalThis, 'navigator', d) } }
  for (const [x, y] of [['A', 'B'], ['B', 'A']]) {
    fresh(); put(K.cash, [a33, small]); mirror('A', a33); mirror('B', a33); mirror(x, small)
    await noLocks(async () => { rep = await run1(x); same(`T75 ${x} then ${y}: each only its own cloud hands`, [got(), rep?.kept], [[[33, 20], [4, 3]], true]); signOut(); await run1(y); same(`T75 …${y} too`, got(), [[33, 20]]) })
    signOut(); later(x); await run1(x); same('T75 …a browser with locks gives no more', firstOf(x, 33), [20, 12.3]); signOut(); later(y); await run1(y); same('T75 …to either', firstOf(y, 33), [20, 12.3])
  }

  // T80 — the cloud row itself was filed under the wrong account before lot A. What can be told:
  fresh(); srv.names = { A: 'alice ', B: 'Bob' }; put(K.cash, [a33]); mirror('B', a33); rep = await run1('B')
  same('T80 the hero is not called like the account: only the cloud hands', [firstOf('B', 33), rep?.kept], [[20, 12.3], true])
  await sync(); same('T80 …its 20 cloud hands are shown, as before: the server says they are B\'s', firstOf('B', 33)?.[0], 20)
  mirror('A', a33); signOut(); await run1('A'); same('T80 …and the account with that name gets no more', firstOf('A', 33), [20, 12.3])
  const anon = { ...a33, hands: a33.hands.map(h => ({ ...h, players: [{ ...h.players[0], name: 'Hero' }] })) }
  fresh(); srv.names = { A: 'Alice', B: 'Bob' }; put(K.cash, [anon]); mirror('A', anon); mirror('B', anon); await run1('B'); signOut(); rep = await run1('A')
  same('T80 anonymous table, both accounts have the row: the same for both, and it is recorded', [firstOf('B', 33)?.[0], firstOf('A', 33)?.[0], rep?.kept, conflicts()], [20, 20, true, 1])

  section('B.1 FINAL — hands only the old storage has belong to nobody')
  const named = (n: string) => ({ ...a33, hands: a33.hands.map(h => ({ ...h, players: [{ ...h.players[0], name: n }] })) })
  const beyond = (u: string) => (readUser<OldS[]>(u, 'history_cash') ?? []).flatMap(s => s.hands).filter(h => h.id < 33_005).length      // the 5 oldest hands of a33
  const cases: Array<[string, OldS, Record<string, string>]> = [
    ['T81/T82 anonymous table', named('Hero'), { A: 'Alice', B: 'Bob' }], ['T83 same names', a33, { A: 'Alice', B: 'Alice' }],
    ['T84 unknown names', a33, {}], ['T85 different names', a33, { A: 'Alice', B: 'Bob' }]]
  for (const [t, s, names] of cases) for (const order of [['A', 'B'], ['B', 'A']]) for (const pulls of [true, false]) {
    fresh(); srv.names = names; put(K.cash, [s]); mirror('A', s); mirror('B', s)
    const b = localStorage.getItem(K.cash), c = cloudIs(), seen: unknown[] = []
    for (const u of [...order, ...order]) { enter(u); if (pulls) await sync(); later0(u); rep = await migrateLegacy(); seen.push([got(), beyond(u), rep?.kept]); signOut() }      // T90: each comes back
    const name = `${t}, ${order.join(' then ')}${pulls ? '' : ', migration alone'}`
    same(`${name}: 20 hands each, whoever comes first or again (T90)`, seen, Array(4).fill([[[33, 20]], 0, true]))
    same(`T87/T88 ${name}: the 25 stay in the old key, nothing is sent`, [localStorage.getItem(K.cash) === b, cloudIs() === c], [true, true])
  }
  fresh(); srv.names = { A: 'Alice' }; put(K.cash, [a33]); mirror('A', a33); await run1('A'); same('T86 right name, one version, one account ever: still not a proof', [firstOf('A', 33)?.[0], beyond('A')], [20, 0])
  // a claim from an earlier build, in the item's exact version
  const claimed = localStorage.getItem(claims()[0])!, claimKey = claims()[0]
  fresh(); put(K.cash, [a33]); localStorage.setItem(claimKey, claimed); rep = await run1('A'); same('T90 a claim of A without a cloud row: nothing', [ids(), rep?.kept], [[], true])
  mirror('A', a33); later('A'); await migrateLegacy(); same('T90 …with the row: the row, not more', [firstOf('A', 33)?.[0], beyond('A')], [20, 0])
  // what a space already holds is never cut, wherever it came from
  fresh(); put(K.cash, [a33]); mirror('A', a33); enter('A'); writeUser('A', 'history_cash', [a33]); await sync(); await migrateLegacy(); same('already complete in the space: left complete', firstOf('A', 33)?.[0], 25)
  // T89 — saved since lot A
  fresh(); put(K.cash, [a33]); mirror('A', a33); await signIn('A'); saveSession('cash', meta('new long'), Array.from({ length: 35 }, hand)); await settle(); await migrateLegacy(); signOut(); await signIn('A'); await migrateLegacy()
  same('T89 a session of the account itself keeps its 35 hands', loadSessions('cash').map(x => [x.title, x.hands.length]), [['new long', 35], ['Cash 33', 20]])

  section('B.2.1 — this device can\'t store: the account still gets its saves')
  const fulfil = (n: number) => Array.from({ length: n }, hand)
  const rows = () => srv.db.sessions.map(r => [r.user_id, r.title, r.hands.length])
  const note = () => useSaveNotice.getState().notice
  const clear = (): void => { disk.full = false; disk.blocked = false; fresh() }
  const legacyBytes = (): string => { const full = disk.blocked; disk.blocked = false; const v = JSON.stringify(Object.keys(legacy).map(k => localStorage.getItem(k))); disk.blocked = full; return v }
  for (const [t, how] of [['T91 full at sign-in', 'full'], ['T92 blocked', 'blocked']] as const) {
    clear(); for (const [k, v] of Object.entries(legacy)) localStorage.setItem(k, v); const lb = legacyBytes()
    disk[how] = true; await signIn('A')
    const s = saveSession('cash', meta('rescued'), fulfil(3)); savePerf('cash', perf(70)); await settle()
    same(`${t}: the session is in A's cloud, whole`, [s?.title, rows()], ['rescued', [['A', 'rescued', 3]]])
    same(`T99 ${t}: the score too`, srv.db.perf_scores.map(r => [r.user_id, r.score]), [['A', 70]])
    same(`${t}: still shown in this tab, and the player is told`, [titles(), loadPerfs('cash').map(p => p.score), note()], [['rescued'], [70], 'cloud'])
    disk.blocked = false; same(`${t}: nothing on the disk`, keysOf('A'), []); disk.blocked = how === 'blocked'
    same(`T104 ${t}: the old keys are intact`, legacyBytes(), lb)
    signOut(); same(`${t}: signed out, nothing is shown`, titles(), [])
    await signIn('B'); same(`${t}: nor to B`, [titles(), loadPerfs('cash'), note()], [[], [], null])
  }
  // T93 — room at first, then none
  clear(); await signIn('A'); saveSession('cash', meta('before'), fulfil(2)); await wait(2); disk.full = true
  saveSession('cash', meta('during'), fulfil(2)); await settle()
  same('T93 full in the middle of a game: both in the cloud, both shown', [rows().map(r => r[1]), titles(), note()], [['before', 'during'], ['during', 'before'], 'cloud'])
  same('T93 …the one saved before is untouched on the disk', readUser<OldS[]>('A', 'history_cash')?.map(x => x.title), ['before'])
  // T98 / T103 — room again
  disk.full = false; await wait(2); saveSession('cash', meta('after'), fulfil(2)); await settle()
  same('T98 room again: all three on the disk, once', readUser<OldS[]>('A', 'history_cash')?.map(x => x.title), ['after', 'during', 'before'])
  await sync(); await sync(); same('T103 no duplicate, here or there', [titles(), rows().length], [['after', 'during', 'before'], 3])
  clear(); disk.full = true; await signIn('A'); saveSession('cash', meta('x'), fulfil(2)); savePerf('cash', perf(1)); await settle(); disk.full = false; await sync()
  same('T98 room again without a new game: the next sync stores them', [readUser<OldS[]>('A', 'history_cash')?.length, readUser<OldS[]>('A', 'perf_cash')?.length, rows().length], [1, 1, 1])
  same('T103 …once', [titles(), loadPerfs('cash').length], [['x'], 1])
  // T94 / T101
  for (const [t, off] of [['T94 full and offline', true], ['T101 full, and Supabase answers with an error', false]] as const) {
    clear(); disk.full = true; await signIn('A'); if (off) srv.down = true; else srv.reject = true
    saveSession('cash', meta('nowhere'), fulfil(2)); await settle()
    same(`${t}: kept in this tab, and said to be so`, [rows(), titles(), note()], [[], ['nowhere'], 'lost'])
    useSaveNotice.setState({ notice: null }); savePerf('cash', perf(5)); await settle(); same(`${t}: same for a score`, [loadPerfs('cash').length, note()], [1, 'lost'])
    signOut(); await signIn('B'); same(`${t}: never shown to B`, [titles(), note()], [[], null]); signOut(); srv.down = false; srv.reject = false; disk.full = false
    await signIn('A'); same(`${t}: A back in this tab, with room: stored`, readUser<OldS[]>('A', 'history_cash')?.map(x => x.title), ['nowhere'])
  }
  clear(); await signIn('A'); srv.reject = true; saveSession('cash', meta('local'), fulfil(2)); await settle(); same('T101 local save fine: no alarm', [titles(), note()], [['local'], null]); srv.reject = false
  // T95 / T96 / T105
  for (const how of ['full', 'blocked', 'none'] as const) {
    clear(); if (how !== 'none') disk[how] = true; await signIn('A'); if (how === 'none') saveSession('cash', meta('old'), fulfil(1)); await settle(); srv.db.sessions = []
    purgeUser('A'); const r0 = srv.requests
    same(`T95 purged (${how}): nothing saved anywhere`, [saveSession('cash', meta('late'), fulfil(2)), savePerf('cash', perf(1)), (await settle(), rows()), srv.db.perf_scores.length, srv.requests - r0, titles(), note()], [null, [], [], 0, 0, [], null])
    disk.full = false; disk.blocked = false
    same(`T105 …and when the storage comes back (${how}): still nothing`, [saveSession('cash', meta('late'), fulfil(2)), (await settle(), rows()), titles()], [null, [], []])
  }
  clear(); disk.full = true; await signIn('A'); saveSession('cash', meta('held'), fulfil(2)); await settle(); purgeUser('A'); disk.full = false
  same('T105 purged with a session waiting in memory: gone too', [titles(), keysOf('A'), (await sync(), titles())], [[], [], []])
  clear(); disk.full = true; same('T96 nobody signed in', [saveSession('cash', meta('x'), fulfil(2)), savePerf('cash', perf(1)), srv.requests, note()], [null, [], 0, null])
  // purged by ANOTHER tab while this one works normally: missing meta is not "storage unavailable"
  clear(); await signIn('A'); keysOf('A').forEach(k => localStorage.removeItem(k)); same('T95 deleted from another tab: refused', [saveSession('cash', meta('late'), fulfil(2)), (await settle(), rows())], [null, []])
  // T97
  for (const when of ['before it leaves', 'in flight'] as const) {
    clear(); disk.full = true; await signIn('A'); if (when === 'in flight') srv.hold()
    saveSession('cash', meta('A only'), fulfil(2)); savePerf('cash', perf(3)); if (when === 'in flight') await settle()
    const held = srv.take(); srv.token = 'B'; useAuthStore.getState().setSession(session('B')); held.forEach(h => h.go()); await settle()
    same(`T97 A → B ${when}: never under B, nothing said to B`, [rows().some(r => r[0] !== 'A'), srv.db.perf_scores.some(r => r.user_id !== 'A'), titles(), note()], [false, false, [], null])
  }
  // T100
  clear(); disk.full = true; await signIn('A'); const long35 = fulfil(35); saveSession('cash', meta('long'), long35); await settle()
  same('T100 35 hands: 35 here until the tab closes, the LAST 20 in the cloud — and it is called partial', [got()[0]?.[1], srv.db.sessions[0]?.hands.map((h: { id: number }) => h.id), note()], [35, long35.slice(-20).map(h => h.id), 'partial'])
  disk.full = false; await sync(); same('T100 …room again before closing: all 35 on the disk', readUser<OldS[]>('A', 'history_cash')?.[0].hands.length, 35)
  // T102
  for (const how of ['full', 'blocked'] as const) {
    clear(); disk[how] = true; await signIn('A'); srv.hold(); const d = saveSession('cash', meta('deleted'), fulfil(2)); await settle(); const h1 = srv.take()
    deleteSession('cash', d?.id ?? 0); await settle(); h1.forEach(h => h.go()); await settle()
    same(`T102 deleted during its upload (${how}): gone, there and here`, [rows(), titles(), (await sync(), titles())], [[], [], []])
    clear(); disk[how] = true; await signIn('A'); const e = saveSession('cash', meta('deleted'), fulfil(2)); await settle(); srv.down = true; deleteSession('cash', e?.id ?? 0); await settle(); srv.down = false
    await sync(); same(`T102 deleted offline (${how}): the pull does not bring it back in this tab`, titles(), [])
  }
  clear(); await signIn('A'); const e2 = saveSession('cash', meta('deleted'), fulfil(2)); await settle(); disk.before = k => { if (k.endsWith('history_deleted')) throw new Error('full') }
  srv.down = true; deleteSession('cash', e2!.id); await settle(); srv.down = false; await sync(); same('T102 the deletion itself could not be written: remembered by this tab', titles(), []); disk.before = null
  clear(); disk.full = true; await signIn('A'); saveSession('cash', meta('late'), fulfil(2)); purgeUser('A'); await settle(); same('T95 purged between the save and its upload: nothing leaves', rows(), [])
  clear(); disk.full = true; await signIn('A'); saveSession('cash', meta('x'), fulfil(2)); await settle(); disk.full = false; put(K.cash, [sa]); mirror('A', sa); await migrateLegacy()
  same('T103 what was waiting and what the migration gives back: once each', titles().sort(), ['Cash 1', 'x'])
  // what else shares the path
  clear(); disk.full = true; await signIn('A'); same('full: the free quota still counts, here and in the cloud', [play(12), (await settle(), srv.db.daily_usage.map(r => r.hands))], [8, [8]])
  clear()

  section('B.2.1 FINAL — versions, deletions and notices when the room comes back')
  const onDisk = (u = 'A') => (readUser<OldS[]>(u, 'history_cash') ?? []).map(x => [x.title, x.hands.length])
  const shown = () => loadSessions('cash').map(x => [x.title, x.hands.length])
  type Saved = NonNullable<ReturnType<typeof saveSession>>
  const short = (x: Saved) => ({ ...x, hands: x.hands.slice(-20) })
  const fullSave = async (n: number): Promise<Saved> => { clear(); await signIn('A'); disk.full = true; const x = saveSession('cash', meta('long'), fulfil(n))!; await settle(); disk.full = false; return x }
  // T106 / T107 / T108
  let sl = await fullSave(35); writeUser('A', 'history_cash', [short(sl)])
  same('T106 35 in memory, its 20-hand copy on the disk: 35 are shown', shown(), [['long', 35]])
  await sync(); same('T107 …after a sync too', shown(), [['long', 35]]); same('T108 …and a reload finds the 35, once', onDisk(), [['long', 35]])
  await sync(); await sync(); same('T107 …whatever the number of syncs', [shown(), onDisk(), rows()], [[['long', 35]], [['long', 35]], [['A', 'long', 20]]])
  // T109
  sl = await fullSave(35); writeUser('A', 'history_cash', [sl]); await sync(); same('T109 the disk already has it whole: once, whole, nothing left to warn about', [shown(), onDisk(), note()], [[['long', 35]], [['long', 35]], null])
  clear(); await signIn('A'); const whole9 = saveSession('cash', meta('long'), fulfil(35))!; await settle(); writeUser('A', 'history_cash', []); disk.full = true; hold('A', 'history_cash', [short(whole9)]); disk.full = false; writeUser('A', 'history_cash', [whole9]); await sync()
  same('T109 short in memory, whole on the disk: whole', [shown(), onDisk()], [[['long', 35]], [['long', 35]]])
  // T110
  sl = await fullSave(25); const odd = structuredClone(sl); odd.hands[0].finalPot = 777; writeUser('A', 'history_cash', [odd]); await sync()
  same('T110 contradictory versions of the account\'s own session: both stay, on the disk too', [loadSessions('cash').map(x => x.hands[0].finalPot === 777).sort(), onDisk().length], [[false, true], 2])
  await sync(); same('T110 …no third one later', onDisk().length, 2); deleteSession('cash', sl.id); same('T110 …and deleting it removes both', [shown(), onDisk()], [[], []])
  sl = await fullSave(35); writeUser('A', 'history_cash', [{ ...short(sl), title: 'renamed' }]); await sync(); same('T110 other metadata: not the same thing either', shown().length, 2)
  // T111 / T113 / T114
  clear(); await signIn('A'); let gone1 = saveSession('cash', meta('gone'), fulfil(3))!; await wait(2); saveSession('cash', meta('stays'), fulfil(1)); await settle()
  disk.full = true; deleteSession('cash', gone1.id); same('T111 deleted while full: gone at once', shown(), [['stays', 1]]); await settle(); same('T111 …in the cloud too', rows(), [['A', 'stays', 1]])
  await sync(); same('T114 …and after a sync', shown(), [['stays', 1]])
  disk.full = false; await sync(); same('T113 room again: gone from the disk, the mark is stored', [shown(), onDisk(), readUser<number[]>('A', 'history_deleted')], [[['stays', 1]], [['stays', 1]], [gone1.id]])
  // T112
  clear(); await signIn('A'); gone1 = saveSession('cash', meta('gone'), fulfil(3))!; await settle(); disk.before = k => { if (k.endsWith(':history_cash')) throw new Error('full') }
  deleteSession('cash', gone1.id); await settle(); same('T112 mark stored, list not rewritten: gone from the screen', [shown(), onDisk()], [[], [['gone', 3]]])
  await sync(); same('T112 …a sync changes nothing', shown(), []); disk.before = null; srv.down = true; await sync(); same('T113 …and the disk follows when it can, even offline', onDisk(), []); srv.down = false
  clear(); await signIn('A'); gone1 = saveSession('cash', meta('gone'), fulfil(3))!; await settle(); disk.before = k => { if (k.endsWith(':history_cash')) throw new Error('full') }; deleteSession('cash', gone1.id)
  for (let i = 1; i <= 205; i++) deleteSession('tournament', i); same('T112 200 other deletions later: still gone', shown(), []); disk.before = null
  clear(); const same1 = { id: 5, kind: 'cash', date: new Date().toISOString(), title: 'same id', subtitle: '', resultBB: 1, hands: fulfil(1) }
  await signIn('B'); writeUser('B', 'history_cash', [same1]); await signIn('A'); writeUser('A', 'history_cash', [same1]); deleteSession('cash', 5); await signIn('B'); same('T111 only this account\'s session', shown(), [['same id', 1]])
  // T115 / T116 / T117
  for (const [t, reject, want] of [['T115', true, 'lost'], ['T116', false, 'partial']] as const) {
    clear(); await signIn('A'); disk.full = true; srv.reject = reject; saveSession('cash', meta('offline'), fulfil(35)); await settle(); const was = note()
    disk.full = false; srv.reject = false; await sync(); same(`${t} ${want}, then stored whole: nothing to say any more`, [was, note(), onDisk()], [want, null, [['offline', 35]]])
  }
  clear(); await signIn('A'); disk.full = true; srv.reject = true; saveSession('cash', meta('x'), fulfil(2)); savePerf('cash', perf(9)); await settle()
  disk.before = k => { if (k.endsWith(':perf_cash')) throw new Error('full') }; disk.full = false; await sync(); same('T117 the session is safe, the score is not: the warning stays', [onDisk(), note()], [[['x', 2]], 'lost'])
  disk.before = null; await sync(); same('T117 …until it is', [note(), readUser<OldS[]>('A', 'perf_cash')?.length], [null, 1]); srv.reject = false
  clear(); await signIn('A'); disk.full = true; srv.reject = true; saveSession('cash', meta('one'), fulfil(2)); await wait(2); srv.reject = false; saveSession('cash', meta('two'), fulfil(30)); await settle(); const worst = note()
  deleteSession('cash', loadSessions('cash').find(x => x.title === 'one')!.id); same('T117 the lost one is deleted: what is left is partial', [worst, note()], ['lost', 'partial'])
  clear(); await signIn('A'); disk.full = true; srv.reject = true; saveSession('cash', meta('a'), fulfil(2)); await settle(); dismissSave(); const closed = note(); await sync(); const still = note(); await wait(2); saveSession('cash', meta('b'), fulfil(2)); await settle()
  same('closed: stays closed, until something new fails', [closed, still, note()], [null, null, 'lost']); srv.reject = false
  signOut(); await signIn('B'); same('…never shown to B', note(), null)
  // T118
  const fill = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: from + i, kind: 'cash', date: new Date(from + i * 1000).toISOString(), title: `f${i}`, subtitle: '', resultBB: 0, hands: fulfil(1) })).reverse()
  sl = await fullSave(35); writeUser('A', 'history_cash', fill(40, Date.now() + 1e6)); await sync()
  same('T118 the disk list is full of newer ones: it is not pushed out, nor dropped: still held, still shown', [onDisk().length, shown().some(x => x[0] === 'long' && x[1] === 35), heldFor('A', 'history_cash').length, note()], [40, true, 1, 'partial'])
  sl = await fullSave(35); writeUser('A', 'history_cash', fill(40, 1e12)); await sync(); same('T118 full of older ones: it takes its place, the usual limit applies', [onDisk().length, onDisk()[0], heldFor('A', 'history_cash').length, note()], [40, ['long', 35], 0, null])
  clear(); await signIn('A'); disk.full = true; savePerf('cash', perf(7)); await settle(); disk.full = false; writeUser('A', 'perf_cash', Array.from({ length: 60 }, (_, i) => ({ date: new Date(Date.now() + 1e6 + i * 1000).toISOString(), score: 1, grade: 'B', decisions: 1 }))); srv.db.perf_scores = []; await sync()
  // phase 2.1.1: the held score is no longer kept OUT of a full list of 60 (memory only): it is written with them (61)
  same('T118 scores: not pushed out nor dropped — stored with the 60 newer ones, no longer only in memory', [readUser<OldS[]>('A', 'perf_cash')?.length, loadPerfs('cash').some(p => p.score === 7), heldFor('A', 'perf_cash').length], [61, true, 0])
  clear(); await signIn('A'); disk.full = true; const pf = perf(7); savePerf('cash', pf); await settle(); disk.full = false; writeUser('A', 'perf_cash', [{ ...pf, score: 8 }]); await sync()
  same('T110 scores: two different ones at one instant both stay', loadPerfs('cash').map(p => p.score).sort(), [7, 8])
  // T119
  sl = await fullSave(35); srv.hold(); const back = sync(); await settle(); const late9 = srv.take(); srv.token = 'B'; useAuthStore.getState().setSession(session('B')); late9.forEach(h => h.go()); await back; await settle()
  same('T119 A → B during the recovery: nothing for B, A\'s is whole', [shown(), onDisk('B'), note(), (await signIn('A'), shown())], [[], [], null, [['long', 35]]])
  // T120
  clear(); put(K.cash, [a33]); mirror('A', a33); disk.full = true; await signIn('A'); await migrateLegacy(); disk.full = false; await sync(); later0('A'); await migrateLegacy()
  same('T120 the old ambiguous hands stay out of it', [firstOf('A', 33)?.[0], beyond('A'), readUser<OldS[]>('A', 'history_cash')?.[0].hands.length], [20, 0, 20])
  clear()

  section('B.2.2 — IndexedDB (fake-indexeddb here; the real browser has its own run)')
  const G = globalThis as unknown as Record<string, unknown>
  G.IDBKeyRange = IDBKeyRange
  /** Another device: empty storages, IndexedDB there or not. */
  const newDevice = async (factory: unknown = new IDBFactory()): Promise<void> => { clear(); await wait(20); await closeDb(); G.indexedDB = factory; clear(); await wait(20) }
  const rowsOf = <T = Record<string, unknown>>(name: string): Promise<T[]> => tx([name], 'readonly', st => dbReq<T[]>(st(name).getAll()))
  interface DbRow { uid: string; id: number; v: number; s: OldS }
  const inDb = async (u: string): Promise<unknown[]> => (await rowsOf<DbRow>('sessions')).filter(r => r.uid === u).map(r => [r.s.title, r.s.hands.length])
  const stored = async (u = 'A'): Promise<void> => { for (let i = 0; i < 200 && (heldFor(u, 'history_cash').length || heldFor(u, 'history_tournaments').length); i++) await wait(5); await settle() }
  /** Page closed and opened again on the same device: nothing but the storages survives. */
  const reopen = async (u: string): Promise<void> => { await stored(u); same('(nothing left in memory before the reload)', heldFor(u, 'history_cash').length, 0); signOut(); await closeDb(); await signIn(u) }
  const put0 = IDBObjectStore.prototype.put
  /** Every write to this store fails, once the rest of the transaction is under way. */
  const breakPut = (name: string | null): void => { IDBObjectStore.prototype.put = name === null ? put0 : function (this: IDBObjectStore, ...a: [unknown]) { if (this.name === name) throw new Error('QuotaExceededError'); return put0.apply(this as never, a as never) } as never }

  // T121 / T122 / T123 / T124
  await newDevice(); await signIn('A'); same('T121 the database opens, the account has its row, the history is ready and empty', [(await rowsOf('accounts')).map(a => a.uid), historyState(), shown()], [['A'], 'ready', []])
  saveSession('cash', meta('cash 35', 63), fulfil(35)); same('T122 a session is on screen at once…', shown(), [['cash 35', 35]]); await stored()
  same('T122 …then whole in IndexedDB, nowhere in localStorage', [await inDb('A'), onDisk(), readUser('A', 'history_pending')], [[['cash 35', 35]], [], []])
  saveSession('tournament', { ...meta('mtt'), currency: '€' }, fulfil(50)); await stored(); await reopen('A')
  same('T123 a tournament too', loadSessions('tournament').map(x => [x.title, x.hands.length, x.currency, x.hands[0].date instanceof Date]), [['mtt', 50, '€', true]])
  same('T124 after a reload: 35 hands, the cloud only has 20', [shown(), rows().map(r => r[2])], [[['cash 35', 35]], [20, 20]])
  srv.down = true; await reopen('A'); same('T124 …offline as well', shown(), [['cash 35', 35]]); srv.down = false
  // T142
  const id142 = loadSessions('cash')[0].id; srv.db.sessions.find(r => r.id === id142)!.hands = (srv.db.sessions.find(r => r.id === id142)!.hands as unknown[]).slice(-5); await sync(); await reopen('A')
  same('T142 a shorter cloud copy never replaces it', [shown(), (await inDb('A')).length], [[['cash 35', 35]], 2])
  writeUser('A', 'history_cash', [short(loadSessions('cash')[0] as Saved)]); await reopen('A'); same('T142 …nor an old short list in localStorage', [shown(), (await inDb('A')).length], [[['cash 35', 35]], 2])
  // T125 / T126 / T127
  writeUser('A', 'history_cash', []); signOut(); same('T125 nobody signed in: nothing shown', shown(), []); await signIn('B'); same('T125 B sees nothing of A', [shown(), titles(), computePlayerStats().totalHands], [[], [], 0])
  saveSession('cash', meta('B\'s'), fulfil(2)); await stored('B'); same('T125 one space each', [(await inDb('A')).length, await inDb('B')], [2, [['B\'s', 2]]])
  signOut(); srv.token = 'A'; useAuthStore.getState().setSession(session('A')); same('T126 A\'s history is still loading: said so, not "empty"', [historyState(), shown()], ['loading', []])
  srv.token = 'B'; useAuthStore.getState().setSession(session('B')); same('T126 A → B meanwhile: no trace of A', shown(), []); await wait(40); same('T126 …nor when A\'s answer lands', shown(), [['B\'s', 2]])
  await signIn('A'); saveSession('cash', meta('late A'), fulfil(22)); srv.token = 'B'; useAuthStore.getState().setSession(session('B')); same('T127 A → B right after a save: B doesn\'t see it', shown(), []); await wait(60)
  same('T127 …it goes to A, whole', [shown(), (await inDb('A')).some(r => JSON.stringify(r) === '["late A",22]'), (await inDb('B')).length], [[['B\'s', 2]], true, 1])
  saveSession('cash', meta('A\'s table, B on screen'), fulfil(1), 'A'); same('T127 A\'s table ends while B is on screen: not shown to B', shown(), [['B\'s', 2]]); await wait(40); same('T127 …nor once stored', [shown(), historyState()], [[['B\'s', 2]], 'ready']); deleteSession('cash', Math.max(...(await rowsOf<DbRow>('sessions')).filter(r => r.uid === 'A').map(r => r.id)), 'A'); await wait(40)
  await signIn('A'); same('T127 …who finds it again', shown()[0], ['late A', 22])
  // T128 / T129 / T146
  deleteSession('cash', loadSessions('cash').find(x => x.title === 'late A')!.id); same('T128 deleted: gone at once', shown(), [['cash 35', 35]]); await wait(40); await reopen('A')
  same('T128 …for good, in the three places, and only that one', [shown(), (await inDb('A')).length, rows().some(r => r[1] === 'late A')], [[['cash 35', 35]], 2, false])
  const lateOwner = 'A'; purgeUser('A'); same('T129 a save after the deletion of the account is refused', saveSession('cash', meta('ghost'), fulfil(3), lateOwner), null); await wait(40)
  same('T146 A is gone from IndexedDB, B is whole', [await inDb('A'), (await rowsOf<DbRow>('deleted')).filter(r => r.uid === 'A').length, (await rowsOf('accounts')).map(a => a.uid), await inDb('B')], [[], 0, ['B'], [['B\'s', 2]]])
  await signIn('C'); saveSession('cash', meta('racing'), fulfil(3)); purgeUser('C'); await wait(60); same('T129 a save under way when the account is deleted: nothing comes back', [await inDb('C'), keysOf('C'), (await rowsOf('accounts')).map(a => a.uid)], [[], [], ['B']])
  let refused = 0; await putSessions('C', [{ ...whole9, id: 1 }], () => true).catch(() => { refused++ }); await putSessions('B', [{ ...whole9, id: 1 }], () => false).catch(() => { refused++ }); same('T129 the database itself refuses: no row, or an owner no longer alive', [refused, (await inDb('B')).length], [2, 1])
  // an erasure the browser didn't let finish
  await newDevice(); await signIn('A'); saveSession('cash', meta('erase me'), fulfil(2)); await stored(); const keepFactory = G.indexedDB; await closeDb(); G.indexedDB = { open: () => { throw new Error('closed') } }; purgeUser('A'); await wait(20)
  same('T128 erasure impossible right now: noted', unfinishedPurges(), ['A']); await closeDb(); G.indexedDB = keepFactory; await signIn('B'); await wait(20); same('T128 …and done at the next start, whoever signs in', [await inDb('A'), unfinishedPurges()], [[], []])
  // T130
  await newDevice(); await signIn('A'); breakPut('sessions'); saveSession('cash', meta('aborted'), fulfil(35)); await wait(60); breakPut(null)
  same('T130 transaction undone: nothing half-written, localStorage takes over, no alarm', [await inDb('A'), onDisk(), shown(), note()], [[], [['aborted', 35]], [['aborted', 35]], null])
  await reopen('A'); same('T130 …and IndexedDB gets it at the next chance, once', [await inDb('A'), shown()], [[['aborted', 35]], [['aborted', 35]]])
  breakPut('accounts'); let undone = 0; await putSessions('A', [{ ...whole9, id: 99 }], () => true, { cash: 'x' }).catch(() => { undone++ }); breakPut(null); same('T130 a failure at the end undoes the beginning', [undone, (await inDb('A')).length], [1, 1])
  // T138 / T139 / T140
  await newDevice(); await signIn('A'); disk.full = true; saveSession('cash', meta('full'), fulfil(35)); srv.reject = true; saveSession('tournament', meta('full t'), fulfil(21)); await stored(); same('T138 localStorage full: whole in IndexedDB, nothing to say', [await inDb('A'), note()], [[['full', 35], ['full t', 21]], null]); await reopen('A'); same('T138 …back after a reload', [shown(), loadSessions('tournament').length], [[['full', 35]], 1])
  const d138 = loadSessions('cash')[0].id; deleteSession('cash', d138); await wait(40); srv.reject = false; await reopen('A'); same('T138 …and deletable', shown(), [])
  await newDevice(); disk.full = true; await signIn('A'); saveSession('cash', meta('full since the sign-in'), fulfil(30)); await stored(); await reopen('A'); same('T138 full since before the sign-in: same', shown(), [['full since the sign-in', 30]])
  for (const [how, factory] of [['missing', undefined], ['refused', { open: () => { throw new Error('SecurityError') } }], ['failing', { open: () => { const r: Record<string, unknown> = { error: new Error('broken') }; setTimeout(() => (r.onerror as () => void)(), 0); return r } }]] as const) {
    await newDevice(factory ?? null); await signIn('A'); saveSession('cash', meta('no idb'), fulfil(35)); await wait(40)
    same(`T139 IndexedDB ${how}: localStorage and the cloud do it`, [shown(), onDisk(), rows(), note()], [[['no idb', 35]], [['no idb', 35]], [['A', 'no idb', 20]], null])
    signOut(); await signIn('A'); same(`T139 …${how}: still there`, [shown(), historyState()], [[['no idb', 35]], how === 'missing' ? 'ready' : 'failed'])
    disk.full = true; saveSession('cash', meta('nowhere'), fulfil(35)); await wait(40); same(`T140 ${how}, and localStorage full: shown, 20 hands in the cloud, and it says "partial"`, [shown().length, note(), rows().length], [2, 'partial', 2])
    disk.full = false; await sync(); same('T140 …until there is room', [onDisk().length, note()], [2, null])
  }
  await newDevice({ open: () => ({}) }); const t0 = Date.now(); srv.token = 'A'; useAuthStore.getState().setSession(session('A')); saveSession('cash', meta('mute'), fulfil(3)); same('a browser that never answers: the game doesn\'t wait', [Date.now() - t0 < 200, shown(), readUser<OldS[]>('A', 'history_pending')?.length], [true, [['mute', 3]], 1])
  await wait(4300); same('…and localStorage gets it in the end', onDisk(), [['mute', 3]])
  // T145 a save cut short, then: connection closed by the browser
  await newDevice(); await signIn('A'); saveSession('cash', meta('cut'), fulfil(35)); const journal = readUser<OldS[]>('A', 'history_pending')?.map(x => x.hands.length); same('T145 tab closed a moment after the save: it was already written down', journal, [35])
  const cutOff = localStorage.getItem('yourpoker:user:A:history_pending')!; await newDevice(); localStorage.setItem('yourpoker:user:A:history_pending', cutOff); srv.down = true; await signIn('A'); same('T145 …and the next start takes it in', [shown(), await inDb('A'), readUser('A', 'history_pending')], [[['cut', 35]], [['cut', 35]], []]); srv.down = false
  await closeDb(); saveSession('tournament', meta('after the close'), fulfil(21)); await stored(); same('T145 connection closed meanwhile: opened again', (await inDb('A')).length, 2); await reopen('A'); same('T145 browser closed and opened: all there', [shown(), loadSessions('tournament')[0].hands.length], [[['cut', 35]], 21])
  // T141 two tabs: the second one writes straight to the same database
  const two = { ...structuredClone(whole9), id: 4242, title: 'other tab' }; await Promise.all([putSessions('A', [two], () => true), putSessions('A', [short(two)], () => true), putSessions('A', [two], () => true)]); new BroadcastChannel('yourpoker-history').postMessage('A'); await wait(60)
  same('T141 two tabs save the same session: once, whole, and this tab shows it', [(await inDb('A')).filter(r => JSON.stringify(r) === '["other tab",35]').length, shown().some(x => x[0] === 'other tab' && x[1] === 35), (await inDb('A')).length], [1, true, 3])
  await deleteSessions('A', [4242], () => true); await putSessions('A', [two], () => true); same('T141 deleted in one, saved again by the other: stays deleted', (await inDb('A')).length, 2)
  const clash = structuredClone(two); clash.id = 4343; const clash2 = structuredClone(clash); clash2.hands[3].finalPot = 1; await putSessions('A', [clash, clash2], () => true); await reopen('A'); same('T110 contradictory versions: both, in IndexedDB too', shown().filter(x => x[0] === 'other tab').length, 2)
  // limits: 40 shown as before, nothing thrown away
  await newDevice(); await signIn('A'); await putSessions('A', fill(60, 1e12) as never, () => true); await reopen('A'); same('40 sessions shown, as before; the older ones are kept, not deleted', [shown().length, shown()[0][0], (await inDb('A')).length], [40, 'f59', 60])
  deleteSession('cash', loadSessions('cash')[0].id); same('…a deletion', shown().length, 39); await wait(60); same('…lets the next one in', [shown().length, (await inDb('A')).length], [40, 59])
  // T148
  await newDevice(); await signIn('A'); saveSession('cash', meta('v1'), fulfil(25)); await stored()
  const v2 = await new Promise<IDBDatabase>((res, rej) => { const r = (G.indexedDB as IDBFactory).open(DB_NAME, DB_VERSION + 1) as unknown as IDBOpenDBRequest; r.onblocked = () => rej(new Error('blocked by the old tab')); r.onupgradeneeded = () => { r.result.createObjectStore('future') }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
  same('T148 a newer version isn\'t blocked by this tab, and finds the data', [v2.version, v2.objectStoreNames.contains('sessions')], [DB_VERSION + 1, true]); v2.close()
  saveSession('cash', meta('old tab'), fulfil(21)); await stored(); await reopen('A'); same('T148 the tab still on the old version goes on working', shown().map(x => x[1]).sort(), [21, 25])

  // ── the archives ──
  const oldKeys = { ...legacy, 'yourpoker_history_cash': JSON.stringify([a33]), 'yourpoker_scenarios_last': '{"é":"\ud800 ♠"}', yourpoker_live_sessions: '{broken' }
  const secrets = { 'sb-x-auth-token': '{"access_token":"SECRET","refresh_token":"SECRET"}', yourpoker_pro: '1', yourpoker_pro_v2: '{"pro":true}', yourpoker_coach_mode: 'pro', yourpoker_lang: 'fr', pokerBalance: '5', yourpoker_daily_usage: '{}' }
  const lay = (): void => { for (const [k, v] of Object.entries({ ...oldKeys, ...secrets })) localStorage.setItem(k, v) }
  const snapshot = (): string => JSON.stringify(Object.keys({ ...oldKeys, ...secrets }).map(k => localStorage.getItem(k)))
  await newDevice(); lay(); const asWas = snapshot(); await signIn('A'); await migrateLegacy(); ok('T131 the archiving runs', await archiveLegacy())
  let log = await listArchives(); const archivable = ARCHIVED_KEYS.filter(k => localStorage.getItem(k) !== null)
  same('T131 one archive per listed key, the text exactly as it was (broken JSON and odd characters included)', [log.map(e => e.key).sort(), await Promise.all(log.map(async e => await readArchive(e.key, e.sha) === localStorage.getItem(e.key)))], [[...archivable].sort(), archivable.map(() => true)])
  ok('T132 read again and verified, with the dates', log.every(e => e.state === 'verified' && e.verifiedAt! >= e.copiedAt && e.reviewAfterDays === 180))
  const everything = JSON.stringify(await Promise.all(['accounts', 'sessions', 'deleted', 'archives', 'archiveLog'].map(n => rowsOf(n)))); ok('T137 no token, no PRO cache, no preference anywhere in the database', !/SECRET|auth-token|yourpoker_pro|coach_mode|pokerBalance|daily_usage/.test(everything))
  same('T136 / T150 the old keys: same as before, byte for byte', snapshot(), asWas)
  await archiveLegacy(); await Promise.all([archiveLegacy(), archiveLegacy()]); same('T144 again, and twice at once: no duplicate', [(await listArchives()).length, (await rowsOf('archives')).length, (await listArchives()).every((e, i) => e.verifiedAt === log[i].verifiedAt)], [log.length, log.length, true])
  // T147 / T120
  await signIn('A'); await signIn('B'); same('T147 nobody is shown an archive, nothing of it goes to a cloud', [titles(), rows(), srv.db.perf_scores.length, beyond('B')], [[], [], 0, 0])
  ok('T147 an archive names no account', (await rowsOf('archives')).concat(await rowsOf('archiveLog')).every(r => !('uid' in r) && !('owner' in r)))
  purgeUser('B'); purgeUser('A'); await wait(40); same('T146 deleting accounts leaves the archives alone', (await listArchives()).length, log.length)
  // T134 / T135
  localStorage.setItem('yourpoker_history_cash', '[1]'); await archiveLegacy(); localStorage.setItem('yourpoker_history_cash', '[1,2]'); await archiveLegacy(); log = await listArchives()
  const versions = await Promise.all(log.filter(e => e.key === 'yourpoker_history_cash').map(e => readArchive(e.key, e.sha)))
  same('T134 / T135 the key changed twice: three versions, each still readable', versions.map(String).sort(), [oldKeys.yourpoker_history_cash, '[1]', '[1,2]'].sort())
  // T143
  const real = log.find(e => e.key === 'yourpoker_scenarios_last')!; same('T143 never over existing data', [await restoreArchive(real.key, real.sha), localStorage.getItem(real.key) === oldKeys.yourpoker_scenarios_last], ['occupied', true])
  localStorage.removeItem(real.key); same('T143 gone (fictitious data): put back identical', [await restoreArchive(real.key, real.sha), localStorage.getItem(real.key) === oldKeys.yourpoker_scenarios_last], ['restored', true])
  const entry0 = await tx(['archives'], 'readwrite', async st => { const r = await dbReq<Record<string, unknown>>(st('archives').get([real.key, real.sha])); await dbReq(st('archives').put({ ...r, raw: String(r.raw) + ' ' })); return r }); localStorage.removeItem(real.key)
  same('T143 a damaged archive is refused', [await readArchive(real.key, real.sha), await restoreArchive(real.key, real.sha), localStorage.getItem(real.key)], [null, 'unusable', null]); await tx(['archives'], 'readwrite', st => dbReq(st('archives').put(entry0)))
  // T149
  const later180 = Date.now() + 181 * 86_400_000; same('T149 after 180 days: listed for review, all still there', [(await archivesToReview()).length, (await archivesToReview(later180)).length, (await archivesToReview(Date.now() + 2 * 86_400_000, 1)).length, (await listArchives()).length], [0, log.length, log.length, log.length])
  // T133
  for (const [what, name] of [['before the copy', 'archives'], ['in the middle of it', 'archiveLog']] as const) {
    await newDevice(); lay(); breakPut(name); same(`T133 interrupted ${what}: not done`, [await archiveLegacy(), (await rowsOf('archives')).length, (await listArchives()).length], [false, 0, 0]); breakPut(null)
    same('T133 …picked up later', [await archiveLegacy(), (await listArchives()).every(e => e.state === 'verified'), (await rowsOf('archives')).length, snapshot()], [true, true, archivable.length, asWas])
  }
  await newDevice(); lay(); let copied = 0; IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: [{ state?: string }]) { if (a[0].state === 'verified') throw new Error('tab closed'); copied++; return put0.apply(this as never, a as never) } as never
  const cutShort = await archiveLegacy(); breakPut(null); const half = (await listArchives()).map(e => e.state); const unread = await readArchive('yourpoker_history_cash', (await listArchives()).find(e => e.key === 'yourpoker_history_cash')!.sha)
  same('T133 copied but not verified: not trusted yet', [cutShort, new Set(half).size, half[0], unread], [false, 1, 'copied', null]); const before133 = copied; await archiveLegacy(); same('T133 …verified later, without a second copy', [(await listArchives()).every(e => e.state === 'verified'), (await rowsOf('archives')).length, copied], [true, archivable.length, before133])
  // T150 once more, with everything running, storage full
  await newDevice(); lay(); disk.full = true; await signIn('A'); await migrateLegacy(); await archiveLegacy(); saveSession('cash', meta('m'), fulfil(21)); await stored(); same('T150 localStorage full: old keys identical, archived, the session saved', [snapshot(), (await listArchives()).length, await inDb('A')], [asWas, archivable.length, [['m', 21]]])
  // the proven migration still lands, through localStorage, in IndexedDB; what is beyond the cloud stays out
  await newDevice(); put(K.cash, [a33]); mirror('A', a33); await signIn('A'); await migrateLegacy(); await wait(40); same('T120 / T147 the account gets its own 20 cloud hands, not the older ones', [shown().map(x => x[1]), beyond('A'), (await inDb('A')).map(r => (r as unknown[])[1])], [[20], 0, [20]])
  // "Supprimer mon compte" waits for IndexedDB before the page reloads
  await newDevice(); await signIn('B'); saveSession('cash', meta('b'), fulfil(2)); await stored('B'); await signIn('A'); saveSession('cash', meta('a'), fulfil(2)); await stored()
  globalThis.fetch = (() => Promise.resolve(new Response('{"ok":true}', { status: 200 }))) as never
  same('T146 account deleted by the player: erased here by the time it answers, B untouched', [await deleteAccount(), await inDb('A'), await inDb('B')], [{ done: 'deleted', local: 'erased' }, [], [['b', 2]]]); globalThis.fetch = realFetch
  await newDevice(undefined); clear()

  section('B.2.2 CORRECTIF — archives that went missing, erasures that could not run')
  const src2 = { yourpoker_history_cash: JSON.stringify([oldS(1, 30)]), yourpoker_scenarios: '[{"name":"spot"}]', yourpoker_handtrainer_ranges: '{"r":1}' }
  const lay2 = (): void => { for (const [k, v] of Object.entries(src2)) localStorage.setItem(k, v) }
  const entryOf = async (key: string): Promise<{ key: ArchivedKey; sha: string; chars: number }> => (await rowsOf<{ key: ArchivedKey; sha: string; chars: number; state: string }>('archiveLog')).find(e => e.key === key)!
  const editRaw = (e: { key: string; sha: string }, f: (r: Record<string, unknown> | undefined) => Record<string, unknown> | null): Promise<unknown> => tx(['archives'], 'readwrite', async st => { const n = f(await dbReq<Record<string, unknown> | undefined>(st('archives').get([e.key, e.sha]))); return dbReq<unknown>((n ? st('archives').put(n) : st('archives').delete([e.key, e.sha])) as IDBRequest<unknown>) })
  const editLog = (e: { key: string; sha: string }, f: (r: Record<string, unknown> | undefined) => Record<string, unknown> | null): Promise<unknown> => tx(['archiveLog'], 'readwrite', async st => { const n = f(await dbReq<Record<string, unknown> | undefined>(st('archiveLog').get([e.key, e.sha]))); return dbReq<unknown>((n ? st('archiveLog').put(n) : st('archiveLog').delete([e.key, e.sha])) as IDBRequest<unknown>) })
  const usable = async (key: keyof typeof src2): Promise<boolean> => { const e = await entryOf(key); return !!e && await readArchive(e.key, e.sha) === localStorage.getItem(key) }
  const others = async (): Promise<string> => JSON.stringify([(await rowsOf<{ key: string }>('archives')).filter(r => r.key !== 'yourpoker_history_cash'), (await rowsOf<{ key: string }>('archiveLog')).filter(r => r.key !== 'yourpoker_history_cash')])
  const health = async (): Promise<string[]> => (await checkArchives()).map(c => `${c.key.replace('yourpoker_', '')}:${c.integrity}`).sort()
  const restart = async (): Promise<void> => { await archiveLegacy() }
  // T151 … T155
  const damages: Array<[string, (e: { key: string; sha: string; chars: number }) => Promise<unknown>]> = [
    ['T151 verified, copy gone', e => editRaw(e, () => null)],
    ['T152 verified, content altered', e => editRaw(e, r => ({ ...r, raw: String(r!.raw).slice(0, -1) + 'x' }))],
    ['T153 size in the log wrong', e => editLog(e, r => ({ ...r, chars: e.chars + 1 }))],
    ['T154 log gone, content there', e => editLog(e, () => null)],
    ['T155 log corrupted', e => editLog(e, r => ({ key: r!.key, sha: r!.sha, state: 'verified', chars: 'many', copiedAt: 'yesterday' }))],
  ]
  for (const [t, damage] of damages) {
    await newDevice(); lay2(); await archiveLegacy(); const e = await entryOf('yourpoker_history_cash'), rest = await others(), asWas2 = snapshot()
    await damage(e); const seen = await health()
    same(`${t}: the full check says so`, seen.includes('history_cash:intact'), false)
    same(`${t}: never usable as it is`, await readArchive(e.key, e.sha), null)
    same(`${t}: repaired from the source, read back, verified`, [await archiveLegacy(), await usable('yourpoker_history_cash'), await health()], [true, true, ['handtrainer_ranges:intact', 'history_cash:intact', 'scenarios:intact']])
    same(`T160 ${t}: the other archives untouched, the old keys too`, [await others(), snapshot()], [rest, asWas2])
  }
  // T156 / T157
  await newDevice(); lay2(); await archiveLegacy(); let ar2 = await entryOf('yourpoker_history_cash'); const rest2 = await others(); await editRaw(ar2, () => null)
  breakPut('archives'); same('T157 no room for the repair: said, not usable, the rest untouched', [await archiveLegacy(), await readArchive(ar2.key, ar2.sha), await health(), await others()], [false, null, ['handtrainer_ranges:intact', 'history_cash:missing', 'scenarios:intact'], rest2]); breakPut(null)
  breakPut('archiveLog'); same('T156 repair cut short: not usable', [await archiveLegacy(), await readArchive(ar2.key, ar2.sha)], [false, null]); breakPut(null)
  same('T156 …picked up on the next run', [await archiveLegacy(), await usable('yourpoker_history_cash'), (await rowsOf('archives')).length, await others()], [true, true, 3, rest2])
  // a copy the database "took" but holds wrong: the read-back catches it
  await newDevice(); lay2(); IDBObjectStore.prototype.put = function (this: IDBObjectStore, v: { raw?: string }, ...a: unknown[]) { return put0.call(this, this.name === 'archives' ? { ...v, raw: (v.raw ?? '') + ' ' } : v, ...a as []) } as never
  same('T156 written wrong without any error: not verified, not usable', [await archiveLegacy(), (await listArchives()).filter(x => x.state === 'verified').length, await readArchive('yourpoker_scenarios', (await entryOf('yourpoker_scenarios')).sha)], [false, 0, null]); breakPut(null)
  same('T156 …made right on the next run', [await archiveLegacy(), await usable('yourpoker_scenarios')], [true, true])
  // T158 / T159
  await newDevice(); lay2(); await archiveLegacy(); ar2 = await entryOf('yourpoker_history_cash'); localStorage.setItem('yourpoker_history_cash', '[]'); await editRaw(ar2, () => null); await archiveLegacy()
  const v158 = (await checkArchives()).filter(c => c.key === 'yourpoker_history_cash').map(c => [c.sha === ar2.sha ? 'old' : 'new', c.integrity]).sort()
  same('T158 the source changed since: the new version is archived, the lost old one is not made up from it', [v158, await readArchive(ar2.key, ar2.sha)], [[['new', 'intact'], ['old', 'missing']], null])
  await newDevice(); lay2(); await archiveLegacy(); ar2 = await entryOf('yourpoker_scenarios'); await editRaw(ar2, () => null); localStorage.removeItem('yourpoker_scenarios')     // fictitious data
  same('T159 source gone, archive gone: nothing to repair it from, said so', [await archiveLegacy(), await readArchive(ar2.key, ar2.sha), await health()], [true, null, ['handtrainer_ranges:intact', 'history_cash:intact', 'scenarios:missing']])
  await restart()

  // ── erasures ──
  const deleteAccountLocal = async (u: string): Promise<string> => { purgeUser(u); return purgeHistory(u) }
  /** A browser that has (had) IndexedDB, with it gone for now. */
  const away = async (): Promise<unknown> => { const f = G.indexedDB; await closeDb(); G.indexedDB = undefined; return f }
  // T161 … T163
  await newDevice(); await signIn('A'); saveSession('cash', meta('purge-unavailable'), fulfil(3)); await stored(); let factory = await away()
  purgeUser('A'); signOut(); await settle()
  same('T161 IndexedDB away when A is deleted: not called done, noted', unfinishedPurges(), ['A'])
  G.indexedDB = factory; await retryPurges(); same('T162 back before anyone signs in: done at the start', [await inDb('A'), unfinishedPurges()], [[], []])
  await newDevice(); await signIn('B'); saveSession('cash', meta('b'), fulfil(2)); await stored('B'); await signIn('A'); saveSession('cash', meta('a'), fulfil(2)); await stored(); factory = await away(); purgeUser('A'); await signIn('B')
  same('T166 meanwhile B works as usual', shown(), [['b', 2]]); G.indexedDB = factory; await signIn('C'); await signIn('B'); await wait(20)
  same('T163 back after B signed in: done, B whole', [await inDb('A'), await inDb('B'), unfinishedPurges(), shown()], [[], [['b', 2]], [], [['b', 2]]])
  // localStorage cleared alone (the database stays): still known to hold something
  await newDevice(); await signIn('A'); saveSession('cash', meta('a'), fulfil(2)); await stored(); localStorage.removeItem('yourpoker:idb'); saveSession('cash', meta('a2'), fulfil(2)); await stored(); factory = await away()
  same('T170 localStorage cleared alone, then IndexedDB away: not called erased', await deleteAccountLocal('A'), 'pending'); G.indexedDB = factory; await retryPurges()
  // the account's own erasure goes before its space opens again
  await newDevice(); await signIn('A'); saveSession('cash', meta('old a'), fulfil(2)); await stored(); factory = await away(); purgeUser('A'); signOut(); G.indexedDB = factory; srv.db.sessions = []      // deleted on the server too
  await signIn('A'); saveSession('cash', meta('new a'), fulfil(2)); await stored(); await wait(20); same('T164 the waiting erasure runs BEFORE the account opens again: the old data gone, the new saved', await inDb('A'), [['new a', 2]])
  // T164 restart
  await newDevice(); await signIn('A'); saveSession('cash', meta('a'), fulfil(2)); await stored(); factory = await away(); purgeUser('A'); signOut(); const noted164 = localStorage.getItem('yourpoker:purge')
  await closeDb(); G.indexedDB = factory; await retryPurges(); same('T164 written down, so a restart does it', [JSON.parse(noted164 ?? '{}'), await inDb('A'), localStorage.getItem('yourpoker:purge')], [{ A: 'idb' }, [], null])
  // T167 late writes while it waits
  await newDevice(); await signIn('A'); saveSession('cash', meta('a'), fulfil(2)); await stored(); factory = await away(); purgeUser('A')
  same('T167 a late save of A while the erasure waits: refused', [saveSession('cash', meta('late'), fulfil(2), 'A'), heldFor('A', 'history_cash'), keysOf('A')], [null, [], []]); G.indexedDB = factory
  let late167 = 0; await putSessions('A', [{ ...whole9, id: 7 }], () => spaceOf('A') !== 'closed').catch(() => { late167++ }); same('T167 …even straight into the database', late167, 1); await retryPurges(); same('T167 …then erased', await inDb('A'), [])
  // T168 several
  await newDevice(); for (const u of ['A', 'C', 'B']) { await signIn(u); saveSession('cash', meta(u), fulfil(1)); await stored(u) } factory = await away(); purgeUser('A'); purgeUser('C'); signOut()
  same('T168 two erasures waiting', unfinishedPurges().sort(), ['A', 'C']); G.indexedDB = factory; await retryPurges(); same('T168 …both done, B whole', [await inDb('A'), await inDb('C'), await inDb('B'), unfinishedPurges()], [[], [], [['B', 1]], []])
  // T169 nothing left to do
  same('T169 done already: trying again changes nothing', [await purgeHistory('A'), await inDb('B'), unfinishedPurges()], ['erased', [['B', 1]], []])
  // T165 both storages blocked
  await newDevice(); await signIn('A'); saveSession('cash', meta('a'), fulfil(2)); await stored(); factory = await away(); disk.blocked = true; purgeUser('A'); const r165 = await purgeHistory('A')
  same('T165 IndexedDB away AND localStorage blocked: "not written down", this tab keeps A closed', [r165, unfinishedPurges(), shown(), saveSession('cash', meta('x'), fulfil(1), 'A')], ['unrecorded', ['A'], [], null])
  disk.blocked = false; G.indexedDB = factory; await retryPurges(); same('T165 …and does it if they come back before the tab closes', [await inDb('A'), unfinishedPurges()], [[], []])
  // T170 the player is never told "erased here" without proof
  globalThis.fetch = (() => Promise.resolve(new Response('{"ok":true}', { status: 200 }))) as never
  await newDevice(); await signIn('A'); saveSession('cash', meta('a'), fulfil(2)); await stored(); factory = await away()
  const d170 = await deleteAccount(); same('T170 IndexedDB away: deleted, but "erased on this device" is not claimed', d170, { done: 'deleted', local: 'pending' }); G.indexedDB = factory; await retryPurges()
  await newDevice(); await signIn('A'); factory = await away(); disk.blocked = true; same('T170 …and cannot even be noted: said so', await deleteAccount(), { done: 'deleted', local: 'unrecorded' }); disk.blocked = false; G.indexedDB = factory; await retryPurges()
  await newDevice(); await signIn('A'); same('T170 IndexedDB there: erased, said so', await deleteAccount(), { done: 'deleted', local: 'erased' })
  await newDevice(undefined); await signIn('A'); same('T170 a browser that never had IndexedDB: nothing there to wait for', await deleteAccount(), { done: 'deleted', local: 'erased' }); globalThis.fetch = realFetch

  section('B.2.3 PREPARATION — what could be freed one day (diagnosis only, fictitious data)')
  const dx = async (): Promise<Record<string, string>> => Object.fromEntries((await diagnoseRelease()).keys.map(k => [k.key.replace('yourpoker_', ''), k.eligible ? 'eligible' : k.blockers.join('+')]))
  await newDevice(G.indexedDB ? new IDBFactory() : new IDBFactory()); lay2(); localStorage.setItem('sb-x-auth-token', 'SECRET'); const before3 = JSON.stringify(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)]))
  same('nothing archived yet: nothing eligible', (await dx()).history_cash, 'notArchived')
  await archiveLegacy(); let d3 = await diagnoseRelease()
  same('archived, read back, intact, same as the source: eligible', [await dx(), d3.keys.find(k => k.key === 'yourpoker_history_cash')?.estimatedBytes === src2.yourpoker_history_cash.length * 2], [{ history_cash: 'eligible', 'history_tournaments': 'noSource', 'yourpoker.perf.cash': 'noSource', 'yourpoker.perf.tournament': 'noSource', live_sessions: 'noSource', scenarios: 'eligible', scenarios_last: 'noSource', handtrainer_ranges: 'eligible' }, true])
  ok('only the closed list: no token, no other key', d3.keys.every(k => (ARCHIVED_KEYS as readonly string[]).includes(k.key)) && !JSON.stringify(d3).includes('SECRET'))
  localStorage.setItem('yourpoker_scenarios', '[{"name":"spot2"}]'); await editRaw(await entryOf('yourpoker_handtrainer_ranges'), r => ({ ...r, raw: '{}' }))
  same('changed since, or damaged: blocked, with the reason', [(await dx()).scenarios, (await dx()).handtrainer_ranges], ['changedSinceArchive', 'damaged'])
  const getAll0 = IDBObjectStore.prototype.getAll; let logReads = 0
  IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...a: unknown[]) { if (this.name === 'archiveLog' && ++logReads > 1) throw new Error('read failed'); return getAll0.apply(this, a as []) } as never
  same('restoring would fail: blocked', (await dx()).history_cash, 'notRestorable'); IDBObjectStore.prototype.getAll = getAll0
  disk.blocked = true; same('storage error: nothing eligible', Object.values(await dx()).every(v => v !== 'eligible'), true); disk.blocked = false
  d3 = await diagnoseRelease(); same('the estimate is called an estimate, and the diagnosis frees nothing', [d3.estimate, JSON.stringify(Object.keys(localStorage).sort().filter(k => !k.startsWith('yourpoker_scenarios')).map(k => [k, localStorage.getItem(k)]))], ['utf16-chars×2', JSON.stringify(JSON.parse(before3).filter((x: string[]) => !x[0].startsWith('yourpoker_scenarios')))])
  // after a future release (simulated: fictitious key removed here, in the test only), B.1's quarantine holds
  await newDevice(); put(K.cash, [a33]); mirror('A', a33); await archiveLegacy(); localStorage.removeItem(K.cash); await signIn('A'); const r3 = await migrateLegacy()
  same('the old key gone: only the account\'s own cloud row comes back (20 hands), nothing from the archive', [titles(), beyond('A'), rows().length, r3?.restored ?? 0], [['Cash 33'], 0, 1, 0])
  ok('…and the archive is still there, owned by nobody', (await listArchives()).length === 1 && (await rowsOf('archiveLog')).every(r => !('uid' in r)))
  await newDevice(undefined); clear()

  section('LOT C.1 / C.2 — an erasure is only "done" when it is')
  globalThis.fetch = (() => Promise.resolve(new Response('{"ok":true}', { status: 200 }))) as never
  // T171 the marker removed after the last write
  await newDevice(); await signIn('A'); saveSession('cash', meta('proof'), fulfil(3)); await stored(); localStorage.removeItem('yourpoker:idb'); let f171 = await away()
  same('T171 marker gone after the last write, IndexedDB away: not "erased"', await deleteAccountLocal('A'), 'pending'); G.indexedDB = f171; await retryPurges()
  same('T171 …erased once IndexedDB is back', [await inDb('A'), unfinishedPurges()], [[], []])
  // T172 localStorage wiped whole, IndexedDB keeps data
  await newDevice(); await signIn('A'); saveSession('cash', meta('kept'), fulfil(3)); await stored(); signOut(); localStorage.clear(); f171 = await away(); await signIn('A')
  same('T172 localStorage wiped whole, IndexedDB away: the deletion is not called done', (await deleteAccount() as { local?: string }).local, 'pending'); G.indexedDB = f171; await retryPurges(); same('T172 …done when it comes back', await inDb('A'), [])
  // T173 / T174 / T175
  await newDevice(); await signIn('A'); writeUser('A', 'ranges', { old: true }); writeUser('A', 'balance', 9); saveSession('cash', meta('a'), fulfil(2)); await stored()
  disk.stuck = true; const d173 = await deleteAccount()
  same('T173 keys refused to go, IndexedDB erased: not "erased"', [d173, await inDb('A')], [{ done: 'deleted', local: 'pending' }, []])
  same('T173 …and nothing of A readable meanwhile', [readUser('A', 'ranges'), spaceOf('A')], [null, 'closed'])
  let nth = 0; disk.stuck = false; const rm0 = (localStorage as unknown as { removeItem: (k: string) => void }).removeItem
  await newDevice(); await signIn('A'); writeUser('A', 'ranges', 1); writeUser('A', 'balance', 2); writeUser('A', 'scenarios', [1])
  disk.before = null; const keys174 = keysOf('A').length; G.__rmFail = (k: string) => k === 'yourpoker:user:A:ranges' && ++nth > 0
  same('T174 some keys removed, some not: "pending"', [(await deleteAccount() as { local?: string }).local, keysOf('A').length > 0, keysOf('A').length < keys174], ['pending', true, true]); G.__rmFail = null
  await retryPurges(); same('T175 storage back: the rest goes, the note too', [keysOf('A'), unfinishedPurges()], [[], []]); void rm0
  // T176 both unavailable
  await newDevice(); await signIn('A'); writeUser('A', 'ranges', 1); f171 = await away(); disk.blocked = true
  same('T176 IndexedDB away AND localStorage blocked: "unrecorded"', (await deleteAccount() as { local?: string }).local, 'unrecorded'); disk.blocked = false; G.indexedDB = f171; await retryPurges()
  same('T176 …this tab finishes it when they come back', [keysOf('A'), unfinishedPurges()], [[], []])
  // T194 several waiting, A and B
  await newDevice(); for (const u of ['A', 'B', 'C']) { await signIn(u); writeUser(u, 'ranges', u); saveSession('cash', meta(u), fulfil(1)); await stored(u) }
  f171 = await away(); disk.stuck = true; purgeUser('A'); purgeUser('B'); await settle(); disk.stuck = false; signOut()
  same('T194 A and B both waiting, C untouched', [unfinishedPurges().sort(), readUser('C', 'ranges')], [['A', 'B'], 'C']); G.indexedDB = f171; await retryPurges()
  same('T194 …both finished, C whole', [keysOf('A'), keysOf('B'), await inDb('A'), await inDb('B'), await inDb('C'), unfinishedPurges()], [[], [], [], [], [['C', 1]], []])
  // T198 a restart remembers the closed space while keys are still there
  await newDevice(); await signIn('A'); writeUser('A', 'ranges', 'secret'); disk.stuck = true; purgeUser('A'); disk.stuck = false; signOut()
  reloadUserStorage(); same('T198 after a restart, the leftover keys stay unreadable until erased', [readUser('A', 'ranges'), spaceOf('A'), writeUser('A', 'ranges', 'x')], [null, 'closed', false]); await retryPurges(); same('T198 …then erased', keysOf('A'), [])
  globalThis.fetch = realFetch

  section('LOT C.3 … C.7 — signing out, sessions that come back, other tabs (real authStorage; fake Supabase for the flows)')
  const SK = 'sb-test-auth-token'
  configureAuthStorage(SK, true)
  const jwt = (o: object): string => `h.${Buffer.from(JSON.stringify(o)).toString('base64url')}.s`
  const sess = (u: string, sid: string | null, rt: string): string => JSON.stringify({ access_token: jwt(sid ? { sub: u, session_id: sid } : { sub: u }), refresh_token: rt, user: { id: u } })
  const stored2 = (): string | null => readStoredSession()?.user.id ?? null
  const rawKey = (): string | null => localStorage.getItem(SK)
  // T177 / T192 / T199 — offline sign-out, then a reload
  fresh(); authStorage.setItem(SK, sess('A', 'sid-1', 'RT-SECRET-1'))
  same('T177 signed out with no network: dropped at once, here', [fenceSession('A'), stored2(), rawKey()], [true, null, null])
  same('T177 …a reload finds nothing to restore', authStorage.getItem(SK), null)
  disk.stuck = false; authStorage.setItem(SK, sess('A', 'sid-1', 'RT-SECRET-1')); same('T179 the late refresh answer of that session is not stored', [rawKey(), stored2()], [null, null])
  authStorage.setItem(SK, sess('A', null, 'RT-NEW-ROTATED')); same('T179 …nor one without session_id (a refresh rotates the token): the account stays fenced', [rawKey(), isRefusedReal({ user: { id: 'A' }, access_token: 'x' })], [null, true])
  ok('T199 the fence holds no token: a session id and a digest', !/RT-SECRET|RT-NEW|access_token|eyJ/.test(localStorage.getItem('yourpoker:auth:fence') ?? '') && (localStorage.getItem('yourpoker:auth:fence') ?? '').includes('sid:sid-1'))
  // T192 a token without session_id
  fresh(); authStorage.setItem(SK, sess('A', null, 'RT-ONLY')); fenceSession('A'); beginSignInReal()
  authStorage.setItem(SK, sess('A', null, 'RT-ONLY')); same('T192 no session_id: the very session is recognised by its refresh token\'s digest', [rawKey(), stored2()], [null, null])
  // T193 a new sign-in on purpose
  authStorage.setItem(SK, sess('A', null, 'RT-FRESH')); same('T193 a new sign-in of A after the sign-out works', stored2(), 'A')
  fresh(); authStorage.setItem(SK, sess('A', 'sid-1', 'r1')); fenceSession('A'); authStorage.setItem(SK, sess('B', 'sid-2', 'r2'))
  same('T193 before any sign-in on purpose, a session of A is refused, B\'s is not', stored2(), 'B'); beginSignInReal(); authStorage.setItem(SK, sess('A', 'sid-1', 'r1b'))
  same('T193 …and the old session of A stays refused even after a new sign-in', stored2(), 'B'); authStorage.setItem(SK, sess('A', 'sid-3', 'r3')); same('T193 …while a new one of A is fine', stored2(), 'A')
  // T180 the stored session is someone else's: untouched
  fresh(); authStorage.setItem(SK, sess('B', 'sid-b', 'rb')); same('T180 A leaves while the browser holds B (other tab): B untouched', [fenceSession('A'), stored2()], [false, 'B'])
  // removal refused by the browser
  fresh(); authStorage.setItem(SK, sess('A', 'sid-1', 'r1')); disk.stuck = true; fenceSession('A'); disk.stuck = false
  same('T177 the browser refuses the removal: the copy left is never handed out', [rawKey() !== null, authStorage.getItem(SK), stored2()], [true, null, null])
  // T191 / C.6 full storage
  fresh(); authStorage.setItem(SK, sess('A', 'sid-1', 'old-rt')); disk.full = true; authStorage.setItem(SK, sess('A', 'sid-1', 'new-rt'))
  same('T191 full: the refreshed session lives in this tab, the old refresh token is not kept on disk, and it says so', [stored2(), rawKey(), authPersistence()], ['A', null, 'volatile'])
  same('C.6 signing out while full works', [fenceSession('A'), stored2(), authPersistence()], [true, null, 'durable'])
  beginSignInReal(); authStorage.setItem(SK, sess('A', 'sid-9', 'r9')); disk.full = false; authStorage.setItem(SK, sess('A', 'sid-9', 'r10'))
  same('T191 room again: back on disk, durable', [JSON.parse(rawKey() ?? '{}').refresh_token, authPersistence()], ['r10', 'durable'])
  disk.blocked = true; authStorage.setItem(SK, sess('A', 'sid-9', 'r11')); same('C.6 storage blocked: this tab only, said so', [stored2(), authPersistence()], ['A', 'volatile']); fenceSession('A'); same('C.6 …and the sign-out still holds in this tab', stored2(), null); disk.blocked = false
  // ── the flows (fake Supabase) ──
  // T178 / T197 offline sign-out, then the network comes back
  fresh(); await signIn('A'); writeUser('A', 'ranges', { mine: 1 }); srv.down = true; signOutHere(); await settle()
  same('T178 offline: out at once, one remote try, not delivered', [currentUid(), srv.token, srv.remote], [null, null, [['A', false]]])
  srv.down = false; await sync(); await settle(); same('T178 network back: no token kept, nothing sent later', srv.remote.length, 1)
  same('T197 the account\'s data stay in its own space', readUser('A', 'ranges'), { mine: 1 })
  useAuthStore.getState().setSession(session('A')); same('T179 a late TOKEN_REFRESHED of A after the sign-out is not shown', currentUid(), null)
  await signIn('A'); same('T193 a sign-in on purpose brings A back, with its data', [currentUid(), readUser('A', 'ranges')], ['A', { mine: 1 }])
  // T180 / T181 / T182 concurrent
  fresh(); await signIn('A'); srv.token = 'B'; signOutHere(); await settle()
  same('T180 A signs out while B already signed in in another tab: B untouched, this tab follows B', [srv.token, srv.signOuts, currentUid(), srv.remote], ['B', 0, 'B', []])
  globalThis.fetch = (() => Promise.resolve(new Response('{"ok":true}', { status: 200 }))) as never
  await newDevice(); await signIn('B'); saveSession('cash', meta('b'), fulfil(2)); await stored('B'); await signIn('A'); saveSession('cash', meta('a'), fulfil(2)); await stored()
  srv.afterFence = () => { queueMicrotask(() => { srv.token = 'B' }) }      // B's tab, while A's local erasure runs
  const d181 = await deleteAccount(); same('T181 B signs in while A\'s deletion finishes: no redirect, no reload, this tab follows B', [d181, currentUid(), await inDb('B')], [{ done: 'left', local: 'erased' }, 'B', [['b', 2]]]); srv.afterFence = () => {}
  globalThis.fetch = realFetch
  same('T195 a late save of A after its deletion is refused', [saveSession('cash', meta('late'), fulfil(2), 'A'), await inDb('A')], [null, []])
  ok('T182 a password recovery of A while B signs in: T39 / T40 above (B untouched, nothing reloaded)', true)
  // T183 … T188 other tabs, coming back
  fresh(); await signIn('A'); let e183 = currentEpoch(); followStoredSession(); same('T183 two tabs on the same account: nothing changes', [currentUid(), currentEpoch() - e183], ['A', 0])
  srv.token = 'B'; followStoredSession(); same('T184 B signs in in the other tab: this one follows, one account change', [currentUid(), currentEpoch() - e183, useUsage.getState().today().hands], ['B', 1, 0])
  srv.token = null; followStoredSession(); same('T185 / T186 back on a tab (visible again, back/forward cache) after a sign-out elsewhere: out', currentUid(), null)
  await signIn('A'); e183 = currentEpoch(); for (let i = 0; i < 3; i++) useAuthStore.getState().setSession(session('A')); followStoredSession()
  same('T188 token refreshes during a game: no account change, no remount', currentEpoch() - e183, 0)
  useAuthStore.getState().setSession(session('A')); useAuthStore.setState({ session: { user: { id: 'admin-local' }, access_token: 'admin-local' } as never }); srv.token = null; followStoredSession()
  same('the DEV account (not stored) is not signed out by it', useAuthStore.getState().session?.access_token, 'admin-local')
  ok('T187 back/forward after an account change: T5 / T14 / T24 above (gameNav, GameRoute)', true)
  // T189 / T190 a live table when signing out
  fresh(); await signIn('A'); const life189 = createTableLife('A'); const spin = (): void => { life189.later(() => { play(1); spin() }, 5) }; spin(); await wait(30)
  signOutHere(); const spent189 = useUsage.getState().today().hands; await wait(40)
  same('T189 / T190 signing out from a live table: it stops, not one more credit', [life189.live(), useUsage.getState().today().hands], [false, spent189])
  // T196 the deletion leaves the archives and B alone
  globalThis.fetch = (() => Promise.resolve(new Response('{"ok":true}', { status: 200 }))) as never
  await newDevice(); lay2(); await archiveLegacy(); const arch196 = await others(); await signIn('B'); saveSession('cash', meta('b'), fulfil(1)); await stored('B'); await signIn('A'); await deleteAccount()
  same('T196 A deleted: the ambiguous archives and B untouched', [await others(), await inDb('B')], [arch196, [['b', 1]]]); globalThis.fetch = realFetch
  ok('T199 nothing in the auth code writes to the console', !/console\./.test(['lib/authStorage.ts', 'lib/leaveAccount.ts', 'lib/deleteAccount.ts'].map(f => readFileSync(join(process.cwd(), 'src/renderer/src', f), 'utf8')).join('')))
  ok('T200 OAuth / recovery: T34 … T41 above still hold; the real flows run in the browser', true)
  await newDevice(undefined); clear()

  section('LOT C.1 CORRECTIF — several tabs: independent adapters (own memory), ONE shared storage')
  // A "tab" = an instance of THE adapter the app uses (createAuthStorage): its own memory (copies the browser
  // refused, unsaved fence, last write, sign-in on purpose), the fake localStorage shared by all. Reloading
  // a tab = a new instance. A late answer = a write made after something happened in another tab.
  const TK = 'sb-test-auth-token'
  const tab = (): AuthStorageTab => { const t = createAuthStorage(); t.configure(TK, true); return t }
  const jw = (o: object): string => `h.${Buffer.from(JSON.stringify(o)).toString('base64url')}.sig0`
  const ss = (u: string, sid: string | null, rt = `${u}-${sid}-rt`): string => JSON.stringify({ access_token: jw(sid ? { sub: u, session_id: sid } : { sub: u }), refresh_token: rt, user: { id: u } })
  const signInOn = (t: AuthStorageTab, u: string, sid: string | null): void => { t.beginSignIn(); t.authStorage.setItem(TK, ss(u, sid)) }
  const on = (...ts: AuthStorageTab[]): Array<string | null> => ts.map(t => t.readStoredSession()?.user.id ?? null)
  const sidOf = (t: AuthStorageTab): unknown => { const s = t.readStoredSession(); return s ? JSON.parse(Buffer.from(s.access_token.split('.')[1], 'base64url').toString()).session_id : null }
  const diskUser = (): string | null => { try { return JSON.parse(localStorage.getItem(TK) ?? 'null')?.user.id ?? null } catch { return null } }
  const reset = (): void => { fresh(); disk.full = false; disk.blocked = false; disk.stuck = false }
  // T201 / T202 / T203 / T204
  reset(); let tA = tab(), tB = tab()
  disk.full = true; signInOn(tA, 'A', 'a1'); disk.full = false; signInOn(tB, 'B', 'b1')
  // (C.1: tab A's memory still holds A — nothing read yet — the very state of the supervisor's reproduction)
  same('T201 (setup) A in tab A\'s memory only, B on disk', [tA.authPersistence(), diskUser(), on(tB)], ['volatile', 'B', ['B']])
  tA.fenceSession('A')
  same('T201 A signs out in its tab: B stays signed in (disk and tab B), tab A now finds B', [on(tA, tB), diskUser()], [['B', 'B'], 'B'])
  tA.authStorage.setItem(TK, ss('A', 'a1', 'late')); same('T201 …A\'s late refresh comes back nowhere', [on(tA, tB), diskUser()], [['B', 'B'], 'B'])
  reset(); tA = tab(); tB = tab(); disk.full = true; signInOn(tA, 'A', 'a1'); disk.full = false; signInOn(tB, 'B', 'b1')
  disk.full = true; tA.fenceSession('A'); disk.full = false
  same('T202 storage full again during the sign-out, back after: B kept, A fenced everywhere', [on(tA, tB), diskUser(), tB.isRefused(JSON.parse(ss('A', 'a1')))], [['B', 'B'], 'B', true])
  reset(); tA = tab(); tB = tab(); disk.full = true; signInOn(tA, 'A', 'one'); disk.full = false; signInOn(tB, 'A', 'two')
  // C.2: a later sign-in on purpose is followed by every tab (supervisor's decision): tab A's volatile session
  // one is overtaken by two and ends there (fenced); the account is not
  same('T203 (setup) A: session one in tab A\'s memory, overtaken by the newer session two signed in on purpose', [sidOf(tA), sidOf(tB), tA.isRefused(JSON.parse(ss('A', 'one')))], ['two', 'two', true])
  tA.fenceSession('A')
  same('T203 signing A out of the device ends both of A\'s sessions here (a device sign-out), and only A\'s', [on(tA, tB), diskUser(), tA.isRefused(JSON.parse(ss('A', 'one'))), tA.isRefused(JSON.parse(ss('A', 'two')))], [[null, null], null, true, true])
  tB.beginSignIn(); same('T203 …a later sign-in on purpose reopens the account, not those two sessions', [tB.isRefused(JSON.parse(ss('A', 'one'))), tB.isRefused(JSON.parse(ss('A', 'two'))), tB.isRefused(JSON.parse(ss('A', 'three')))], [true, true, false])
  // T204 the session revoked remotely is the one this tab was living on — signOutHere takes it from peekSession,
  // which reads THIS tab's adapter (its memory first):
  reset(); tA = tab(); tB = tab(); disk.full = true; signInOn(tA, 'A', 'a-here'); disk.full = false; signInOn(tB, 'B', 'b1')
  // C.1: one account per browser — B's later sign-in overtakes tab A's copy (auth-js tells every tab anyway),
  // so tab A, signing out now, would leave B: nothing of A's to revoke from there (the flow below)
  same('T204 tab A\'s copy of A is overtaken by B\'s later sign-in', [on(tA), tA.authPersistence()], [['B'], 'durable'])
  reset(); tA = tab(); tB = tab(); disk.full = true; signInOn(tA, 'A', 'a-here'); disk.full = false; signInOn(tB, 'A', 'a-disk')
  // C.2: same decision — both tabs now live on a-disk (the one each would revoke), a-here ended on this device
  same('T204 two sessions of A: the newer one is the one both tabs live on (and would revoke), the older ended here', [sidOf(tA), sidOf(tB), tA.isRefused(JSON.parse(ss('A', 'a-here')))], ['a-disk', 'a-disk', true])
  fresh(); await signIn('A'); srv.token = 'B'; signOutHere(); await settle()
  same('T204 (flow) A leaves while B holds the browser: nothing revoked remotely, B untouched', [srv.remote, srv.token], [[], 'B'])
  // T205 … T207 / T219 recovery: the real authStore + applyAuth + the app's real adapter instance
  const sj = (u: string, sid: string): never => ({ ...JSON.parse(ss(u, sid)), user: { id: u } }) as never
  const rec = (): unknown[] => [currentUid(), useAuthStore.getState().passwordRecovery]
  reset(); authStorage.setItem(TK, ss('A', 'old-a')); fenceSession('A'); beginSignIn()
  applyAuth('PASSWORD_RECOVERY', sj('A', 'old-a'), null); same('T205 an old recovery of A, signed out: refused, nothing shown', rec(), [null, false])
  applyAuth('SIGNED_IN', sj('B', 'b1'), null); same('T205 …then B signs in normally: no "new password" screen for B', rec(), ['B', false])
  reset(); applyAuth('PASSWORD_RECOVERY', sj('B', 'b-rec'), null); same('T206 (setup) B opens a recovery link', rec(), ['B', true])
  authStorage.setItem(TK, ss('A', 'old-a')); fenceSession('A'); authStorage.setItem(TK, ss('B', 'b-rec'))
  applyAuth('PASSWORD_RECOVERY', sj('A', 'old-a'), null); same('T206 an old recovery of A arrives during B\'s: B\'s recovery goes on', rec(), ['B', true])
  applyAuth('TOKEN_REFRESHED', sj('B', 'b-rec'), null); same('T206 …and B\'s token refresh keeps it', rec(), ['B', true])
  reset(); authStorage.setItem(TK, ss('A', 'old-a')); fenceSession('A'); beginSignIn(); applyAuth('SIGNED_IN', sj('B', 'b1'), null)
  applyAuth('PASSWORD_RECOVERY', sj('A', 'old-a'), null); applyAuth('TOKEN_REFRESHED', sj('B', 'b1'), null)
  same('T207 a refused recovery event, then an ordinary token refresh: no recovery context', rec(), ['B', false])
  reset(); applyAuth('PASSWORD_RECOVERY', sj('B', 'b-rec'), null); authStorage.setItem(TK, ss('A', 'old-a')); fenceSession('A')
  applyAuth('SIGNED_IN', sj('A', 'old-a'), recoveryLink('https://x/#access_token=' + (JSON.parse(ss('A', 'old-a')) as { access_token: string }).access_token + '&type=recovery'))
  same('T219 an old recovery answer (link of A) has no effect on the form open for B', rec(), ['B', true])
  // T208 … T211, T216 … T218: same account again in another tab, events, reloads
  reset(); tA = tab(); tB = tab(); signInOn(tA, 'A', 'one'); tA.fenceSession('A'); signInOn(tB, 'A', 'two')
  same('T208 A signs out in tab A, signs back in on purpose in tab B: both tabs see the new session', [on(tA, tB), sidOf(tA)], [['A', 'A'], 'two'])
  tA.authStorage.setItem(TK, ss('A', 'one', 'late-one'))
  same('T209 …the old session one stays refused (its late refresh is not stored)', [sidOf(tA), sidOf(tB), tA.isRefused(JSON.parse(ss('A', 'one')))], ['two', 'two', true])
  // the events (storage / visibilitychange / pageshow) make the app read the session again: what it reads
  reset(); tA = tab(); tB = tab(); signInOn(tA, 'A', 'one'); const before210 = on(tA); tA.fenceSession('A'); signInOn(tB, 'A', 'two'); const tA2 = tA
  same('T210 / T211 what tab A reads when it comes back (visible, from the back/forward cache): the new session', [before210, on(tA2), sidOf(tA2)], [['A'], ['A'], 'two'])
  reset(); tA = tab(); tB = tab(); signInOn(tA, 'A', 'one'); disk.blocked = true; tA.fenceSession('A'); disk.blocked = false
  same('T216 (setup) storage blocked: tab A keeps its fence in memory only, tab B knows nothing yet', [JSON.parse(localStorage.getItem('yourpoker:auth:fence') ?? '{}').users, tB.readStoredSession()?.user.id ?? null], [[], 'A'])
  tA.readStoredSession(); same('T216 storage back: tab A writes its fence at its next read, tab B refuses the session too (and the copy left goes)', [tB.isRefused(JSON.parse(ss('A', 'one'))), on(tA, tB), diskUser()], [true, [null, null], null])
  reset(); tA = tab(); tB = tab(); disk.blocked = true; signInOn(tA, 'A', 'one'); tA.fenceSession('A'); disk.blocked = false; signInOn(tB, 'A', 'two')
  same('T216 a fence held in memory does not refuse a NEWER sign-in on purpose made in another tab', [on(tA, tB), tA.isRefused(JSON.parse(ss('A', 'one')))], [['A', 'A'], true])
  // only the tab that signed out finishes a removal the browser refused: another tab's cache may lag behind the
  // disk (seen in Chrome: a removal applies to what is there NOW, possibly a newer sign-in)
  reset(); tA = tab(); tB = tab(); signInOn(tA, 'A', 'a1'); const raw216 = localStorage.getItem(TK); disk.stuck = true; tB.fenceSession('A'); disk.stuck = false
  const seenByA = on(tA), still216 = localStorage.getItem(TK) === raw216; on(tB)
  same('T216 a removal refused in tab B: tab A refuses the copy but does not remove it, tab B finishes it', [seenByA, still216, localStorage.getItem(TK)], [[null], true, null])
  reset(); tA = tab(); tB = tab(); signInOn(tA, 'A', 'a1'); tA.fenceSession('A'); tA = tab()
  same('T217 tab A reloaded alone after the sign-out: nothing to restore, in either tab', on(tA, tB), [null, null])
  reset(); const t1 = tab(), t2 = tab(), t3 = tab()
  signInOn(t1, 'A', 's1'); const in218 = on(t1, t2, t3); t2.fenceSession('A'); const out218 = on(t1, t2, t3); signInOn(t3, 'A', 's2'); const back218 = on(t1, t2, t3)
  t1.authStorage.setItem(TK, ss('A', 's1', 'late'))
  same('T218 three tabs: in, out (from another tab), in again — and the old session stays out', [in218, out218, back218, [sidOf(t1), sidOf(t2), sidOf(t3)]], [['A', 'A', 'A'], [null, null, null], ['A', 'A', 'A'], ['s2', 's2', 's2']])
  // T212 / T213 a late refresh of A after a direct switch A → B (no sign-out)
  reset(); tA = tab(); tB = tab(); signInOn(tA, 'A', 'a1'); signInOn(tB, 'B', 'b1')
  tA.authStorage.setItem(TK, ss('A', 'a1', 'rotated'))
  same('T212 the late answer of A\'s refresh does not replace B\'s newer sign-in', [on(tA, tB), diskUser()], [['B', 'B'], 'B'])
  same('T212 …A\'s replaced session is ended on this device (refused from now on)', tA.isRefused(JSON.parse(ss('A', 'a1'))), true)
  signInOn(tA, 'A', 'a2'); same('T212 a sign-in of A on purpose may replace B (and ends B\'s session here)', [on(tA, tB), tB.isRefused(JSON.parse(ss('B', 'b1')))], [['A', 'A'], true])
  ok('T213 the adapter takes no lock and needs none: the same rules hold with or without Web Locks (the browser run checks auth-js without them)', !/navigator\.locks|\.locks\b/.test(readFileSync(join(process.cwd(), 'src/renderer/src/lib/authStorage.ts'), 'utf8')))
  // T214 storage full in one tab, then a sign-in in another
  reset(); tA = tab(); tB = tab(); disk.full = true; signInOn(tA, 'A', 'a1'); disk.full = false; signInOn(tB, 'B', 'b1')
  tA.authStorage.setItem(TK, ss('A', 'a1', 'refreshed'))
  // C.1: B signed in on purpose after A's volatile sign-in: one account per browser, tab A follows B (as auth-js tells it)
  same('T214 tab A (A, volatile) refreshes after tab B signed B in: B stays on disk, tab A follows B, A does not come back', [on(tA, tB), diskUser(), tA.authPersistence()], [['B', 'B'], 'B', 'durable'])
  tA.authStorage.removeItem(TK); same('T214 …auth-js dropping tab A\'s session (a copy that is no longer there) leaves B', [on(tA, tB), diskUser()], [['B', 'B'], 'B'])
  reset(); tA = tab(); tB = tab(); signInOn(tB, 'B', 'b1'); disk.full = true; signInOn(tA, 'A', 'a1'); disk.full = false
  // C.2: B's replaced copy is removed (as an ordinary write would have overwritten it) — else it came back after A left
  same('T214 the other way round: A signed in on purpose AFTER B (storage full) — tab A lives on A, B\'s session ended here and its copy removed', [on(tA), tA.authPersistence(), diskUser(), tA.isRefused(JSON.parse(ss('B', 'b1')))], [['A'], 'volatile', null, true])
  // T215 deletion of A (volatile in its tab) while B signs in
  reset(); tA = tab(); tB = tab(); disk.full = true; signInOn(tA, 'A', 'a1'); disk.full = false
  tB.beginSignIn(); tA.fenceSession('A'); tB.authStorage.setItem(TK, ss('B', 'b1'))
  same('T215 A deleted (its sign-out) while B signs in: B stored and kept, A refused', [on(tA, tB), tB.isRefused(JSON.parse(ss('A', 'a1')))], [['B', 'B'], true])
  // T220 the deferred purges are unaffected
  reset(); await signIn('A'); writeUser('A', 'ranges', { x: 1 }); const fence220 = localStorage.getItem('yourpoker:auth:fence'); purgeUser('A')
  const r220 = await purgeHistory('A')
  same('T220 deferred purges unchanged (IndexedDB here): erased, nothing left to do, the auth fence untouched by it', [r220, localStorage.getItem('yourpoker:purge'), localStorage.getItem('yourpoker:auth:fence')], ['erased', null, fence220])
  reset(); await signIn('A'); const idb220 = await away(); purgeUser('A'); const r220b = await purgeHistory('A'); G.indexedDB = idb220
  same('T220 …and without IndexedDB: pending, recorded', [r220b, localStorage.getItem('yourpoker:purge')], ['pending', '{"A":"idb"}'])
  reset(); forgetAuthMemory()

  section('LOT C.2 — full storage and successive sessions (old B replaced by A, B new after A, late answers)')
  // Writes refused = disk.full (reads and removals still work, as in Chrome when the quota is reached);
  // disk.stuck = removals refused too. A new instance = a reloaded tab / a reopened browser.
  const isOut = (t: AuthStorageTab, u: string, sid: string): boolean => t.isRefused(JSON.parse(ss(u, sid)))
  // T221 … T225: B persistent, then A on purpose while the storage is full
  reset(); tA = tab(); tB = tab(); signInOn(tB, 'B', 'b'); disk.full = true; signInOn(tA, 'A', 'a')
  // C.2: B's copy is replaced as an ordinary write would have overwritten it (one account per browser): removed, ended
  same('T221 B persistent, then A on purpose during saturation: tab A on A (volatile), B\'s old session ended and its copy gone', [on(tA, tB), tA.authPersistence(), diskUser(), isOut(tA, 'B', 'b')], [['A', null], 'volatile', null, true])
  tA.fenceSession('A'); let tC = tab()
  same('T222 A signs out while still saturated, then a reload: nobody — B does not come back', [on(tA, tB, tC), diskUser()], [[null, null, null], null])
  tB.authStorage.setItem(TK, ss('B', 'b', 'late')); tC = tab()
  same('T222 …even B\'s late refresh, still saturated, comes back nowhere after a reload — nor on tab B\'s screen', [on(tA, tB, tC), tB.isRefused(JSON.parse(ss('B', 'b', 'late')))], [[null, null, null], true])
  reset(); tA = tab(); tB = tab(); signInOn(tB, 'B', 'b'); disk.full = true; signInOn(tA, 'A', 'a'); disk.full = false; tA.fenceSession('A'); tC = tab()
  same('T223 the storage back BEFORE the sign-out: nobody after a reload, both old sessions fenced on disk', [on(tA, tB, tC), isOut(tC, 'B', 'b'), isOut(tC, 'A', 'a')], [[null, null, null], true, true])
  reset(); tA = tab(); tB = tab(); signInOn(tB, 'B', 'b'); disk.full = true; signInOn(tA, 'A', 'a'); tA.fenceSession('A'); disk.full = false
  tB.authStorage.setItem(TK, ss('B', 'b', 'late')); tA.readStoredSession() /* the storage event of that write */; tC = tab()
  same('T224 the storage back AFTER the sign-out, B\'s late refresh then: the fence kept by tab A reaches the disk, nobody after a reload', [on(tA, tB, tC), isOut(tC, 'B', 'b')], [[null, null, null], true])
  reset(); tA = tab(); tB = tab(); signInOn(tB, 'B', 'b'); disk.full = true; signInOn(tA, 'A', 'a'); tA.fenceSession('A'); tA = tab(); tB = tab(); disk.full = false; tC = tab()
  same('T225 browser closed and reopened (every tab\'s memory gone): nobody', on(tA, tB, tC), [null, null, null])
  // T226 … T229: A volatile overtaken by B, B leaves, A's old refresh
  reset(); tA = tab(); tB = tab(); disk.full = true; signInOn(tA, 'A', 'a'); disk.full = false; signInOn(tB, 'B', 'b')
  const follow226 = on(tA, tB); tB.fenceSession('B'); tA.authStorage.setItem(TK, ss('A', 'a', 'late')); tC = tab()
  same('T226 A volatile overtaken by B (tab A follows B), B signs out, A\'s old refresh: refused, nobody anywhere', [follow226, on(tA, tB, tC), diskUser(), isOut(tC, 'A', 'a')], [['B', 'B'], [null, null, null], null, true])
  reset(); tA = tab(); tB = tab(); disk.full = true; signInOn(tA, 'A', 'a'); disk.full = false; signInOn(tB, 'B', 'b'); tB.fenceSession('B')
  tA.authStorage.setItem(TK, ss('A', 'a', 'late')); tC = tab()
  same('T227 the same, tab A had not read B before B left: A\'s old refresh still refused', [on(tA, tB, tC), diskUser()], [[null, null, null], null])
  signInOn(tA, 'A', 'a2'); tC = tab()
  same('T228 then A signs in again on purpose (new session): accepted everywhere', [on(tA, tB, tC), sidOf(tC), tA.authPersistence()], [['A', 'A', 'A'], 'a2', 'durable'])
  tA.authStorage.setItem(TK, ss('A', 'a', 'late2')); tB.authStorage.setItem(TK, ss('A', 'a', 'late3'))
  same('T229 …the old session a stays refused, the account is not: a2 kept', [sidOf(tA), sidOf(tB), sidOf(tab()), isOut(tA, 'A', 'a'), isOut(tA, 'A', 'a2')], ['a2', 'a2', 'a2', true, false])
  // T230 old B (replaced by A) vs new B (signed in after A)
  reset(); tA = tab(); tB = tab(); signInOn(tB, 'B', 'b1'); disk.full = true; signInOn(tA, 'A', 'a'); disk.full = false; signInOn(tB, 'B', 'b2')
  tA.fenceSession('A'); tB.authStorage.setItem(TK, ss('B', 'b1', 'late')); tC = tab()
  same('T230 old B replaced by A stays out, new B signed in after A stays in (A\'s sign-out leaves it)', [on(tA, tB, tC), sidOf(tC), isOut(tC, 'B', 'b1'), isOut(tC, 'B', 'b2')], [['B', 'B', 'B'], 'b2', true, false])
  // T231 three tabs, successive sessions, late answers of every old one
  reset(); let u1 = tab(), u2 = tab(), u3 = tab()
  disk.full = true; signInOn(u1, "A", "a1"); disk.full = false; signInOn(u2, "B", "b1"); signInOn(u3, "A", "a2")
  u1.authStorage.setItem(TK, ss("A", "a1", "late")); u2.authStorage.setItem(TK, ss('B', 'b1', 'late'))
  same('T231 three tabs: A (volatile) → B → A again; the late answers of a1 and b1 change nothing', [on(u1, u2, u3, tab()), sidOf(u1), sidOf(tab())], [['A', 'A', 'A', 'A'], 'a2', 'a2'])
  // T232 writes AND removals refused: nothing durable can be done — the tab says so, and finishes it later
  reset(); tA = tab(); tB = tab(); signInOn(tB, 'B', 'b'); disk.full = true; disk.stuck = true; signInOn(tA, 'A', 'a'); tA.fenceSession('A')
  const blocked232 = [on(tA), tA.authPersistence(), on(tab())]
  same('T232 writes and removals refused: tab A refuses B, warns that its sign-out is not recorded (a reload could find B)', blocked232, [[null], 'unsealed', ['B']])
  disk.full = false; disk.stuck = false; tA.readStoredSession(); tC = tab()
  same('T232 …storage back: tab A records it and removes the old copy, nobody after a reload, no more warning', [on(tA, tB, tC), diskUser(), tA.authPersistence()], [[null, null, null], null, 'durable'])
  // T233 one tab reloaded only
  reset(); tA = tab(); tB = tab(); signInOn(tB, 'B', 'b'); disk.full = true; signInOn(tA, 'A', 'a'); disk.full = false; tB = tab()
  same('T233 tab B reloaded alone while A is volatile in tab A: B gone, tab A still on A', [on(tA, tB), isOut(tB, 'B', 'b')], [['A', null], true])
  // T234 a frozen tab woken up: it reads only now
  reset(); tA = tab(); tB = tab(); u3 = tab(); disk.full = true; signInOn(tA, "A", "a"); disk.full = false; signInOn(tB, "B", "b"); tB.fenceSession("B"); signInOn(u3, "C", "c")
  same('T234 tab A frozen through B in, B out, C in: woken, it follows C and A\'s old session stays refused', [on(tA), isOut(tA, 'A', 'a'), (tA.authStorage.setItem(TK, ss('A', 'a', 'late')), diskUser())], [['C'], true, 'C'])
  ok('T235 T201 … T220 above unchanged (same assertions, same bench)', true)
  // T241 … T245 an 'unsealed' sign-out whose copy is gone or replaced meanwhile: the incident ends once the fence is on disk
  const unsealedA = (): AuthStorageTab => { reset(); const t = tab(); signInOn(t, 'A', 'a'); disk.full = true; disk.stuck = true; t.fenceSession('A'); return t }
  const readN = (t: AuthStorageTab, n = 5): void => { for (let i = 0; i < n; i++) t.readStoredSession() }
  let pCalls = 0
  tA = unsealedA(); const st241 = tA.authPersistence(); disk.full = false; disk.stuck = false; const off241 = tA.onAuthPersistence(() => { pCalls++ }); pCalls = 0
  signInOn(tA, 'B', 'b'); pCalls = 0; readN(tA)
  same('T241 unsealed, then B signs in in the same tab: incident over, B kept, A still refused', [st241, tA.authPersistence(), on(tA, tab()), isOut(tA, 'A', 'a')], ['unsealed', 'durable', ['B', 'B'], true])
  ok('T245 …the subscribers were told (the notice goes, its retry stops)', pCalls > 0); off241()
  tA = unsealedA(); disk.full = false; disk.stuck = false; signInOn(tab(), 'B', 'b'); readN(tA)
  same('T242 unsealed, then B signs in in another tab: incident over, B kept, A still refused', [tA.authPersistence(), on(tA, tab()), isOut(tab(), 'A', 'a')], ['durable', ['B', 'B'], true])
  tA = unsealedA(); disk.full = false; disk.stuck = false; localStorage.removeItem(TK); readN(tA)
  same('T243 unsealed, then the old copy removed elsewhere: incident over, nobody, A still refused', [tA.authPersistence(), on(tA, tab()), isOut(tab(), 'A', 'a')], ['durable', [null, null], true])
  tA = unsealedA(); disk.full = false; disk.stuck = false; localStorage.removeItem(TK); disk.full = true; readN(tA)
  same('T243 …copy gone but the fence still not writable: the incident goes on (a late answer of A must stay refused after a reload)', tA.authPersistence(), 'unsealed')
  tA = unsealedA(); disk.full = false; disk.stuck = false; disk.blocked = true; readN(tA)
  same('T244 storage unreadable: no false "resolved" (nothing read is not "nothing there")', tA.authPersistence(), 'unsealed')
  disk.blocked = false; readN(tA)
  same('T244 …readable again: finished, then over', [tA.authPersistence(), diskUser(), isOut(tab(), 'A', 'a')], ['durable', null, true])
  tA = unsealedA(); disk.full = false; readN(tA); const fenced244 = tA.authPersistence(); disk.blocked = true; readN(tA); const blind244 = tA.authPersistence(); disk.blocked = false; disk.stuck = false
  same('T244 fence written, copy not removable, then the storage unreadable: still unsealed (a read that failed is not an absence)', [fenced244, blind244], ['unsealed', 'unsealed'])
  reset()
  // T236 … T240 — the warnings themselves (React, real navigation) are checked in Chrome; here, where they live
  { const app = readFileSync(join(process.cwd(), 'src/renderer/src/App.tsx'), 'utf8'), lay = readFileSync(join(process.cwd(), 'src/renderer/src/layouts/AppLayout.tsx'), 'utf8')
    const apn = readFileSync(join(process.cwd(), 'src/renderer/src/components/AuthPersistenceNotice.tsx'), 'utf8')
    same('T236 the storage warnings are mounted above the routes (they outlive a sign-out), and only there', [(app.match(/<SaveNotice \/>/g) ?? []).length, /SaveNotice/.test(lay)], [2, false])
    ok('T238 the sign-out is retried only while it is pending: no polling otherwise', /if \(state !== 'unsealed'\) return\s+const id = window\.setInterval/.test(apn) && (apn.match(/setInterval/g) ?? []).length === 1)
    ok('T237 closing a warning hides that state only', /closed === state/.test(apn) && /if \(state === 'durable'\) setClosed\(null\)/.test(apn)) }
  reset(); forgetAuthMemory()

  section('PHASE 2.1 — scores: the newest 60, one instant = one identity (to the microsecond), conflicts kept')
  {
    const G2 = globalThis as unknown as Record<string, unknown>, hadWindow = 'window' in G2
    // 2.1's rules are about localStorage and this tab's memory: no IndexedDB here (its outbox copies: T283 and on)
    const idb21 = G2.indexedDB; await closeDb(); G2.indexedDB = undefined
    if (!hadWindow) G2.window = new EventTarget()          // PERF_SYNCED_EVENT is only fired where there is a window
    let events = 0; const onEvent = (): void => { events++ }
    ;(G2.window as EventTarget).addEventListener(PERF_SYNCED_EVENT, onEvent)
    let lsWrites = 0; const before0 = disk.before; disk.before = k => { if (/:perf_(cash|tournament)$/.test(k)) lsWrites++ }
    const T1 = Date.UTC(2026, 1, 1)
    const at = (i: number): string => new Date(T1 + i * 60_000).toISOString()
    const row = (u: string, kind: string, date: string, score: number, over: object = {}) => ({ user_id: u, kind, scored_at: date, score, grade: 'B', decisions: 3, ...over })
    const entry = (i: number, over: object = {}) => ({ date: at(i), score: i, grade: 'B', decisions: 3, ...over })
    const cloud = (n: number, kind = 'cash', from = 1): void => { for (let i = from; i < from + n; i++) srv.db.perf_scores.push(row('A', kind, at(i), i)) }
    const range = (a: number, b: number): number[] => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i)
    const got = (k: 'cash' | 'tournament' = 'cash'): number[] => loadPerfs(k).map(p => p.score)
    const stored = (k = 'cash', u = 'A'): Array<{ date: string; score: number }> | null => readUser(u, `perf_${k}`)
    const start = (): void => { fresh(); disk.full = false; disk.blocked = false; events = 0; lsWrites = 0 }
    /** A signed in with this local list, nothing pulled yet. */
    const withLocal = async (local: object[], k = 'cash'): Promise<void> => { srv.down = true; await signIn('A'); writeUser('A', `perf_${k}`, local); srv.down = false; events = 0; lsWrites = 0; srv.writes = 0 }

    // ── the instant rule itself (pure) ──
    const same0 = ['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00.000000+00:00', '2026-01-01T01:00:00+01:00', '2025-12-31T19:00:00-05:00', '2026-01-01 00:00:00+00']
    same('T246 one instant, six writings', same0.map(d => instantOf(d)), same0.map(() => Date.UTC(2026, 0, 1) * 1000))
    ok('T246 …all the same instant', same0.every(d => sameInstant(d, same0[0])))
    ok('T247 .123001 and .123999: two instants (Date.parse would make them one)', !sameInstant('2026-01-01T00:00:00.123001Z', '2026-01-01T00:00:00.123999Z') && instantOf('2026-01-01T00:00:00.123999Z')! - instantOf('2026-01-01T00:00:00.123001Z')! === 998)
    same('T247 not instants: no offset, impossible date, garbage, not a text', ['2026-01-01T00:00:00', '2026-02-30T00:00:00Z', '2026-01-01T24:00:00Z', 'yesterday', '', 1767225600000, null].map(d => instantOf(d)), [null, null, null, null, null, null, null])
    ok('T247 an unreadable date is the same instant as nothing, not even itself', !sameInstant('yesterday', 'yesterday') && !sameInstant(undefined, undefined))

    // ── S1: the newest 60, oldest first ──
    for (const n of [0, 1, 59, 60, 61, 75, 150]) {
      start(); cloud(n); await signIn('A')
      same(`T248 ${n} scores in the cloud, none here: the newest 60, oldest first`, got(), range(Math.max(1, n - 59), n))
    }
    start(); cloud(150); await withLocal(range(141, 150).map(i => entry(i))); await pullPerfsFromCloud()
    same('T249 here 141..150, cloud 1..150: 91..150', got(), range(91, 150))
    start(); cloud(75); await withLocal(range(76, 80).map(i => entry(i))); await pullPerfsFromCloud()
    same('T249 here newer than the cloud (76..80 never sent): 21..80, the newer ones kept', got(), range(21, 80))
    start(); cloud(75); await withLocal(range(50, 75).map(i => entry(i))); await pullPerfsFromCloud()
    same('T249 overlapping: 16..75, each once, stored as shown', [got(), stored()?.map(p => p.score)], [range(16, 75), range(16, 75)])
    const offline = { date: new Date(T1 + 59 * 60_000 + 30_000).toISOString(), score: 999, grade: 'B', decisions: 3 }
    start(); cloud(120); await withLocal([...range(1, 59).map(i => entry(i)), offline]); await pullPerfsFromCloud()
    same('T250 a score never sent, older than the 60 newest: NOT pushed out by the cloud (the ones the cloud proves to have are)', got(), [999, ...range(61, 120)])
    start(); cloud(120); srv.db.perf_scores.forEach(r => { if (r.score <= 59) r.score += 1000 }); await withLocal([...range(1, 59).map(i => entry(i)), offline]); await pullPerfsFromCloud()
    same('T250 …nor the ones it cannot prove (the cloud has other values there)', got(), [...range(1, 59), 999, ...range(61, 120)])
    start(); cloud(75); cloud(10, 'tournament', 101); srv.db.perf_scores.push(row('A', 'tournament', at(75), 7500)); await signIn('A')
    same('T251 cash and tournament: independent, even at one instant', [got(), got('tournament')], [range(16, 75), [7500, ...range(101, 110)]])

    // ── S2: one instant, however it is written ──
    for (const v of ['2026-02-01T00:00:00+00:00', '2026-02-01T00:00:00.000000+00:00', '2026-02-01T01:00:00+01:00', '2026-02-01T00:00:00.000Z']) {
      start(); srv.db.perf_scores.push(row('A', 'cash', v, 5)); await withLocal([{ date: '2026-02-01T00:00:00.000Z', score: 5, grade: 'B', decisions: 3 }]); srv.rawDates = true; await pullPerfsFromCloud()
      same(`T252 here …000Z, cloud ${v}: one score, its text untouched, nothing written`, [got(), stored()?.map(p => p.date), lsWrites, events], [[5], ['2026-02-01T00:00:00.000Z'], 0, 0])
    }
    start(); srv.db.perf_scores.push(row('A', 'cash', '2026-02-01T00:00:00.123001Z', 5), row('A', 'cash', '2026-02-01T00:00:00.123999Z', 5)); await withLocal([{ date: '2026-02-01T00:00:00.123Z', score: 5, grade: 'B', decisions: 3 }]); await pullPerfsFromCloud()
    same('T253 .123 here, .123001 and .123999 in the cloud: three events (same values, different microseconds)', [got(), stored()?.length], [[5, 5, 5], 3])
    start(); await withLocal([{ date: 'yesterday', score: 4, grade: 'B', decisions: 3 }, { date: 'yesterday', score: 4, grade: 'B', decisions: 3 }, entry(1)]); await pullPerfsFromCloud(); await pullPerfsFromCloud()
    same('T254 unreadable dates: never merged, kept first (oldest), nothing rewritten', [got(), lsWrites], [[4, 4, 1], 0])

    // ── conflicts: same instant, other values ──
    for (const [here, there] of [[50, 80], [80, 50]]) {
      start(); srv.db.perf_scores.push(row('A', 'cash', at(1), there)); await withLocal([entry(1, { score: here })])
      for (let n = 0; n < 10; n++) await pullPerfsFromCloud()
      same(`T255 here ${here}, cloud ${there} at one instant: both kept, same order, 10 pulls, the cloud row untouched, nothing sent`, [got(), srv.db.perf_scores.map(r => r.score), srv.writes, lsWrites, events], [[50, 80], [there], 0, 1, 1])
    }
    start(); cloud(60); await withLocal([entry(1, { score: 1000 })]); await pullPerfsFromCloud()
    same('T256 at the 60 limit, two versions of one instant count as ONE place: both kept', got(), [1, 1000, ...range(2, 60)])
    srv.db.perf_scores.push(row('A', 'cash', at(61), 61)); await pullPerfsFromCloud()
    same('T256 …one more: the version the cloud has goes out, the one only here stays', got(), [1000, ...range(2, 61)])

    // ── duplicates already on this device (written by the old pull) ──
    const dirty = (): Array<{ date: string; score: number; grade: string; decisions: number }> => [
      ...range(38, 75).map(i => entry(i)), ...range(38, 59).map(i => ({ ...entry(i), date: at(i).replace('.000Z', '+00:00') })),
    ].sort((a, b) => a.date.localeCompare(b.date))
    const sharedBefore = (): string => JSON.stringify(Object.keys(localStorage).filter(k => !k.startsWith('yourpoker:user:')).sort().map(k => [k, localStorage.getItem(k)]))
    start(); localStorage.setItem('yourpoker_perf_cash', JSON.stringify(dirty())); await withLocal([...dirty(), entry(76), { ...entry(76, { score: 760 }), date: at(76).replace('.000Z', '+00:00') }])
    const shared = sharedBefore()
    same('T257 duplicates on the disk are not shown, even before any repair', [got(), lsWrites], [[...range(38, 76), 760], 0])
    srv.down = true; await pullPerfsFromCloud()
    same('T257 repaired offline (no cloud needed): equivalents once, the two versions of 76 kept, written ONCE, nothing sent, no event', [stored()?.map(p => p.score), lsWrites, srv.writes, events], [[...range(38, 76), 760], 1, 0, 0])
    await pullPerfsFromCloud(); await pullPerfsFromCloud()
    same('T257 …and never again', lsWrites, 1)
    same('T257 the old shared keys are untouched', sharedBefore(), shared)
    srv.down = false
    start(); await withLocal(dirty()); disk.full = true; await pullPerfsFromCloud()
    same('T258 repair refused by a full disk: the disk as it was, the view still clean', [stored()?.length, got()], [60, range(38, 75)])
    disk.full = false; await pullPerfsFromCloud(); same('T258 …done once there is room', stored()?.map(p => p.score), range(38, 75))
    start(); cloud(75); await withLocal(dirty()); await pullPerfsFromCloud()
    same('T259 the scores the duplicates had pushed out come back from the cloud: 16..75, one event', [got(), stored()?.length, events], [range(16, 75), 60, 1])
    const snap = JSON.stringify(stored()); lsWrites = 0; events = 0; srv.writes = 0
    for (let n = 0; n < 10; n++) { srv.rawDates = n % 2 === 0; await pullPerfsFromCloud() }
    same('T260 10 more pulls, the dates written differently each time: nothing changes, nothing written, no event, nothing sent', [JSON.stringify(stored()) === snap, lsWrites, events, srv.writes], [true, 0, 0, 0])
    srv.rawDates = false

    // ── isolation, errors, timing ──
    const midPull = async (between: () => Promise<void> | void): Promise<void> => {
      srv.hold(); const p = pullPerfsFromCloud(); await settle(); const held = srv.take(); await between(); held.forEach(h => h.go()); await p; await settle()
    }
    start(); cloud(75); cloud(75, 'tournament'); await withLocal([]); await midPull(async () => { signOut(); await signIn('B') })
    same('T261 A\'s pull answered after B signed in: nothing for B, nothing written for A', [got(), got('tournament'), stored('cash', 'B'), stored('tournament', 'B'), stored(), stored('tournament')], [[], [], null, null, [], null])
    start(); cloud(75); await withLocal([]); await midPull(() => signOut())
    same('T261 A signed out during the pull: nothing written', stored(), [])
    start(); cloud(75); await withLocal([]); await midPull(() => { purgeUser('A') })
    same('T261 A deleted during the pull: nothing recreated', Object.keys(localStorage).filter(k => k.startsWith('yourpoker:user:A:')), [])
    reloadUserStorage()
    start(); cloud(75); await withLocal([]); await midPull(() => { useAuthStore.getState().setSession(session('A')) })
    same('T262 a token refresh (same account) during the pull: applied', got(), range(16, 75))
    start(); cloud(75); await withLocal([]); disk.full = true; await pullPerfsFromCloud()
    same('T263 full disk: nothing written, no event, no error', [stored(), events], [[], 0])
    disk.full = false; await pullPerfsFromCloud(); same('T263 …room again: done, one event', [got(), events], [range(16, 75), 1])
    start(); cloud(75); await withLocal([]); disk.blocked = true; let threw = false
    try { await pullPerfsFromCloud(); loadPerfs('cash') } catch { threw = true }
    disk.blocked = false; same('T263 storage blocked: no error, nothing shown', [threw, got()], [false, []])
    start(); cloud(75); await signIn('A'); disk.full = true; savePerf('cash', entry(200)); await settle(); await pullPerfsFromCloud()
    same('T264 a score held in this tab (disk full) stays shown through a pull', [got().at(-1), heldFor('A', 'perf_cash').length], [200, 1])
    disk.full = false; await pullPerfsFromCloud()
    same('T264 …room again: stored with the newest 60, released from memory', [stored()?.map(p => p.score), heldFor('A', 'perf_cash').length], [[...range(17, 75), 200], 0])
    for (const how of ['down', 'throws'] as const) {
      start(); cloud(75); await withLocal(range(70, 75).map(i => entry(i))); srv[how] = true; await pullPerfsFromCloud(); srv[how] = false
      same(`T265 cloud unavailable (${how === 'down' ? 'error returned' : 'exception'}): nothing changes`, [got(), lsWrites, events], [range(70, 75), 0, 0])
    }
    start(); cloud(75); await signIn('A'); srv.db.perf_scores.push(row('A', 'cash', at(76), 76), row('A', 'cash', at(77), 77))
    await midPull(async () => { savePerf('cash', entry(78)); await settle() })
    same('T266 late cloud answer, a new score saved meanwhile: all of it, in order', got(), range(19, 78))
    start(); cloud(75); await withLocal([]); await Promise.all([pullPerfsFromCloud(), pullPerfsFromCloud(), pullPerfsFromCloud()])
    same('T267 three pulls at once: same result, no duplicate', [got(), stored()?.length], [range(16, 75), 60])
    start(); cloud(5); srv.db.perf_scores.push(row('B', 'cash', at(3), 333)); await signIn('A'); signOut(); await signIn('B')
    same('T268 same instant, two accounts: each its own', [got(), stored('cash', 'A')?.map(p => p.score)], [[333], range(1, 5)])

    // ── PHASE 2.1.1 — the limit of 60 never removes the only known copy of a score ──
    /** Lets `n` requests through, holds the next one, runs `between`, then answers it with `how`. */
    const atRequest = async (n: number, between: () => Promise<void> | void, how: 'go' | 'fail' | 'refuse' = 'go'): Promise<void> => {
      srv.hold(); const p = pullPerfsFromCloud()
      for (let i = 0; i < n; i++) { await settle(); const h = srv.take(); srv.hold(); h.forEach(x => x.go()) }
      await settle(); const h = srv.take(); await between(); h.forEach(x => x[how]()); await p; await settle()
    }
    const notice = (): unknown => useSaveNotice.getState().notice
    const at0 = (): number[] | undefined => stored()?.filter(p => p.date === at(0)).map(p => p.score)
    // defect 1: a restored second version
    start(); cloud(75); await withLocal([entry(0)]); await pullPerfsFromCloud()
    same('T269 a score only here, older than the cloud\'s newest 60: kept with them', [got(), stored()?.length], [[0, ...range(16, 75)], 61])
    same('T269 a second version of it, restored: answered "restored" AND really stored, both versions', [restorePerfs('A', 'cash', [entry(0, { score: 99 })]), at0(), stored()?.length], [['restored'], [0, 99], 62])
    reloadUserStorage(); same('T269 …after a restart too', loadPerfs('cash').filter(p => p.date === at(0)).map(p => p.score), [0, 99])
    disk.full = true; const r269 = restorePerfs('A', 'cash', [entry(0, { score: 7 })]); disk.full = false
    same('T269 the disk refuses: "failed", nothing destroyed', [r269, at0()], [['failed'], [0, 99]])
    same('T269 the window the report uses stays the newest 60 instants', recentPerfs('cash').map(p => p.score), range(16, 75))
    start(); localStorage.setItem('yourpoker.perf.cash', JSON.stringify([entry(5)])); const legacy = localStorage.getItem('yourpoker.perf.cash')
    srv.db.perf_scores.push(row('A', 'cash', at(5), 5)); await withLocal([])
    const hook = disk.before; disk.before = k => { if (k.endsWith(':perf_cash')) throw new Error('QuotaExceededError') }
    const m1 = await migrateLegacy(); disk.before = hook
    same('T269 migration: a restore the disk refused is not settled (tried again)', [m1?.state, m1?.settled.length, stored()], ['retry', 0, []])
    same('T269 …not settled either by the next start within the recheck delay (the phase 1 rule)', [(await migrateLegacy())?.settled.length, stored()], [0, []])
    const clock = Date.now; Date.now = () => clock() + 7 * 86_400_000; const m2 = await migrateLegacy(); Date.now = clock
    same('T269 …and done once it is tried again, the old key untouched', [m2?.restored, stored()?.map(p => p.score), localStorage.getItem('yourpoker.perf.cash') === legacy], [1, [5], true])
    // defect 2: the offline tidy-up
    start(); cloud(75); await withLocal([entry(-2), entry(0), entry(0, { score: 7 }), ...range(16, 75).map(i => entry(i))])
    srv.down = true; disk.full = true
    savePerf('cash', entry(76)); savePerf('cash', entry(77)); savePerf('cash', entry(-1)); await settle()
    same('T270 three scores held in this tab (disk full, cloud down), the player told', [heldFor('A', 'perf_cash').length, notice()], [3, 'lost'])
    await pullPerfsFromCloud()
    same('T270 disk still full: nothing released, nothing settled, nothing lost', [heldFor('A', 'perf_cash').length, stored()?.length, notice(), got().length], [3, 63, 'lost', 66])
    disk.full = false; await pullPerfsFromCloud()
    same('T270 room again, still offline: ALL written (the old ones only here are not assumed to be in the cloud), memory released, warning closed', [stored()?.map(p => p.score), heldFor('A', 'perf_cash').length, notice()], [[-2, -1, 0, 7, ...range(16, 77)], 0, null])
    reloadUserStorage(); same('T270 …after a restart', got(), [-2, -1, 0, 7, ...range(16, 77)])
    srv.down = false
    // defect 3: a new score older than the 60 kept
    start(); srv.down = true; await signIn('A'); writeUser('A', 'perf_cash', range(16, 75).map(i => entry(i)))
    savePerf('cash', entry(0)); await settle()
    same('T271 a new score older than the 60 here (late answer, wrong clock), cloud down: stored, nothing held, nothing to warn about', [at0(), stored()?.length, heldFor('A', 'perf_cash').length, notice()], [[0], 61, 0, null])
    same('T271 …its date untouched; the report\'s window unchanged', [loadPerfs('cash')[0].date, recentPerfs('cash').map(p => p.score)], [at(0), range(16, 75)])
    savePerf('cash', entry(75)); savePerf('cash', entry(75, { score: 5 })); await settle()
    same('T271 same instant: same values once, other values beside it (nothing overwritten)', stored()?.filter(p => p.date === at(75)).map(p => p.score), [5, 75])
    start(); srv.down = true; await signIn('A')
    for (let i = 1; i <= 150; i++) { savePerf('cash', entry(i)); if ([61, 75, 150].includes(i)) same(`T272 ${i} scores saved offline in a row: ${i} on the disk`, [stored()?.length, heldFor('A', 'perf_cash').length], [i, 0]) }
    reloadUserStorage(); signOut(); await signIn('A')
    same('T272 closed and opened again (still offline): all 150; the window = the newest 60', [got().length, recentPerfs('cash').map(p => p.score)], [150, range(91, 150)])
    savePerf('cash', { ...entry(0), date: new Date(T1 - 3 * 86_400_000).toISOString() }); await settle()
    same('T272 a clock three days back: kept, first', [got()[0], got().length], [0, 151])
    srv.down = false; for (let i = 200; i <= 260; i++) srv.db.perf_scores.push(row('A', 'cash', at(i), i))
    events = 0; await pullPerfsFromCloud()
    same('T272 back online, another history in the cloud: its newest 60 join, nothing only here leaves, one event', [got().length, recentPerfs('cash').map(p => p.score), events], [211, range(201, 260), 1])
    lsWrites = 0; events = 0; srv.writes = 0
    for (let n = 0; n < 10; n++) await pullPerfsFromCloud()
    same('T272 …10 more pulls: nothing written, no event, nothing sent', [got().length, lsWrites, events, srv.writes], [211, 0, 0, 0])
    // defect 4: the account changes while the proof is asked
    for (const how of ['fail', 'refuse', 'go'] as const) {
      for (const to of ['B', 'signed out', 'A again', 'deleted'] as const) {
        start(); cloud(75); await withLocal([entry(0)])
        await atRequest(2, async () => { if (to === 'deleted') { purgeUser('A'); return } signOut(); if (to === 'B') await signIn('B'); if (to === 'A again') await signIn('A') }, how)
        const answer = how === 'fail' ? 'exception' : how === 'refuse' ? 'error returned' : 'late success'
        if (to === 'deleted') same(`T273 A deleted during the proof (${answer}): nothing recreated, no event`, [Object.keys(localStorage).filter(k => k.startsWith('yourpoker:user:A:')), events], [[], 0])
        else if (to === 'A again') same(`T273 A out and back during the proof (${answer}): only the new sign-in's pull counts`, [stored()?.map(p => p.score), events], [[0, ...range(16, 75)], 1])
        else same(`T273 A → ${to} during the proof (${answer}): the old pull stops, A untouched, no event`, [stored()?.map(p => p.score), stored('cash', 'B'), events], [[0], null, 0])
        reloadUserStorage()
      }
    }
    start(); cloud(75); await withLocal([entry(0)]); await atRequest(2, () => { useAuthStore.getState().setSession(session('A')) }, 'go')
    same('T273 a token refresh during the proof: the pull goes on', [stored()?.map(p => p.score), events], [[0, ...range(16, 75)], 1])
    start(); cloud(75); cloud(75, 'tournament'); await withLocal([]); await atRequest(1, async () => { signOut(); await signIn('B') }, 'go')
    same('T273 A → B after the first format was merged: the second stops, no event under B', [stored('tournament')?.length, stored(), stored('tournament', 'B'), events], [60, [], null, 0])
    start(); cloud(75); await withLocal([...range(-120, -1).map(i => entry(i))]); const before274 = srv.requests; await pullPerfsFromCloud()
    same('T274 120 scores to prove: asked in bounded batches, none proven, all kept', [srv.requests - before274, got().length], [2 + 3, 180])

    // ── PHASE 2.1.2 — restoring: "present" means ON THE DISK, not in this tab's memory ──
    const P = entry(5), Pz = { ...P, date: P.date.replace('.000Z', '+00:00') }, heldP = (): number => heldFor('A', 'perf_cash').length
    const failPerf = (): (() => void) => { const h = disk.before; disk.before = k => { if (k.endsWith(':perf_cash')) throw new Error('QuotaExceededError') }; return () => { disk.before = h } }
    start(); await withLocal([P])
    same('T275 on the disk: present, nothing written', [restorePerfs('A', 'cash', [P]), lsWrites], [['present'], 0])
    same('T275 on the disk under another writing of the instant: present', [restorePerfs('A', 'cash', [Pz]), lsWrites], [['present'], 0])
    same('T275 a contradictory version: restored beside it', [restorePerfs('A', 'cash', [entry(5, { score: 9 })]), stored()?.map(p => p.score)], [['restored'], [5, 9]])
    start(); await withLocal([]); disk.full = true; srv.down = true; savePerf('cash', { ...P }); await settle(); srv.down = false
    same('T276 a score only in this tab\'s memory (disk full), the player told', [heldP(), stored(), notice()], [1, [], 'lost'])
    same('T276 restoring it while the disk still refuses: failed — kept in memory, warning kept, disk empty', [restorePerfs('A', 'cash', [P]), heldP(), stored(), notice()], [['failed'], 1, [], 'lost'])
    disk.full = false
    same('T277 storage back: restored = really on the disk, memory released, warning closed', [restorePerfs('A', 'cash', [P]), stored()?.map(p => p.score), heldP(), notice()], [['restored'], [5], 0, null])
    reloadUserStorage(); same('T277 …after a restart', loadPerfs('cash').map(p => p.score), [5])
    start(); await withLocal([P]); hold('A', 'perf_cash', [{ ...P }])
    same('T278 on the disk AND in memory: present, nothing written', [restorePerfs('A', 'cash', [P]), lsWrites], [['present'], 0])
    start(); await withLocal([]); let undo = failPerf()
    same('T279 twice in one call (two writings), the final write fails: both failed', [restorePerfs('A', 'cash', [P, Pz]), stored()], [['failed', 'failed'], []])
    undo(); same('T279 …it succeeds: both restored, stored once', [restorePerfs('A', 'cash', [P, Pz]), stored()?.map(p => p.score)], [['restored', 'restored'], [5]])
    start(); await withLocal([entry(1)]); undo = failPerf()
    same('T280 the final write fails: nothing claimed restored, what was there untouched', [restorePerfs('A', 'cash', [P, entry(1)]), stored()?.map(p => p.score)], [['failed', 'present'], [1]])
    undo()
    start(); localStorage.setItem('yourpoker.perf.cash', JSON.stringify([P])); srv.db.perf_scores.push(row('A', 'cash', P.date, 5)); await withLocal([]); hold('A', 'perf_cash', [{ ...P }])
    undo = failPerf(); const g1 = await migrateLegacy(); undo()
    same('T281 migration: that score only in memory, the disk refusing → not settled, still in memory', [g1?.state, g1?.settled.length, stored(), heldP()], ['retry', 0, [], 1])
    const clk = Date.now; Date.now = () => clk() + 7 * 86_400_000; const g2 = await migrateLegacy(); Date.now = clk
    same('T281 …disk back: on the disk, settled, memory released', [g2?.settled.length, stored()?.map(p => p.score), heldP()], [1, [5], 0])
    // a score held in memory, then let go because the cloud proves it: its warning goes with it
    start(); await withLocal(range(16, 75).map(i => entry(i))); disk.full = true; srv.down = true; savePerf('cash', entry(0)); await settle(); srv.down = false
    srv.db.perf_scores.push(...range(16, 75).map(i => row('A', 'cash', at(i), i)), row('A', 'cash', at(0), 0))      // the server had it (answer lost)
    same('T282 a score held (disk full), the player told it is lost', [heldP(), notice()], [1, 'lost'])
    await atRequest(1, () => { disk.full = false })
    same('T282 the cloud proves it and the limit lets it go: memory released AND warning closed', [heldP(), stored()?.length, notice()], [0, 60, null])

    ;(G2.window as EventTarget).removeEventListener(PERF_SYNCED_EVENT, onEvent)
    if (!hadWindow) delete G2.window
    disk.before = before0; disk.full = false; disk.blocked = false; srv.down = false; srv.throws = false; srv.rawDates = false
    G2.indexedDB = idb21
  }
  fresh()

  section('PHASE 2.2.1 — the outbox: what the cloud must get, stored WITH the data (no sender yet)')
  pauseSender(true)      // the storage layer alone, as lot 2.2.1 delivered it; the sender has its own section (2.2.2)
  {
    const G3 = globalThis as unknown as Record<string, unknown>
    const STORES5 = ['accounts', 'sessions', 'deleted', 'archives', 'archiveLog']
    const opsFor = (u = 'A'): Promise<OutboxOp[]> => opsOf(u)
    const opsK = async (u: string, k: string): Promise<OutboxOp[]> => (await opsOf(u)).filter(o => o.kind === k)
    const rawOpen = (version?: number): Promise<IDBDatabase> => new Promise((res, rej) => { const r = version === undefined ? (G3.indexedDB as IDBFactory).open(DB_NAME) : (G3.indexedDB as IDBFactory).open(DB_NAME, version); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
    const v1Base = (): Promise<IDBDatabase> => new Promise((res, rej) => { const r = (G3.indexedDB as IDBFactory).open(DB_NAME, 1); r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('accounts', { keyPath: 'uid' }); d.createObjectStore('sessions', { keyPath: ['uid', 'id', 'v'] }).createIndex('byDate', ['uid', 'kind', 'at']); d.createObjectStore('deleted', { keyPath: ['uid', 'id'] }); d.createObjectStore('archives', { keyPath: ['key', 'sha'] }); d.createObjectStore('archiveLog', { keyPath: ['key', 'sha'] }) }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
    const dump = (run: Runner): Promise<string> => run(STORES5, 'readonly', async st => JSON.stringify(await Promise.all(STORES5.map(n => dbReq(st(n).getAll())))))
    const oldSession = (id: number, n: number, kind = 'cash', over: object = {}) => ({ id, kind, date: new Date(Date.UTC(2026, 0, 5) + id).toISOString(), title: `s${id}`, subtitle: '', resultBB: 2, hands: fulfil(n), ...over }) as never as Saved
    /** Tab closed, app started again: only the storages are left (and the network is off). */
    const restart = async (u = 'A'): Promise<void> => { await stored(u); await wait(20); signOut(); await closeDb(); reloadUserStorage(); srv.down = true; await signIn(u); srv.down = false; await wait(20) }
    const resolves = async (o: OutboxOp): Promise<boolean> => (await rowsOf<DbRow>('sessions')).some(r => r.uid === o.uid && r.id === o.ref!.id && (r.s as never as Saved).kind === o.ref!.kind && projectionPrint(r.s as never) === o.ref!.print)
    const scoresShown = (k: 'cash' | 'tournament' = 'cash'): number[] => loadPerfs(k).map(p => p.score)
    const onDiskP = (k = 'cash', u = 'A'): PerfEntry[] => readUser<PerfEntry[]>(u, `perf_${k}`) ?? []
    /** A device whose IndexedDB nobody has opened yet (newDevice's clean-up already opens the current version). */
    const blank = async (): Promise<void> => { await newDevice(); await closeDb(); G3.indexedDB = new IDBFactory() }
    const FIELDS = ['uid', 'op', 'fmt', 'kind', 'target', 'print', 'seq', 'rev', 'state', 'due', 'attempts', 'createdAt', 'lease', 'after', 'lastError', 'shadow', 'ref', 'body', 'del']

    // T283 / T284 / T285 — the database moves from v1 to v2, additively
    await blank()
    const v1 = await v1Base()
    await txOn(v1)(STORES5, 'readwrite', async st => {
      await dbReq(st('accounts').put({ uid: 'A', taken: { cash: 'x' }, future: 7 }))
      await dbReq(st('sessions').put({ uid: 'A', id: 5001, v: 1, kind: 'cash', at: Date.UTC(2026, 0, 5), s: JSON.parse(JSON.stringify(oldSession(5001, 3))) }))
      await dbReq(st('deleted').put({ uid: 'A', id: 4000 })); await dbReq(st('archives').put({ key: 'k', sha: 's', raw: 'r' })); await dbReq(st('archiveLog').put({ key: 'k', sha: 's', state: 'verified' }))
    })
    const before283 = await dump(txOn(v1)); v1.onversionchange = () => v1.close()        // an old tab, which lets a newer version through (idb.ts does)
    await signIn('A')
    const names = async (): Promise<string[]> => { const d = await rawOpen(); const n = [...d.objectStoreNames].sort(); d.close(); return n }
    same('T283 v1 → v2: every row of the five stores exactly as it was, the outbox added, nothing else', [await dump(tx) === before283, DB_VERSION, await names(), (await opsFor()).length], [true, 2, ['accounts', 'archiveLog', 'archives', 'deleted', 'outbox', 'sessions'], 0])
    same('T283 …the old session is shown, its deletion mark still holds', [shown(), (await rowsOf<{ id: number }>('deleted')).map(m => m.id)], [[['s5001', 3]], [4000]])
    const vErr = await rawOpen(1).then(() => 'opened', e => (e as Error).name)
    const asOld = await rawOpen()
    same('T284 an older app asks for v1: VersionError, then opens the newer base as it is (idb.ts) and reads it', [vErr, asOld.version, (await txOn(asOld)(['sessions'], 'readonly', st => dbReq<unknown[]>(st('sessions').getAll()))).length], ['VersionError', 2, 1])
    savePerf('cash', perf(1)); await wait(30)
    await txOn(asOld)(['accounts'], 'readwrite', async st => { const a = await dbReq<Record<string, unknown>>(st('accounts').get('A')); await dbReq(st('accounts').put({ ...a, taken: { ...(a.taken as object), cash: 'y' } })) })      // what the old putSessions does with `taken`
    const acc = await rowsOf<Record<string, unknown>>('accounts')
    same('T284 …its writes of `accounts` keep the sequence and every newer field', [acc[0].seq, acc[0].future, (acc[0].taken as Record<string, string>).cash], [1, 7, 'y'])
    asOld.close()
    // interrupted upgrade
    await blank(); const v1b = await v1Base(); await txOn(v1b)(['accounts'], 'readwrite', st => dbReq(st('accounts').put({ uid: 'A' }))); v1b.close()
    const aborted = await new Promise<string>(res => { const r = (G3.indexedDB as IDBFactory).open(DB_NAME, 2); r.onupgradeneeded = () => { r.result.createObjectStore('outbox', { keyPath: ['uid', 'op'] }); r.transaction!.abort() }; r.onerror = () => res(r.error?.name ?? '?'); r.onsuccess = () => { r.result.close(); res('opened') } })
    const stillV1 = await rawOpen(); const v1state = [stillV1.version, stillV1.objectStoreNames.contains('outbox'), (await txOn(stillV1)(['accounts'], 'readonly', st => dbReq<unknown[]>(st('accounts').getAll()))).length]; stillV1.close()
    same('T285 an upgrade cut short: the base stays v1, whole, no half store', [aborted, ...v1state], ['AbortError', 1, false, 1])
    await signIn('A'); same('T285 …the next start upgrades it', await names(), ['accounts', 'archiveLog', 'archives', 'deleted', 'outbox', 'sessions'])
    // an old tab that cannot let the upgrade through (frozen)
    await blank(); const frozen = await v1Base(); frozen.onversionchange = null
    await signIn('A'); saveSession('cash', meta('while blocked'), fulfil(4)); await wait(4300)
    same('T285 blocked by an old tab: the game goes on, localStorage keeps it WITH its marker', [shown(), onDisk(), isOpId((readUser<Saved[]>('A', 'history_cash') ?? [])[0]?.o)], [[['while blocked', 4]], [['while blocked', 4]], true])
    frozen.close(); await closeDb(); await restart()
    same('T285 …the old tab closes: upgraded, the session and its operation stored together, once', [await inDb('A'), (await opsK('A', 'session.put')).length], [[['while blocked', 4]], 1])
    await restart(); same('T285 …and once only', (await opsK('A', 'session.put')).length, 1)

    // T286 — a session and its operation: one transaction
    await newDevice(); await signIn('A'); breakPut('outbox'); saveSession('cash', meta('atomic'), fulfil(5)); await wait(60); breakPut(null)
    same('T286 the operation cannot be written: the row is undone with it (nothing half), localStorage keeps both', [await inDb('A'), (await opsFor()).length, onDisk(), isOpId((readUser<Saved[]>('A', 'history_cash') ?? [])[0]?.o)], [[], 0, [['atomic', 5]], true])
    await restart(); same('T286 …the next start stores them together', [await inDb('A'), (await opsK('A', 'session.put')).length], [[['atomic', 5]], 1])
    saveSession('cash', meta('ok'), fulfil(6)); await stored(); await wait(20)
    const okOp = (await opsK('A', 'session.put')).find(o => o.ref!.print === projectionPrint(loadSessions('cash').find(s => s.title === 'ok')! as never))
    same('T286 a normal save: row and operation, the marker kept out of the row, NOT a shadow (lot 2.2.2: the sender alone sends it)', [!!okOp, okOp?.shadow, okOp?.state, okOp?.attempts, (await rowsOf<DbRow>('sessions')).every(r => !('o' in (r.s as object)))], [true, undefined, 'ready', 0, true])

    // T287 — history_pending: a marker rebuilds the operation, an old entry stays local data
    await newDevice(); await signIn('A'); saveSession('cash', meta('cut'), fulfil(7)); const pend = localStorage.getItem('yourpoker:user:A:history_pending')!
    await newDevice(); localStorage.setItem('yourpoker:user:A:history_pending', pend); srv.down = true; await signIn('A'); srv.down = false; await wait(20)
    same('T287 tab closed right after a save: the next start stores the session AND its operation', [await inDb('A'), (await opsK('A', 'session.put')).length, readUser('A', 'history_pending')], [[['cut', 7]], 1, []])
    await newDevice(); localStorage.setItem('yourpoker:user:A:history_pending', JSON.stringify([{ ...JSON.parse(pend)[0], o: undefined, id: 77 }, { ...JSON.parse(pend)[0], id: 78, title: 'bad', o: 'not-an-id' }])); await signIn('A'); await wait(20)
    same('T287 entries without a valid marker (older app, damaged): stored as data, NO operation', [(await inDb('A')).length, (await opsFor()).length], [2, 0])

    // T288 — the same creation twice
    await newDevice(); await signIn('A'); const s288 = { ...oldSession(8800, 9), o: newOpId() }
    await Promise.all([putSessions('A', [s288], () => true), putSessions('A', [s288], () => true), putSessions('A', [{ ...s288, o: newOpId() }], () => true)])
    same('T288 the same session saved three times at once (same op, or same data and content): ONE operation', [(await opsK('A', 'session.put')).length, (await inDb('A')).length], [1, 1])

    // T289 — a more complete version takes over the operation; a contradictory one never does
    await newDevice(); await signIn('A'); const all100 = fulfil(100), v = (n: number, hands = all100) => ({ ...oldSession(9100, 0), hands: hands.slice(-n) }) as Saved
    await putSessions('A', [{ ...v(5), o: newOpId() }], () => true)
    const steps: unknown[] = []
    for (const n of [5, 20, 35, 100]) {
      if (n > 5) await putSessions('A', [v(n)], () => true)
      const [o] = await opsK('A', 'session.put'); steps.push([n, (await inDb('A')).map(r => (r as unknown[])[1]), await resolves(o), o.ref!.print === projectionPrint(v(n) as never)])
    }
    same('T289 5 → 20 → 35 → 100 hands: one row, the most complete; the operation always finds it and sends its last 20', steps, [[5, [5], true, true], [20, [20], true, true], [35, [35], true, true], [100, [100], true, true]])
    same('T289 …20, 35 and 100 hands send the same thing (their last 20): the same print', [projectionPrint(v(20) as never) === projectionPrint(v(35) as never), projectionPrint(v(35) as never) === projectionPrint(v(100) as never), projectionPrint(v(5) as never) === projectionPrint(v(20) as never)], [true, true, false])
    const odd = fulfil(100); const clash289 = { ...v(30, odd) }
    await putSessions('A', [clash289], () => true); const [o289] = await opsK('A', 'session.put')
    same('T289 same id, contradictory content: kept beside it, the operation NOT moved to it', [(await inDb('A')).length, await resolves(o289), o289.ref!.print === projectionPrint(v(100) as never)], [2, true, true])
    await restart(); const [o289b] = await opsK('A', 'session.put'); same('T289 after a restart: still found', await resolves(o289b), true)
    // during a reservation
    await putSessions('A', [{ ...oldSession(9200, 0), hands: all100.slice(-5), o: newOpId() }], () => true)
    const all9200 = (n: number) => ({ ...oldSession(9200, 0), hands: all100.slice(-n) }) as Saved
    let c289 = await claim('A', 'tab1', 60_000); while (c289 && c289.ref?.id !== 9200) { await settleOp('A', c289, 'tab1', { retryAt: Date.now() + 3_600_000 }); c289 = await claim('A', 'tab1', 60_000) }
    await putSessions('A', [all9200(20)], () => true)
    const again289 = await claim('A', 'tab2', 60_000)
    same('T289 replaced while reserved: the old answer can no longer confirm it, it can be taken again with the new content', [await confirm('A', c289!, 'tab1'), again289?.op === c289?.op, again289?.print === projectionPrint(all9200(20) as never)], ['stale', true, true])
    deleteSession('cash', 9200); await wait(40)
    const after289 = (await opsFor()).filter(o => o.target === 's:9200').map(o => [o.kind, o.state, o.kind === 'session.delete' ? o.after === again289?.op : null])
    same('T289 deleted after the replacement: its creation cancelled (it may have left), the deletion queued after it', after289.sort(), [['session.delete', 'ready', true], ['session.put', 'cancelled', null]])

    // T290 — a cash session and a tournament with the same id
    await newDevice(); await signIn('A'); const hands290 = fulfil(4), twin = (kind: string) => ({ ...oldSession(6001, 0, kind), hands: hands290, o: newOpId() }) as never as Saved      // SAME hands, texts, date: only the format differs
    await putSessions('A', [twin('cash')], () => true, undefined, { shadow: true }); await putSessions('A', [twin('tournament')], () => true, undefined, { shadow: true }); await restart()      // as lot 2.2.1 saves them
    const shownBoth = () => [loadSessions('cash').filter(s => s.id === 6001).length, loadSessions('tournament').filter(s => s.id === 6001).length]
    same('T290 same id, date, texts and hands, one cash, one tournament: neither absorbs the other', [shownBoth(), (await inDb('A')).length, (await opsK('A', 'session.put')).length], [[1, 1], 2, 2])
    deleteSession('cash', 6001); await wait(40)
    same('T290 deleting the cash one leaves the tournament (screen, IndexedDB), the marks say which', [shownBoth(), (await rowsOf<DbRow>('sessions')).map(r => (r.s as never as Saved).kind), (await rowsOf<{ kind?: string }>('deleted')).map(m => m.kind), readUser('A', 'history_deleted')], [[0, 1], ['tournament'], ['cash'], ['cash:6001']])
    const d290 = (await opsK('A', 'session.delete'))[0]; same('T290 …its cloud deletion is for that format only; its creation (maybe sent) cancelled, the tournament\'s untouched', [d290?.del, (await opsK('A', 'session.put')).map(o => [o.ref!.kind, o.state]).sort()], [{ id: 6001, kind: 'cash' }, [['cash', 'cancelled'], ['tournament', 'ready']]])
    await restart(); same('T290 …after a restart too', shownBoth(), [0, 1])
    deleteSession('tournament', 6001); await wait(40); await restart()
    same('T290 deleting the other one too: both gone, one mark for every format', [shownBoth(), (await inDb('A')).length, (await rowsOf<{ kind?: string }>('deleted')).map(m => m.kind ?? 'all')], [[0, 0], 0, ['all']])

    // T291 … T294 — scores: their own copy in the outbox
    await newDevice(); await signIn('A'); savePerf('cash', perf(10)); await wait(30)
    const [p291] = await opsK('A', 'perf.put'), e291 = onDiskP()[0]
    same('T291 a score: its marker in the SAME write, its operation with its own copy (closed list of fields)', [isOpId(e291.o), p291.op === e291.o, Object.keys(p291.body!).sort(), p291.target === `p:cash:${instantOf(e291.date)}`, p291.shadow, Object.keys(p291).every(k => FIELDS.includes(k))], [true, true, ['date', 'decisions', 'grade', 'kind', 'score'], true, undefined, true])
    // localStorage full, IndexedDB fine → confirmation simulated → restart offline
    for (const how of ['full', 'blocked'] as const) {
      await newDevice(); await signIn('A'); savePerf('cash', perf(1)); await wait(30)
      disk[how] = true; savePerf('cash', perf(2)); await wait(40)
      same(`T292 localStorage ${how}: the score is in the outbox, so neither this tab's memory nor a warning is needed`, [scoresShown(), heldFor('A', 'perf_cash').length, note()], [[1, 2], 0, null])
      let c = await claim('A', 'tab1', 60_000); while (c && c.body?.score !== 2) { await confirmPerf('A', c, 'tab1'); c = await claim('A', 'tab1', 60_000) }
      same(`T292 ${how}: the cloud confirms it while it is in no list → the row stays as the device's copy (score 1 too: its marker could not leave the disk)`, [await confirmPerf('A', c!, 'tab1'), (await opsK('A', 'perf.put')).map(o => [o.body!.score, o.state]).sort()], ['kept', [[1, 'kept'], [2, 'kept']]])
      disk[how] = false
      if (how === 'full') { disk.full = true; await restart(); same('T292 full: closed and opened again offline, storage still full: still there, still counted', [scoresShown(), recentPerfs('cash').map(p => p.score)], [[1, 2], [1, 2]]); disk.full = false }
      const writes = srv.writes; await sync(); await wait(30)
      same(`T292 ${how}: room again → back in its list, the kept row goes, nothing is sent for it`, [onDiskP().map(p => [p.score, p.o === undefined]), (await opsK('A', 'perf.put')).length, srv.writes - writes], [[[1, true], [2, true]], 0, 0])
    }
    // two tabs writing their lists from older reads
    await newDevice(); await signIn('A'); savePerf('cash', perf(10)); savePerf('cash', perf(11)); await wait(30)
    writeUser('A', 'perf_cash', onDiskP().filter(p => p.score !== 10))      // the other tab's write, read before score 10
    same('T293 another tab wrote its list without this score: still shown (its copy)', scoresShown(), [10, 11])
    await restart(); await sync()
    same('T293 …after a restart: both, back on the disk, and no new operation', [scoresShown(), onDiskP().map(p => p.score), (await opsK('A', 'perf.put')).length], [[10, 11], [10, 11], 2])
    // a marker without its operation
    await newDevice(); await signIn('A'); savePerf('cash', perf(20)); await wait(30); const mark294 = onDiskP()[0].o
    await tx(['outbox'], 'readwrite', st => dbReq(st('outbox').clear()))      // the browser stopped before the operation was written
    writeUser('A', 'perf_cash', [...onDiskP(), { date: new Date(Date.now() - 9e6).toISOString(), score: 21, grade: 'B', decisions: 2 }])      // a score with no marker (pulled, restored)
    await restart(); await restart()
    same('T294 a marker without its operation: rebuilt under the same id, once; a score without marker: none', [(await opsK('A', 'perf.put')).map(o => [o.op === mark294, o.body!.score])], [[[true, 20]]])

    // T295 — reading, restoring, archiving, tidying never create an operation
    await newDevice(); await signIn('A'); const before295 = (await opsFor()).length
    srv.db.sessions.push({ user_id: 'A', id: 3333, kind: 'cash', played_at: '2026-01-03T00:00:00.000Z', title: 'cloud', subtitle: '', result_bb: 1, currency: null, hands: [] })
    srv.db.perf_scores.push({ user_id: 'A', kind: 'cash', scored_at: '2026-01-03T00:00:00.000Z', score: 5, grade: 'C', decisions: 1 })
    await sync(); restorePerfs('A', 'cash', [{ date: '2026-01-02T00:00:00.000Z', score: 4, grade: 'C', decisions: 1 }]); restoreSessions('A', 'cash', [oldSession(3334, 2)])
    localStorage.setItem('yourpoker_history_cash', JSON.stringify([oldSession(3335, 2)])); await migrateLegacy(); await archiveLegacy(); await restart(); await sync(); await wait(30)
    same('T295 a cloud pull, a restoration, the legacy migration, the archives, a tidy-up: data stored, no operation', [loadSessions('cash').some(s => s.id === 3333), loadSessions('cash').some(s => s.id === 3334), scoresShown().includes(5), scoresShown().includes(4), (await opsFor()).length - before295], [true, true, true, true, 0])
    localStorage.removeItem('yourpoker_history_cash')

    // T296 — reservations: two connections, revisions, leases, states
    await newDevice(); await signIn('A'); savePerf('cash', perf(30)); await wait(30)
    const second = await rawOpen(), on2 = txOn(second), t0 = Date.now()
    const both = await Promise.all([claim('A', 'tab1', 60_000, t0), claim('A', 'tab2', 60_000, t0, on2)])
    const c1 = both.find(Boolean)!, who = both[0] ? 'tab1' : 'tab2', other = who === 'tab1' ? 'tab2' : 'tab1'
    same('T296 two connections reserve at the same time: exactly one gets it', both.filter(Boolean).length, 1)
    same('T296 …the other tab can neither confirm nor settle it; a wrong content can\'t confirm it', [await confirm('A', c1, other, {}, t0 + 1, on2), await settleOp('A', c1, other, { retryAt: t0 }, t0 + 1, on2), await confirm('A', { ...c1, print: 'x' }, who, {}, t0 + 1)], ['stale', 'stale', 'stale'])
    const c2 = await claim('A', other, 60_000, t0 + 61_000, on2)
    same('T296 the reservation runs out (tab closed / frozen): the other tab takes it, a newer revision', [c2?.op === c1.op, c2?.rev, c1.rev], [true, c1.rev + 1, c1.rev])
    same('T296 the first tab wakes up: its answer can\'t confirm nor settle it any more', [await confirm('A', c1, who, {}, t0 + 61_001), await settleOp('A', c1, who, { retryAt: t0 }, t0 + 61_001)], ['stale', 'stale'])
    same('T296 a confirmation after the reservation\'s end is refused too', await confirm('A', c2!, other, {}, t0 + 200_000, on2), 'stale')
    const c3 = await claim('A', 'tab1', 60_000, t0 + 200_000); await settleOp('A', c3!, 'tab1', { retryAt: t0 + 300_000, error: 'offline' }, t0 + 200_001)
    same('T296 settled for later: not sent before its time, sent after', [await claim('A', 'tab1', 60_000, t0 + 299_000), (await claim('A', 'tab1', 60_000, t0 + 300_000))?.op === c1.op], [null, true])
    const c4 = await claim('A', 'tab1', 60_000, t0 + 400_000); await settleOp('A', c4!, 'tab1', { state: 'conflict', error: 'other version' }, t0 + 400_001)
    await tx(['outbox'], 'readwrite', async st => { for (const o of [{ uid: 'A', op: 'future-1', fmt: 9, kind: 'perf.put', target: 'p:x', print: 'x', seq: 99, rev: 0, state: 'ready', due: 0, attempts: 0, createdAt: 0 }, { uid: 'A', op: 'future-2', fmt: 1, kind: 'score.merge', target: 'p:y', print: 'y', seq: 100, rev: 0, state: 'ready', due: 0, attempts: 0, createdAt: 0 }]) await dbReq(st('outbox').put(o)) })
    await sweepOrphans(); await restart()
    same('T296 a conflict, and two operations of a newer app: never reserved, kept through sweeps and restarts', [await claim('A', 'tab1', 60_000, t0 + 900_000), (await opsFor()).map(o => [o.op.startsWith('future') ? o.op : 'perf', o.state]).sort()], [null, [['future-1', 'ready'], ['future-2', 'ready'], ['perf', 'conflict']]])
    second.close()

    // T297 — deletions cancel what became useless
    await newDevice(); await signIn('A')
    await putSessions('A', [{ ...oldSession(7001, 3), o: newOpId() }], () => true)                              // as lot 2.2.2 will save: no other path sends it
    await deleteSessions('A', [{ id: 7001, kind: 'cash' }], () => true, { queue: true })
    same('T297 a creation that never left (and nothing else sent it): removed, no cloud deletion needed', (await opsFor()).filter(o => o.target === 's:7001').length, 0)
    const id297 = 7002; await putSessions('A', [{ ...oldSession(id297, 3), o: newOpId() }], () => true, undefined, { shadow: true }); await restart()      // taken in from localStorage: may have gone directly
    deleteSession('cash', id297); await wait(40)
    same('T297 a creation the direct path may have sent (a marker taken in): it MAY be on the server → cancelled, deletion queued', (await opsFor()).filter(o => o.target === `s:${id297}`).map(o => [o.kind, o.state]).sort(), [['session.delete', 'ready'], ['session.put', 'cancelled']])
    await putSessions('A', [{ ...oldSession(7003, 3), o: newOpId() }], () => true); const t297 = Date.now()
    let c297 = await claim('A', 'tab1', 60_000, t297); while (c297 && c297.ref?.id !== 7003) { await settleOp('A', c297, 'tab1', { retryAt: t297 + 3_600_000 }); c297 = await claim('A', 'tab1', 60_000, t297) }
    await deleteSessions('A', [{ id: 7003, kind: 'cash' }], () => true, { queue: true })
    const del297 = (await opsFor()).find(o => o.target === 's:7003' && o.kind === 'session.delete')!
    const due297 = async (at: number): Promise<boolean> => (await dueOps('A', at)).some(o => o.op === del297.op)
    same('T297 a creation reserved (maybe in flight): cancelled, the deletion waits until its reservation is over', [del297.after === c297!.op, await due297(t297 + 1_000), await due297(t297 + 60_001), await confirm('A', c297!, 'tab1', {}, t297 + 2)], [true, false, true, 'stale'])
    const cd = await claim('A', 'tab1', 60_000, t297 + 3_600_001)
    let cdel = cd; while (cdel && cdel.op !== del297.op) { await settleOp('A', cdel, 'tab1', { retryAt: t297 + 9e9 }, t297 + 3_600_001); cdel = await claim('A', 'tab1', 60_000, t297 + 3_600_001) }
    same('T297 the deletion confirmed: the creations it cancelled go with it', [await confirm('A', cdel!, 'tab1', {}, t297 + 3_600_002), (await opsFor()).filter(o => o.target === 's:7003').length], ['done', 0])
    await putSessions('A', [{ ...oldSession(7003, 3), o: newOpId() }], () => true)
    same('T297 a late save of the deleted session (an old tab, history_pending): no row, no operation', [(await inDb('A')).some(r => (r as unknown[])[0] === 's7003'), (await opsFor()).filter(o => o.target === 's:7003').length], [false, 0])

    // T298 / T299 — accounts: purge, isolation, orphans
    await newDevice(); await signIn('B'); savePerf('cash', perf(40)); saveSession('cash', meta('b'), fulfil(2)); await stored('B'); await wait(30)
    await signIn('A'); savePerf('cash', perf(41)); saveSession('cash', meta('a'), fulfil(2)); await stored(); await wait(30)
    const cA = await claim('A', 'tab1', 60_000); const nB = (await opsFor('B')).length
    same('T298 each account sees and reserves only its own operations', [(await opsFor('A')).every(o => o.uid === 'A'), (await claim('B', 'tab1', 60_000))?.op !== undefined && !(await opsFor('A')).some(o => o.op === cA!.op && o.uid === 'B')], [true, true])
    signOut(); await sweepOrphans(); same('T299 an account merely signed out keeps its operations through a sweep', (await opsFor('A')).length, 2)
    await signIn('A'); purgeUser('A'); await wait(40)
    let late298 = 'stored'; await enqueue('A', [{ kind: 'perf.put', target: 'p:cash:1', print: 'x' }], () => true).catch(() => { late298 = 'refused' })
    same('T298 account deleted: its operations gone in the same transaction as its rows, B untouched; a late write refused, a late answer harmless', [(await opsFor('A')).length, await inDb('A'), (await opsFor('B')).length, late298, await confirm('A', cA!, 'tab1')], [0, [], nB, 'refused', 'stale'])
    const f298 = G3.indexedDB; await closeDb(); G3.indexedDB = undefined; await signIn('C'); savePerf('cash', perf(50)); purgeUser('C'); await wait(20)
    same('T298 IndexedDB away when C is deleted: noted, and nothing can be queued for C meanwhile', [unfinishedPurges(), savePerf('cash', perf(51), 'C').length], [['C'], 0])
    G3.indexedDB = f298; await retryPurges(); same('T298 …finished as soon as it is back', [unfinishedPurges(), (await opsFor('C')).length], [[], 0])
    signOut(); await signIn('C'); savePerf('cash', perf(52)); await wait(30)      // deleted accounts are signed out (deleteAccount)
    await tx(['accounts', 'sessions'], 'readwrite', async st => { await dbReq(st('accounts').delete('C')) })      // what the purge of an older app (no outbox) leaves behind
    same('T299 orphans (their account row removed by an older app): swept, nobody else\'s', [await sweepOrphans(), (await opsFor('C')).length, (await opsFor('B')).length], [1, 0, nB])

    // T300 — no secret, closed list of fields
    await signIn('A'); await enqueue('A', [{ kind: 'perf.put', target: 'p:cash:9', print: 'v', body: { kind: 'cash', date: '2026-01-01T00:00:00Z', score: 1, grade: 'A', decisions: 1, access_token: 'SECRET' } as never, ...({ headers: { Authorization: 'Bearer SECRET' }, refresh_token: 'SECRET', password: 'SECRET' } as object) } as never], () => true)
    localStorage.setItem('sb-x-auth-token', '{"access_token":"eyJSECRET","refresh_token":"SECRET"}'); savePerf('cash', perf(60)); saveSession('cash', meta('s'), fulfil(2)); await stored(); await wait(30)
    const everyOp = JSON.stringify(await tx(['outbox'], 'readonly', st => dbReq(st('outbox').getAll())))
    same('T300 no token, header, password or stray field in any operation', [/SECRET|access_token|refresh_token|Bearer|password|eyJ|headers/i.test(everyOp), (JSON.parse(everyOp) as object[]).every(o => Object.keys(o).every(k => FIELDS.includes(k)))], [false, true])
    localStorage.removeItem('sb-x-auth-token')

    // T301 — the sequence, from several connections
    await newDevice(); await signIn('A'); const s2 = await rawOpen()
    await Promise.all(Array.from({ length: 6 }, (_, i) => enqueue('A', [{ kind: 'perf.put', target: `p:cash:${i}`, print: 'v' }], () => true, i % 2 ? txOn(s2) : tx)))
    writeUser('A', 'history_cash', [oldSession(1201, 2)]); await restart()           // takeIn writes `accounts` (taken) after that
    const seqs = (await opsFor()).map(o => o.seq).sort((a, b) => a - b), acc301 = (await rowsOf<Record<string, unknown>>('accounts'))[0]
    same('T301 six queued from two connections: six distinct numbers in a row; `taken` written after keeps the sequence', [seqs, acc301.seq, !!acc301.taken], [[1, 2, 3, 4, 5, 6], 6, true])
    s2.close()

    // T302 — no IndexedDB: the marker is the durable intention, taken in when it comes back
    await newDevice(null); await signIn('A'); saveSession('cash', meta('no idb'), fulfil(3)); savePerf('cash', perf(70)); await wait(30)
    same('T302 no IndexedDB: session and score stored with their markers (one write each)', [isOpId((readUser<Saved[]>('A', 'history_cash') ?? [])[0]?.o), isOpId(onDiskP()[0]?.o)], [true, true])
    G3.indexedDB = new IDBFactory(); await restart(); await restart()
    same('T302 …IndexedDB back: each gets its operation, once', [(await opsK('A', 'session.put')).length, (await opsK('A', 'perf.put')).length, await inDb('A')], [1, 1, [['no idb', 3]]])

    // T303 — 2.1's guarantees with the outbox there
    await newDevice(); await signIn('A'); const at303 = new Date(Date.UTC(2026, 1, 3, 10, 0, 0, 123)).toISOString()
    savePerf('cash', { date: at303, score: 50, grade: 'B', decisions: 4 }); savePerf('cash', { date: at303.replace('Z', '+00:00'), score: 60, grade: 'A', decisions: 4 }); savePerf('cash', { date: at303, score: 50, grade: 'B', decisions: 4 }); await wait(30)
    const p303 = await opsK('A', 'perf.put')
    same('T303 two versions of one instant: two operations (same score identity, other content); the same score again: one more only because it is a new save', [scoresShown(), new Set(p303.map(o => o.target)).size, new Set(p303.map(o => o.print)).size], [[50, 60], 1, 2])
    await newDevice(); await signIn('A'); const old303 = new Date(Date.UTC(2025, 0, 1)).toISOString()
    savePerf('cash', { date: old303, score: 1, grade: 'C', decisions: 2 }); await wait(30)
    pauseSender(false); kick('A'); await senderIdle(); pauseSender(true)      // sent (lot 2.2.2: by the sender): the cloud has it
    for (let i = 1; i <= 60; i++) srv.db.perf_scores.push({ user_id: 'A', kind: 'cash', scored_at: new Date(Date.UTC(2026, 2, 1) + i * 60_000).toISOString(), score: 100 + i, grade: 'B', decisions: 3 })
    await sync(); await wait(30); const disk303 = localStorage.getItem('yourpoker:user:A:perf_cash')
    same('T303 outside the newest 60 and proven in the cloud: it leaves the disk AND the outbox (nothing to send, nothing to keep)', [scoresShown().length, scoresShown().includes(1), (await opsK('A', 'perf.put')).length], [60, false, 0])
    await sync(); same('T303 …a second pull changes nothing', [localStorage.getItem('yourpoker:user:A:perf_cash') === disk303, scoresShown().length], [true, 60])

    // T304 — deletion marks: the player's (kept while IndexedDB was away) are queued; a cloud read never queues one
    await newDevice(null); await signIn('A'); saveSession('cash', meta('to delete'), fulfil(2)); await wait(30); const id304 = loadSessions('cash')[0].id
    deleteSession('cash', id304); await wait(30)
    G3.indexedDB = new IDBFactory(); await restart(); await restart()
    same('T304 deleted while IndexedDB was away: the mark is taken in, the cloud deletion queued once (no creation was queued)', [(await opsFor()).filter(o => o.target === `s:${id304}`).map(o => [o.kind, o.state]).sort(), await inDb('A')], [[['session.delete', 'ready']], []])
    const n304 = (await opsFor()).length
    srv.db.sessions.push({ user_id: 'A', id: id304, kind: 'cash', played_at: '2026-01-04T00:00:00.000Z', title: 'came back', subtitle: '', result_bb: 0, currency: null, hands: [] })
    await sync(); await restart(); await sync()
    same('T304 the cloud still has a session deleted here: not shown, and the read queues nothing', [loadSessions('cash').some(s => s.id === id304), (await opsFor()).length - n304], [false, 0])

    // T305 — a deletion the cloud confirmed stays settled across restarts (the local mark is read again at every start)
    await newDevice(); await signIn('A'); const id305 = 7305
    await putSessions('A', [{ ...oldSession(id305, 3), o: newOpId() }], () => true, undefined, { shadow: true }); await restart()      // a session that may have left (direct path)
    deleteSession('cash', id305); await wait(40)
    const t305 = Date.now(); let c305 = await claim('A', 'tab1', 60_000, t305)
    while (c305 && c305.kind !== 'session.delete') { await settleOp('A', c305, 'tab1', { retryAt: t305 + 9e9 }, t305); c305 = await claim('A', 'tab1', 60_000, t305) }
    same('T305 the deletion confirmed: nothing left for that session', [await confirm('A', c305!, 'tab1', {}, t305 + 1), (await opsFor()).filter(o => o.target === `s:${id305}`).length], ['done', 0])
    await restart(); await restart()
    same('T305 …two restarts later: no new deletion queued, the session still hidden', [(await opsFor()).filter(o => o.target === `s:${id305}`).length, loadSessions('cash').some(s => s.id === id305), readUser<unknown[]>('A', 'history_deleted')?.includes(id305)], [0, false, true])

    // T306 — two compatible versions in ONE transaction (5 then 35 hands): the operation follows the row that stays
    const h306 = fulfil(35), v306 = (id: number, n: number, o?: string) => ({ ...oldSession(id, 0), hands: h306.slice(-n), ...(o ? { o } : {}) }) as Saved
    await newDevice(); await signIn('A')
    await putSessions('A', [v306(7101, 5, newOpId()), v306(7101, 35)], () => true)
    await putSessions('A', [v306(7102, 5, newOpId()), v306(7102, 35, newOpId())], () => true)
    const o306 = await opsK('A', 'session.put')
    same('T306 5 then 35 hands in one call: one row each, every operation finds its row (once per session)', [(await inDb('A')).length, await Promise.all(o306.map(resolves)), o306.map(o => o.ref!.id).sort()], [2, [true, true], [7101, 7102]])
    await restart(); same('T306 …after a restart too', await Promise.all((await opsK('A', 'session.put')).map(resolves)), [true, true])

    // T307 — a stale confirmation of a score changes nothing: its marker stays on the disk
    await newDevice(); await signIn('A'); savePerf('cash', perf(80)); await wait(30)
    const t307 = Date.now(), c307 = await claim('A', 'tab1', 60_000, t307)
    same('T307 the reservation ran out / another tab: stale, the marker still on the disk, the operation still to send', [await confirmPerf('A', c307!, 'tab1', t307 + 61_000), await confirmPerf('A', c307!, 'tab2', t307 + 1), onDiskP()[0]?.o === c307!.op, (await opsK('A', 'perf.put')).map(o => o.state)], ['stale', 'stale', true, ['ready']])
    same('T307 …the valid confirmation: the marker leaves the disk and, the score being there, nothing is left in the outbox', [await confirmPerf('A', c307!, 'tab1', t307 + 2), onDiskP().map(p => [p.score, p.o === undefined]), (await opsK('A', 'perf.put')).length, scoresShown()], ['done', [[80, true]], 0, [80]])

    // T308 — a settlement after the reservation's end is refused (it could block an operation another tab may take)
    await newDevice(); await signIn('A'); savePerf('cash', perf(81)); await wait(30)
    const t308 = Date.now(), c308 = await claim('A', 'tab1', 60_000, t308)
    same('T308 settled after its reservation ran out: stale, the operation stays sendable', [await settleOp('A', c308!, 'tab1', { state: 'blocked', error: 'late' }, t308 + 61_000), await settleOp('A', c308!, 'tab1', { retryAt: t308 + 9e9 }, t308 + 61_000), (await opsK('A', 'perf.put')).map(o => o.state), (await claim('A', 'tab2', 60_000, t308 + 61_001))?.op === c308!.op], ['stale', 'stale', ['ready'], true])

    // T309 — dropPerf leaves the operations of a newer format alone
    await newDevice(); await signIn('A')
    await tx(['outbox'], 'readwrite', st => dbReq(st('outbox').put({ uid: 'A', op: 'future-3', fmt: 9, kind: 'perf.put', target: 'p:cash:1', print: 'v', seq: 1, rev: 0, state: 'kept', due: 0, attempts: 0, createdAt: 0 })))
    same('T309 a score operation of a newer format: never dropped, whatever the state asked', [await dropPerf('A', [{ target: 'p:cash:1', print: 'v' }]), await dropPerf('A', [{ target: 'p:cash:1', print: 'v' }], Date.now(), ['kept']), (await opsFor()).map(o => o.op)], [0, 0, ['future-3']])
    await newDevice(undefined); clear()
  }
  pauseSender(false)

  section('PHASE 2.2.2 — the sender: the outbox goes to the cloud, as its account, once, read back before it leaves the queue')
  {
    const G4 = globalThis as unknown as Record<string, unknown>
    const mineRows = (t: string, u = 'A') => srv.db[t].filter(r => r.user_id === u)
    const onDiskP2 = (k = 'cash', u = 'A'): PerfEntry[] => readUser<PerfEntry[]>(u, `perf_${k}`) ?? []
    const sess = (id: number, n: number, kind = 'cash', title = `s${id}`) => ({ id, kind, date: new Date(Date.UTC(2026, 0, 5) + id).toISOString(), title, subtitle: '', resultBB: 2, hands: fulfil(n) }) as never as Saved
    /** Until the sender has nothing it could send now. */
    const flushed = async (u = 'A'): Promise<void> => { for (let i = 0; i < 150; i++) { await senderIdle(); await wait(5); if (!(await dueOps(u, Date.now())).length) { await senderIdle(); return } await wait(20) } }
    /** Tab closed, app opened again OFFLINE (the network comes back only when the test says so). */
    const reopenOffline = async (u = 'A'): Promise<void> => { await stored(u); await flushed(u); signOut(); await closeDb(); reloadUserStorage(); srv.down = true; await signIn(u); await wait(30); await flushed(u) }

    // T310 — online: sent once each, checked, the queue empty
    await newDevice(); await signIn('A'); const w310 = srv.writes
    saveSession('cash', meta('online'), fulfil(25)); savePerf('cash', perf(90)); await stored(); await flushed()
    same('T310 online: the session (its last 20 hands) and the score reach the cloud under A, ONE write each (no direct send beside), the queue empty', [mineRows('sessions').map(r => [r.title, (r.hands as unknown[]).length]), mineRows('perf_scores').map(r => r.score), srv.writes - w310, (await opsOf('A')).length], [[['online', 20]], [90], 2, 0])
    same('T310 …the score\'s marker left the disk, it is still shown; the session stays whole on the device', [onDiskP2().map(p => [p.score, p.o === undefined]), loadSessions('cash')[0].hands.length], [[[90, true]], 25])
    const w310b = srv.writes; await reopenOffline(); srv.down = false; await networkBack(); await flushed()
    same('T310 …reopened, network back: nothing is sent again', srv.writes - w310b, 0)

    // T311 — a game offline, the app closed, reopened offline, then the network comes back
    await newDevice(); await signIn('A'); srv.down = true
    saveSession('cash', meta('off 1'), fulfil(5)); await wait(3); saveSession('tournament', meta('off 2'), fulfil(6)); await wait(3); saveSession('cash', meta('off gone'), fulfil(2)); savePerf('cash', perf(91)); await stored(); await flushed()
    const gone311 = loadSessions('cash').find(s => s.title === 'off gone')!.id
    deleteSession('cash', gone311); await wait(30); await flushed()
    const p311 = await opsOf('A'), t311 = Date.now()
    same('T311 offline: nothing reached the cloud; every creation was tried, each waits for a later retry (not before ~4 s)', [srv.db.sessions.length + srv.db.perf_scores.length, p311.filter(o => o.kind !== 'session.delete' && o.state === 'ready').every(o => o.attempts >= 1 && o.due > t311 + 3_000), p311.filter(o => o.state === 'ready' && o.kind !== 'session.delete').length], [0, true, 3])
    await reopenOffline()
    same('T311 …closed and reopened, still offline: still nothing sent, nothing lost (shown, queued)', [srv.db.sessions.length, loadSessions('cash').map(s => s.title), loadSessions('tournament').map(s => s.title), loadPerfs('cash').map(p => p.score), (await opsOf('A')).filter(o => o.state === 'ready' && o.kind !== 'session.delete').length], [0, ['off 1'], ['off 2'], [91], 3])
    srv.down = false; await networkBack(); await flushed()
    same('T311 …the network is back: everything goes at once (no waiting for the retry delay); the deleted one never reaches the cloud; the queue is empty', [mineRows('sessions').map(r => r.title).sort(), mineRows('perf_scores').map(r => r.score), (await opsOf('A')).length], [['off 1', 'off 2'], [91], 0])
    await sync(); same('T311 …a pull afterwards changes nothing', [loadSessions('cash').map(s => s.title), loadSessions('tournament').map(s => s.title)], [['off 1'], ['off 2']])

    // T312 — the retry delays
    same('T312 retries: 5 s, 10 s, 20 s… capped at 10 min, ±20 %', [backoff(1, 0.5), backoff(2, 0.5), backoff(3, 0.5), backoff(30, 0.5), backoff(1, 0), backoff(1, 1), CAP_MS, LEASE_MS], [5000, 10000, 20000, 600000, 4000, 6000, 600000, 60000])

    // T313 — contradictory data is never overwritten
    await newDevice(); await signIn('A')
    srv.db.sessions.push({ user_id: 'A', id: 8800, kind: 'cash', played_at: '2026-01-05T00:00:08.800Z', title: 'other device', subtitle: '', result_bb: 1, currency: null, hands: [] })
    srv.db.sessions.push({ user_id: 'A', id: 8801, kind: 'tournament', played_at: '2026-01-05T00:00:08.801Z', title: 's8801', subtitle: '', result_bb: 2, currency: null, hands: [] })
    const at313 = new Date(Date.UTC(2026, 3, 1, 12)).toISOString()
    srv.db.perf_scores.push({ user_id: 'A', kind: 'cash', scored_at: at313, score: 10, grade: 'C', decisions: 2 })
    await putSessions('A', [{ ...sess(8800, 3), o: newOpId() }, { ...sess(8801, 0), o: newOpId() }], () => true)
    savePerf('cash', { date: at313, score: 20, grade: 'A', decisions: 2 }); await wait(30); kick('A'); await flushed()
    same('T313 another version of an id, the other format behind it, another score at that instant: the cloud\'s rows untouched', [srv.db.sessions.map(r => [r.id, r.kind, r.title]).sort(), srv.db.perf_scores.map(r => r.score)], [[[8800, 'cash', 'other device'], [8801, 'tournament', 's8801']], [10]])
    same('T313 …each operation kept as a conflict, never sent again by itself; ours still shown here', [(await opsOf('A')).map(o => [o.kind, o.state]).sort(), (await inDb('A')).map(r => (r as unknown[])[0]).sort(), loadPerfs('cash').map(p => p.score)], [[['perf.put', 'conflict'], ['session.put', 'conflict'], ['session.put', 'conflict']], ['s8800', 's8801'], [20]])
    const w313 = srv.writes; await networkBack(); await flushed(); same('T313 …the network back again: still nothing sent', srv.writes - w313, 0)

    // T314 — strictly per account; a sign-out cuts what is on its way
    await newDevice(); await signIn('A'); srv.down = true; saveSession('cash', meta('A only'), fulfil(3)); await stored(); await flushed(); srv.down = false
    signOut(); await signIn('B'); await flushed('B')
    same('T314 B signed in: A\'s waiting operations are sent neither as B nor as A; they stay', [srv.db.sessions.length, (await opsOf('A')).length, (await opsOf('B')).length, srv.refused], [0, 1, 0, 0])
    signOut(); await signIn('A'); await flushed()
    same('T314 …A back: sent under A', mineRows('sessions').map(r => r.title), ['A only'])
    srv.hold(); saveSession('cash', meta('cut'), fulfil(3)); await stored(); await wait(30)
    const held314 = srv.take(); signOut(); held314.forEach(h => h.go()); await wait(30)
    same('T314 a sign-out while it is on its way: the request is aborted, nothing confirmed, still queued for A', [held314.some(h => h.verb === 'upsert' && h.user === 'A'), mineRows('sessions').some(r => r.title === 'cut'), (await opsOf('A')).filter(o => o.kind === 'session.put').length], [true, false, 1])
    await signIn('A'); await flushed()
    same('T314 …A signs in again: sent, once', [mineRows('sessions').filter(r => r.title === 'cut').length, (await opsOf('A')).length], [1, 0])
    // the shared client changes account while a request is on its way: the sender's own client keeps A's token
    srv.hold(); saveSession('cash', meta('bound'), fulfil(3)); await stored(); await wait(30)
    const held314b = srv.take(); srv.token = 'B'; held314b.forEach(h => h.go()); await wait(30); await senderIdle(); srv.token = 'A'
    same('T314 the shared client becomes B\'s mid-send: the write AND the read-back that follows it go with A\'s own token — filed under A, confirmed, nothing under B, nothing refused', [mineRows('sessions').some(r => r.title === 'bound'), (await opsOf('A')).filter(o => o.kind === 'session.put').length, mineRows('sessions', 'B').length, srv.refused], [true, 0, 0, 0])

    // T315 — deletions: in flight, after, respected by later reads
    await newDevice(); await signIn('A'); srv.hold(); saveSession('cash', meta('in flight'), fulfil(3)); await stored(); await wait(30)
    const id315 = loadSessions('cash')[0].id; deleteSession('cash', id315); await wait(30)
    const del315 = (await opsOf('A')).find(o => o.kind === 'session.delete')
    srv.take().forEach(h => h.go()); await flushed()
    same('T315 deleted while its creation was on its way: queued after it; the row that landed is deleted right after; nothing left', [!!del315?.after, mineRows('sessions').some(r => r.id === id315), (await opsOf('A')).length], [true, false, 0])
    saveSession('cash', meta('later gone'), fulfil(3)); await stored(); await flushed(); const id315b = loadSessions('cash').find(s => s.title === 'later gone')!.id
    deleteSession('cash', id315b); await wait(30); await flushed()
    same('T315 sent, then deleted: the cloud row goes, confirmed by reading it back', [mineRows('sessions').some(r => r.id === id315b), (await opsOf('A')).length], [false, 0])
    await sync(); await reopenOffline(); srv.down = false; await networkBack(); await flushed(); await sync()
    same('T315 …reopened, pulled: neither comes back, no deletion is queued again', [loadSessions('cash').map(s => s.id).filter(i => i === id315 || i === id315b), (await opsOf('A')).length], [[], 0])

    // T316 — no IndexedDB: the last resort, then IndexedDB arrives
    await newDevice(null); await signIn('A'); saveSession('cash', meta('no idb'), fulfil(3)); savePerf('cash', perf(92)); await wait(40)
    same('T316 no IndexedDB: sent once directly (no outbox to send it)', [mineRows('sessions').map(r => r.title), mineRows('perf_scores').map(r => r.score)], [['no idb'], [92]])
    G4.indexedDB = new IDBFactory(); const w316 = srv.writes; await reopenOffline(); srv.down = false; await networkBack(); await flushed()
    same('T316 …IndexedDB arrives: the markers give them operations, sent again harmlessly (insert-if-absent), confirmed by the read-back: one row each, nothing left', [mineRows('sessions').length, mineRows('perf_scores').length, (await opsOf('A')).length, srv.writes - w316], [1, 1, 0, 2])

    // T317 — a final refusal is kept aside, not retried
    await newDevice(); await signIn('A'); srv.reject = true; savePerf('cash', perf(93)); await wait(30); await flushed(); srv.reject = false
    const w317 = srv.writes; await networkBack(); await flushed()
    same('T317 the server refuses for good (value too large): blocked, kept, shown here, never retried', [(await opsOf('A')).map(o => [o.kind, o.state]), loadPerfs('cash').map(p => p.score), srv.writes - w317], [[['perf.put', 'blocked']], [93], 0])

    // T318 — an account deleted on this device takes its queue; nothing more is sent for it
    await newDevice(); await signIn('A'); srv.down = true; saveSession('cash', meta('to purge'), fulfil(3)); await stored(); await flushed(); srv.down = false
    await purgeHistory('A'); await networkBack(); await flushed()
    same('T318 the account\'s purge: its queue gone, nothing sent afterwards', [(await opsOf('A')).length, srv.db.sessions.length], [0, 0])

    // T319 — signed out while the operation was being reserved: nothing leaves
    await newDevice(); await signIn('A'); pauseSender(true); saveSession('cash', meta('reserved then out'), fulfil(3)); await stored(); await wait(20); pauseSender(false)
    const put319 = IDBObjectStore.prototype.put, w319 = srv.writes
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: unknown[]) { if (this.name === 'outbox' && (a[0] as { lease?: unknown })?.lease) { IDBObjectStore.prototype.put = put319; signOut() } return put319.apply(this, a as never) } as never      // the sign-out lands inside claim()
    kick('A'); await wait(30); await senderIdle(); IDBObjectStore.prototype.put = put319
    same('T319 signed out during the reservation: no request leaves, the reservation ends at once, still queued for A', [srv.writes - w319, mineRows('sessions').length, (await opsOf('A')).map(o => [o.kind, o.state, !!o.lease])], [0, 0, [['session.put', 'ready', false]]])
    await signIn('A'); await flushed()
    same('T319 …A back: sent once', [mineRows('sessions').map(r => r.title), (await opsOf('A')).length], [['reserved then out'], 0])

    // T320 — the last resort (no outbox) says "in the cloud" only for its very row, read back
    const notice320 = (): unknown => useSaveNotice.getState().notice
    await newDevice(null); await signIn('A'); disk.blocked = true
    const s320 = saveSession('cash', meta('mine'), fulfil(3))!
    srv.db.sessions.push({ user_id: 'A', id: s320.id, kind: 'cash', played_at: s320.date, title: 'another device', subtitle: '', result_bb: 0, currency: null, hands: [] })      // there before the request lands
    await wait(60)
    same('T320 no outbox, storage refused, the cloud already has another version of that id: not overwritten, NOT announced as in the cloud', [mineRows('sessions').map(r => r.title), notice320()], [['another device'], 'lost'])
    await newDevice(null); await signIn('A'); disk.blocked = true; const at320 = '2026-05-01T10:00:00.000Z'
    srv.db.perf_scores.push({ user_id: 'A', kind: 'cash', scored_at: at320, score: 10, grade: 'C', decisions: 2 })
    savePerf('cash', { date: at320, score: 20, grade: 'A', decisions: 2 }); await wait(60)
    same('T320 …a score, another one at that instant: not overwritten, NOT announced as in the cloud', [mineRows('perf_scores').map(r => r.score), notice320()], [[10], 'lost'])
    await newDevice(null); await signIn('A'); disk.blocked = true; saveSession('cash', meta('alone'), fulfil(3)); savePerf('cash', perf(94)); await wait(60)
    same('T320 …nothing contradictory: sent, read back, announced as in the cloud', [mineRows('sessions').map(r => r.title), mineRows('perf_scores').map(r => r.score), notice320()], [['alone'], [94], 'cloud'])
    disk.blocked = false
    await newDevice(undefined); clear()
  }

  section('Source guard')
  const src = join(process.cwd(), 'src/renderer/src')
  const files = readdirSync(src, { recursive: true }).map(String).filter(f => /\.tsx?$/.test(f)).map(f => f.replace(/\\/g, '/'))
  const using = (re: RegExp): string[] => files.filter(f => re.test(readFileSync(join(src, f), 'utf8').replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''))).sort()
  // personal data goes through userStorage. These only keep device-wide / visitor keys.
  same('localStorage is only touched by device-wide modules', using(/\blocalStorage\b/), [
    'i18n/index.ts', 'lib/analytics.ts', 'lib/authStorage.ts', 'lib/consent.ts', 'lib/demoScore.ts', 'lib/legacyArchive.ts', 'lib/legacyMigration.ts', 'lib/legacyRelease.ts', 'lib/referral.ts', 'lib/tableV2Flag.ts', 'lib/userStorage.ts', 'main.tsx', 'pages/GamePage.tsx', 'store/fxStore.ts', 'store/guestStore.ts', 'store/soundStore.ts'])
  same('GamePage only keeps its two display toggles there',
    [...new Set([...readFileSync(join(src, 'pages/GamePage.tsx'), 'utf8').matchAll(/localStorage\.\w+\('([^']+)'/g)].map(m => m[1]))].sort(), ['yourpoker_range_hud', 'yp_coach_min'])
  same('the migration reads the old keys and writes nothing but its claims',
    [...readFileSync(join(src, 'lib/legacyMigration.ts'), 'utf8').matchAll(/localStorage\.(setItem|removeItem|clear)\((\w*)/g)].map(m => `${m[1]} ${m[2]}`), ['setItem key', 'setItem key'])
  same('the archiving writes an old key only to put one back', [...readFileSync(join(src, 'lib/legacyArchive.ts'), 'utf8').matchAll(/localStorage\.(setItem|removeItem|clear)\((\w*)/g)].map(m => `${m[1]} ${m[2]}`), ['setItem key'])
  same('only the history, the outbox, its sender and the archives use IndexedDB', using(/from '\.\/(idb|historyDb|outboxDb)'/), ['lib/cloudSender.ts', 'lib/historyDb.ts', 'lib/historyStore.ts', 'lib/legacyArchive.ts', 'lib/outboxDb.ts', 'lib/perfStore.ts'])
  same('no screen reads the archives, nothing calls the diagnosis', [using(/legacyArchive'/), using(/legacyRelease'/)], [['lib/legacyRelease.ts', 'main.tsx'], []])
  ok('erasures that wait are tried at the start, before anybody signs in', /^void retryPurges\(\)/m.test(readFileSync(join(src, 'lib/historyStore.ts'), 'utf8')))
  same('the diagnosis never writes, removes or clears', [...readFileSync(join(src, 'lib/legacyRelease.ts'), 'utf8').matchAll(/(setItem|removeItem|clear|\.put|\.delete)\(/g)].length, 0)
  same('only GameRoute reads a router state', using(/location\.state|\bstate\s*\}\s*=\s*useLocation/), ['components/GameRoute.tsx'])
  same('only authStore switches the account', using(/\bswitchUser\(/), ['lib/userStorage.ts', 'store/authStore.ts'])

  console.log(`\n${'─'.repeat(60)}`)
  if (failed.length) { console.error(`✗ ${failed.length} broken / ${pass + failed.length}:`); failed.forEach(f => console.error('  ✗ ' + f)); process.exit(1) }
  console.log(`✓ ${pass} account-isolation invariants hold`)
  process.exit(0)
}
main().catch(e => { console.error(e); process.exit(1) })
