/** Agent activation, composition, and model-selection policy owned by API Session. */

import { randomUUID } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import type { Context } from '@moonweaveai/cordis'
import { currentModelSelection, installModelSelection } from '@moonweaveai/orsus-agent'
import type {
  Agent, AgentHandle, AgentOptions, AgentSetup, ModelSelection as AgentModelSelection, ModelSelectionRef,
} from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-agent-default-model'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import { brandString } from '@moonweaveai/orsus-brand'
import { ReasoningEffortId } from '@moonweaveai/orsus-llm'
import { SessionUseDenied, type Session, type SessionId } from '@moonweaveai/orsus-session'
import type { SessionInspection } from '@moonweaveai/orsus-session-persistence'
import { SessionQueryError, type SessionObservation } from '@moonweaveai/orsus-session-query'
import { RemoteError, remoteErrorOf } from '@moonweaveai/orsus-typert-protocol'
import type {} from '@moonweaveai/orsus-typert-registry'
import { sameLocationDevice } from '@moonweaveai/orsus-util-workspace-path'
import { fullyQualifiedWorkspacePath, type WorkspaceLocation } from '@moonweaveai/orsus-workspace'
import type {} from '@moonweaveai/orsus-working-directory'
import { resolveEffectiveDefaultModel } from './catalog.ts'
import { agentPresetMissing } from './open-issue.ts'
import type { ModelSelection } from './types.ts'

/** Cold Session identity absent from persistence. */
export class ApiSessionNotFound extends Error {}

/** Session identity whose lifecycle belongs to subagent routing. */
export class ApiSessionSubagentOwnership extends Error {
  /** @param sessionId - identity reserved to subagent routing. */
  constructor(readonly sessionId: SessionId) {
    super(`session "${sessionId}" is a subagent session; use subagent delivery`)
  }
}

/** Explicit-id creation attempted to adopt a Session under another cwd. */
export class ApiSessionCwdConflict extends Error {
  constructor(
    readonly sessionId: SessionId,
    readonly requestedCwd: string,
    readonly existingCwd: string | undefined,
  ) {
    super(
      existingCwd === undefined
        ? `session "${sessionId}" records no cwd and cannot be adopted for "${requestedCwd}"`
        : `session "${sessionId}" belongs to "${existingCwd}", not "${requestedCwd}"`,
    )
  }
}

/** Reuse of a Session named an Agent preset while the deployment composes no preset roster. */
export class ApiSessionPresetConflict extends Error {
  constructor(
    readonly sessionId: SessionId,
    readonly requestedPreset: string,
  ) {
    super(`the deployment composes no agent preset roster, so session "${sessionId}" cannot run preset "${requestedPreset}"`)
  }
}

/** A Session failed reuse eligibility after this Host acquired its writer. */
class ApiSessionNoLongerReusable extends Error {}

/** Placement and Agent preset for one Session created for a new conversation. */
export interface ApiSessionCreateRequest {
  /** Recheck the selected mount before publishing. Its directory must already exist. */
  readonly verifyProject?: () => void
  /** Blank Session to reuse, or the identity of a new Session when none is stored under it. */
  readonly sessionId?: SessionId
  /** Directory the Session owns. */
  readonly cwd: string
  /** Execution location owning {@link cwd}; defaults to `{ kind: 'host' }`. */
  readonly location?: WorkspaceLocation
  /** Preset the Session runs; the configured default when omitted. */
  readonly agentPreset?: string
  /**
   * Placement rule the caller owns, such as Workspace membership and archive state.
   * @param sessionId - existing Session named by the request.
   * @returns whether that Session may be reused.
   */
  readonly reusable: (sessionId: SessionId) => boolean
}

/** The Session one creation request created or reused. */
export interface ApiSessionCreated {
  /** Live Agent of the Session. */
  readonly agent: Agent
  /** Preset the Session ran when the request finished, before a later request for the same identity; absent without a roster. */
  readonly agentPreset: string | undefined
}

/** Resolved preset and pre-publication Agent setup for one create or resume. */
interface ApiSessionComposition {
  readonly agentPreset?: string
  readonly setup: AgentSetup
}

/** Failures produced while resolving one ordinary Session identity to its live Agent. */
export type ApiSessionAgentError = RemoteError<'session/not-found' | 'session/agent-busy' | 'session/writer-held' | 'gateway/internal'>

/** `session/agent-busy` reason of a Session whose recorded agent preset is gone. */
export const AGENT_MISSING = 'agent-unavailable'

/** Result of resolving one ordinary Session identity to its live Agent. */
export type ApiSessionAgentResult =
  | { readonly agent: Agent }
  | { readonly error: ApiSessionAgentError }

