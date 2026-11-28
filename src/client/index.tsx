/** Browser half: CodeBuddy account status inside Plugin configuration. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-settings-plugins/client'
// Type-only: DSH 0.2.1-rc.5 moved plugin configuration from Settings to the
// sidebar's Plugins page. That page declares `plugins.bundle.config`, a keyed
// slot whose entry renders inside the bundle's own page. Importing the
// package's client types puts the slot name in the registry's union so
// `register` accepts it; a host that predates the page simply never declares
// the slot, and `ctx.slots.inject` then never runs the callback.
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
// Type-only: the settings shell declares the `settings.plugins.tab` slot in its
// own SlotMap merge (ui-settings/src/client/contract/slots.ts) precisely so tab
// contributors can type against it without depending on one another. Without
// this import the name is not part of the slot union and `register` rejects it.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the conversation composer.dock slot and the session
// standard kit (useProjection) the credit dock reads.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: installs the Session standard props merge (useProjection seat).
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
// Type-only: merges the modelSelection key into SessionProjectionMap.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import { CodeBuddyPluginCard } from './CodeBuddyPluginCard.tsx'
import type { CodeBuddyPluginCardInjected } from './CodeBuddyPluginCard.tsx'
import { CodeBuddyCreditDock } from './CodeBuddyCreditDock.tsx'
import type { CodeBuddyCreditDockInjected } from './CodeBuddyCreditDock.tsx'
import { en, zh } from './locales.ts'
import type { CodeBuddySettingsKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** CodeBuddy plugin card copy. */
    'settings.codebuddy-cli': CodeBuddySettingsKey
  }
}

/** Stable browser-plugin name. */
export const name = 'dsh-codebuddy-cli-client'

/**
 * This bundle's npm package name.
 *
 * `plugins.bundle.config` is a keyed slot: the Plugins page looks up the entry
 * by the package name of the bundle whose page it is rendering. Spelling it
 * here matches `package.json`; `tests/client-bundle-contract.spec.ts` asserts
 * the two stay equal, because a mismatch would silently leave the card
 * unreachable again.
 */
export const PLUGIN_PACKAGE_NAME = 'dsh-codebuddy-cli'

/**
 * Client services this plugin consumes.
 *
 * This list declares **services** injected into `ctx`; it is NOT the same list
 * as `package.json`'s `dsh.client.inject`, which declares which **packages** the
 * module loader must load (to obtain the slot type declarations). A package can
 * be loaded while its service is still absent from `ctx`, and reading an
 * undeclared service throws.
 *
 * `slots` and `locale` are used by every surface below. `layout` is only needed
 * by a sidebar panel; it is listed so a panel registration can rely on it, and a
 * host that lacks the layout service simply never fires that injection.
 */
export const inject = ['slots', 'locale']

/**
 * Register the card under every surface the installed host might render.
 *
 * One bundle has to serve several host generations, and the surfaces moved
 * around between them:
 *
 * - `plugins.bundle.config` — DSH 0.2.1-rc.5+, the sidebar's Plugins page. This
 *   is the surface the current host renders.
 * - `settings.plugins.tab` — 0.1.7 through 0.2.1-rc.4, the Settings section's
 *   tab strip.
 * - `settings.plugin.item` — pre-0.1.7 alias, kept for older hosts.
 * - `conversation.composer.dock` — the composer credit line, on every
 *   generation that has a composer.
 *
 * Each registration is attempted independently. A shared `try` around all of
 * them looks equivalent but is not: one surface throwing (a renamed slot API, a
 * host that declares a slot with an incompatible contract) would skip every
 * later registration, so a single broken surface silently removed the others.
 * `ctx.slots.inject` is also a *wait-for-declaration* call — if the package that
 * declares a slot is disabled in a deployment, the callback never runs at all
 * and nothing is logged. Per-surface isolation plus a console note is the only
 * way an operator can tell "surface absent" from "surface broken".
 */
export function apply(ctx: ClientContext): void {
  const namespace = 'settings.codebuddy-cli'

  /** Run one registration, reporting its failure without affecting the others. */
  const attempt = (surface: string, register: () => void): void => {
    try {
      register()
    } catch (error: unknown) {
      // Degrade silently on the page: the host provider still serves models.
      // Developers see the cause in the browser console; users see no banner.
      console.error(`[dsh-codebuddy-cli] could not register ${surface} (host provider unaffected):`, error)
    }
  }

  attempt('locale copy', () => {
    ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'dsh-codebuddy-cli: settings copy')
  })

  // Every surface needs the bound translator. A failure here is fatal to all of
  // them, but it is reported rather than thrown so the loader keeps the bundle.
  let t: CodeBuddyPluginCardInjected['t'] | undefined
  attempt('locale binding', () => {
    t = ctx.locale.bind(namespace) as CodeBuddyPluginCardInjected['t']
  })
  if (t === undefined) return
  const translate = t

  attempt('plugins.bundle.config', () => {
    ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
      name: 'plugins.bundle.config',
      key: PLUGIN_PACKAGE_NAME,
      locale: namespace,
      inject: (): CodeBuddyPluginCardInjected => ({ t: translate }),
    }, CodeBuddyPluginCard))
  })

  attempt('settings.plugins.tab', () => {
    ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
      name: 'settings.plugins.tab',
      id: 'codebuddy-cli',
      order: 30,
      // The slot contract documents `label` as the registrant-localized tab
      // text; without it the tab strip renders an unlabelled blank tab.
      label: () => translate('tabLabel'),
      locale: namespace,
      inject: (): CodeBuddyPluginCardInjected => ({ t: translate }),
    }, CodeBuddyPluginCard))
  })

  attempt('settings.plugin.item', () => {
    // Legacy alias for pre-0.1.7 hosts. The installed slot types describe the
    // current generation only, so the older name needs the cast below; the call
    // is a no-op on any host that no longer declares the slot.
    const legacySlot = 'settings.plugin.item'
    const legacyInject = ctx.slots.inject.bind(ctx.slots) as unknown as (
      name: string,
      register: () => () => void,
    ) => () => void
    legacyInject(legacySlot, () => ctx.slots.register({
      name: legacySlot,
      id: 'codebuddy-cli',
      order: 30,
      locale: namespace,
      inject: (): CodeBuddyPluginCardInjected => ({ t: translate }),
    } as never, CodeBuddyPluginCard))
  })

  attempt('conversation.composer.dock', () => {
    // The composer credit line rides the same locale namespace (its keys are a
    // subset) and the session-scoped `conversation.composer.dock` list slot —
    // the slot the host's own stats strip occupies, so the credit figure sits
    // directly under the input box beside the token statistics.
    const creditT = translate as unknown as CodeBuddyCreditDockInjected['t']
    ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
      name: 'conversation.composer.dock',
      id: 'codebuddy-credits',
      order: 20,
      locale: namespace,
      inject: (): CodeBuddyCreditDockInjected => ({ t: creditT }),
    }, CodeBuddyCreditDock))
  })
}
