/**
 * Lightweight host-side structured JSON helper over optional `ctx.llm.stream`,
 * used by the multi-party turn router and dynamic collaboration planner with
 * strict timeout and graceful fallback when no LLM provider is mounted or configured.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/llm-json
 */

import type { Context } from '@moonweaveai/cordis'
import type { CommsContext } from './core.ts'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'

interface StreamChunkLike {
  readonly type?: string
  readonly text?: string
}

interface LlmStreamHost {
  stream?: (options: {
    readonly provider: string
    readonly model: string
    readonly system?: string
    readonly messages: readonly {
      readonly role: 'user'
      readonly content: readonly { readonly type: 'text'; readonly text: string }[]
    }[]
    readonly temperature?: number
    readonly signal?: AbortSignal
  }) => AsyncIterable<StreamChunkLike>
  listProviders?: () => ReadonlyArray<{ readonly id: string }>
  listModels?: (provider?: string) => ReadonlyArray<{ readonly provider?: string; readonly id: string }>
}

/** Resolved provider and model identifier pair for a lightweight coordination call. */
export interface ModelRoute {
  readonly provider: string
  readonly model: string
}

function parseModelRef(raw: string | undefined): ModelRoute | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  const slash = trimmed.indexOf('/')
  if (slash <= 0 || slash === trimmed.length - 1) return undefined
  return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) }
}

/**
 * Resolve a usable `provider/model` route from preferred residents first, falling back to `ctx.llm.listModels()`.
 * @param ctx - Host Cordis context.
 * @param c - Communication context carrying the resident directory.
 * @param preferredResidentIds - Resident ids whose configured model should be preferred.
 * @returns a resolved model route, or undefined when no model is available.
 */
export function resolveCoordinatorModel(
  ctx: Context,
  c: CommsContext,
  preferredResidentIds: readonly string[],
): ModelRoute | undefined {
  for (const id of preferredResidentIds) {
    try {
      const view = c.residents.get(ResidentId(id))
      const parsed = parseModelRef(view?.charter.capabilities?.model)
      if (parsed !== undefined) return parsed
    } catch (error: unknown) {
      // Resident id lookup may throw in partial test mocks; try the next candidate.
      void error
    }
  }
  const llm = (ctx as Context & { get(key: 'llm'): LlmStreamHost | undefined }).get('llm')
  if (typeof llm?.listProviders === 'function' && typeof llm.listModels === 'function') {
    try {
      for (const provider of llm.listProviders()) {
        try {
          const models = llm.listModels(provider.id)
          const first = models[0]
          if (first !== undefined && first.id.trim() !== '') {
            const resolvedProvider = (first.provider ?? provider.id).trim()
            if (resolvedProvider !== '') return { provider: resolvedProvider, model: first.id.trim() }
          }
        } catch (error: unknown) {
          // A provider whose model list is unavailable is skipped in favor of the next configured provider.
          void error
        }
      }
    } catch (error: unknown) {
      // Provider discovery failure falls back to deterministic coordination.
      void error
    }
  }
  if (typeof llm?.listModels === 'function') {
    try {
      const first = llm.listModels()[0]
      if (first !== undefined && typeof first.provider === 'string' && first.provider.trim() !== '' && first.id.trim() !== '') {
        return { provider: first.provider.trim(), model: first.id.trim() }
      }
    } catch (error: unknown) {
      // Zero-argument fallback fails safely when listModels requires an explicit provider id.
      void error
    }
  }
  return undefined
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed)
  const candidate = fenced?.[1]?.trim() ?? trimmed
  const firstBrace = candidate.indexOf('{')
  const lastBrace = candidate.lastIndexOf('}')
  if (firstBrace === -1 || lastBrace <= firstBrace) return undefined
  const parsed: unknown = JSON.parse(candidate.slice(firstBrace, lastBrace + 1))
  return parsed
}

/**
 * Invoke `ctx.llm.stream` for a short JSON coordination call with an abort timeout.
 * Returns `undefined` when no LLM service is mounted, no model is configured, the call times out,
 * or the response cannot be parsed as JSON.
 * @param ctx - Host Cordis context.
 * @param route - Model route to invoke.
 * @param system - Concise system instruction requiring strict JSON output.
 * @param user - User payload describing the routing or planning problem.
 * @param timeoutMs - Maximum wall-clock duration in milliseconds before aborting.
 * @returns parsed JSON value, or undefined on fallback.
 */
export async function invokeCoordinatorJson(
  ctx: Context,
  route: ModelRoute | undefined,
  system: string,
  user: string,
  timeoutMs: number,
): Promise<unknown> {
  if (route === undefined) return undefined
  const llm = (ctx as Context & { get(key: 'llm'): LlmStreamHost | undefined }).get('llm')
  if (llm === undefined || typeof llm.stream !== 'function') return undefined

  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, timeoutMs)
  try {
    let text = ''
    for await (const chunk of llm.stream({
      provider: route.provider,
      model: route.model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      temperature: 0,
      signal: controller.signal,
    })) {
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text
      }
    }
    return extractJsonObject(text)
  } catch (error: unknown) {
    // Coordination calls are best-effort accelerators; callers always fall back deterministically.
    void error
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
