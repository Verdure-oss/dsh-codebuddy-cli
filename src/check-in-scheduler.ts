/**
 * Automatic daily check-in.
 *
 * The CodeBuddy CN site grants credits once per calendar day, and until now the
 * card exposed that as a button the user had to press every day. This module
 * runs the same call on a timer instead.
 *
 * Two properties shape the design:
 *
 * - **The upstream is idempotent but not free.** A repeat call answers
 *   "already checked in today", so a duplicate is harmless to the account yet
 *   still costs a round trip and, worse, an error banner on a failure. Every
 *   decision therefore short-circuits on a local record of today's outcome
 *   before any request is made, and a day that already succeeded is never
 *   re-attempted.
 * - **A failure is usually transient.** A token that expired mid-night, a
 *   flaky network, or a gateway hiccup all resolve themselves later, so a
 *   failed attempt stays eligible until a small attempt budget is spent. After
 *   that the day is written off: retrying a rejected credential hourly for
 *   sixteen hours is noise, not persistence.
 *
 * State lives in its own small document under `$DSH_HOME` rather than in the
 * account store, because the account being checked in is not always one of the
 * stored accounts: an untouched install follows the CodeBuddy CLI's own sign-in,
 * which has no account record to hang a `lastCheckIn` field on.
 *
 * @module dsh-codebuddy-cli/check-in-scheduler
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { CodeBuddyCredential } from './auth.ts'
import type { CodeBuddyCheckInOutcome } from './status-paths.ts'

/** Basename of the auto check-in state file inside the Harness home. */
export const CODEBUDDY_CHECKIN_STATE_FILENAME = '.codebuddy-cli-checkin.json'

/** Current on-disk format of the state file; readers reject others. */
const CHECKIN_STATE_VERSION = 1

/**
 * How many times one account may be attempted per day.
 *
 * Three covers the realistic failures — an expired token refreshed a moment
 * later, one network blip, one gateway error — while still ending the day
 * quickly for an account the upstream refuses outright.
 */
export const CHECKIN_MAX_ATTEMPTS_PER_DAY = 3

/** One account's outcome for a local calendar day. */
export interface CheckInRecord {
  /** Local date key `YYYY-MM-DD` the record describes. */
  date: string
  /** The classified outcome of the last attempt. */
  result: 'ok' | 'already' | 'failed'
  /** Epoch milliseconds of the last attempt. */
  atMs: number
  /** Attempts made on that date, including the last one. */
  attempts: number
}

/** On-disk shape of the check-in state document. */
export interface CheckInStateDocument {
  version: typeof CHECKIN_STATE_VERSION
  /** Records keyed by account key (see {@link checkInAccountKey}). */
  records: Record<string, CheckInRecord>
}

/** Path of the auto check-in state file. */
export function codebuddyCheckInStatePath(): string {
  return join(resolveDshHome(), CODEBUDDY_CHECKIN_STATE_FILENAME)
}

