import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CheckInState,
  CHECKIN_MAX_ATTEMPTS_PER_DAY,
  checkInAccountKey,
  codebuddyCheckInStatePath,
  localDateKey,
  needsCheckIn,
  runAutoCheckIn,
} from '../src/check-in-scheduler.ts'
import type { CodeBuddyCredential } from '../src/auth.ts'

const CLEANUP: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(CLEANUP.splice(0).map(clean => clean()))
})

async function freshState(): Promise<CheckInState> {
  const dir = await mkdtemp(join(tmpdir(), 'wb-checkin-'))
  CLEANUP.push(() => rm(dir, { recursive: true, force: true }))
  return new CheckInState(join(dir, 'checkin.json'))
}

function credential(uid: string): CodeBuddyCredential {
  return {
    accessToken: 'at',
    refreshToken: 'rt',
    expiresAtMs: Date.now() + 3_600_000,
    domain: 'www.codebuddy.cn',
    uid,
    source: 'dsh',
  }
}

describe('localDateKey', () => {
  it('formats a local calendar date', () => {
    expect(localDateKey(new Date(2026, 10, 14, 23, 5, 0))).toBe('2026-11-14')
  })

  it('pads single-digit months and days', () => {
    expect(localDateKey(new Date(2026, 0, 5, 0, 0, 0))).toBe('2026-01-05')
  })
})

describe('checkInAccountKey', () => {
  it('prefers the upstream uid, which survives a re-login', () => {
    expect(checkInAccountKey(credential('u-1'), 'account-id')).toBe('uid:u-1')
  })

  it('falls back to the caller id when the credential has no uid', () => {
    expect(checkInAccountKey({ uid: '' }, 'account-id')).toBe('id:account-id')
  })

  it('falls back to the CLI literal when nothing identifies the account', () => {
    expect(checkInAccountKey({ uid: '' })).toBe('cli')
  })
})

describe('needsCheckIn', () => {
  it('attempts when the account has never run', () => {
    expect(needsCheckIn(undefined, '2026-11-14')).toBe(true)
  })

  it('attempts when the record is from an earlier day', () => {
    expect(needsCheckIn({ date: '2026-11-13', result: 'ok', atMs: 0, attempts: 1 }, '2026-11-14')).toBe(true)
  })

  it('stops for the day once the check-in succeeded', () => {
    expect(needsCheckIn({ date: '2026-11-14', result: 'ok', atMs: 0, attempts: 1 }, '2026-11-14')).toBe(false)
  })

  it('stops for the day when the upstream reported "already"', () => {
    // "already" means the day is granted; retrying would only re-ask.
    expect(needsCheckIn({ date: '2026-11-14', result: 'already', atMs: 0, attempts: 1 }, '2026-11-14')).toBe(false)
  })

  it('retries a failure while the attempt budget lasts', () => {
    expect(needsCheckIn({ date: '2026-11-14', result: 'failed', atMs: 0, attempts: 1 }, '2026-11-14')).toBe(true)
    expect(needsCheckIn({ date: '2026-11-14', result: 'failed', atMs: 0, attempts: 2 }, '2026-11-14')).toBe(true)
  })

  it('gives up on a failure once the budget is spent', () => {
    expect(needsCheckIn(
      { date: '2026-11-14', result: 'failed', atMs: 0, attempts: CHECKIN_MAX_ATTEMPTS_PER_DAY },
      '2026-11-14',
    )).toBe(false)
  })
})

describe('CheckInState', () => {
  it('reads an empty document when the file is absent', async () => {
    const state = await freshState()
    expect(await state.read()).toEqual({ version: 1, records: {} })
  })

  it('records an attempt and reads it back', async () => {
    const state = await freshState()
    await state.mark('uid:u-1', '2026-11-14', 'ok', 1_000)
    expect(await state.recordFor('uid:u-1')).toEqual({ date: '2026-11-14', result: 'ok', atMs: 1_000, attempts: 1 })
  })

  it('counts a second attempt on the same day', async () => {
    const state = await freshState()
    await state.mark('uid:u-1', '2026-11-14', 'failed', 1_000)
    await state.mark('uid:u-1', '2026-11-14', 'failed', 2_000)
    expect((await state.recordFor('uid:u-1'))?.attempts).toBe(2)
  })

  it('restarts the count on a new day', async () => {
    const state = await freshState()
    await state.mark('uid:u-1', '2026-11-13', 'failed', 1_000)
    await state.mark('uid:u-1', '2026-11-13', 'failed', 2_000)
    await state.mark('uid:u-1', '2026-11-14', 'ok', 3_000)
    expect(await state.recordFor('uid:u-1')).toEqual({ date: '2026-11-14', result: 'ok', atMs: 3_000, attempts: 1 })
  })

  it('treats a malformed document as empty instead of failing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-checkin-bad-'))
    CLEANUP.push(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'checkin.json')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path, '{ not json', 'utf8')
    const state = new CheckInState(path)
    expect(await state.read()).toEqual({ version: 1, records: {} })
  })

  it('ignores a document from another format version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-checkin-ver-'))
    CLEANUP.push(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'checkin.json')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path, JSON.stringify({ version: 99, records: { a: { date: '2026-11-14', result: 'ok' } } }), 'utf8')
    const state = new CheckInState(path)
    expect(await state.read()).toEqual({ version: 1, records: {} })
  })

  it('lives under $DSH_HOME by default', () => {
    expect(codebuddyCheckInStatePath()).toContain('.codebuddy-cli-checkin.json')
  })
})

