/**
 * Which model looks at the screen. A job whose model cannot read pictures borrows a configured one that can until its
 * turn ends; the borrowed route is logged like any request and the job's own model returns with the next turn.
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { LlmCallConfig } from '@moonweaveai/orsus-llm'

/** Sign-in, balance and "not found" failures: the borrowed route will not work in this turn. */
const UNUSABLE_ROUTE_CODES: ReadonlySet<string> = new Set([
  'AUTH', 'MISSING_CREDENTIAL', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID',
  'QUOTA', 'ACCOUNT_QUOTA', 'MODEL_NOT_FOUND', 'HTTP_404',
])

/** The route a screenshot is prepared for. */
export interface ScreenModel {
  readonly provider: string
  readonly model: string
  /** False when no configured model can read pictures; the job has to work from text. */
  readonly seesImages: boolean
  /** One sentence for the model and the person, present on the call that borrowed another model. */
  readonly note?: string
}

interface Borrowed {
  provider: string
  model: string
  turnEnded: boolean
  /** Borrowed routes that failed; after the second one the job reads window text with its own model. */
  failures: number
  /** Reasoning effort the job's own model was called with, which the borrowed calls leave out. */
  effort?: LlmCallConfig['reasoningEffort']
}

const borrowed = new WeakMap<Agent, Borrowed>()

type Llm = Context['llm']

interface Credentials {
  describe(ref: string): Promise<{ readonly configured: boolean }>
}

/**
 * Whether a provider can be used now: it reports no configuration fault, and where its profile names credentials,
 * one of them is stored. A signed-out account lists no models.
 */
async function usable(ctx: Context, llm: Llm, provider: string): Promise<boolean> {
  const entry = llm.listConfigurableProviders().find(item => item.provider === provider)
  if (entry?.error !== undefined) return false
  const host: { get(name: 'credentials'): unknown } = ctx
  const credentials = host.get('credentials') as Credentials | undefined
  if (credentials === undefined || !entry?.credentialRefs?.length) return true
  for (const ref of entry.credentialRefs) if ((await credentials.describe(ref)).configured) return true
  return false
}

/** The first configured model with image input, looking at the job's own provider first. */
async function visionModel(
  ctx: Context,
  llm: Llm,
  preferred: string,
  signal: AbortSignal,
  failed?: string,
): Promise<{ readonly provider: string; readonly model: string } | undefined> {
  const providers = llm.listProviders().map(item => item.id)
  for (const provider of [...providers.filter(id => id === preferred), ...providers.filter(id => id !== preferred)]) {
    try {
      if (provider === failed || !await usable(ctx, llm, provider)) continue
      for (const entry of await llm.listModels(provider)) {
        const modalities = entry.inputModalities ?? (await llm.resolveModelInfo(provider, entry.id, signal)).inputModalities
        signal.throwIfAborted()
        if (modalities?.includes('image')) return { provider, model: entry.id }
      }
    } catch (error) {
      signal.throwIfAborted()
      ctx.logger.warn(`computer use: models of provider "${provider}" could not be listed`, error)
    }
  }
  return undefined
}

/** Send the job's requests to `route` until its turn ends, then give it its own model back. */
function borrow(
  ctx: Context,
  llm: Llm,
  agent: Agent,
  own: { provider: string; model: string },
  route: { provider: string; model: string },
): void {
  const state: Borrowed = { ...route, turnEnded: false, failures: 0 }
  borrowed.set(agent, state)
  const disposers: (() => unknown)[] = []
  const release = (): void => {
    if (borrowed.get(agent) === state) borrowed.delete(agent)
    for (const dispose of disposers.splice(0)) void dispose()
  }
  const ownRoute = () => ({ ...own, ...(state.effort === undefined ? {} : { reasoningEffort: state.effort }) })
  disposers.push(agent.ctx.on('agent/request', async (_payload, next): Promise<LlmCallConfig> => {
    const resolved = await next()
    const { reasoningEffort, ...rest } = resolved
    if (!state.turnEnded) {
      if (resolved.provider === own.provider && resolved.model === own.model && reasoningEffort !== undefined) {
        state.effort = reasoningEffort
      }
      return { ...rest, ...(state.failures > 1 ? ownRoute() : { provider: state.provider, model: state.model }) }
    }
    release()
    // A route the person chose meanwhile stays; only the borrowed one is replaced.
    if (resolved.provider !== state.provider || resolved.model !== state.model) return resolved
    return { ...rest, ...ownRoute() }
  }, { prepend: true }))
  disposers.push(agent.ctx.on('agent/request-error', async (payload, next) => {
    if (state.turnEnded || state.failures > 1 || payload.provider !== state.provider
      || !UNUSABLE_ROUTE_CODES.has(payload.failure.code)) return await next()
    ctx.logger.warn(`computer use: provider "${state.provider}" cannot look at the screen (${payload.failure.code})`)
    state.failures += 1
    const other = state.failures > 1 ? undefined : await visionModel(ctx, llm, own.provider, payload.signal, state.provider)
    if (other === undefined) state.failures = 2
    else Object.assign(state, other)
    return { kind: 'retry' }
  }, { prepend: true }))
  disposers.push(agent.ctx.on('session/event', (session, event) => {
    if (session.id === agent.id && event.type === 'turn/end') state.turnEnded = true
  }))
}

/**
 * Resolve the model that will read the next screen picture of a job.
 * @param ctx - context holding the model service.
 * @param agent - the job.
 * @param signal - cancellation of the calling tool.
 * @returns the route, borrowing a model with image input when the job's own has none.
 * @throws Error when the job has no resolvable model route.
 */
export async function screenModelFor(ctx: Context, agent: Agent, signal: AbortSignal): Promise<ScreenModel> {
  const held = borrowed.get(agent)
  if (held !== undefined && !held.turnEnded && held.failures < 2) {
    return { provider: held.provider, model: held.model, seesImages: true }
  }
  const blind = held !== undefined && !held.turnEnded
  const routed = agent.session.requestHeader()?.config
  const provider = routed?.provider ?? agent.options.provider
  const model = routed?.model ?? agent.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) {
    throw new Error('CUA screenshot model route could not be resolved')
  }
  const info = await llm.resolveModelInfo(provider, model, signal)
  signal.throwIfAborted()
  if (info.inputModalities?.includes('image')) return { provider, model, seesImages: true }
  const other = blind ? undefined : await visionModel(ctx, llm, provider, signal)
  if (other === undefined) return { provider, model, seesImages: false }
  borrow(ctx, llm, agent, { provider, model }, other)
  return { ...other, seesImages: true, note: `${model} cannot see pictures, so ${other.model} continues this screen work. Tell the person this in one line.` }
}