/** Whether a filesystem error reports an absent path. */
function isENOENT(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/** Local calendar date as `YYYY-MM-DD`, matching the card's own key. */
export function localDateKey(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * Stable key for one account across runs.
 *
 * The upstream uid is the identity that survives a re-login, an account id
 * change, and a switch between "stored account" and "follow the CLI file", so
 * it wins whenever the credential carries one. Credentials without a uid
 * (opaque tokens, tests) fall back to the caller-supplied id, and a CLI
 * credential with neither gets the literal `cli`.
 */
export function checkInAccountKey(credential: Pick<CodeBuddyCredential, 'uid'>, fallbackId?: string): string {
  if (credential.uid !== '') return `uid:${credential.uid}`
  if (fallbackId !== undefined && fallbackId !== '') return `id:${fallbackId}`
  return 'cli'
}

/** Parse the state document; an unreadable or foreign-version file reads as empty. */
function parseStateDocument(text: string): CheckInStateDocument {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { version: CHECKIN_STATE_VERSION, records: {} }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { version: CHECKIN_STATE_VERSION, records: {} }
  }
  const document = parsed as Record<string, unknown>
  if (document['version'] !== CHECKIN_STATE_VERSION) return { version: CHECKIN_STATE_VERSION, records: {} }
  const rawRecords = document['records']
  if (typeof rawRecords !== 'object' || rawRecords === null || Array.isArray(rawRecords)) {
    return { version: CHECKIN_STATE_VERSION, records: {} }
  }
  const records: Record<string, CheckInRecord> = {}
  for (const [key, value] of Object.entries(rawRecords as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const entry = value as Record<string, unknown>
    const date = typeof entry['date'] === 'string' ? entry['date'] : ''
    const result = entry['result']
    if (date === '') continue
    if (result !== 'ok' && result !== 'already' && result !== 'failed') continue
    records[key] = {
      date,
      result,
      atMs: typeof entry['atMs'] === 'number' ? entry['atMs'] : 0,
      attempts: typeof entry['attempts'] === 'number' && entry['attempts'] > 0 ? entry['attempts'] : 1,
    }
  }
  return { version: CHECKIN_STATE_VERSION, records }
}

/**
 * Persisted record of what each account has already done today.
 *
 * Writes are lock-protected and atomic for the same reason the account store
 * is: the host, a second DSH process sharing `$DSH_HOME`, and the card's own
 * manual button can all reach this file.
 */
export class CheckInState {
  private readonly path: string

  constructor(path?: string) {
    this.path = path ?? codebuddyCheckInStatePath()
  }

  /** Read the whole document; an absent file reads as empty. */
  async read(): Promise<CheckInStateDocument> {
    try {
      return parseStateDocument(await readFile(this.path, 'utf8'))
    } catch (error: unknown) {
      if (isENOENT(error)) return { version: CHECKIN_STATE_VERSION, records: {} }
      return { version: CHECKIN_STATE_VERSION, records: {} }
    }
  }

  /** The record for one account, or undefined when it has never run. */
  async recordFor(key: string): Promise<CheckInRecord | undefined> {
    return (await this.read()).records[key]
  }

  /**
   * Record one attempt's outcome.
   *
   * An attempt on a new date starts the count at one; a later attempt on the
   * same date increments it, so the attempt budget survives a host restart.
   *
   * @param key - account key from {@link checkInAccountKey}.
   * @param date - local date key the attempt belongs to.
   * @param result - the classified outcome.
   * @param atMs - epoch milliseconds of the attempt.
   */
  async mark(key: string, date: string, result: 'ok' | 'already' | 'failed', atMs: number = Date.now()): Promise<void> {
    await withFileLock(this.path, async () => {
      let document: CheckInStateDocument
      try {
        document = parseStateDocument(await readFile(this.path, 'utf8'))
      } catch (error: unknown) {
        if (!isENOENT(error)) throw error
        document = { version: CHECKIN_STATE_VERSION, records: {} }
      }
      const previous = document.records[key]
      const attempts = previous !== undefined && previous.date === date ? previous.attempts + 1 : 1
      const records: Record<string, CheckInRecord> = {
        ...document.records,
        [key]: { date, result, atMs, attempts },
      }
      await writeFileAtomic(
        this.path,
        `${JSON.stringify({ version: CHECKIN_STATE_VERSION, records }, null, 2)}\n`,
        { mode: 0o600, dirMode: 0o700 },
      )
    })
  }
}

/**
 * Whether one account still needs an attempt today.
 *
 * A successful outcome — `ok` or `already` — ends the day immediately: the
 * upstream has nothing left to grant, and a repeat would only produce an error
 * banner. A record from an earlier day is never a reason to skip, and neither
 * is a failure that has already spent the attempt budget.
 *
 * @param record - the stored record, or undefined when the account never ran.
 * @param today - local date key for "today".
 * @param maxAttempts - per-day attempt budget.
 * @returns true when an attempt should be made.
 */
export function needsCheckIn(
  record: CheckInRecord | undefined,
  today: string,
  maxAttempts: number = CHECKIN_MAX_ATTEMPTS_PER_DAY,
): boolean {
  if (record === undefined || record.date !== today) return true
  if (record.result === 'ok' || record.result === 'already') return false
  return record.attempts < maxAttempts
}

/** One account the scheduler may check in. */
export interface AutoCheckInCandidate {
  /** Stable account key, see {@link checkInAccountKey}. */
  key: string
  /** Resolve a usable credential at attempt time (refresh included). */
  resolve: () => Promise<CodeBuddyCredential | undefined>
}

/** What one scheduler run did, for logging and tests. */
export interface AutoCheckInRun {
  /** Local date key the run was for. */
  date: string
  /** Accounts attempted, with their outcome. */
  attempted: { key: string, result: 'ok' | 'already' | 'failed' }[]
  /** Accounts skipped because today was already settled or out of budget. */
  skipped: string[]
  /** Accounts whose credential could not be resolved at all. */
  unresolved: string[]
}

/** Dependencies of one scheduler run. */
export interface AutoCheckInDeps {
  /** Persisted state, so a restart resumes rather than repeats. */
  state: CheckInState
  /** The accounts to consider, read fresh on every run. */
  candidates: () => Promise<readonly AutoCheckInCandidate[]>
  /** Forward one check-in to the upstream. */
  checkIn: (credential: CodeBuddyCredential) => Promise<CodeBuddyCheckInOutcome>
  /**
   * Called after a result is recorded, so the caller can mirror it into the
   * account store (the card's "checked in today" badge reads that, not this
   * scheduler's state).
   */
  onRecorded?: (key: string, outcome: CodeBuddyCheckInOutcome) => Promise<void> | void
  /** Clock, for tests. */
  now?: () => Date
  /** Logger surface; a failed attempt is reported once, not thrown. */
  logger?: { warn: (message: string) => void }
}

/**
 * Run one pass: attempt every account that still needs one, and record each
 * outcome. Never throws — a scheduler that dies on one account would stop
 * serving the rest, and its caller is a timer with nowhere to put an error.
 *
 * @param deps - state, candidates, and the upstream call.
 * @returns what the run attempted, skipped, and could not resolve.
 */
export async function runAutoCheckIn(deps: AutoCheckInDeps): Promise<AutoCheckInRun> {
  const now = deps.now?.() ?? new Date()
  const today = localDateKey(now)
  const run: AutoCheckInRun = { date: today, attempted: [], skipped: [], unresolved: [] }

  let candidates: readonly AutoCheckInCandidate[]
  try {
    candidates = await deps.candidates()
  } catch (error: unknown) {
    deps.logger?.warn(`auto check-in: cannot list accounts: ${String(error)}`)
    return run
  }

  for (const candidate of candidates) {
    const record = await deps.state.recordFor(candidate.key).catch(() => undefined)
    if (!needsCheckIn(record, today)) {
      run.skipped.push(candidate.key)
      continue
    }
    let credential: CodeBuddyCredential | undefined
    try {
      credential = await candidate.resolve()
    } catch (error: unknown) {
      deps.logger?.warn(`auto check-in ${candidate.key}: cannot resolve a credential: ${String(error)}`)
      run.unresolved.push(candidate.key)
      continue
    }
    if (credential === undefined) {
      run.unresolved.push(candidate.key)
      continue
    }
    let outcome: CodeBuddyCheckInOutcome
    try {
      outcome = await deps.checkIn(credential)
    } catch (error: unknown) {
      // A thrown call still counts as an attempt, or the budget never spends
      // and the timer retries a broken account every interval.
      outcome = { status: 'failed', message: String(error) }
    }
    await deps.state.mark(candidate.key, today, outcome.status, now.getTime()).catch((error: unknown) => {
      deps.logger?.warn(`auto check-in ${candidate.key}: cannot record the result: ${String(error)}`)
    })
    run.attempted.push({ key: candidate.key, result: outcome.status })
    if (outcome.status === 'failed') {
      deps.logger?.warn(`auto check-in ${candidate.key} failed: ${outcome.message}`)
    }
    try {
      await deps.onRecorded?.(candidate.key, outcome)
    } catch (error: unknown) {
      deps.logger?.warn(`auto check-in ${candidate.key}: cannot mirror the result: ${String(error)}`)
    }
  }
  return run
}

/**
 * Start the background timer.
 *
 * The interval is a *poll*, not a scheduled fire time: each tick recomputes the
 * local date, so a machine that suspends overnight or a clock that jumps still
 * ends up with exactly one attempt per day rather than a missed or doubled one.
 * Ticks are cheap when the day is settled — they read one small file per account
 * and make no request.
 *
 * @param deps - the scheduler's dependencies.
 * @param intervalMs - how often to poll; defaults to one hour.
 * @returns a disposer stopping the timer.
 */
export function startAutoCheckIn(deps: AutoCheckInDeps, intervalMs = 60 * 60 * 1000): () => void {
  let running = false
  const tick = (): void => {
    // A slow attempt must not stack up behind the interval: one run at a time.
    if (running) return
    running = true
    void runAutoCheckIn(deps)
      .catch((error: unknown) => {
        deps.logger?.warn(`auto check-in run failed: ${String(error)}`)
      })
      .finally(() => {
        running = false
      })
  }
  const timer = setInterval(tick, intervalMs)
  // The host may be the only thing keeping the process alive for reasons of its
  // own; the check-in timer must never be the reason a shutdown waits.
  timer.unref?.()
  // First pass after a short delay: credentials settle while the provider
  // registers, and a startup burst of network calls competes with the model
  // catalog fetch this plugin also does at boot.
  const kickoff = setTimeout(tick, 15_000)
  kickoff.unref?.()
  return () => {
    clearInterval(timer)
    clearTimeout(kickoff)
  }
}
