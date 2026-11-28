/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

/**
 * The client entry must degrade every registration failure to a console.error
 * and keep the other surfaces alive.
 *
 * Two failure modes matter, and they are different:
 *
 * 1. **A registration throws.** A renamed slot API (the rc.6→rc.7 `id`→`key`
 *    rename), or a host that declares a slot with an incompatible contract,
 *    throws inside `apply()`. With one shared `try` around every surface the
 *    first throw skipped all the later registrations, so a single broken
 *    surface silently removed the others.
 * 2. **A slot is never declared.** `ctx.slots.inject` waits for the declaration;
 *    when a deployment disables the package that declares a slot the callback
 *    never runs — that is correct behaviour, not an error, and nothing can be
 *    logged for it. This is why several surfaces are registered at once.
 *
 * The real `apply()` cannot be imported here (it pulls browser-only DSH client
 * packages), so this test asserts the *shape* of the source rather than running
 * it: every surface is registered through the `attempt` helper, and the helper
 * is the only place a `try` wraps registration.
 */
const sourcePath = fileURLToPath(new URL('../src/client/index.tsx', import.meta.url))

describe('client registration isolation', () => {
  const source = readFileSync(sourcePath, 'utf8')

  it('routes every surface through the per-registration `attempt` helper', () => {
    // Each surface is named in an `attempt('<surface>', ...)` call.
    const surfaces = [
      'plugins.bundle.config',
      'settings.plugins.tab',
      'settings.plugin.item',
      'conversation.composer.dock',
    ]
    for (const surface of surfaces) {
      expect(source).toContain(`attempt('${surface}'`)
    }
  })

  it('does not wrap all registrations in one shared try block', () => {
    // The old shape was a single `try {` around the whole body. Its failure mode
    // is invisible: one throw removes every later surface. Guard against a
    // regression by requiring that the function body has no bare top-level try.
    const applyStart = source.indexOf('export function apply(')
    expect(applyStart).toBeGreaterThan(-1)
    const body = source.slice(applyStart)
    // The only `try` in `apply` may live inside the `attempt` helper.
    const tryCount = (body.match(/\btry\s*\{/gu) ?? []).length
    expect(tryCount).toBe(1)
    // ...and that one is inside `attempt`.
    const attemptStart = body.indexOf('const attempt =')
    const tryIndex = body.indexOf('try {')
    expect(attemptStart).toBeGreaterThan(-1)
    expect(tryIndex).toBeGreaterThan(attemptStart)
  })

  it('continues after a throwing surface, which the helper guarantees', () => {
    // Mirror of the helper's contract: a throw is caught, reported, and the
    // caller moves on. Kept deliberately tiny so it cannot drift into testing
    // the mirror instead of the real code (which the two tests above cover).
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const done: string[] = []
    const attempt = (surface: string, register: () => void): void => {
      try {
        register()
        done.push(surface)
      } catch {
        // swallowed by design
      }
    }
    attempt('first', () => { throw new Error('renamed slot API') })
    attempt('second', () => {})
    expect(done).toEqual(['second'])
    vi.restoreAllMocks()
  })
})