type InstalledSelection = ModelSelectionRef & {
  current: AgentModelSelection
  select(next: AgentModelSelection, defer: boolean): void
  activateDeferred(): void
  consume(provider: string, model: string, reasoningEffort: string | undefined): boolean
}

function isResidentBoundSession(ctx: Context, sessionId: SessionId): boolean {
  const residentBindings = ctx.get('residentBindings' as string) as {
    boundResidentId?(id: SessionId): unknown
  } | undefined
  if (residentBindings?.boundResidentId?.(sessionId) !== undefined) return true
  const workspaceComms = ctx.get('workspaceComms' as string) as {
    boundResidentId?(id: SessionId): unknown
  } | undefined
  return workspaceComms?.boundResidentId?.(sessionId) !== undefined
}

function hasExplicitModelSelectionEvent(session: Session): boolean {
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  return session.snapshotEvents().some(event => event.type === 'model/selection')
}

/**
 * Test whether generic Session routing must leave an identity to subagent routing.
 * @param ctx - Host context carrying the Agent ownership registry.
 * @param session - attached or live Session whose ownership is tested.
 * @param agent - live Agent when one exists for the Session.
 * @returns whether subagent routing owns the Session identity.
 */
export function hasApiSessionSubagentOwner(
  ctx: Context,
  session: Pick<Session, 'header'>,
  agent: Agent | undefined,
): boolean {
  if (session.header.origin === 'subagent') return true
  const parentId = session.header.parentSession
  if (parentId === undefined || agent === undefined) return false
  const parent = ctx.agents.get(parentId)
  return parent !== undefined && ctx.agents.isOwnedBy(agent.id, parent)
}

/**
 * Build the stable caller-facing subagent ownership rejection.
 * @param sessionId - Session identity owned by subagent routing.
 * @returns a stable Session-domain failure.
 */
export function apiSessionSubagentOwnershipError(sessionId: SessionId): ApiSessionAgentError {
  return new RemoteError(
    'session/agent-busy',
    `session "${sessionId}" is owned by subagent routing`,
    { reason: 'use subagent delivery for this child session' },
  )
}

/**
 * Preserve the Session RPC's operation-specific denial when a Host policy rejects access.
 * @param denial - rejected Session operation.
 * @returns the wire-safe Session error.
 */
export function apiSessionUseError(denial: SessionUseDenied): RemoteError<'session/agent-busy' | 'session/fork-unavailable'> {
  if (denial.request.operation === 'fork') {
    return new RemoteError('session/fork-unavailable', denial.message, { sessionId: denial.request.sessionId })
  }
  return apiSessionOpenDenied(denial)
}

function apiSessionOpenDenied(denial: SessionUseDenied): RemoteError<'session/agent-busy'> {
  return new RemoteError('session/agent-busy', denial.message, { reason: denial.message })
}

/**
 * Inspect one cold Session without repairing, resuming, or publishing it.
 * @param ctx - Host context carrying Session persistence.
 * @param sessionId - durable Session identity.
 * @param signal - optional cancellation for persistence reads.
 * @returns the persisted header and complete event prefix.
 */
export async function inspectApiSession(
  ctx: Context,
  sessionId: SessionId,
  signal?: AbortSignal,
): Promise<SessionInspection> {
  try {
    using observation = await ctx.sessionQuery.observeSession(sessionId, {
      ...(signal === undefined ? {} : { signal }),
      projectionMode: 'none',
    })
    if (observation.header.cwd === undefined) {
      throw new ApiSessionNotFound(`session "${sessionId}" not found`)
    }
    return {
      meta: observation.header,
      inheritedEventCount: observation.inheritedEventCount,
      events: [...observation.events],
    }
  } catch (error: unknown) {
    if (error instanceof SessionQueryError
      && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw new ApiSessionNotFound(`session "${sessionId}" not found`)
    }
    throw error
  }
}

/** Owns every operation that may create, resume, or configure a Web Agent. */
export class ApiSessionAgentController {
  private readonly resumes = new Map<SessionId, Promise<Agent>>()
  private readonly claims = new Map<SessionId, Promise<void>>()
  private readonly selections = new WeakMap<Agent, InstalledSelection>()
  private readonly initialDefaultFallbacks = new Map<SessionId, AgentModelSelection>()
  private readonly imageAdmissionChains = new WeakMap<Agent, Promise<void>>()

