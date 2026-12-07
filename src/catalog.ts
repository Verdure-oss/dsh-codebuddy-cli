/**
 * CodeBuddy model catalog: a static fallback list captured from the live
 * endpoint, replaced by the upstream's dynamic answer once it loads.
 *
 * @module dsh-codebuddy-cli/catalog
 */

import type { CodeBuddyUpstreamModel } from './upstream.ts'

/** One model entry the adapter exposes. */
export type CodeBuddyModelInfo = CodeBuddyUpstreamModel

/**
 * Static CLI models observed on the CN endpoint (re-verified against the live
 * catalog 2026-09-01, including the thinking-effort and billing metadata). The
 * upstream refresh replaces this list at startup; it exists so the provider
 * registers with a usable catalog even while the first fetch is in flight or
 * offline.
 *
 * The list tracks the `cli` agent's model roster exactly: the 15 models the
 * desktop CLI offers. Reasoning metadata is taken verbatim from the live
 * endpoint — each model's supported effort set and whether thinking can be
 * disabled — and the `free` flag follows the upstream `x0.00` credits marker.
 */
export const FALLBACK_CODEBUDDY_MODELS: readonly CodeBuddyModelInfo[] = [
  // Old-form reasoning rows (`{effort, summary}`, no `supportedEfforts`): the
  // upstream declares a default effort but no explicit ladder. That is not a
  // refusal of other levels — the endpoint accepts the whole standard ladder
  // for these rows, and the official CLI gates only on `supportsReasoning`
  // before applying its global effort setting — so the adapter offers the full
  // standard ladder and most of these models reject `off`.
  { id: 'auto', name: 'Auto', contextWindow: 168_000, maxTokens: 32_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'high', canDisableThinking: false }, billing: { free: false } },
  { id: 'hy3', name: 'Hy3', contextWindow: 192_000, maxTokens: 64_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'high', canDisableThinking: false }, billing: { credits: 'x0.00', badges: ['限时免费'], free: true } },
  { id: 'glm-5.2', name: 'GLM-5.2', contextWindow: 1_000_000, maxTokens: 48_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'medium', canDisableThinking: false }, billing: { credits: 'x0.79 credits', badges: ['夜间折扣'], free: false } },
  { id: 'glm-5.1', name: 'GLM-5.1', contextWindow: 200_000, maxTokens: 48_000, supportsImages: false, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'medium', canDisableThinking: false }, billing: { credits: 'x0.79 credits', free: false } },
  { id: 'glm-5v-turbo', name: 'GLM-5v-Turbo', contextWindow: 200_000, maxTokens: 64_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'medium', canDisableThinking: false }, billing: { credits: 'x0.71 credits', free: false } },
  { id: 'kimi-k3-1', name: 'Kimi-K3', contextWindow: 1_000_000, maxTokens: 32_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'medium', canDisableThinking: false }, billing: { credits: 'x1.62 credits', free: false } },
  { id: 'kimi-k2.7', name: 'Kimi-K2.7-Code', contextWindow: 256_000, maxTokens: 32_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'medium', canDisableThinking: false }, billing: { credits: 'x0.57 credits', free: false } },
  { id: 'kimi-k2.6', name: 'Kimi-K2.6', contextWindow: 256_000, maxTokens: 32_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'medium', canDisableThinking: false }, billing: { credits: 'x0.52 credits', free: false } },
  { id: 'minimax-m3', name: 'MiniMax-M3', contextWindow: 512_000, maxTokens: 128_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'medium', canDisableThinking: false }, billing: { credits: 'x0.25 credits', free: false } },
  { id: 'deepseek-v4-flash', name: 'Deepseek-V4-Flash', contextWindow: 1_000_000, maxTokens: 50_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'high', canDisableThinking: false }, billing: { credits: 'x0.17 credits', free: false } },
  { id: 'deepseek-v4-pro', name: 'Deepseek-V4-Pro', contextWindow: 1_000_000, maxTokens: 50_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, defaultEffort: 'high', canDisableThinking: false }, billing: { credits: 'x0.51 credits', free: false } },
  // New-form reasoning rows (explicit `supportedEfforts` and `canDisableThinking`).
  { id: 'hy4-preview', name: 'Hy4 preview', contextWindow: 1_000_000, maxTokens: 64_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, supportedEfforts: ['high'], defaultEffort: 'high', canDisableThinking: false }, billing: { credits: 'x0.00', badges: ['限时免费'], free: true } },
  { id: 'hy3-x', name: 'Hy3', contextWindow: 192_000, maxTokens: 64_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, supportedEfforts: ['low', 'high'], defaultEffort: 'high', canDisableThinking: false }, billing: { credits: 'x0.05', free: false } },
  { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 1_000_000, maxTokens: 48_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, supportedEfforts: ['low', 'high', 'xhigh'], defaultEffort: 'high', canDisableThinking: true }, billing: { credits: 'x0.79', free: false } },
  { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', contextWindow: 1_000_000, maxTokens: 32_000, supportsImages: true, reasoning: { supports: true, onlyReasoning: true, supportedEfforts: ['low', 'high', 'max'], defaultEffort: 'high', canDisableThinking: true }, billing: { credits: 'x0.06', free: false } },
]

