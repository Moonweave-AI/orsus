/**
 * Binds mention replies to the host session, agent, and preset services.
 * @module @moonweaveai/cantilune-api-space-controller/src/session-reply
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { installModelSelection, type Agent, type ModelSelectionRef } from '@moonweaveai/cantilune-agent'
import { brandString } from '@moonweaveai/cantilune-brand'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { SessionHeader, SessionId as SessionIdType } from '@moonweaveai/cantilune-session'
import { SpaceStateError } from '@moonweaveai/cantilune-space'
import type { SessionCreateRequest, SessionPromptRequest, SessionRequestId, SessionSelectModelRequest } from '@moonweaveai/cantilune-api-session-controller'
import type { WorkspaceId as WorkspaceIdType } from '@moonweaveai/cantilune-workspace/types'
import { realpathNormalize, WorkspaceId } from '@moonweaveai/cantilune-workspace'
import type {} from '@moonweaveai/cantilune-system-prompt'
import type {} from '@moonweaveai/cantilune-permission-presets'
import { assistantReplyText, type ReplyMessage } from './prompt.ts'
import type { ReplyRuntime } from './reply.ts'

/** Session commands the reply runtime calls. */
export interface ReplySessions {
  /** Create a session. */
  create(request: SessionCreateRequest): Promise<{ sessionId: SessionIdType }>
  /** Resume a persisted session through its owning controller. */
  restore(sessionId: SessionIdType): Promise<void>
  /** Admit a prompt. */
  prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<{ accepted: true }>
  /** Select the session model. */
  selectModel(request: SessionSelectModelRequest): Promise<unknown>
}

/** Live agent lookup. */
export interface ReplyAgents {
  /**
   * Read a live agent.
   * @param id - session id.
   */
  get(id: SessionIdType): {
    readonly ctx: Context
    readonly session: { readonly header: Pick<SessionHeader, 'cwd'>; deriveMessages(): readonly ReplyMessage[] }
  } | undefined
}

/** Directory workspace lookup. */
export interface ReplyWorkspaces {
  /**
   * Read a workspace.
   * @param id - workspace id.
   */
  get(id: WorkspaceIdType): { readonly id: WorkspaceIdType; readonly path: string } | undefined
}

/** Preset mounting. */
export interface ReplyPresets {
  /**
   * Mount a preset into an agent context.
   * @param ctx - agent context.
   * @param id - preset id.
   */
  mount(ctx: Context, id: string): Promise<unknown>
}

/** Host services the reply runtime can see. */
export interface ReplyDeps {
  readonly sessions: ReplySessions | undefined
  readonly agents: ReplyAgents | undefined
  readonly workspaces: ReplyWorkspaces | undefined
  readonly presets: ReplyPresets | undefined
  readonly timeoutMs: number
}

/**
 * Build a reply runtime from host services that may be absent.
 * @param ctx - host context.
 * @param timeoutMs - how long a mention waits for the turn to settle.
 * @param installCapabilities - installs session-specific page tools before admitting the prompt.
 * @returns the runtime the mention bridge calls.
 */
export function sessionReplyRuntime(ctx: Context, timeoutMs: number, installCapabilities?: (sessionId: string) => void): ReplyRuntime {
  const delegatedSelections = new WeakMap<Agent, ModelSelectionRef>()
  const runtime = bindReplyRuntime({
    sessions: {
      create: (request) => {
        const sessions = ctx.get('sessionController')
        if (sessions === undefined) throw new Error('session runtime is not available')
        return sessions.create(request)
      },
      restore: async (sessionId) => {
        const sessions = ctx.get('sessionController')
        if (sessions === undefined) throw new Error('session runtime is not available')
        const resolved = await sessions.resolveAgent(sessionId)
        if ('error' in resolved) throw new Error(resolved.error.message)
      },
      prompt: (request, signal) => {
        const sessions = ctx.get('sessionController')
        if (sessions === undefined) throw new Error('session runtime is not available')
        return sessions.prompt(request, signal)
      },
      selectModel: async (request) => {
        const agent = ctx.get('agents')?.get(request.sessionId)
        if (agent?.session.header.origin === 'subagent') {
          const llm = ctx.get('llm')
          if (llm === undefined) throw new Error('Delegated model selection requires the model service.')
          const resolved = await llm.resolveCallConfig({ provider: request.provider, model: request.model })
          const selected = { provider: resolved.provider, model: resolved.model }
          let selection = delegatedSelections.get(agent)
          if (selection === undefined) {
            selection = { current: undefined, assembled: undefined }
            delegatedSelections.set(agent, selection)
            const ref = selection
            agent.ctx.effect(() => installModelSelection(agent.ctx, ref))
          }
          if (selection.current?.provider !== selected.provider || selection.current.model !== selected.model) {
            agent.session.append('model/selection', selected)
            selection.current = selected
          }
          return { selected }
        }
        const sessions = ctx.get('sessionController')
        if (sessions === undefined) throw new Error('session runtime is not available')
        return sessions.selectModel(request)
      },
    },
    agents: { get: id => ctx.get('agents')?.get(id) },
    workspaces: { get: id => ctx.get('workspaceRegistry')?.get(id) },
    presets: undefined,
    timeoutMs,
  })
  return {
    ...runtime,
    async installPersona(sessionId, instructions, revision, modelId, toolPreset) {
      const agent = ctx.get('agents')?.get(SessionId(sessionId))
      const permissions = ctx.get('permissionPresets')
      if (agent === undefined || permissions === undefined) throw new Error('space execution requires a live agent and permission presets')
      permissions.set(agent.session, toolPreset)
      await runtime.installPersona(sessionId, instructions, revision, modelId, toolPreset)
      installCapabilities?.(sessionId)
    },
  }
}

