/** Workspace-backed Session creation for one settled webhook rule result. */

import type { Context } from '@moonweaveai/cordis'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ModelSelection } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-agent-default-model'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import { boundContextSummary, createUserMessage, errorChain, type LlmCallConfig } from '@moonweaveai/orsus-llm'
import type {} from '@moonweaveai/orsus-permission-presets'
import type { Session, SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-session-title'
import type {} from '@moonweaveai/orsus-workspace'
import type { WebhookRuleId } from './brand.ts'
import type { VerifiedWebhookDelivery, WebhookSessionRequest } from './types.ts'

/** Detached values the creation transaction keeps across asynchronous preflight. */
interface ResolvedWebhookSessionRequest {
  readonly workspacePath: string
  readonly title: string
  readonly prompt: string
  readonly agentPreset: string
  readonly permissionPreset: string
  readonly modelSelection: ModelSelection
  readonly agentOptions: {
    readonly provider: string
    readonly model: string
    readonly maxTokens?: number
  }
}

/** Require one non-empty string field from an untyped rule result. */
function requiredString(record: Record<string, unknown>, field: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`webhook Session request ${field} must be a non-empty string`)
  }
  return value
}

/** Snapshot and validate a same-process rule result before crossing awaits. */
function resolveRequest(ctx: Context, input: WebhookSessionRequest): ResolvedWebhookSessionRequest {
  const candidate: unknown = input
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new TypeError('webhook rule result must be null or a Session request object')
  }
  const record = candidate as Record<string, unknown>
  const workspacePath = requiredString(record, 'workspacePath')
  if (!isAbsolute(workspacePath)) {
    throw new TypeError(`webhook Session request workspacePath must be absolute, got ${JSON.stringify(workspacePath)}`)
  }
  const title = requiredString(record, 'title')
  const prompt = requiredString(record, 'prompt')
  const agentPreset = requiredString(record, 'agentPreset')
  const permissionPreset = requiredString(record, 'permissionPreset')
  const model = record['model']
  if (model !== undefined && (model === null || typeof model !== 'object' || Array.isArray(model))) {
    throw new TypeError('webhook Session request model must be an object')
  }
  let agentOptions: ResolvedWebhookSessionRequest['agentOptions']
  let modelSelection: ModelSelection
  if (model === undefined) {
    const selected = ctx.agentDefaultModel.currentSelection()
    agentOptions = { provider: selected.provider, model: selected.model }
    modelSelection = { ...selected }
  } else {
    const modelRecord = model as Record<string, unknown>
    const provider = requiredString(modelRecord, 'provider')
    const modelId = requiredString(modelRecord, 'model')
    const maxTokens = modelRecord['maxTokens']
    if (maxTokens !== undefined
      && (typeof maxTokens !== 'number' || !Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
      throw new TypeError('webhook Session request model.maxTokens must be a positive safe integer')
    }
    agentOptions = {
      provider,
      model: modelId,
      ...(maxTokens === undefined ? {} : { maxTokens }),
    }
    modelSelection = { provider, model: modelId }
  }
  return { workspacePath, title, prompt, agentPreset, permissionPreset, modelSelection, agentOptions }
}

/** The part of the optional `sessionController` service that gives one item one Session. */
interface WorkSessions {
  workSessionIdFor(work: { readonly kind: 'automation'; readonly ref: string }): SessionId
  markWork(session: Session, work: { readonly kind: 'automation'; readonly ref: string }): void
}

/** Deliveries being admitted, per Session, so two for one item cannot both create it. */
const admissions = new WeakMap<Context, Map<SessionId, Promise<void>>>()

/** Log a rollback failure without replacing the operation's original failure. */
function reportRollbackFailure(ctx: Context, subject: string, error: unknown): void {
  ctx.logger.warn(`webhook: ${subject} rollback failed: ${errorChain(error)}`)
}

/** Apply the creation-time selection until its first durable request header exists. */
function installInitialModelSelection(agentCtx: Context, selection: ModelSelection): void {
  agentCtx.on('agent/request', async ({ agent }, next): Promise<LlmCallConfig> => {
    const resolved = await next()
    if (agent.session.requestHeader() !== undefined
      || resolved.provider !== selection.provider
      || resolved.model !== selection.model) return resolved
    const { reasoningEffort: _inheritedEffort, ...withoutInheritedEffort } = resolved
    return {
      ...withoutInheritedEffort,
      ...selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort },
    }
  })
}

