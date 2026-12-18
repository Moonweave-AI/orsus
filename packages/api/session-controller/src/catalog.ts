/** Shared projection of the live LLM registry into the browser model catalog. */

import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { credentialRef } from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-settings'
import type { LlmModelInfo } from '@moonweaveai/orsus-llm'
import type { Context } from '@moonweaveai/cordis'
import type {
  ModelCatalog,
  ModelProviderGroup,
  ModelReasoning,
  ModelSelection,
} from './types.ts'

/** Static official default providers that automatically fall back to the first authenticated configured model when unavailable. */
const STATIC_OFFICIAL_DEFAULT_PROVIDERS = new Set([
  'orsus-official',
  'orsus-account',
  'cantilune-official',
  'dsh-official',
])

function isSelectionInGroups(
  selection: ModelSelection,
  groups: readonly ModelProviderGroup[],
): boolean {
  return groups.some(group => group.id === selection.provider
    && group.models.some(model => model.id === selection.model))
}

/**
 * Resolve the effective default model selection against available catalog groups.
 * When the static configured official default provider (such as `orsus-official`) is
 * unavailable or unauthenticated while at least one authenticated model is configured,
 * falls back to the first authenticated model so new sessions open ready to send.
 * @param defaultSelection - configured deployment default selection.
 * @param groups - currently routable non-empty provider groups.
 * @returns the configured default when routable or user-specified, otherwise the first authenticated model.
 */
export function resolveCatalogDefaultSelection(
  defaultSelection: ModelSelection,
  groups: readonly ModelProviderGroup[],
): ModelSelection {
  if (isSelectionInGroups(defaultSelection, groups)) {
    return { ...defaultSelection }
  }
  if (!STATIC_OFFICIAL_DEFAULT_PROVIDERS.has(defaultSelection.provider)) {
    return { ...defaultSelection }
  }
  const fallbackGroup = groups.find(group => !STATIC_OFFICIAL_DEFAULT_PROVIDERS.has(group.id) && group.models.length > 0)
    ?? groups.find(group => group.models.length > 0)
  const fallbackModel = fallbackGroup?.models[0]
  if (fallbackGroup === undefined || fallbackModel === undefined) {
    return { ...defaultSelection }
  }
  return {
    provider: fallbackGroup.id,
    model: fallbackModel.id,
    ...(fallbackModel.reasoning?.defaultEffort === undefined
      ? {}
      : { reasoningEffort: fallbackModel.reasoning.defaultEffort }),
  }
}

/**
 * Resolve the effective default model for a fresh blank Session.
 * Avoids catalog enumeration when the configured default is user-specified or already routable;
 * when a static official default provider is unavailable while authenticated providers exist,
 * returns the first authenticated configured model.
 * @param ctx - Host context carrying the live LLM registry and default model service.
 * @param defaultSelection - deployment default selection; defaults to `ctx.agentDefaultModel.currentSelection()`.
 * @returns effective model selection for a blank Session.
 */
export async function resolveEffectiveDefaultModel(
  ctx: Context,
  defaultSelection: ModelSelection = ctx.agentDefaultModel.currentSelection(),
): Promise<ModelSelection> {
  if (!STATIC_OFFICIAL_DEFAULT_PROVIDERS.has(defaultSelection.provider)) {
    return { ...defaultSelection }
  }
  try {
    if (await modelAvailable(ctx, defaultSelection)) {
      return { ...defaultSelection }
    }
  } catch (_error) {
    // Unavailable or unauthenticated official provider falls through to catalog fallback.
  }
  const catalog = await buildModelCatalog(ctx, defaultSelection)
  return catalog.default
}

/**
 * Build the browser model catalog without requiring a Session.
 * @param ctx - Host context carrying the live LLM registry.
 * @param defaultSelection - deployment default used before a Session selects a model.
 * @returns successful non-empty provider groups and isolated provider failures.
 */