describe('runAutoCheckIn', () => {
  const today = new Date(2026, 10, 14, 9, 0, 0)

  it('checks in every candidate that still needs one', async () => {
    const state = await freshState()
    const calls: string[] = []
    const run = await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [
        { key: 'uid:a', resolve: async () => credential('a') },
        { key: 'uid:b', resolve: async () => credential('b') },
      ],
      checkIn: async (cred) => {
        calls.push(cred.uid)
        return { status: 'ok', message: '' }
      },
    })
    expect(calls).toEqual(['a', 'b'])
    expect(run.attempted).toEqual([
      { key: 'uid:a', result: 'ok' },
      { key: 'uid:b', result: 'ok' },
    ])
  })

  it('skips an account that already succeeded today', async () => {
    const state = await freshState()
    await state.mark('uid:a', '2026-11-14', 'ok', 1_000)
    let called = false
    const run = await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => credential('a') }],
      checkIn: async () => {
        called = true
        return { status: 'ok', message: '' }
      },
    })
    expect(called).toBe(false)
    expect(run.skipped).toEqual(['uid:a'])
  })

  it('retries a failed account while the budget lasts', async () => {
    const state = await freshState()
    await state.mark('uid:a', '2026-11-14', 'failed', 1_000)
    let called = false
    await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => credential('a') }],
      checkIn: async () => {
        called = true
        return { status: 'ok', message: '' }
      },
    })
    expect(called).toBe(true)
  })

  it('stops attempting once the failure budget is spent', async () => {
    const state = await freshState()
    for (let i = 0; i < CHECKIN_MAX_ATTEMPTS_PER_DAY; i += 1) {
      await state.mark('uid:a', '2026-11-14', 'failed', 1_000 + i)
    }
    let called = false
    const run = await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => credential('a') }],
      checkIn: async () => {
        called = true
        return { status: 'ok', message: '' }
      },
    })
    expect(called).toBe(false)
    expect(run.skipped).toEqual(['uid:a'])
  })

  it('records a thrown call as an attempt so the budget still spends', async () => {
    const state = await freshState()
    const run = await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => credential('a') }],
      checkIn: async () => { throw new Error('boom') },
    })
    expect(run.attempted).toEqual([{ key: 'uid:a', result: 'failed' }])
    expect((await state.recordFor('uid:a'))?.result).toBe('failed')
  })

  it('treats "already" as a settled day and does not retry', async () => {
    const state = await freshState()
    await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => credential('a') }],
      checkIn: async () => ({ status: 'already', message: '' }),
    })
    let called = false
    await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => credential('a') }],
      checkIn: async () => {
        called = true
        return { status: 'ok', message: '' }
      },
    })
    expect(called).toBe(false)
  })

  it('survives a candidate whose credential cannot be resolved', async () => {
    const state = await freshState()
    const run = await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => undefined }],
      checkIn: async () => ({ status: 'ok', message: '' }),
    })
    expect(run.unresolved).toEqual(['uid:a'])
    expect(run.attempted).toEqual([])
  })

  it('survives a resolver that throws', async () => {
    const state = await freshState()
    const run = await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => { throw new Error('no token') } }],
      checkIn: async () => ({ status: 'ok', message: '' }),
    })
    expect(run.unresolved).toEqual(['uid:a'])
  })

  it('continues with the remaining accounts when one resolver fails', async () => {
    const state = await freshState()
    const run = await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [
        { key: 'uid:bad', resolve: async () => { throw new Error('nope') } },
        { key: 'uid:good', resolve: async () => credential('good') },
      ],
      checkIn: async () => ({ status: 'ok', message: '' }),
    })
    expect(run.unresolved).toEqual(['uid:bad'])
    expect(run.attempted).toEqual([{ key: 'uid:good', result: 'ok' }])
  })

  it('mirrors each settled result through onRecorded', async () => {
    const state = await freshState()
    const seen: string[] = []
    await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => credential('a') }],
      checkIn: async () => ({ status: 'ok', message: 'granted' }),
      onRecorded: (key, outcome) => { seen.push(`${key}:${outcome.status}`) },
    })
    expect(seen).toEqual(['uid:a:ok'])
  })

  it('reports a failing onRecorded without losing the recorded state', async () => {
    const state = await freshState()
    const warnings: string[] = []
    await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => [{ key: 'uid:a', resolve: async () => credential('a') }],
      checkIn: async () => ({ status: 'ok', message: '' }),
      onRecorded: () => { throw new Error('mirror down') },
      logger: { warn: (message) => warnings.push(message) },
    })
    expect((await state.recordFor('uid:a'))?.result).toBe('ok')
    expect(warnings.some(w => w.includes('mirror down'))).toBe(true)
  })

  it('returns an empty run when the account list cannot be read', async () => {
    const state = await freshState()
    const run = await runAutoCheckIn({
      state,
      now: () => today,
      candidates: async () => { throw new Error('store unreadable') },
      checkIn: async () => ({ status: 'ok', message: '' }),
    })
    expect(run.attempted).toEqual([])
    expect(run.skipped).toEqual([])
  })
})
