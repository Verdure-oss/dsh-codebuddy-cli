/**
 * CodeBuddy models for DeepSeek Harness, reusing the CodeBuddy CLI's
 * sign-in. Registers the `codebuddy-cli` provider; streaming, tool calls,
 * compaction, and permissions stay Harness-owned.
 * @module dsh-codebuddy-cli
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-attachment'
import { CodeBuddyCredentialStore } from './auth.ts'
import { CodeBuddyCatalog } from './catalog.ts'
import { createCodeBuddyAdapter, CODEBUDDY_PROVIDER } from './adapter.ts'
import { createCodeBuddyShim } from './shim.ts'
import { CodeBuddyUpstreamClient } from './upstream.ts'
import { registerCodeBuddyStatusRoute } from './web-status.ts'
import { clearHostHeartbeat, writeHostHeartbeat } from './host-heartbeat.ts'
import { AccountStore } from './account-store.ts'
import { startOAuthLogin, pollOAuthLogin } from './oauth.ts'
import { ensureClientIdentity } from './upstream.ts'
import { installSettingsSectionCompat, resolveSettingsNamespaceCompat } from './settings-compat.ts'
import { CheckInState, checkInAccountKey, localDateKey, startAutoCheckIn } from './check-in-scheduler.ts'

export { CODEBUDDY_PROVIDER, CODEBUDDY_STREAM_IDLE_TIMEOUT_MS, createCodeBuddyAdapter, type CodeBuddyAdapter } from './adapter.ts'
export { createCodeBuddyShim, type CodeBuddyShim } from './shim.ts'
export {
  FALLBACK_CODEBUDDY_MODELS,
  CodeBuddyCatalog,
  filterEnabledModels,
  type CodeBuddyModelInfo,
} from './catalog.ts'
export {
  defaultAuthDirCandidates,
  defaultAuthDir,
  parseCodeBuddyAuth,
  CODEBUDDY_AUTH_FILE_ENV,
  CODEBUDDY_AUTH_FILENAME,
  CodeBuddyCredentialStore,
  codebuddyOwnAuthPath,
  type CodeBuddyAuthStatus,
  type CodeBuddyCredential,
} from './auth.ts'
export {
  classifyUpstreamError,
  normalizeCredits,
  prepareChatBody,
  regionOf,
  CodeBuddyUpstreamClient,
  type UpstreamErrorKind,
  type CodeBuddyChatResult,
  type CodeBuddyCredits,
  type CodeBuddyEffort,
  type CodeBuddyModelBilling,
  type CodeBuddyModelReasoning,
  type CodeBuddyRefreshOutcome,
  type CodeBuddyUpstreamModel,
  type CodeBuddyCreditAccount,
  type CodeBuddyUsageRow,
  type CodeBuddyUsageDaily,
  type CodeBuddyUsageStats,
} from './upstream.ts'
export {
  clientIdentityHeaders,
  resolveClientIdentity,
  resolveCodeBuddyCliVersion,
  userAgentFor,
  CODEBUDDY_IDE_NAME,
  CODEBUDDY_IDE_TYPE,
  CODEBUDDY_UNKNOWN_VERSION,
  type CodeBuddyClientIdentity,
} from './client-identity.ts'
export {
  CODEBUDDY_HOST_HEARTBEAT_FILENAME,
  clearHostHeartbeat,
  isHeartbeatProcessAlive,
  processStartTimeMs,
  readHostHeartbeat,
  codebuddyHostHeartbeatPath,
  type CodeBuddyHostHeartbeat,
} from './host-heartbeat.ts'

/** Stable Cordis plugin name. */
export const name = 'llm-codebuddy-cli'

/** The model registry required before the provider can register. */
export const inject = ['llm']

/**
 * Settings namespace owning the configuration card.
 *
 * DSH 0.1.2 dropped the `settingsNamespace()` branding function: a namespace is
 * a nominal string, validated by the type system where it is used rather than at
 * runtime by a function call. The brand is compile-time only, so this stays the
 * plain string it always was — every comparison, descriptor lookup, and `dsh`
 * config file still sees `'codebuddy-cli'`. It is cast once here so the public
 * constant carries the seam's type without pulling the brand helper into this
 * package (upstream DSH plugins, `dsh-llm-pi-ai` included, pass their namespaces
 * as plain string literals).
 *
 * DSH 0.2.1 addresses sections by Loader entry id instead, so reads and writes go
 * through the namespace resolved by `settingsCompatNamespace()` below rather than
 * this constant directly.
 */
