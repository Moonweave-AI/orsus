import type { ProductEvent } from '@moonweaveai/cantilune-client-product-analytics/types'
import type { WelcomeModel, WelcomeProvider, WelcomeSaveResult } from './welcome-api.ts'
/** Native welcome operations using the shared Web authentication and RPC APIs. */

import { randomUUID } from 'node:crypto'
import { desktopAccountBackend, type DesktopAccountBackend } from './account-backend.ts'

/** Metadata needed before the native entry or workspace becomes visible. */
export interface WelcomeState {
  readonly loggedIn: boolean
  readonly hasApiKey: boolean
  readonly writable: boolean
  readonly localePreference: string | null
}

/** Narrow operations available to the native welcome flow. */
export interface DesktopWelcomeBackend {
  /** @returns the current Host policy; every read observes live configuration. */
  analyticsEnabled(): Promise<boolean>
  readonly account: DesktopAccountBackend
  /** @param event - desktop-owned fields. @returns after local Host intake. */
  report(event: ProductEvent): Promise<void>
  /** @returns Configured-key presence and the shared language preference, without credential values. */
  read(): Promise<WelcomeState>
  /** @returns The saved UI language without account or provider requests. */
  readLocalePreference(): Promise<string | null>
  /**
   * @param apiKey - User-entered official provider key.
   * @returns A safe write outcome without provider diagnostics.
   */
  save(apiKey: string): Promise<{ ok: boolean }>
  /** @returns Providers the welcome form can configure. */
  providers(): Promise<readonly WelcomeProvider[]>
  /**
   * @param providerId - route chosen in the form.
   * @param apiKey - key used only for this lookup.
   * @returns models that route can call.
   */
  models(providerId: string, apiKey: string): Promise<readonly WelcomeModel[]>
  /**
   * @param providerId - route chosen in the form.
   * @param apiKey - validated API key.
   * @param modelId - optional model selected from the live catalogue.
   * @returns whether the provider key and the selected default model were applied.
   */
  saveProvider(providerId: string, apiKey: string, modelId?: string): Promise<WelcomeSaveResult>
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Directory row kept on the host; the renderer receives only id and name. */
interface WelcomeDirectoryProvider extends WelcomeProvider {
  readonly settingsNs: string
  readonly settingsPath: readonly string[]
}

/**
 * Authenticate the native HTTP client through the Web application's launch URL.
 * @param authenticatedUrl - URL supplied by the running Desktop Host.
 * @param send - Electron session fetch, retaining the Web authentication cookie.
 * @returns metadata reads and write-only credential operations over standard RPC.
 */
export async function connectDesktopWelcome(
  authenticatedUrl: string,
  send: (input: string, init?: RequestInit) => Promise<Response>,
  cookies: () => Promise<string> = () => Promise.resolve(''),
): Promise<DesktopWelcomeBackend> {
  const origin = new URL(authenticatedUrl).origin
  const authenticated = await send(authenticatedUrl, { credentials: 'include' })
  await authenticated.body?.cancel()
  if (!authenticated.ok) throw new Error('desktop welcome: Web authentication failed')
  const invoke = async (
    request: { namespace: string; method: string; args: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<unknown> => {
    const rpcId = randomUUID()
    const method = `${request.namespace}/${request.method}`
    const response = await send(new URL(`/api/${method}`, origin).href, {
      method: 'POST', credentials: 'include', redirect: 'error', ...(signal === undefined ? {} : { signal }),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: request.args } }),
    })
    if (!response.ok) throw new Error('desktop welcome: Web request failed')
    const envelope: unknown = await response.json()
    if (!record(envelope) || envelope.type !== 'server-response' || envelope.rpcId !== rpcId
      || !record(envelope.result) || envelope.result.ok !== true) {
      throw new Error('desktop welcome: Web RPC failed')
    }
    return envelope.result.value
  }
  const account = desktopAccountBackend(origin, invoke, cookies)
  const settingsAndReference = async () => {
    const settings = await invoke({ namespace: 'settings', method: 'describe', args: {} })
    if (!record(settings) || !Array.isArray(settings.namespaces)) throw new Error('desktop welcome: missing settings namespaces')
    const official: unknown = settings.namespaces.find((item: unknown) => record(item) && item.ns === 'llm-cantilune')
    if (official === undefined) return { settings: { namespaces: settings.namespaces }, ref: undefined }
    if (!record(official) || !record(official.value) || typeof official.value.apiKeyEnv !== 'string') {
      throw new Error('desktop welcome: missing official Cantilune credential reference')
    }
    return { settings: { namespaces: settings.namespaces }, ref: official.value.apiKeyEnv }
  }
  const localePreference = (namespaces: unknown[]): string | null => {
    const locale: unknown = namespaces.find((item: unknown) => record(item) && item.ns === 'locale')
    if (!record(locale) || !record(locale.value)
      || (locale.value.preference !== undefined && typeof locale.value.preference !== 'string')) {
      throw new Error('desktop welcome: invalid locale preference')
    }
    return locale.value.preference ?? null
  }
  const read = async (): Promise<WelcomeState> => {
    const { settings, ref } = await settingsAndReference()
    const providers = await invoke({ namespace: 'llm', method: 'listConfigurableProviders', args: {} })
    if (!Array.isArray(providers)) throw new Error('desktop welcome: invalid provider directory')
    const namespaces = settings.namespaces
    const refs = providers.flatMap((provider: unknown) => {
      if (!record(provider) || typeof provider.settingsNs !== 'string' || !Array.isArray(provider.settingsPath)) {
        throw new Error('desktop welcome: invalid provider settings address')
      }
      const namespace: unknown = namespaces.find((item: unknown) => record(item) && item.ns === provider.settingsNs)
      let value: unknown = record(namespace) ? namespace.value : undefined
      for (const key of provider.settingsPath as unknown[]) {
        if (typeof key !== 'string') throw new Error('desktop welcome: invalid provider settings path')
        value = record(value) ? value[key] : undefined
      }
      return record(value) && typeof value.apiKeyEnv === 'string' ? [value.apiKeyEnv] : []
    })
    const unique = [...new Set([...(ref === undefined ? [] : [ref]), ...refs])]
    const states: Record<string, unknown> = {}
    // credentials.describe accepts at most 64 references per request.
    for (let offset = 0; offset < unique.length; offset += 64) {
      const batch = await invoke({ namespace: 'credentials', method: 'describe', args: { refs: unique.slice(offset, offset + 64) } })
      if (!record(batch)) throw new Error('desktop welcome: invalid credential metadata')
      Object.assign(states, batch)
    }
    if (ref !== undefined && !record(states[ref])) throw new Error('desktop welcome: missing credential metadata')
    return {
      loggedIn: (await account.state()).status === 'credential-stored',
      hasApiKey: Object.values(states).some(value => record(value) && value.configured === true),
      writable: ref !== undefined && record(states[ref]) && states[ref].writable === true,
      localePreference: localePreference(namespaces),
    }
  }
  return {
    account,
    read,
    async analyticsEnabled() {
      const enabled = await invoke({ namespace: 'productAnalytics', method: 'enabled', args: {} }, AbortSignal.timeout(1000))
      if (typeof enabled !== 'boolean') throw new Error('desktop analytics: invalid collection policy')
      return enabled
    },
    async report(event) { await invoke({ namespace: 'productAnalytics', method: 'report', args: { event } }, AbortSignal.timeout(1000)) },
    async readLocalePreference() {
      const settings = await invoke({ namespace: 'settings', method: 'describe', args: {} })
      if (!record(settings) || !Array.isArray(settings.namespaces)) throw new Error('desktop welcome: missing settings namespaces')
      return localePreference(settings.namespaces)
    },
    async save(apiKey) {
      if (!/^[\x21-\x7e]+$/.test(apiKey)) return { ok: false }
      try {
        const { ref } = await settingsAndReference()
        if (ref === undefined) return { ok: false }
        await invoke({ namespace: 'credentials', method: 'set', args: { ref, value: apiKey } })
        return { ok: true }
      } catch {
        // Provider diagnostics may contain credentials; the native form owns failure copy.
        return { ok: false }
      }
    },
    providers,
    models,
    async saveProvider(providerId, apiKey, modelId) {
      if (!/^[\x21-\x7e]+$/.test(apiKey)) return { ok: false }
      try {
        const directory = await providerDirectory()
        const provider = directory.find(item => item.id === providerId)
        if (provider === undefined) return { ok: false }
        const chosen = modelId === undefined ? undefined : (await models(providerId, apiKey)).find(model => model.id === modelId)
        if (modelId !== undefined && chosen === undefined) return { ok: false }
        const ref = provider.settingsPath.length === 0
          ? (await settingsAndReference()).ref
          : `${provider.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
        if (ref === undefined) return { ok: false }
        if (provider.settingsPath.length > 0) {
          await invoke({
            namespace: 'settings', method: 'mutate', args: {
              ns: provider.settingsNs,
              ops: [{ op: 'set', path: [...provider.settingsPath, 'apiKeyEnv'], value: ref }],
            },
          })
        }
        await invoke({ namespace: 'credentials', method: 'set', args: { ref, value: apiKey } })
        try {
          const model = chosen ?? (await models(provider.id, ''))[0]
          if (model !== undefined) {
            await invoke({
              namespace: 'settings', method: 'mutate', args: {
                ns: 'agent-default-model',
                ops: [
                  { op: 'set', path: ['provider'], value: provider.id },
                  { op: 'set', path: ['model'], value: model.id },
                ],
              },
            })
          }
        } catch {
          if (modelId !== undefined) return { ok: false, reason: 'default-model' }
          // The key remains usable if the optional automatic default could not be applied.
        }
        return { ok: true }
      } catch {
        return { ok: false }
      }
    },
  }

  async function providerDirectory(): Promise<WelcomeDirectoryProvider[]> {
    const listed = await invoke({ namespace: 'llm', method: 'listConfigurableProviders', args: {} })
    if (!Array.isArray(listed)) throw new Error('desktop welcome: invalid provider directory')
    const rows: WelcomeDirectoryProvider[] = []
    for (const item of listed) {
      if (!record(item) || typeof item.provider !== 'string' || typeof item.displayName !== 'string'
        || typeof item.settingsNs !== 'string' || !Array.isArray(item.settingsPath)) {
        throw new Error('desktop welcome: invalid provider directory')
      }
      const settingsPath: string[] = []
      for (const part of item.settingsPath) {
        if (typeof part !== 'string') throw new Error('desktop welcome: invalid provider directory')
        settingsPath.push(part)
      }
      rows.push({
        id: item.provider,
        name: item.displayName,
        settingsNs: item.settingsNs,
        settingsPath,
      })
    }
    const hasDirect = rows.some(row => row.id === 'cantilune-official')
    return rows
      .filter(row => !(hasDirect && row.id === 'deepseek'))
      .sort((left, right) => left.name.localeCompare(right.name))
  }

  function readModelList(value: unknown): WelcomeModel[] {
    if (!Array.isArray(value)) return []
    const models: WelcomeModel[] = []
    for (const item of value) {
      if (!record(item) || typeof item.id !== 'string' || item.id.length === 0) continue
      models.push({ id: item.id, name: typeof item.name === 'string' && item.name.length > 0 ? item.name : item.id })
    }
    return models
  }

  async function providers(): Promise<readonly WelcomeProvider[]> {
    return (await providerDirectory()).map(({ id, name }) => ({ id, name }))
  }

  async function models(providerId: string, apiKey: string): Promise<readonly WelcomeModel[]> {
    const provider = (await providerDirectory()).find(item => item.id === providerId)
    if (provider === undefined) return []
    try {
      const discovered = await invoke({
        namespace: 'llm', method: 'discoverModels', args: {
          settingsNs: provider.settingsNs,
          request: { provider: provider.id, ...apiKey.length === 0 ? {} : { apiKey, networkOnly: true } },
        },
      })
      const listed = readModelList(discovered)
      if (listed.length > 0) return listed
    } catch {
      if (apiKey !== '') throw new Error('desktop welcome: provider discovery failed')
    }
    if (apiKey !== '') return []
    const settings = await invoke({ namespace: 'settings', method: 'describe', args: {} })
    if (!record(settings) || !Array.isArray(settings.namespaces)) return []
    const namespace: unknown = settings.namespaces.find((item: unknown) => record(item) && item.ns === provider.settingsNs)
    let node: unknown = record(namespace) ? namespace.value : undefined
    for (const key of provider.settingsPath) node = record(node) ? node[key] : undefined
    return readModelList(record(node) ? node.models : undefined)
  }
}
