/**
 * The Host reads and writes the Models cards perform, as callbacks built in the
 * plugin body. Cards receive these instead of a context: the outcomes name what
 * a card renders — a stored view, a stale revision, a refusal message — so the
 * failure codes and Remote namespaces stay in the apply world.
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {
  LlmDiscoveredModel, LlmModelDiscoveryRequest, LlmProbeResult, LlmRemovalImpact,
  SettingsNamespaceView, SettingsPathOpView,
} from '@moonweaveai/orsus-api-remotes/client'

/** What one namespace write answered. */
export type SettingsWriteOutcome =
  /** Committed; the view carries the stored user subtree and the new revision. */
  | { readonly kind: 'written'; readonly view: SettingsNamespaceView }
  /**
   * The stored revision moved after the card read it, so the draft is stale.
   * The message stays for callers that report the Host diagnostic as it is.
   */
  | { readonly kind: 'conflict'; readonly message: string }
  /** Any other refusal, with the Host's own diagnostic. */
  | { readonly kind: 'refused'; readonly message: string }

/** What one endpoint interrogation answered. */
export type ModelDiscoveryOutcome =
  /** The candidates the provider disclosed, in its own order. */
  | { readonly kind: 'found'; readonly models: readonly LlmDiscoveredModel[] }
  /** The interrogation was refused, with the Host's own diagnostic. */
  | { readonly kind: 'refused'; readonly message: string }

/** What one reachability probe or key test answered; a failed connection is a `result`, not a refusal. */
export type ProbeOutcome =
  | { readonly kind: 'checked'; readonly result: LlmProbeResult }
  /** The Host could not run the check at all, with its own diagnostic. */
  | { readonly kind: 'refused'; readonly message: string }

/** What one removal-impact preview answered. */
export type RemovalImpactOutcome =
  | { readonly kind: 'previewed'; readonly impact: LlmRemovalImpact }
  | { readonly kind: 'refused'; readonly message: string }

/** The Host operations the Models page and its cards invoke. */
export interface ModelsOperations {
  /**
   * Store one credential literal under its reference.
   * @param ref - credential reference name.
   * @param value - the literal to store.
   * @returns the refusal message, or undefined once stored.
   */
  storeCredential(ref: string, value: string): Promise<string | undefined>
  /**
   * Remove one credential reference (idempotent).
   * @param ref - credential reference name.
   * @returns the refusal message, or undefined once removed.
   */
  removeCredential(ref: string): Promise<string | undefined>
  /**
   * Apply path operations to one settings namespace.
   * @param ns - settings namespace identity.
   * @param ops - ordered path operations against the stored section, as the
   * wire takes them (the Remote signature owns the array).
   * @param expectedRevision - revision the draft was opened at, or undefined to write unfenced.
   * @returns the write outcome the card renders from.
   */
  writeSettings(
    ns: string,
    ops: SettingsPathOpView[],
    expectedRevision: number | undefined,
  ): Promise<SettingsWriteOutcome>
  /**
   * Ask a provider endpoint what models it serves.
   * @param settingsNs - namespace whose adapter family answers.
   * @param request - endpoint facts as the form currently shows them.
   * @returns the candidates, or the refusal.
   */
  discoverModels(settingsNs: string, request: LlmModelDiscoveryRequest): Promise<ModelDiscoveryOutcome>
  /**
   * Check that a registered route can list its models. Nothing is stored and no model runs.
   * @param provider - provider route id.
   * @returns the model count and latency, or the failure the route reported.
   */
  probeProvider(provider: string): Promise<ProbeOutcome>
  /**
   * Test an endpoint and one-shot key as the form shows them, without storing either.
   * @param settingsNs - namespace whose adapter family answers.
   * @param request - endpoint facts and the typed key.
   * @returns the advertised model count and latency, or the failure the endpoint reported.
   */
  testKey(settingsNs: string, request: LlmModelDiscoveryRequest): Promise<ProbeOutcome>
  /**
   * Preview what deleting a provider route affects.
   * @param provider - provider route id.
   * @returns the agents and settings that use it and the route calls fall back to.
   */
  removalImpact(provider: string): Promise<RemovalImpactOutcome>
  /**
   * When `agent-default-model` currently points to an unconfigured provider,
   * automatically promote a newly saved provider's recommended model as default.
   * @param provider - provider route id that was just configured.
   * @returns resolution after any best-effort default-model update completes.
   */
  promoteDefaultModel?(provider: string): Promise<void>
}

