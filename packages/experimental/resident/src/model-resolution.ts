/**
 * Resilient model route resolution for Resident threads, Duty triage, and Workspace Comms sessions.
 * Falls back from invalid or unconfigured charter/triage routes to `agentDefaultModel` and then to the
 * first configured provider registered on `ctx.llm`.
 * @module @moonweaveai/cantilune-experimental-resident/model-resolution
 */

import type { Context } from '@moonweaveai/cordis'
import type { ModelSelection } from '@moonweaveai/cantilune-agent'
import { ReasoningEffortId, type LlmCallConfig, type LlmProviderInfo, type LlmRuntime } from '@moonweaveai/cantilune-llm'
import type { Session } from '@moonweaveai/cantilune-session'

const NO_CONFIGURED_MODEL_ERROR = 'No configured model provider is available. Configure a model provider in Settings -> Models.'

const PREFERRED_PROVIDERS = ['openai', 'anthropic', 'google', 'deepseek'] as const
const PREFERRED_PROVIDER_SET = new Set<string>(PREFERRED_PROVIDERS)
const DEPRIORITIZED_PROVIDERS = new Set(['cantilune-official', 'cantilune-account'])

const firstModelCache = new WeakMap<object, Map<string, string>>()
const emptyProviderCache = new WeakMap<object, Set<string>>()
const primingFlights = new WeakMap<object, { readonly key: string; readonly promise: Promise<void> }>()

/**
 * Read the most recent explicit `model/selection` event committed to a Session, if any.
 * @param session - live Session whose history is inspected.
 * @returns the latest explicit selection, or undefined when the Session has none.
 */
export function latestSessionModelSelection(session: Session): ModelSelection | undefined {
  return latestSessionModelSelectionEvent(session)?.selection
}

/**
 * Read the newest valid `model/selection` event and its sequence number from a Session.
 * @param session - live Session whose history is inspected.
 * @returns the latest valid selection with its event sequence, or undefined when the Session has none.
 */
export function latestSessionModelSelectionEvent(
  session: Session,
): { readonly seq: number; readonly selection: ModelSelection } | undefined {
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const events = session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i--) {
    const event: { readonly seq: number; readonly type?: string; readonly data?: unknown } | undefined = events[i]
    if (event?.type !== 'model/selection' || typeof event.data !== 'object' || event.data === null) continue
    const data = event.data as Readonly<Record<string, unknown>>
    const provider = data['provider']
    const model = data['model']
    const reasoningEffort = data['reasoningEffort']
    if (typeof provider !== 'string' || provider.length === 0) continue
    if (typeof model !== 'string' || model.length === 0) continue
    return {
      seq: event.seq,
      selection: {
        provider,
        model,
        ...(typeof reasoningEffort === 'string' && reasoningEffort.length > 0
          ? { reasoningEffort: ReasoningEffortId(reasoningEffort) }
          : {}),
      },
    }
  }
  return undefined
}

/**
 * Parse a `provider/model` string into a {@link ModelSelection}.
 * Returns `undefined` for empty strings or bare legacy names without a provider prefix.
 * @param selected - raw model string from a charter or config.
 * @returns parsed provider and model, or undefined when the string is not a `provider/model` pair.
 */
export function parseModelRoute(selected?: string): ModelSelection | undefined {
  if (!selected) return undefined
  const trimmed = selected.trim()
  const split = trimmed.indexOf('/')
  if (split <= 0 || split === trimmed.length - 1) return undefined
  const provider = trimmed.slice(0, split).trim()
  const model = trimmed.slice(split + 1).trim()
  if (provider.length === 0 || model.length === 0) return undefined
  return { provider, model }
}

/**
 * Order registered LLM providers for fallback selection, preferring real configured providers
 * (such as `openai` and `deepseek`) ahead of default official routes.
 * @param providers - registered provider metadata from `ctx.llm.listProviders()`.
 * @returns providers sorted in fallback preference order.
 */
export function prioritizeProviders(providers: readonly LlmProviderInfo[]): LlmProviderInfo[] {
  const rank = (id: string): number => {
    const preferredIndex = (PREFERRED_PROVIDERS as readonly string[]).indexOf(id)
    if (preferredIndex !== -1) return preferredIndex
    if (DEPRIORITIZED_PROVIDERS.has(id)) return 100
    return 10
  }
  return [...providers].sort((left, right) => rank(left.id) - rank(right.id))
}

function cacheFor(ctx: Context): Map<string, string> {
  const key = ctx.root
  let cache = firstModelCache.get(key)
  if (cache === undefined) {
    cache = new Map()
    firstModelCache.set(key, cache)
  }
  return cache
}

function emptyCacheFor(ctx: Context): Set<string> {
  const key = ctx.root
  let cache = emptyProviderCache.get(key)
  if (cache === undefined) {
    cache = new Set()
    emptyProviderCache.set(key, cache)
  }
  return cache
}