export const CODEBUDDY_SETTINGS_NS = 'codebuddy-cli' as SettingsNamespace

/**
 * The namespace the settings provider actually uses.
 *
 * Managed forms (DSH 0.2.1) derive the section from the profile entry and use its
 * id (`llm-codebuddy-cli`) — writing to the constant there would target a section
 * that does not exist. The constant remains the fallback for a context that
 * cannot name its entry.
 */
function settingsCompatNamespace(ctx: Context): SettingsNamespace {
  return resolveSettingsNamespaceCompat(ctx, CODEBUDDY_SETTINGS_NS)
}

/** Plugin configuration. */
export interface Config {
  /** Explicit CodeBuddy CLI auth-file path, overriding env and platform defaults. */
  authFile?: string
  /**
   * Allowlist of CodeBuddy model ids the model pickers offer.
   *
   * The CodeBuddy roster is long (15 rows and growing), and the composer's
   * model seat lists every served model at once. This narrows what the pickers
   * show without touching dispatch: an absent or empty list means the whole
   * catalog, so an untouched install behaves exactly as before, and a session
   * already pinned to a de-selected model keeps working.
   */
  enabledModels?: string[]
  /**
   * Whether the composer credit line stays visible on a foreign provider.
   *
   * The row is meant for CodeBuddy credit, so it only carries a figure while a
   * CodeBuddy model is selected. On another provider it degrades to the current
   * provider and model name — which the composer's own model picker already
   * shows — while still occupying a share of the dock, the flex line it holds
   * together with the host's session-stats strip. On a narrow viewport that
   * extra segment can push the host's rounds and token figures into ellipsis.
   *
   * The row therefore stays by default (the name is still useful, and a row that
   * vanished on every provider switch would shift the composer's layout) but can
   * be turned off from the plugin's own settings card.
   */
  showDockOnOtherProviders?: boolean
  /**
   * Whether the daily check-in runs on its own.
   *
   * The CN site grants credits once per calendar day and the card has always
   * exposed that as a button, which means the grant is missed on any day the
   * user forgets. Default true: the call is idempotent upstream, costs one
   * request per account per day, and a missed grant is unrecoverable, so
   * "automatic" is the better default and the switch exists to turn it off.
   */
  autoCheckIn?: boolean
}

/**
 * One live config field exposed by schemastery's volatile resolver.
 *
 * When any field of a Config schema is marked `volatile`, the loader hands the
 * plugin its values as references rather than plain data: parsing such a schema
 * yields an object carrying `Symbol.for('cosmokit.volatile.write')` whose
 * `get()` returns an immutable snapshot (`isVolatile` in `@deepseek-ai/cosmokit`).
 */
interface VolatileValue<T> {
  get: () => T
}

/** Read a value that may be a volatile config reference. */
function unwrapVolatileValue<T>(value: unknown): T {
  if (typeof value === 'object' && value !== null && typeof (value as { get?: unknown }).get === 'function') {
    return (value as VolatileValue<T>).get()
  }
  return value as T
}

/** Detach the plain Config view from the loader's volatile fields. */
function unwrapConfig(value: unknown): Config {
  if (typeof value !== 'object' || value === null) return {}
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value)) out[key] = unwrapVolatileValue(field)
  return out as Config
}

/**
 * The plugin's configuration schema.
 *
 * Every field is marked `volatile` because DSH 0.2.1 builds settings forms from
 * volatile fields only (`volatileForm` in `dsh-settings` skips an entry outright
 * when nothing in its schema is volatile). This plugin disables the generated
 * page in favour of its own card, but the marker still keeps the values live: a
 * volatile field is re-read from the settings document instead of being frozen at
 * composition time.
 *
 * The public type stays the plain `Config` shape for plugin consumers; the loader
 * resolves these top-level fields to volatile references, which `unwrapConfig`
 * collapses back at every read.
 */
export const Config: z<Config> = z.object({
  authFile: z.string().description('CodeBuddy CLI auth file (defaults to the CLI\'s own location)').volatile(),
  enabledModels: z.array(z.string()).description('Model ids offered in the model pickers (empty means every model)').volatile(),
  showDockOnOtherProviders: z.boolean()
    .description('Keep the composer credit line visible while another provider (not CodeBuddy) is selected')
    .default(true)
    .volatile(),
  autoCheckIn: z.boolean()
    .description('Check in automatically every day instead of pressing the card\'s button')
    .default(true)
    .volatile(),
}) as unknown as z<Config>