/** Recommended first-choice model ids per well-known provider, checked in order. */
const RECOMMENDED_DEFAULT_MODELS: Readonly<Record<string, readonly string[]>> = {
  openai: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  anthropic: ['claude-sonnet-4-5', 'claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest'],
  google: ['gemini-2.5-flash', 'gemini-2.5-pro'],
}

/**
 * Pick the recommended default model id for a provider from its available models.
 * @param provider - provider route id.
 * @param models - available models reported for that provider.
 * @returns the preferred model id when present, else the first available model id, or undefined if empty.
 */
export function recommendedModelForProvider(
  provider: string,
  models: readonly { readonly id: string }[],
): string | undefined {
  if (models.length === 0) return undefined
  const preferred = RECOMMENDED_DEFAULT_MODELS[provider]
  if (preferred !== undefined) {
    const ids = new Set(models.map(model => model.id))
    for (const candidate of preferred) {
      if (ids.has(candidate)) return candidate
    }
  }
  return models[0]?.id
}

/**
 * Read the model catalog from a Host whose session remote may not offer it.
 * @param ctx - client context.
 * @returns the catalog response, or undefined when the session remote or its catalog read is absent.
 */
export async function readModelCatalog(ctx: ClientContext): Promise<Awaited<ReturnType<ClientContext['remote']['session']['modelCatalog']>> | undefined> {
  const session = ctx.remote.session as { readonly modelCatalog?: ClientContext['remote']['session']['modelCatalog'] } | undefined
  return await session?.modelCatalog?.()
}

/**
 * Bind the page's Host operations to the plugin's own Remote namespaces.
 * @param ctx - the page plugin's context, which declares `remote.credentials`,
 * `remote.llm`, and `remote.settings` in its own `inject`.
 * @param overridden - localized guidance for edits shadowed by a higher configuration layer.
 * @returns the callbacks the section and its cards are injected with.
 */
export function createModelsOperations(ctx: ClientContext, overridden?: () => string): ModelsOperations {
  return {
    storeCredential: async (ref, value) => {
      const response = await ctx.remote.credentials.set(ref, value)
      return response.ok ? undefined : response.error.message
    },
    removeCredential: async (ref) => {
      const response = await ctx.remote.credentials.unset(ref)
      return response.ok ? undefined : response.error.message
    },
    writeSettings: async (ns, ops, expectedRevision) => {
      const response = await ctx.remote.settings.mutate(ns, ops, expectedRevision)
      if (response.ok) return { kind: 'written', view: response.value }
      const { code, message, details } = response.error
      if (code === 'settings/rejected' && details.reason === 'overridden') {
        return { kind: 'refused', message: overridden?.() ?? message }
      }
      return code === 'settings/conflict' ? { kind: 'conflict', message } : { kind: 'refused', message }
    },
    discoverModels: async (settingsNs, request) => {
      const response = await ctx.remote.llm.discoverModels(settingsNs, request)
      return response.ok
        ? { kind: 'found', models: response.value }
        : { kind: 'refused', message: response.error.message }
    },
    probeProvider: async (provider) => {
      const response = await ctx.remote.llm.probeProvider(provider)
      return response.ok ? { kind: 'checked', result: response.value } : { kind: 'refused', message: response.error.message }
    },
    testKey: async (settingsNs, request) => {
      const response = await ctx.remote.llm.testKey(settingsNs, request)
      return response.ok ? { kind: 'checked', result: response.value } : { kind: 'refused', message: response.error.message }
    },
    removalImpact: async (provider) => {
      const response = await ctx.remote.llm.removalImpact(provider)
      return response.ok ? { kind: 'previewed', impact: response.value } : { kind: 'refused', message: response.error.message }
    },
    promoteDefaultModel: async (provider) => {
      const catalog = await readModelCatalog(ctx)
      if (catalog === undefined || !catalog.ok) return
      const { default: currentDefault, routableProviders, groups } = catalog.value
      const currentProvider = (currentDefault as { readonly provider?: string } | undefined)?.provider
      const currentUsable = currentProvider !== undefined
        && routableProviders.includes(currentProvider)
        && groups.some(group => group.id === currentProvider && group.models.length > 0)
      if (currentUsable) return
      const savedGroup = groups.find(group => group.id === provider && group.models.length > 0)
      if (savedGroup === undefined) return
      const modelId = recommendedModelForProvider(provider, savedGroup.models)
      if (modelId === undefined) return
      await ctx.remote.settings.mutate(
        'agent-default-model',
        [
          { op: 'set', path: ['provider'], value: provider },
          { op: 'set', path: ['model'], value: modelId },
          { op: 'unset', path: ['reasoningEffort'] },
        ],
        undefined,
      )
    },
  }
}