function registeredProvidersOf(llm: LlmRuntime | undefined): readonly LlmProviderInfo[] | undefined {
  if (llm === undefined || typeof llm.listProviders !== 'function') return undefined
  return llm.listProviders()
}

function configurableProvidersOf(llm: LlmRuntime | undefined): ReadonlySet<string> {
  if (llm === undefined || typeof llm.listConfigurableProviders !== 'function') return new Set()
  return new Set(llm.listConfigurableProviders().map(entry => entry.provider))
}

function requiresCatalogCheck(llm: LlmRuntime | undefined, provider: string): boolean {
  return DEPRIORITIZED_PROVIDERS.has(provider)
    || PREFERRED_PROVIDER_SET.has(provider)
    || configurableProvidersOf(llm).has(provider)
}

function isProviderRegistered(providers: readonly LlmProviderInfo[] | undefined, provider: string): boolean {
  if (providers === undefined) return true
  return providers.some(entry => entry.id === provider)
}

function defaultSelectionOf(ctx: Context): ModelSelection | undefined {
  const selection = ctx.get('agentDefaultModel')?.currentSelection()
  if (selection === undefined) return undefined
  const provider = selection.provider.trim()
  const model = selection.model.trim()
  if (provider.length === 0 || model.length === 0) return undefined
  return selection
}

/**
 * Warm the per-runtime first-model cache for every registered provider so synchronous
 * model-selection hooks can immediately resolve a fallback model.
 * @param ctx - Host context carrying an optional `llm` runtime.
 * @returns resolves once advertised models for currently registered providers have been sampled.
 */
export function primeResidentModelCache(ctx: Context): Promise<void> {
  const llm = ctx.get('llm')
  const providers = registeredProvidersOf(llm)
  if (llm === undefined || providers === undefined || typeof llm.listModels !== 'function') return Promise.resolve()
  const root = ctx.root
  const key = providers.map(provider => provider.id).sort().join('\0')
  const existing = primingFlights.get(root)
  if (existing !== undefined && existing.key === key) return existing.promise
  const cache = cacheFor(ctx)
  const empty = emptyCacheFor(ctx)
  const promise = Promise.all(prioritizeProviders(providers).map(async (provider) => {
    try {
      const models = await llm.listModels(provider.id)
      const first = models[0]
      if (first !== undefined) {
        cache.set(provider.id, first.id)
        empty.delete(provider.id)
      } else {
        cache.delete(provider.id)
        if (requiresCatalogCheck(llm, provider.id)) empty.add(provider.id)
      }
    } catch {
      cache.delete(provider.id)
      empty.add(provider.id)
    }
  })).then(() => undefined).finally(() => {
    if (primingFlights.get(root)?.promise === promise) primingFlights.delete(root)
  })
  primingFlights.set(root, { key, promise })
  return promise
}

async function hasAdvertisedModels(
  llm: LlmRuntime | undefined,
  cache: Map<string, string>,
  empty: Set<string>,
  provider: string,
): Promise<boolean> {
  if (llm === undefined || typeof llm.listModels !== 'function') return true
  try {
    const models = await llm.listModels(provider)
    const first = models[0]
    if (first !== undefined) {
      cache.set(provider, first.id)
      empty.delete(provider)
      return true
    }
    cache.delete(provider)
    if (requiresCatalogCheck(llm, provider)) {
      empty.add(provider)
      return false
    }
    return true
  } catch {
    cache.delete(provider)
    empty.add(provider)
    return false
  }
}

/**
 * Synchronously resolve a resident model selection with resilient fallback:
 * 1. Explicit `provider/model` when valid and its provider is registered and usable.
 * 2. `ctx.agentDefaultModel.currentSelection()` when its provider is registered and usable.
 * 3. Cached first model from the highest-priority registered provider in `ctx.llm`.
 * @param ctx - Host context.
 * @param requested - optional charter model string.
 * @returns resolved selection, or undefined if no configured provider can be resolved synchronously.
 */
export function resolveResidentModel(ctx: Context, requested?: string): ModelSelection | undefined {
  const llm = ctx.get('llm')
  const providers = registeredProvidersOf(llm)
  const canInspectModels = llm !== undefined && typeof llm.listModels === 'function'
  const cache = cacheFor(ctx)
  const empty = emptyCacheFor(ctx)
  const isUsableSync = (provider: string): boolean => {
    if (!isProviderRegistered(providers, provider)) return false
    if (!canInspectModels) return true
    if (empty.has(provider)) return false
    if (DEPRIORITIZED_PROVIDERS.has(provider)) return cache.has(provider)
    return true
  }
  const parsed = parseModelRoute(requested)
  if (parsed !== undefined && isUsableSync(parsed.provider)) {
    return parsed
  }
  const fallbackDefault = defaultSelectionOf(ctx)
  if (fallbackDefault !== undefined && isUsableSync(fallbackDefault.provider)) {
    return fallbackDefault
  }
  if (llm !== undefined && providers !== undefined && providers.length > 0) {
    const prioritized = prioritizeProviders(providers)
    for (const provider of prioritized) {
      const cached = cache.get(provider.id)
      if (cached !== undefined) return { provider: provider.id, model: cached }
    }
    void primeResidentModelCache(ctx)
  }
  return undefined
}