/**
 * Start the loopback endpoint, register the `codebuddy` provider, and
 * refresh the model catalog from the upstream once credentials allow it.
 * The static fallback catalog serves from the first moment, so an offline
 * upstream never leaves the provider empty.
 */
export function apply(ctx: Context, rawConfig: Config): void {
  const config = unwrapConfig(rawConfig)
  const client = new CodeBuddyUpstreamClient()
  const accountStore = new AccountStore()
  const store = new CodeBuddyCredentialStore({
    ...config.authFile === undefined ? {} : { cliPath: config.authFile },
    refresh: credential => client.refreshToken(credential),
    accountStore,
  })
  const catalog = new CodeBuddyCatalog()
  const shim = createCodeBuddyShim({ store, client, catalog, logger: ctx.logger })

  // The authoritative configuration read. The settings document is the source
  // of truth once it exists, so read the live section on every call rather than
  // keeping the value DSH passed at startup: a live edit would otherwise keep
  // serving the startup snapshot until the host restarts.
  const readLiveConfig = (): Config => {
    const settings = ctx.get('settings')
    if (settings === undefined) return config
    const namespace = settingsCompatNamespace(ctx)
    const descriptor = settings.describe().find(entry => String(entry.ns) === namespace)
    if (descriptor === undefined) return config
    return unwrapConfig(descriptor.value)
  }
  let current = (): Config => readLiveConfig()
  const enabledModels = (): readonly string[] | undefined => current().enabledModels

  /**
   * Persist a model selection into this plugin's settings section.
   *
   * The settings service is resolved per call rather than captured, matching
   * how the adapter resolves `attachments`: a headless profile has no settings
   * provider at all, and the card must be told the selection is not writable
   * rather than silently dropping it.
   */
  const setEnabledModels = async (ids: readonly string[]): Promise<boolean> => {
    const settings = ctx.get('settings')
    if (settings === undefined) return false
    await settings.update(settingsCompatNamespace(ctx), { enabledModels: [...ids] })
    return true
  }

  /**
   * Whether the composer dock row shows on a foreign provider.
   *
   * Absent means "show it": an untouched install keeps the row, so the provider
   * and model name stay visible without anyone opting in (#6 asked for this as a
   * switch rather than a silent behaviour change).
   */
  const showDockOnOtherProviders = (): boolean | undefined => current().showDockOnOtherProviders

  const setShowDockOnOtherProviders = async (value: boolean): Promise<boolean> => {
    const settings = ctx.get('settings')
    if (settings === undefined) return false
    await settings.update(settingsCompatNamespace(ctx), { showDockOnOtherProviders: value })
    return true
  }

  /**
   * Whether the daily check-in runs on its own.
   *
   * Absent means "on": the upstream call is idempotent, a missed day is
   * unrecoverable, and the switch exists so an operator can opt out — not so a
   * default install silently skips the grant.
   */
  const autoCheckIn = (): boolean | undefined => current().autoCheckIn

  const setAutoCheckIn = async (value: boolean): Promise<boolean> => {
    const settings = ctx.get('settings')
    if (settings === undefined) return false
    await settings.update(settingsCompatNamespace(ctx), { autoCheckIn: value })
    return true
  }

  // Automatic daily check-in.
  //
  // The card's button still works and still records its own result; this timer
  // is the same call made on a schedule, so a day nobody pressed the button is
  // still claimed. Both paths share one state document, which is why a manual
  // press and a scheduler tick never double-claim: whichever runs first settles
  // the date, and the other short-circuits on the record.
  //
  // Candidates are the stored accounts plus — when none is stored — the
  // credential the plugin is already serving, so an untouched install that
  // follows the CodeBuddy CLI's own sign-in is covered too.
  const checkInState = new CheckInState()
  const autoCheckInEnabled = (): boolean => current().autoCheckIn !== false
  ctx.effect(() => startAutoCheckIn({
    state: checkInState,
    logger: { warn: message => ctx.logger.warn(`dsh-codebuddy-cli: ${message}`) },
    candidates: async () => {
      // A disabled switch means "do nothing at all", checked per run so a live
      // settings edit applies to the next tick without a restart.
      if (!autoCheckInEnabled()) return []
      const summaries = await accountStore.summaries()
      if (summaries.length === 0) {
        // No stored account: check in whatever credential the plugin serves,
        // which is the CLI's own sign-in on an untouched install.
        return [{
          key: checkInAccountKey({ uid: '' }),
          resolve: async () => {
            const credential = await store.current()
            if (credential === undefined) return undefined
            return await store.resolve()
          },
        }]
      }
      return summaries.map(summary => ({
        key: checkInAccountKey({ uid: summary.uid }, summary.id),
        resolve: async () => {
          const credential = await accountStore.credentialFor(summary.id)
          if (credential === undefined) return undefined
          // A stored token may have expired overnight; reuse the store's own
          // refresh-and-persist path rather than hand-rolling one here.
          if (credential.expiresAtMs > Date.now() + 5 * 60 * 1000) return credential
          const outcome = await client.refreshToken(credential)
          const refreshed = {
            ...credential,
            accessToken: outcome.accessToken,
            ...outcome.refreshToken === undefined ? {} : { refreshToken: outcome.refreshToken },
            expiresAtMs: outcome.expiresInSec !== undefined
              ? Date.now() + outcome.expiresInSec * 1000
              : credential.expiresAtMs,
          }
          await accountStore.updateTokens(summary.id, {
            accessToken: refreshed.accessToken,
            ...outcome.refreshToken !== undefined ? { refreshToken: outcome.refreshToken } : {},
            expiresAtMs: refreshed.expiresAtMs,
            ...outcome.refreshExpiresInSec !== undefined
              ? { refreshExpiresAtMs: Date.now() + outcome.refreshExpiresInSec * 1000 }
              : {},
            ...outcome.domain === undefined || outcome.domain === '' ? {} : { domain: outcome.domain },
          })
          return refreshed
        },
      }))
    },
    checkIn: credential => client.checkIn(credential),
    // Mirror the result into the account store so the card's "checked in
    // today" chip reflects an automatic check-in exactly as a manual one.
    onRecorded: async (key, outcome) => {
      if (!key.startsWith('uid:') && !key.startsWith('id:')) return
      const summaries = await accountStore.summaries()
      const match = summaries.find(summary =>
        checkInAccountKey({ uid: summary.uid }, summary.id) === key)
      if (match === undefined) return
      await accountStore.recordCheckIn(match.id, localDateKey(), outcome.status)
    },
  }), 'dsh-codebuddy-cli: automatic daily check-in')

  // Same-origin status route backing the Plugin-configuration card; the
  // webServer service is optional (a headless profile serves no browser).
  ctx.inject(['webServer'], webCtx => registerCodeBuddyStatusRoute(webCtx, {
    store,
    client,
    models: () => catalog.current(),
    enabledModels,
    setEnabledModels,
    showDockOnOtherProviders,
    setShowDockOnOtherProviders,
    autoCheckIn,
    setAutoCheckIn,
    settingsWritable: () => ctx.get('settings') !== undefined,
    checkIn: credential => client.checkIn(credential),
    refreshToken: credential => client.refreshToken(credential),
    fetchUsage: credential => client.fetchUsage(credential),
    accountStore,
    loginStart: (identity, region) => startOAuthLogin(identity, region),
    loginPoll: (state, identity, region) => pollOAuthLogin(state, identity, region),
    resolveIdentity: () => ensureClientIdentity(),
  }))

  // The settings section keeps the configured auth-file path live across edits.
  // DSH 0.2.1 derives forms from the volatile Config above and removed both
  // older installers, so the plugin only declares its custom-page policy here.
  // Without a settings service the plugin still serves its models; it simply has
  // no user-editable section.
  installSettingsSectionCompat(ctx, CODEBUDDY_SETTINGS_NS, () => {
    // A live edit lands in the settings document with only the namespace in the
    // event payload, so re-read the section rather than trusting a pushed value.
    const next = current().authFile
    store.setCliPath(next)
  })

  let stopped = false
  ctx.effect(() => () => {
    stopped = true
    void shim.close()
    void clearHostHeartbeat()
  })

  void shim.ready
    .then(() => {
      if (stopped) return

      let invalidate: (() => void) | undefined
      try {
        // Constructed only once the listener holds a port: the provider's
        // models read the shim origin at construction time.
        const codebuddy = createCodeBuddyAdapter({
          shim,
          store,
          catalog,
          enabledModels,
          resolveAttachments: () => ctx.get('attachments'),
        })
        invalidate = codebuddy.invalidate

        let releaseAdapter: (() => void) | undefined
        let releaseDirectory: (() => void) | undefined
        try {
          releaseAdapter = ctx.llm.registerAdapter([CODEBUDDY_PROVIDER], codebuddy.adapter)
          releaseDirectory = ctx.llm.registerConfigurableProviders([{
            provider: CODEBUDDY_PROVIDER,
            displayName: 'CodeBuddy',
            // Must be the resolved namespace, not the constant: with managed
            // forms the provider stores this family's config under the Loader
            // entry id (`llm-codebuddy-cli`). Declaring the legacy constant here
            // pointed the Models page at a section the writes never touch, so a
            // saved selection read back as unset.
            settingsNs: settingsCompatNamespace(ctx),
            settingsPath: [],
            declared: false,
          }])
        } finally {
          if (releaseAdapter === undefined || releaseDirectory === undefined) {
            // Registration threw; release whichever half landed.
            releaseAdapter?.()
            releaseDirectory?.()
          }
        }
        try {
          ctx.effect(() => () => {
            releaseAdapter?.()
            releaseDirectory?.()
          })
        } catch {
          // The plugin was disposed during registration; release immediately —
          // the plugin-level disposer already closed the shim.
          releaseAdapter?.()
          releaseDirectory?.()
        }

        // The host bundle is live: write a heartbeat so the status CLI can
        // report host health without a browser. Cleared on disposal; a stale
        // heartbeat after a crash is detected by PID in the reader.
        void writeHostHeartbeat()
      } catch (error: unknown) {
        ctx.logger.error('dsh-codebuddy-cli: provider registration failed', error)
        return
      }

      void (async () => {
        try {
          const credential = await store.current()
          if (credential === undefined || stopped) return
          const models = await client.fetchModels(credential)
          if (stopped) return
          catalog.set([...models])
          invalidate?.()
        } catch (error: unknown) {
          ctx.logger.warn(
            'dsh-codebuddy-cli: dynamic model catalog unavailable; serving the static fallback list',
            error,
          )
        }
      })()

      /**
       * Refresh the model catalog on a timer, not just once at startup.
       *
       * The original fetch ran a single time: a transient failure at boot — a
       * network blip, a token mid-refresh, a gateway hiccup — left the plugin
       * serving the static fallback list for the lifetime of the process. The
       * upstream roster changes under the user's feet (v4-flash left the `cli`
       * agent, v4.1-flash and the Hy4 family arrived) and only a refresh picks
       * it up, so the one-shot design made a five-second outage look like a
       * permanently missing model.
       *
       * The timer stops once a fetch succeeds and the catalog already matches
       * it, so a settled install costs nothing; any fetch failure restarts the
       * poll. The interval is deliberately longer than the auto check-in's: a
       * stale roster for a few minutes is invisible, while a wrong one is only
       * fixed when the upstream actually changes.
       */
      void (async () => {
        // Bootstrap: keep trying the first fetch until it lands. A failed boot
        // fetch previously ended the story; here it only delays it.
        while (!stopped) {
          try {
            const credential = await store.resolve()
            const models = await client.fetchModels(credential)
            if (stopped) return
            catalog.set([...models])
            invalidate?.()
            ctx.logger.info(
              `dsh-codebuddy-cli: model catalog refreshed (${String(models.length)} models)`,
            )
            break
          } catch (error: unknown) {
            ctx.logger.warn(
              'dsh-codebuddy-cli: model catalog fetch failed; retrying in 60s (serving the static fallback list meanwhile)',
              error,
            )
            await new Promise(resolve => setTimeout(resolve, 60_000))
          }
        }
        // Steady state: re-poll so roster changes and billing metadata reach the
        // pickers without a restart. A poll that yields the same ids as the
        // live catalog skips the set() + invalidate churn.
        const pollMs = 10 * 60 * 1000
        while (!stopped) {
          await new Promise(resolve => setTimeout(resolve, pollMs))
          if (stopped) return
          try {
            const credential = await store.resolve()
            const models = await client.fetchModels(credential)
            if (stopped) return
            const known = new Set(catalog.current().map(entry => entry.id))
            const fresh = models.length > 0 && (models.length !== known.size || models.some(m => !known.has(m.id)))
            if (fresh) {
              catalog.set([...models])
              invalidate?.()
              ctx.logger.info(
                `dsh-codebuddy-cli: model catalog updated (${String(models.length)} models)`,
              )
            }
          } catch (error: unknown) {
            // Keep the previous roster; the next poll retries.
            ctx.logger.warn('dsh-codebuddy-cli: model catalog poll failed; keeping the current list', error)
          }
        }
      })()
    })
    .catch((error: unknown) => {
      ctx.logger.error('dsh-codebuddy-cli: loopback endpoint failed to start; provider not registered', error)
    })
}