/** Mutable catalog shared by the shim's `/v1/models` and the adapter. */
export class CodeBuddyCatalog {
  private models: readonly CodeBuddyModelInfo[] = FALLBACK_CODEBUDDY_MODELS

  /** Current entries; the fallback list until the upstream answer lands. */
  current(): readonly CodeBuddyModelInfo[] {
    return this.models
  }

  /** Replace the list; callers invalidate their adapter snapshot after this. */
  set(models: readonly CodeBuddyModelInfo[]): void {
    this.models = [...models]
  }
}

/**
 * What a stored selection means, given the catalog it is applied to.
 *
 * Three states are genuinely different and were previously collapsed into two
 * (issue #18):
 *
 * - `unset` — nothing stored. Every model is offered, which is what an
 *   untouched install expects.
 * - `empty` — an explicit empty array. The user unchecked every row; serving the
 *   whole roster keeps the composer usable, because an empty picker is worse
 *   than ignoring the edit.
 * - `stale` — ids are stored but **none** of them exists in the catalog any
 *   more. The user did make a choice, so silently offering everything and
 *   rendering every row checked reports a selection they never made.
 */
export type EnabledSelectionState = 'unset' | 'empty' | 'active' | 'stale'

/**
 * Classify a stored selection against the catalog it applies to.
 *
 * @param models - the full catalog.
 * @param enabled - the stored allowlist, or undefined when none is stored.
 * @returns the state, and the ids that no longer exist in the catalog.
 */
export function classifyEnabledModels(
  models: readonly CodeBuddyModelInfo[],
  enabled: readonly string[] | undefined,
): { state: EnabledSelectionState, matched: readonly string[], missing: readonly string[] } {
  if (enabled === undefined) return { state: 'unset', matched: [], missing: [] }
  if (enabled.length === 0) return { state: 'empty', matched: [], missing: [] }
  const known = new Set(models.map(model => model.id))
  const matched = enabled.filter(id => known.has(id))
  const missing = enabled.filter(id => !known.has(id))
  return { state: matched.length === 0 ? 'stale' : 'active', matched, missing }
}

/**
 * Narrow a catalog to the user's enabled selection.
 *
 * The selection is an allowlist of model ids kept in this plugin's settings
 * section (`enabledModels`).
 *
 * **Only `unset` and `empty` mean "everything".** A selection whose ids all
 * disappeared from the catalog (`stale`) is a real choice against a roster that
 * moved, so it falls back to the default model rather than opening the picker:
 * verifying every row would claim the user selected models they never did
 * (issue #18). The card reports the stale ids separately so the operator can
 * see what happened instead of being silently overridden.
 *
 * Ids in the selection that the catalog does not carry are ignored rather than
 * failing: a retired id must not invalidate the rest of the list.
 *
 * @param models - the full catalog as the upstream (or the fallback) describes it.
 * @param enabled - the allowlist of model ids, or undefined for no restriction.
 * @returns the models the picker should offer, in catalog order.
 */
export function filterEnabledModels(
  models: readonly CodeBuddyModelInfo[],
  enabled: readonly string[] | undefined,
): readonly CodeBuddyModelInfo[] {
  const { state, matched } = classifyEnabledModels(models, enabled)
  if (state === 'unset' || state === 'empty') return models
  if (state === 'stale') {
    // Keep exactly one offerable model so the composer never ends up with an
    // empty picker: the catalog's own default (first entry) stands in until the
    // operator re-picks. This is deliberately NOT the whole roster — that is
    // the behaviour #18 reports.
    const fallback = models[0]
    return fallback === undefined ? [] : [fallback]
  }
  const allow = new Set(matched)
  return models.filter(model => allow.has(model.id))
}