/**
 * Asynchronously resolve a resident model selection with resilient fallback:
 * 1. Explicit `provider/model` when valid and its provider is registered and has advertised models.
 * 2. `ctx.agentDefaultModel.currentSelection()` when its provider is registered and has advertised models.
 * 3. First advertised model from the highest-priority configured provider in `ctx.llm`.
 * @param ctx - Host context.
 * @param requested - optional charter model string.
 * @returns concrete provider and model selection.
 * @throws Error with actionable Settings -> Models guidance when no model provider is configured.
 */
export async function resolveResidentModelAsync(ctx: Context, requested?: string): Promise<ModelSelection> {
  const llm = ctx.get('llm')
  const providers = registeredProvidersOf(llm)
  const cache = cacheFor(ctx)
  const empty = emptyCacheFor(ctx)
  const parsed = parseModelRoute(requested)
  if (parsed !== undefined && isProviderRegistered(providers, parsed.provider)
    && await hasAdvertisedModels(llm, cache, empty, parsed.provider)) {
    return parsed
  }
  const fallbackDefault = defaultSelectionOf(ctx)
  if (fallbackDefault !== undefined && isProviderRegistered(providers, fallbackDefault.provider)
    && await hasAdvertisedModels(llm, cache, empty, fallbackDefault.provider)) {
    return fallbackDefault
  }
  if (llm !== undefined && providers !== undefined && typeof llm.listModels === 'function') {
    for (const provider of prioritizeProviders(providers)) {
      try {
        const models = await llm.listModels(provider.id)
        const first = models[0]
        if (first !== undefined) {
          cache.set(provider.id, first.id)
          empty.delete(provider.id)
          return { provider: provider.id, model: first.id }
        }
        if (requiresCatalogCheck(llm, provider.id)) empty.add(provider.id)
      } catch {
        empty.add(provider.id)
      }
    }
  }
  throw new Error(NO_CONFIGURED_MODEL_ERROR)
}

/**
 * Resolve a concrete {@link LlmCallConfig} for Resident triage or Duty execution with resilient fallback.
 * Preserves the exact requested route when non-empty and its provider is registered and resolves; otherwise falls back to
 * `agentDefaultModel` and then to the first available configured provider model.
 * @param ctx - Host context carrying `llm` and optional `agentDefaultModel`.
 * @param route - requested model and optional provider.
 * @returns resolved LLM call configuration.
 * @throws Error when `ctx.llm` is absent or no configured provider can resolve a model.
 */
export async function resolveResidentCallConfig(
  ctx: Context,
  route: { readonly provider?: string; readonly model: string },
): Promise<LlmCallConfig> {
  const llm = ctx.get('llm')
  if (llm === undefined) {
    throw new Error('Resident triage needs an LLM runtime and a configured model provider.')
  }
  const providers = registeredProvidersOf(llm)
  const cache = cacheFor(ctx)
  const empty = emptyCacheFor(ctx)
  const fallbackDefault = defaultSelectionOf(ctx)
  const requestedModel = route.model.trim()
  const requestedProvider = route.provider?.trim() || (requestedModel.length > 0 ? fallbackDefault?.provider : undefined)
  if (requestedModel.length > 0 && requestedProvider !== undefined && isProviderRegistered(providers, requestedProvider)
    && await hasAdvertisedModels(llm, cache, empty, requestedProvider)) {
    try {
      return await llm.resolveCallConfig({ provider: requestedProvider, model: requestedModel })
    } catch {
      // Requested route failed resolution; try configured default and registered providers next.
    }
  }
  if (fallbackDefault !== undefined && isProviderRegistered(providers, fallbackDefault.provider)
    && await hasAdvertisedModels(llm, cache, empty, fallbackDefault.provider)) {
    try {
      return await llm.resolveCallConfig({
        provider: fallbackDefault.provider,
        model: fallbackDefault.model,
        ...(fallbackDefault.reasoningEffort === undefined ? {} : { reasoningEffort: fallbackDefault.reasoningEffort }),
      })
    } catch {
      // Default selection failed resolution; scan registered providers below.
    }
  }
  if (providers !== undefined && typeof llm.listModels === 'function') {
    for (const provider of prioritizeProviders(providers)) {
      try {
        const models = await llm.listModels(provider.id)
        const first = models[0]
        if (first === undefined) {
          if (requiresCatalogCheck(llm, provider.id)) empty.add(provider.id)
          continue
        }
        cache.set(provider.id, first.id)
        empty.delete(provider.id)
        return await llm.resolveCallConfig({ provider: provider.id, model: first.id })
      } catch {
        empty.add(provider.id)
      }
    }
  }
  throw new Error(NO_CONFIGURED_MODEL_ERROR)
}