/**
 * Prompt the work Session of one rule result, creating, attaching, and titling it on first use. A later delivery with
 * the same rule, directory, title, and presets is queued on that Session. Without a `sessionController` each delivery
 * gets a new Session.
 * Successful prompt admission ends webhook ownership of the operation; the
 * Agent remains lifecycle-owned by `ctx` and follows normal Session behavior.
 *
 * @param ctx - untraced runtime context that owns the resulting Agent.
 * @param delivery - exact verified provider delivery recorded in the message source.
 * @param ruleId - rule that returned the request.
 * @param request - same-process rule result.
 * @param signal - registration lifetime cancellation through publication.
 */
export async function createWebhookSession(
  ctx: Context,
  delivery: VerifiedWebhookDelivery,
  ruleId: WebhookRuleId,
  request: WebhookSessionRequest,
  signal: AbortSignal,
): Promise<void> {
  const resolved = resolveRequest(ctx, request)
  ctx.permissionPresets.resolve(resolved.permissionPreset)
  const preset = await ctx.agentPresets.resolve(resolved.agentPreset)
  await using presetScope = await ctx.agentPresets.acquireScope(preset.id)
  void presetScope
  signal.throwIfAborted()

  const workspace = await ctx.workspaceRegistry.create(resolved.workspacePath)
  signal.throwIfAborted()
  const message = createUserMessage({
    content: [{ type: 'text', text: resolved.prompt }],
    source: {
      kind: 'webhook',
      provider: delivery.kind,
      source: delivery.source,
      deliveryId: delivery.deliveryId,
      ruleId,
      form: 'notice',
      summary: boundContextSummary(`${delivery.kind} webhook handled by ${ruleId}`),
    },
  })
  const setup = async (agentCtx: Context): Promise<void> => {
    await ctx.agentPresets.mount(agentCtx, preset.id)
    installInitialModelSelection(agentCtx, resolved.modelSelection)
  }
  const host: { get?(name: string): unknown } = ctx
  const sessions = host.get?.('sessionController') as WorkSessions | undefined
  const work = { kind: 'automation' as const, ref: JSON.stringify(
    [ruleId, resolved.workspacePath, resolved.title, preset.id, resolved.permissionPreset]) }
  const sessionId = sessions?.workSessionIdFor(work) ?? brandString<SessionId>(`webhook-${randomUUID()}`)

  const admit = async (): Promise<void> => {
    signal.throwIfAborted()
    if (sessions !== undefined) {
      const live = ctx.agents.get(sessionId)
      const persistence = host.get?.('sessionPersistence') as { stat(id: SessionId): Promise<unknown> } | undefined
      const stored = live !== undefined || await persistence?.stat(sessionId) !== undefined
      if (stored) {
        if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) await ctx.workspaceRegistry.unarchiveSession(sessionId)
        const agent = live ?? (await ctx.agents.resume({
          resumeSessionId: sessionId, signal, agentOptions: resolved.agentOptions, setup,
        })).agent
        signal.throwIfAborted()
        // The rule's preset governs what this delivery's outside content may do, as it did for the first one.
        ctx.permissionPresets.set(agent.session, resolved.permissionPreset)
        agent.followup(message)
        return
      }
    }
    await createAndPrompt()
  }

  const createAndPrompt = async (): Promise<void> => {
    const handle = await ctx.agents.create({
      sessionId,
      signal,
      meta: { cwd: workspace.path, agentPreset: preset.id },
      agentOptions: resolved.agentOptions,
      setup,
    })

    let attached = false
    try {
      signal.throwIfAborted()
      await workspace.attachSession(sessionId)
      attached = true
      signal.throwIfAborted()
      ctx.permissionPresets.set(handle.agent.session, resolved.permissionPreset)
      ctx.sessionTitle.rename(handle.agent.session, resolved.title)
      sessions?.markWork(handle.agent.session, work)
      handle.agent.followup(message)
    } catch (error: unknown) {
      if (attached) {
        try {
          await workspace.detachSession(sessionId)
        } catch (rollbackError: unknown) {
          reportRollbackFailure(ctx, `Workspace detach for Session "${sessionId}"`, rollbackError)
        }
      }
      try {
        await handle.dispose()
      } catch (rollbackError: unknown) {
        reportRollbackFailure(ctx, `Agent disposal for Session "${sessionId}"`, rollbackError)
      }
      throw error
    }
  }

  const queues = admissions.get(ctx) ?? new Map<SessionId, Promise<void>>()
  admissions.set(ctx, queues)
  const admission = (queues.get(sessionId) ?? Promise.resolve()).catch(() => undefined).then(admit)
  queues.set(sessionId, admission)
  try {
    await admission
  } finally {
    if (queues.get(sessionId) === admission) queues.delete(sessionId)
  }
}