  /** @param ctx - Host context carrying Agent, model, persistence, and Typert services. */
  constructor(private readonly ctx: Context) {
    ctx.on('session/disposed', (session) => {
      this.initialDefaultFallbacks.delete(session.id)
    })
    ctx.typert.lookups.configure('agent', async (sessionId: SessionId) => {
      const found = await this.resolveAgent(sessionId)
      if ('error' in found) throw found.error
      return found.agent
    })
    ctx.typert.lookups.configure('session', async (sessionId: SessionId) => {
      const found = await this.resolveAgent(sessionId)
      if ('error' in found) throw found.error
      return found.agent.session
    })
    ctx.typert.contexts.configureHost('agent', async (sessionId: SessionId) => {
      const found = await this.resolveAgent(sessionId)
      if ('error' in found) throw found.error
      return found.agent.ctx
    })
  }

  /**
   * Resolve or resume one ordinary Session, deduplicating concurrent resumes.
   * @param sessionId - ordinary Session identity.
   * @returns the live Agent or a stable Session-domain failure.
   */
  async resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    return this.resolve(sessionId)
  }

  /**
   * Resolve one ordinary Session from an already-retained exact observation.
   * @param observation - Host-owned observation whose preparation stays pinned through setup.
   * @returns the live Agent or a stable Session-domain failure.
   */
  async resolveObservedAgent(observation: SessionObservation): Promise<ApiSessionAgentResult> {
    return this.resolve(observation.header.id, observation)
  }

  private async resolve(
    sessionId: SessionId,
    observation?: SessionObservation,
  ): Promise<ApiSessionAgentResult> {
    const live = this.liveAgent(sessionId)
    if (live !== undefined) return live
    const attached = this.ctx.sessions.get(sessionId)
    if (attached !== undefined && hasApiSessionSubagentOwner(this.ctx, attached, undefined)) {
      return { error: apiSessionSubagentOwnershipError(sessionId) }
    }

    let resume = this.resumes.get(sessionId)
    if (resume === undefined) {
      resume = this.resume(sessionId, observation).finally(() => { this.resumes.delete(sessionId) })
      this.resumes.set(sessionId, resume)
    }
    try {
      const agent = await resume
      // A shared resume can publish an identity that subagent routing adopts
      // before every waiter observes it; apply the live ownership policy again.
      const published = this.liveAgent(sessionId)
      return published ?? { agent }
    } catch (error: unknown) {
      if (error instanceof SessionUseDenied) {
        return { error: apiSessionOpenDenied(error) }
      }
      const code = remoteErrorOf(error)?.code
      if (code === 'agent-preset/not-found' || code === 'agent-preset/invalid') {
        return { error: new RemoteError('session/agent-busy', 'The agent of this conversation is no longer available. Choose another agent.',
          { reason: AGENT_MISSING }) }
      }
      if (error instanceof ApiSessionNotFound) {
        return { error: new RemoteError('session/not-found', error.message, { sessionId }) }
      }
      if (error instanceof ApiSessionSubagentOwnership) {
        return { error: apiSessionSubagentOwnershipError(error.sessionId) }
      }
      const raced = this.liveAgent(sessionId)
      if (raced !== undefined) return raced
      const racedSession = this.ctx.sessions.get(sessionId)
      if (racedSession !== undefined && hasApiSessionSubagentOwner(this.ctx, racedSession, undefined)) {
        return { error: apiSessionSubagentOwnershipError(sessionId) }
      }
      if (error instanceof Error && error.name === 'SessionAlreadyOwnedError') {
        return { error: new RemoteError('session/writer-held', error.message, { sessionId }) }
      }
      return {
        error: new RemoteError(
          'gateway/internal',
          `resume failed for session "${sessionId}": ${String(error)}`,
          {},
        ),
      }
    }
  }

  /**
   * Create a Session for a new conversation, reusing the named blank Session
   * while it is still reusable. A reused Session runs the requested preset, or
   * the configured default when the request names none; the preset it recorded
   * is not resolved, and a change is logged as `agent-preset/selected` before
   * the Agent is published. A named Session that has started a turn, fails the
   * caller's placement rule, or is written by another owner stays unchanged,
   * and a new Session is created instead. Requests naming one identity run in
   * arrival order, including their preset resolution, and check the named
   * Session's directory and ownership before resolving the preset.
   * @param request - optional Session to reuse, directory, preset, and placement rule.
   * @returns the reused or created Session and the preset it ran when this request finished.
   * @throws ApiSessionCwdConflict when the named Session belongs to another directory.
   * @throws ApiSessionSubagentOwnership when subagent routing owns the named Session.
   * @throws SessionUseDenied when a Host policy rejects ordinary use of the named Session.
   * @throws RemoteError `agent-preset/not-found` or `agent-preset/invalid` for the requested or default preset.
   * @throws ApiSessionPresetConflict when no roster is composed and the request names a preset for a reused Session.
   */
  async createSession(request: ApiSessionCreateRequest): Promise<ApiSessionCreated> {
    const named = request.sessionId
    if (named === undefined) {
      const composition = await this.composeAgent(request.agentPreset)
      return this.created(await this.createMinted(request.cwd, composition, request.verifyProject, request.location))
    }
    return this.inOrder(named, async () => this.created(await this.claim(named, request)))
  }

  /**
   * Create a fresh Session whose exact Agent lifetime belongs to the Host caller.
   * @param owner - caller's owning Context.
   * @param cwd - Session Controller's default working directory.
   * @param signal - cancellation during Agent creation.
   * @param sessionId - identity of the new Session; a random one by default.
   * @returns the caller-owned Agent and disposer.
   */
  async createOwnedSession(
    owner: Context, cwd: string, signal: AbortSignal, sessionId = brandString<SessionId>(`session-${randomUUID()}`),
  ): Promise<AgentHandle> {
    const composition = await this.composeAgent(undefined)
    return this.createAgent(sessionId, cwd, composition, owner, signal)
  }

  /**
   * Install or return the Session-local model selection used by prompt assembly.
   * @param agent - live Agent that owns the selection.
   * @returns the installed mutable selection reference.
   */
  selectionFor(agent: Agent): InstalledSelection {
    const installed = this.selections.get(agent)
    if (installed !== undefined) return installed
    const projectionState = this.ctx.sessionProjections.stateOf(agent.session, 'modelSelection')
    if (projectionState === undefined) {
      throw new Error('api-session: required modelSelection projection is not registered')
    }
    let picked = projectionState.pending === null
      ? undefined
      : agentModelSelection(projectionState.pending)
    let deferred: AgentModelSelection | undefined
    const defaultModel = this.ctx.agentDefaultModel
    const loggedSelection = (): AgentModelSelection | undefined => {
      const loggedHeader = agent.session.requestHeader()
      if (loggedHeader === undefined) return undefined
      const logged = loggedHeader.config
      return {
        provider: logged.provider,
        model: logged.model,
        // An effort the adapter defaulted is not a conversation choice: restoring
        // it as one would make an unchanged default read as a request change.
        ...(logged.reasoningEffort === undefined
          || loggedHeader.adapterDefaults?.reasoningEffort === true
          ? {}
          : { reasoningEffort: logged.reasoningEffort }),
      }
    }
    const fallbackDefault = (): AgentModelSelection =>
      this.initialDefaultFallbacks.get(agent.id) ?? defaultModel.currentSelection()
    const ref: ModelSelectionRef = {
      get current(): AgentModelSelection | undefined {
        if (picked !== undefined) return picked
        const logged = loggedSelection()
        if (logged !== undefined) {
          if (isResidentBoundSession(ctx, agent.id) && !hasExplicitModelSelectionEvent(agent.session)) {
            return undefined
          }
          return logged
        }
        return undefined
      },
      get fallback(): AgentModelSelection {
        return loggedSelection() ?? fallbackDefault()
      },
      assembled: undefined,
    }
    const ctx = this.ctx
    const initialDefaultFallbacks = this.initialDefaultFallbacks
    const selection: InstalledSelection = {
      get current(): AgentModelSelection {
        if (deferred !== undefined) return deferred
        if (picked !== undefined) return picked
        const logged = loggedSelection()
        if (logged !== undefined) return logged
        if (isResidentBoundSession(ctx, agent.id)) {
          const bound = currentModelSelection(agent.ctx)
          if (bound !== undefined) return bound
        }
        return fallbackDefault()
      },
      set current(next: AgentModelSelection) {
        picked = next
        deferred = undefined
        initialDefaultFallbacks.delete(agent.id)
      },
      select(next: AgentModelSelection, defer: boolean): void {
        initialDefaultFallbacks.delete(agent.id)
        if (defer) {
          deferred = next
        } else {
          picked = next
          deferred = undefined
        }
      },
      activateDeferred(): void {
        if (deferred === undefined) return
        picked = deferred
        deferred = undefined
      },
      consume(provider: string, model: string, reasoningEffort: string | undefined): boolean {
        if (picked?.provider !== provider
          || picked.model !== model
          || picked.reasoningEffort !== reasoningEffort) return false
        picked = undefined
        return true
      },
      get assembled(): AgentModelSelection | undefined {
        return ref.assembled
      },
      set assembled(value: AgentModelSelection | undefined) {
        ref.assembled = value
      },
    }
    installModelSelection(agent.ctx, ref)
    this.selections.set(agent, selection)
    return selection
  }

  /**
   * Commit and cache one validated selection for the next prompt assembly.
   * When a turn is actively running, the durable event is recorded immediately
   * while activation waits until the active turn settles so in-flight tool steps
   * stay on one provider/model route.
   * @param agent - live Agent that owns the selection.
   * @param selection - validated selection to record and apply.
   */
  selectForNextRequest(agent: Agent, selection: AgentModelSelection): void {
    const installed = this.selectionFor(agent)
    const defer = agent.status === 'running' && this.hasOpenTurn(agent.session)
    agent.session.append('model/selection', selection)
    installed.select(selection, defer)
  }

  /**
   * Promote any mid-turn deferred selection once the current turn ends or the Agent becomes idle.
   * @param agent - live Agent whose turn has settled.
   */
  activateDeferredSelection(agent: Agent): void {
    this.selections.get(agent)?.activateDeferred()
  }

  /**
   * Whether a Session is bound to a Resident or belongs to a Swarm, so model switches stay Session-scoped
   * instead of overwriting the global Host default model.
   * @param agent - live Agent whose scope is tested.
   * @returns true when the Session is Resident-bound or a Swarm Session.
   */
  isScopedSession(agent: Agent): boolean {
    if (isResidentBoundSession(this.ctx, agent.id)) return true
    const preset = this.presetForSession(agent.session) ?? agent.session.header.agentPreset
    if (preset === 'swarm') return true
    // The Team projection key is merged into SessionProjectionStateMap by an optional package.
    const projections = this.ctx.sessionProjections as { stateOf(session: Session, key: string): unknown }
    const teamState = projections.stateOf(agent.session, 'agentTeam') as {
      readonly members?: ReadonlyMap<unknown, unknown>
      readonly tasks?: ReadonlyMap<unknown, unknown>
      readonly waves?: readonly unknown[]
    } | undefined
    return teamState !== undefined
      && ((teamState.members?.size ?? 0) > 0
        || (teamState.tasks?.size ?? 0) > 0
        || (teamState.waves?.length ?? 0) > 0)
  }

  private hasOpenTurn(session: Session): boolean {
    const boundary = this.ctx.sessionProjections.stateOf(session, 'turnBoundary')
    if (boundary !== undefined) return boundary.openTurnStartSeq !== null
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const events = session.snapshotEvents()
    for (let i = events.length - 1; i >= 0; i--) {
      const type = events[i]?.type
      if (type === 'turn/end') return false
      if (type === 'turn/start') return true
    }
    return false
  }

  /**
   * Let a matching durable request header retire the execution cache.
   * @param agent - live Agent whose request was recorded.
   * @param provider - provider route used by the request.
   * @param model - provider-owned model used by the request.
   * @param reasoningEffort - adapter-owned effort used by the request.
   * @returns whether the pending selection was consumed.
   */
  consumeSelection(
    agent: Agent,
    provider: string,
    model: string,
    reasoningEffort: string | undefined,
  ): boolean {
    return this.selections.get(agent)?.consume(provider, model, reasoningEffort) ?? false
  }

  /**
   * Read the current Agent preset from the Session projection.
   * @param session - live Session whose projection state is available.
   * @returns the current preset, or undefined when the capability is absent.
   */
  presetForSession(session: Session): string | undefined {
    return this.ctx.sessionProjections.stateOf(session, 'agentPreset') ?? undefined
  }

  /**
   * Serialize image admission and model selection for one Agent.
   * @param agent - live Agent that owns the serialization chain.
   * @param operation - asynchronous operation admitted after prior work settles.
   * @returns the operation result or rejection.
   */
  serializeImageAdmission<Value>(agent: Agent, operation: () => Promise<Value>): Promise<Value> {
    const result = (this.imageAdmissionChains.get(agent) ?? Promise.resolve()).then(operation)
    this.imageAdmissionChains.set(agent, result.then(() => undefined, () => undefined))
    return result
  }

  /**
   * Compose an Agent with no preset: it mounts no tools, so it can only answer from its conversation.
   * @returns the setup that installs the model selection alone.
   */
  composeToolless(): ApiSessionComposition {
    return { setup: (_agentCtx, agent) => { this.installSelection(agent) } }
  }

  /**
   * Resolve the preset id and pre-publication Agent setup for a create or resume.
   * @param presetId - requested preset or the configured default when omitted.
   * @returns the resolved preset identity and Agent setup callback.
   */
  async composeAgent(presetId: string | undefined): Promise<ApiSessionComposition> {
    const presets = this.ctx.get('agentPresets')
    if (presets === undefined) {
      return { setup: (_agentCtx, agent) => { this.installSelection(agent) } }
    }
    const resolvedId = (await presets.resolve(presetId)).id
    return {
      agentPreset: resolvedId,
      setup: async (agentCtx, agent) => {
        this.installSelection(agent)
        await presets.mount(agentCtx, resolvedId)
      },
    }
  }

  private liveAgent(sessionId: SessionId): ApiSessionAgentResult | undefined {
    const denied = this.ctx.sessions.checkUse(sessionId, 'open')
    if (denied !== undefined) return { error: apiSessionOpenDenied(denied) }
    const agent = this.ctx.agents.get(sessionId)
    if (agent === undefined) return undefined
    return hasApiSessionSubagentOwner(this.ctx, agent.session, agent)
      ? { error: apiSessionSubagentOwnershipError(sessionId) }
      : { agent }
  }

  /**
   * Resume a stored Session under another agent preset, because the one it recorded is gone.
   * A live Agent, or a recorded preset that still loads, is left as it is.
   * @param sessionId - ordinary Session identity.
   * @param agentPreset - the replacement a person chose.
   * @throws SessionUseDenied when a Host policy rejects ordinary use of the Session.
   */
  async replaceMissingPreset(sessionId: SessionId, agentPreset: string): Promise<void> {
    await this.inOrder(sessionId, async () => {
      this.ctx.sessions.assertUse(sessionId, 'open')
      if (this.ctx.agents.get(sessionId) !== undefined) return
      // An archived Session is read-only, so its log takes no replacement.
      if (this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId) === true) {
        throw new RemoteError('session/agent-busy', `session "${sessionId}" is archived`, { reason: 'archived' })
      }
      using observation = await this.ctx.sessionQuery.observeSession(sessionId)
      if (hasApiSessionSubagentOwner(this.ctx, { header: observation.header }, undefined)) {
        throw new ApiSessionSubagentOwnership(sessionId)
      }
      if (!await agentPresetMissing(this.ctx, this.presetForObservation(observation))) return
      const composition = await this.composeAgent(agentPreset)
      await this.ctx.agents.resume({
        resumeSessionId: sessionId,
        agentOptions: this.agentOptions(),
        setup: async (agentCtx, agent) => {
          const commit = await composition.setup(agentCtx, agent)
          if (composition.agentPreset !== undefined) {
            agent.session.append('agent-preset/selected', { agentPreset: composition.agentPreset })
          }
          return commit
        },
      })
    })
  }

  private async resume(sessionId: SessionId, supplied?: SessionObservation): Promise<Agent> {
    if (supplied !== undefined) return this.resumeObserved(sessionId, supplied)
    try {
      using observation = await this.ctx.sessionQuery.observeSession(sessionId)
      return await this.resumeObserved(sessionId, observation)
    } catch (error: unknown) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new ApiSessionNotFound(`session "${sessionId}" not found`)
      }
      throw error
    }
  }

  private async resumeObserved(
    sessionId: SessionId,
    observation: SessionObservation,
  ): Promise<Agent> {
    if (observation.header.id !== sessionId || observation.header.cwd === undefined) {
      throw new ApiSessionNotFound(`session "${sessionId}" not found`)
    }
    if (hasApiSessionSubagentOwner(this.ctx, { header: observation.header }, undefined)) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    const composition = await this.composeAgent(this.presetForObservation(observation))
    const published = this.ctx.sessions.get(sessionId)
    const live = this.ctx.agents.get(sessionId)
    if (published !== undefined && hasApiSessionSubagentOwner(this.ctx, published, live)) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    return (await this.ctx.agents.resume({
      resumeSessionId: sessionId,
      agentOptions: this.agentOptions(),
      setup: composition.setup,
    })).agent
  }

  private async inOrder<Value>(sessionId: SessionId, operation: () => Promise<Value>): Promise<Value> {
    const result = (this.claims.get(sessionId) ?? Promise.resolve()).then(operation)
    const settled = result.then(() => undefined, () => undefined)
    this.claims.set(sessionId, settled)
    try {
      return await result
    } finally {
      if (this.claims.get(sessionId) === settled) this.claims.delete(sessionId)
    }
  }

  /** @returns the reused Session, a new Session under `sessionId` when none is stored, or a new Session under a minted identity. */
  private async claim(sessionId: SessionId, request: ApiSessionCreateRequest): Promise<Agent> {
    this.ctx.sessions.assertUse(sessionId, 'open')
    const attached = this.ctx.sessions.get(sessionId)
    const live = this.ctx.agents.get(sessionId)
    if (attached !== undefined && hasApiSessionSubagentOwner(this.ctx, attached, live)) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    const requestedLocation: WorkspaceLocation = request.location ?? { kind: 'host' }
    if (live !== undefined) {
      const liveCwd = this.ctx.get('workingDirectory')?.get(live.session) ?? live.session.header.cwd
      const liveLocation: WorkspaceLocation = this.ctx.get('workingDirectory')?.location(live.session) ?? { kind: 'host' }
      if (liveCwd !== request.cwd || !sameLocationDevice(liveLocation, requestedLocation)) {
        throw new ApiSessionCwdConflict(live.id, request.cwd, liveCwd)
      }
      const composition = await this.composeAgent(request.agentPreset)
      const reused = await this.reuseLive(live, request, composition)
      this.ctx.sessions.assertUse(sessionId, 'open')
      return reused ?? this.createMinted(request.cwd, composition, request.verifyProject, request.location)
    }
    let observation: SessionObservation
    try {
      observation = await this.ctx.sessionQuery.observeSession(sessionId)
    } catch (error: unknown) {
      if (!(error instanceof SessionQueryError) || error.code !== 'SESSION_QUERY_SESSION_NOT_FOUND') throw error
      return (await this.createAgent(
        sessionId, request.cwd, await this.composeAgent(request.agentPreset), this.ctx, undefined, undefined, request.location,
      )).agent
    }
    let reusable: boolean
    {
      using observed = observation
      if (hasApiSessionSubagentOwner(this.ctx, { header: observed.header }, undefined)) {
        throw new ApiSessionSubagentOwnership(sessionId)
      }
      const observedCwd = observed.projections?.values.workingDirectory ?? observed.header.cwd
      const observedLocation: WorkspaceLocation = observed.projections?.values.workspaceLocation?.location
        ?? this.ctx.get('workspaceRegistry')?.locationOfSession(sessionId, observed.header.cwd)
        ?? { kind: 'host' }
      if (observedCwd !== request.cwd || !sameLocationDevice(observedLocation, requestedLocation)) {
        throw new ApiSessionCwdConflict(sessionId, request.cwd, observedCwd)
      }
      const current = observed.projections?.values.agentPreset ?? undefined
      reusable = request.reusable(sessionId) && !observed.events.some(event => event.type === 'turn/start')
        && this.canReusePreset(current, request.agentPreset)
    }
    const composition = await this.composeAgent(request.agentPreset)
    this.ctx.sessions.assertUse(sessionId, 'open')
    if (!reusable) return this.createMinted(request.cwd, composition, request.verifyProject, request.location)
    this.assertPresetApplicable(sessionId, request.agentPreset)
    try {
      return (await this.ctx.agents.resume({
        resumeSessionId: sessionId,
        agentOptions: this.agentOptions(),
        setup: this.reuseSetup(composition, request.agentPreset),
      })).agent
    } catch (error: unknown) {
      if (error instanceof ApiSessionNoLongerReusable) {
        return this.createMinted(request.cwd, composition, request.verifyProject, request.location)
      }
      if (!(error instanceof Error) || error.name !== 'SessionAlreadyOwnedError') throw error
      // Another resume in this process may hold the writer for the Agent it published.
      return this.ctx.agents.get(sessionId) === undefined
        ? this.createMinted(request.cwd, composition, request.verifyProject, request.location)
        : this.claim(sessionId, request)
    }
  }

  /** @returns the live blank Session under the requested preset, or undefined when it cannot be reused. */
  private async reuseLive(
    live: Agent,
    request: ApiSessionCreateRequest,
    composition: ApiSessionComposition,
  ): Promise<Agent | undefined> {
    this.ctx.sessions.assertUse(live.id, 'open')
    if (!request.reusable(live.id) || !this.isBlank(live.session)) return undefined
    this.assertPresetApplicable(live.id, request.agentPreset)
    const current = this.presetForSession(live.session)
    if (!this.canReusePreset(current, request.agentPreset)) return undefined
    const presets = this.ctx.get('agentPresets')
    const target = composition.agentPreset
    if (presets === undefined || target === undefined || target === current) return live
    try {
      await presets.select(live, target)
    } catch (error: unknown) {
      if (remoteErrorOf(error)?.code !== 'agent-preset/locked') throw error
      return undefined
    }
    return live
  }

  /** Setup that re-checks reuse eligibility under the acquired writer. */
  private reuseSetup(composition: ApiSessionComposition, requested: string | undefined): AgentSetup {
    return async (agentCtx, agent) => {
      if (!this.isBlank(agent.session) || !this.canReusePreset(this.presetForSession(agent.session), requested)) {
        throw new ApiSessionNoLongerReusable()
      }
      const commit = await composition.setup(agentCtx, agent)
      this.ctx.sessions.assertUse(agent.id, 'open')
      const target = composition.agentPreset
      if (target !== undefined && this.presetForSession(agent.session) !== target) {
        agent.session.append('agent-preset/selected', { agentPreset: target })
      }
      return commit
    }
  }

  /** Explicit restoration may keep the dedicated preset recorded by a blank Session. */
  private canReusePreset(current: string | undefined, requested: string | undefined): boolean {
    return current === undefined || current === requested || this.ctx.get('agentPresets')?.isSelectionLocked(current) !== true
  }

  /** Whether no turn has started and no accepted human-authored message waits for one. */
  private isBlank(session: Session): boolean {
    if (this.ctx.sessionProjections.stateOf(session, 'sessionListMetadata')?.blank === false) return false
    const boundary = this.ctx.sessionProjections.stateOf(session, 'turnBoundary')
    return boundary === undefined || (boundary.openTurnStartSeq === null && boundary.lastTurn === 0)
  }

  /** Without a roster, reuse cannot apply a named preset. */
  private assertPresetApplicable(sessionId: SessionId, requested: string | undefined): void {
    if (requested === undefined || this.ctx.get('agentPresets') !== undefined) return
    throw new ApiSessionPresetConflict(sessionId, requested)
  }

  private created(agent: Agent): ApiSessionCreated {
    return { agent, agentPreset: this.presetForSession(agent.session) }
  }

  private async createMinted(
    cwd: string,
    composition: ApiSessionComposition,
    verifyProject?: () => void,
    location?: WorkspaceLocation,
  ): Promise<Agent> {
    const id = brandString<SessionId>(`session-${randomUUID()}`)
    return (await this.createAgent(id, cwd, composition, this.ctx, undefined, verifyProject, location)).agent
  }

  private async createAgent(
    sessionId: SessionId,
    cwd: string,
    composition: ApiSessionComposition,
    owner: Context = this.ctx,
    signal?: AbortSignal,
    verifyProject?: () => void,
    location?: WorkspaceLocation,
  ): Promise<AgentHandle> {
    const effectiveLocation: WorkspaceLocation = location ?? { kind: 'host' }
    if (effectiveLocation.kind === 'host') {
      try {
        if (verifyProject !== undefined) {
          if (!(await stat(cwd)).isDirectory()) throw new Error('The mounted project is not a directory.')
        } else if (fullyQualifiedWorkspacePath(cwd)) {
          await mkdir(cwd, { recursive: true })
        }
      } catch (error: unknown) {
        if (verifyProject) throw new RemoteError('session/project-forbidden', 'The mounted directory is unavailable.', {}, { cause: error })
        throw new Error(`failed to ensure project directory "${cwd}": ${String(error)}`, { cause: error })
      }
    }
    const configured = this.ctx.agentDefaultModel.currentSelection()
    const effective = await resolveEffectiveDefaultModel(this.ctx, configured)
    verifyProject?.()
    if (effective.provider !== configured.provider || effective.model !== configured.model) {
      this.initialDefaultFallbacks.set(sessionId, agentModelSelection(effective))
    }
    const setup: AgentSetup = effectiveLocation.kind === 'host'
      ? composition.setup
      : async (agentCtx, agent) => {
        agent.session.append('working-directory/change', { cwd, location: effectiveLocation })
        return await composition.setup(agentCtx, agent)
      }
    return owner.agents.create({
      sessionId,
      agentOptions: { provider: effective.provider, model: effective.model },
      meta: {
        cwd,
        ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
      },
      setup,
      ...(signal === undefined ? {} : { signal }),
    })
  }

  private agentOptions(): AgentOptions {
    const { provider, model } = this.ctx.agentDefaultModel.currentSelection()
    return { provider, model }
  }

  private installSelection(agent: Agent): void {
    this.selectionFor(agent)
  }

  /**
   * Read the current Agent preset from an all-projections observation.
   * @param observation - exact Session observation carrying its projection snapshot.
   * @returns the current preset, or undefined when the capability is absent.
   */
  presetForObservation(observation: SessionObservation): string | undefined {
    if (observation.projections === undefined) {
      throw new Error('api-session: Agent activation requires a projected Session observation')
    }
    return observation.projections.values.agentPreset ?? undefined
  }
}

function agentModelSelection(selection: ModelSelection): AgentModelSelection {
  return {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: ReasoningEffortId(selection.reasoningEffort) }),
  }
}