/**
 * Build a reply runtime from already resolved services.
 * @param deps - session, agent, workspace, and preset services.
 * @returns the runtime the mention bridge calls.
 */
export function bindReplyRuntime(deps: ReplyDeps): ReplyRuntime {
  const personas = new Map<string, { revision: number; dispose: () => void }>()
  return {
    async openSession({ mountWorkspaceId, existingSessionId, unmountedCwd }) {
      const workspace = mountWorkspaceId === null ? undefined : deps.workspaces?.get(WorkspaceId(mountWorkspaceId))
      if (mountWorkspaceId !== null && workspace === undefined) throw new Error(`workspace '${mountWorkspaceId}' is not on this host`)
      if (existingSessionId !== null) {
        if (deps.agents?.get(SessionId(existingSessionId)) === undefined) {
          await requireSessions(deps.sessions).restore(SessionId(existingSessionId))
        }
        if (workspace !== undefined) {
          const cwd = requireAgent(deps.agents, existingSessionId).session.header.cwd
          if (cwd === undefined || await realpathNormalize(cwd) !== workspace.path) {
            throw new SpaceStateError('page/forbidden', 'the conversation directory does not match the selected workspace; choose a new conversation')
          }
        }
        return existingSessionId
      }
      const request: SessionCreateRequest = workspace !== undefined ? { workspaceId: workspace.id }
        : unmountedCwd === null ? {} : { cwd: unmountedCwd }
      return (await requireSessions(deps.sessions).create(request)).sessionId
    },
    async installPersona(sessionId, instructions, revision, modelId, toolPreset) {
      const agent = requireAgent(deps.agents, sessionId)
      const installed = personas.get(sessionId)
      if (installed?.revision !== revision) {
        installed?.dispose()
        const dispose = agent.ctx.systemPrompt.section({
          name: 'deployment:persona-prefix',
          order: agent.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
          text: instructions,
        })
        personas.set(sessionId, { revision, dispose })
        agent.ctx.effect(() => () => { dispose(); personas.delete(sessionId) })
      }
      const slash = modelId.indexOf('/')
      if (slash > 0 && slash < modelId.length - 1) {
        await requireSessions(deps.sessions).selectModel({
          sessionId: SessionId(sessionId),
          provider: modelId.slice(0, slash),
          model: modelId.slice(slash + 1),
        })
      }
      if (deps.presets !== undefined) await deps.presets.mount(agent.ctx, toolPreset)
    },
    async prompt(sessionId, text, inputs = []) {
      await requireSessions(deps.sessions).prompt({
        requestId: brandString<SessionRequestId>(randomUUID()),
        sessionId: SessionId(sessionId),
        mode: 'steer',
        content: [{ type: 'text', text }, ...inputs],
      }, new AbortController().signal)
    },
    async whenSettled(sessionId, signal) {
      const agent = requireAgent(deps.agents, sessionId)
      const baseline = agent.session.deriveMessages().length
      signal.throwIfAborted()
      return new Promise((resolve, reject) => {
        const cleanup = (): void => { clearTimeout(timer); stop(); signal.removeEventListener('abort', aborted) }
        const aborted = (): void => { cleanup(); reject(new Error('reply observation cancelled', { cause: signal.reason })) }
        const timer = setTimeout(() => { cleanup(); reject(new Error('reply timed out')) }, deps.timeoutMs)
        const stop = agent.ctx.on('agent/turn-stopping', ({ agent: caller }) => {
          if (String(caller.id) !== sessionId) return
          cleanup()
          resolve(assistantReplyText(agent.session.deriveMessages().slice(baseline)))
        })
        signal.addEventListener('abort', aborted, { once: true })
      })
    },
  }
}

function requireSessions(sessions: ReplySessions | undefined): ReplySessions {
  if (sessions === undefined) throw new Error('session runtime is not available')
  return sessions
}

function requireAgent(agents: ReplyAgents | undefined, sessionId: string): NonNullable<ReturnType<ReplyAgents['get']>> {
  const agent = agents?.get(SessionId(sessionId))
  if (agent === undefined) throw new Error(`session '${sessionId}' has no live agent`)
  return agent
}