export async function buildModelCatalog(
  ctx: Context,
  defaultSelection: ModelSelection = ctx.agentDefaultModel.currentSelection(),
): Promise<ModelCatalog> {
  const providers = ctx.llm.listProviders()
  const settingsNamespaces = new Set(ctx.llm.listConfigurableProviders().map(entry => entry.settingsNs))
  settingsNamespaces.add('agent-default-model')
  const catalog = await Promise.all(providers.map(async (provider) => {
    try {
      const models = await ctx.llm.listModels(provider.id)
      const entries = await Promise.all(models.map(async (model) => {
        const resolved = await ctx.llm.resolveModelInfo(provider.id, model.id)
        const reasoning: ModelReasoning | undefined = resolved.reasoning === undefined
          ? undefined
          : {
            efforts: resolved.reasoning.efforts.map(effort => ({
              id: effort.id,
              name: effort.name,
              ...(effort.description === undefined ? {} : { description: effort.description }),
            })),
            ...(resolved.reasoning.defaultEffort === undefined
              ? {}
              : { defaultEffort: resolved.reasoning.defaultEffort }),
          }
        return {
          id: model.id,
          name: model.name,
          ...(model.description === undefined ? {} : { description: model.description }),
          ...(reasoning === undefined ? {} : { reasoning }),
        }
      }))
      return {
        kind: 'group' as const,
        group: { id: provider.id, name: provider.name, models: entries },
      }
    } catch (error) {
      return {
        kind: 'failure' as const,
        failure: {
          id: provider.id,
          name: provider.name,
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }))
  const groups = catalog.flatMap(item => item.kind === 'group' ? [item.group] : [])
    .filter(group => group.models.length > 0)
  return {
    default: resolveCatalogDefaultSelection(defaultSelection, groups),
    settingsNamespaces: [...settingsNamespaces],
    routableProviders: groups.map(group => group.id),
    groups,
    failures: catalog.flatMap(item => item.kind === 'failure' ? [item.failure] : []),
  }
}

/**
 * Check a GUI selection against the current available provider catalog.
 * @param ctx - Host LLM registry.
 * @param selection - stored or explicitly requested selection.
 * @returns whether the exact model is currently advertised as available.
 */
export async function modelAvailable(ctx: Context, selection: ModelSelection): Promise<boolean> {
  if (!ctx.llm.listProviders().some(provider => provider.id === selection.provider)) return false
  let models: readonly LlmModelInfo[]
  try { models = await ctx.llm.listModels(selection.provider) }
  catch (error) {
    throw new RemoteError('session/model-unavailable',
      error instanceof Error ? error.message : String(error),
      { provider: selection.provider, model: selection.model })
  }
  return models.some(model => model.id === selection.model)
}

/**
 * Check configured provider API-key references independently of model availability.
 * @param ctx - Host registry, settings, and credential services.
 * @returns whether any API-key provider has a configured credential.
 */
export async function hasProviderApiKey(ctx: Context): Promise<boolean> {
  const settings = ctx.get('settings')
  const credentials = ctx.get('credentials')
  if (settings === undefined || credentials === undefined) {
    throw new RemoteError('session/provider-credentials-unavailable', 'provider credentials are unavailable', {})
  }
  const namespaces = settings.describe({ redactSecrets: true })
  for (const provider of ctx.llm.listConfigurableProviders()) {
    if (provider.provider === 'orsus-account') continue
    let profile = namespaces.find(namespace => namespace.ns === provider.settingsNs)?.value
    for (const key of provider.settingsPath) {
      profile = typeof profile === 'object' && profile !== null ? Reflect.get(profile, key) : undefined
    }
    if (typeof profile !== 'object' || profile === null) continue
    const ref: unknown = Reflect.get(profile, 'apiKeyEnv')
    if (typeof ref === 'string' && ref.length > 0
      && (await credentials.describe(credentialRef(ref))).configured) return true
  }
  return false
}
