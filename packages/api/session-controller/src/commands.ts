/** Session commands whose activation policy is explicit at each Remote method. */

import { posix } from 'node:path'
import { modelAvailable } from './catalog.ts'
import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type { Agent, AgentHandle, ModelSelection as AgentModelSelection } from '@moonweaveai/orsus-agent'
import { assembleContextFor } from '@moonweaveai/orsus-agent'
import { AttachmentError } from '@moonweaveai/orsus-attachment'
import type {
  AttachmentAdmissionPart, FileAttachmentRef, ImageAttachmentRef,
} from '@moonweaveai/orsus-attachment'
import type { FileUploadReceiptId } from '@moonweaveai/orsus-client-file-upload/types'
import type {} from '@moonweaveai/orsus-client-file-upload'
import {
  ReasoningEffortId, assistantStreamChunks, createUserMessage, freezeMessage,
} from '@moonweaveai/orsus-llm'
import type { MessageSource } from '@moonweaveai/orsus-llm'
import type { CompactionEngine } from '@moonweaveai/orsus-compaction'
import { WritableFolderError, type WritableFolderRefusal } from '@moonweaveai/orsus-sandbox-policy'
import type {} from '@moonweaveai/orsus-system-prompt'
import type {} from '@moonweaveai/orsus-working-directory'
import { buildForkSeed } from '@moonweaveai/orsus-session/fork'
import { SessionLogOffset, SessionSeq, SessionUseDenied } from '@moonweaveai/orsus-session'
import type { SessionEvent, SessionHeader, SessionId, UserMessage } from '@moonweaveai/orsus-session'
import { SessionQueryError, type SessionObservation } from '@moonweaveai/orsus-session-query'
import { SessionTitleInvalidError } from '@moonweaveai/orsus-session-title'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { sameLocationDevice } from '@moonweaveai/orsus-util-workspace-path'
import { RemoteError, remoteErrorOf, type RemoteCallAdmission, type RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import {
  assertCallerMayCreateInSpace,
  readSpaceRoot,
  resolveCallerDefaultSpaceId,
  resolveSpaceCaller,
} from './space-rights.ts'
import { fullyQualifiedWorkspacePath, type Workspace, type WorkspaceLocation } from '@moonweaveai/orsus-workspace'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
  ApiSessionNotFound,
  ApiSessionPresetConflict,
  ApiSessionSubagentOwnership,
  apiSessionSubagentOwnershipError,
  apiSessionUseError,
  hasApiSessionSubagentOwner,
  inspectApiSession,
  type ApiSessionCreated,
} from './agent.ts'
import { underArchivedSession } from './archived-session-gate.ts'
import { boundEnvironmentOf } from './open-issue.ts'
import type {
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionCreateRequest,
  SessionCreateValue,
  SessionForkRequest,
  SessionForkValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionAllowFolderRequest,
  SessionAllowFolderValue,
  SessionContextBudgetRequest,
  SessionContextBudgetValue,
  SessionSelectModelRequest,
  SessionSetCompactionThresholdRequest,
  SessionSelectModelValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
  SessionRequestId,
} from './types.ts'

interface ProjectAdmission {
  authorize(call: RemoteCallAdmission, project: NonNullable<SessionCreateRequest['mountedProject']>, workspace: Workspace):
  { verify(): void; bind(sessionId: string): Promise<void> }
}

function projectRefusal(cause?: unknown): RemoteError<'session/project-forbidden'> {
  return new RemoteError('session/project-forbidden', 'Reopen the mounted project with administrator and writer access.', {}, { cause })
}

interface SessionReadState {
  readonly id: SessionId
  readonly header: SessionHeader
  readonly events: readonly SessionEvent[]
}

type PromptContentCandidate =
  | SessionPromptRequest['content'][number]
  | Extract<SessionUpdateQueueRequest['action'], { readonly kind: 'edit' }>['content'][number]

/**
 * Whether prompt content carries non-whitespace text or an attachment.
 * @param content - submitted or edited prompt parts.
 * @returns false for content the Agent must not receive.
 */
export function hasPromptContent(content: readonly PromptContentCandidate[]): boolean {
  return content.some(part => part.type !== 'text' || part.text.trim().length > 0)
}

/**
 * Resolve the omitted-`atSeq` default to the latest completed-turn prefix,
 * including standalone events before the next turn begins.
 * @param events - ordered session events to scan.
 * @returns sequence number of the latest completed-turn prefix, or undefined when no turn has ended.
 */
export function latestCompletedPrefixBoundary(events: readonly SessionEvent[]): SessionSeq | undefined {
  const lastTurnEnd = events.findLast(event => event.type === 'turn/end')
  if (lastTurnEnd === undefined) return undefined
  let boundary = lastTurnEnd.seq
  for (const next of events.slice(boundary + 1)) {
    if (next.type === 'turn/start' || (next.type === 'user/message' && next.surfaceOp === 'append')
      || next.type === 'agent/inbox/spliced') break
    boundary = next.seq
  }
  return boundary
}

/** The owner mark covers the text the owner submitted, so rewritten text does not keep it. */
function withoutOwnerEntry(source: UserMessage['source']): UserMessage['source'] {
  if (source.kind !== 'user' || !('ownerEntry' in source)) return source
  const { ownerEntry: _ownerEntry, ...rest } = source
  return rest
}

/** Implements Session business commands delegated by the Session Controller Remote service. */
export class SessionCommandController {
  /**
   * @param ctx - Host context carrying Agent, model, attachment, title, and Workspace services.
   * @param agents - sole owner of create, resume, and Session-local model selection.
   * @param defaultCwd - project directory used when create names neither a Workspace nor a cwd.
   */
  constructor(
    private readonly ctx: Context,
    private readonly agents: ApiSessionAgentController,
    private readonly defaultCwd: string,
  ) {}

  /**
   * Create a fresh caller-owned Session in the default Host directory.
   * @param owner - Host Context that owns the Agent.
   * @param signal - cancellation during creation.
   * @param sessionId - identity of the new Session; the Controller chooses one when omitted.
   * @returns the caller-owned Agent and disposer.
   */
  createOwnedSession(owner: Context, signal: AbortSignal, sessionId?: SessionId): Promise<AgentHandle> {
    return this.agents.createOwnedSession(owner, this.defaultCwd, signal, sessionId)
  }

  /**
   * Create one ordinary Session for a new conversation, reusing the named
   * blank Session while it is an unarchived member of the requested Workspace.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @param peer - Gateway caller bound to the Remote method, required for mounted projects.
   * @param options - optional Space override already resolved by an enclosing command such as `forWork`.
   * @returns the created or reused Session identity and its preset when configured.
   */
  async create(
    request: SessionCreateRequest,
    peer?: RemoteCallAdmission['peer'],
    options?: { readonly spaceId?: string },
  ): Promise<SessionCreateValue> {
    if (request.workspaceId !== undefined && request.cwd !== undefined) {
      throw new RemoteError('gateway/bad-request', 'session.create accepts workspaceId or cwd, not both', {})
    }
    if (request.cwd !== undefined && !fullyQualifiedWorkspacePath(request.cwd)) {
      throw new RemoteError(
        'gateway/bad-request',
        `session.create cwd must be a fully qualified Host path: "${request.cwd}"`,
        {},
      )
    }
    let workspace: Workspace | undefined
    if (request.workspaceId !== undefined) {
      workspace = this.ctx.workspaceRegistry.get(request.workspaceId)
      if (workspace === undefined) {
        throw new RemoteError('workspace/not-found', `workspace "${request.workspaceId}" not found`, {
          workspaceId: request.workspaceId,
        })
      }
    }
    let project: ReturnType<ProjectAdmission['authorize']> | undefined
    if (request.mountedProject !== undefined) {
      const access = this.ctx.get('mountedProjectSessions' as string) as ProjectAdmission | undefined
      if (workspace === undefined || request.sessionId !== undefined || !peer || !access) throw projectRefusal()
      try {
        project = access.authorize({ endpoint: 'session/create', args: { request }, peer }, request.mountedProject, workspace)
      } catch (cause) {
        throw projectRefusal(cause)
      }
    }
    const workspaceLocation: Workspace['location'] | undefined = workspace?.location
    const isRemoteWorkspace = workspaceLocation !== undefined
      && (workspaceLocation.kind === 'ssh' || workspaceLocation.kind === 'environment')
    const cwd = workspace?.path ?? request.cwd ?? this.defaultCwd
    const verifyProject = (): void => {
      try {
        project?.verify()
        if (!workspace || (!isRemoteWorkspace && workspace.path !== cwd)
          || this.ctx.workspaceRegistry.get(workspace.id) !== workspace) throw projectRefusal()
      } catch (cause) {
        throw projectRefusal(cause)
      }
    }
    let created: ApiSessionCreated
    try {
      created = await this.agents.createSession({
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
        cwd,
        ...(isRemoteWorkspace ? { location: workspaceLocation } : {}),
        ...(project === undefined ? {} : { verifyProject }),
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        reusable: sessionId => !this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)
          && (workspace === undefined || workspace.sessionIds.includes(sessionId)),
      })
    } catch (error) {
      this.rejectCreation(error)
    }
    const sessionId = created.agent.id
    if (project !== undefined) {
      try {
        await project.bind(sessionId)
      } catch (cause) {
        throw projectRefusal(cause)
      }
      verifyProject()
    }
    const spaceRoot = readSpaceRoot(this.ctx)
    if (spaceRoot?.noteSessionStarter !== undefined && spaceRoot.starterOfSession?.(sessionId) === undefined) {
      const invocation = this.ctx.root.reflect.props['invocation']?.type === 'accessor'
        ? this.ctx.invocation
        : this.ctx.get('invocation')
      const effectivePeer = peer ?? invocation?.peer
      const caller = resolveSpaceCaller(this.ctx, effectivePeer === undefined ? undefined : { peer: effectivePeer })
      if (caller.kind === 'person') {
        const targetSpaceId = options?.spaceId
          ?? request.mountedProject?.spaceId
          ?? (isRemoteWorkspace ? undefined : spaceRoot.locatePath?.(cwd)?.spaceId)
          ?? resolveCallerDefaultSpaceId(this.ctx, caller)
        if (targetSpaceId !== undefined) {
          await spaceRoot.noteSessionStarter(targetSpaceId, sessionId, caller.principalId)
        }
      }
    }
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(sessionId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${sessionId}" was created but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId, workspaceId: workspace.id },
        )
      }
    }
    return { sessionId, ...(created.agentPreset === undefined ? {} : { agentPreset: created.agentPreset }) }
  }

  /**
   * Validate and install one Session-local model selection; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection installed for the Session, without waiting for default persistence.
   */
  async selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    const liveCandidate = this.ctx.agents.get(request.sessionId)
    const isLiveSubagent = liveCandidate !== undefined && hasApiSessionSubagentOwner(this.ctx, liveCandidate.session, liveCandidate)
    const agent = isLiveSubagent ? liveCandidate : await this.resolveAgent(request.sessionId)
    this.assertUnarchived(agent)
    return this.agents.serializeImageAdmission(agent, async () => {
      try {
        await this.requireModel(request)
        const resolved = await this.ctx.llm.resolveCallConfig({
          provider: request.provider,
          model: request.model,
          ...(request.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: ReasoningEffortId(request.reasoningEffort) }),
        })
        const selected: AgentModelSelection = {
          provider: resolved.provider,
          model: resolved.model,
          ...(resolved.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: resolved.reasoningEffort }),
        }
        if (!isLiveSubagent) this.assertOrdinaryUse(agent.id)
        this.assertUnarchived(agent)
        this.agents.selectForNextRequest(agent, selected)
        if (!isLiveSubagent && !this.agents.isScopedSession(agent)) {
          void this.ctx.agentDefaultModel.saveSelection(selected).catch((error: unknown) => {
            this.ctx.logger.warn(
              `session-controller: model selection changed for the Session but the default was not saved: ${String(error)}`,
            )
          })
        }
        return { selected: { ...selected } }
      } catch (error) {
        if (remoteErrorOf(error) !== undefined) throw error
        throw new RemoteError(
          'session/model-unavailable',
          error instanceof Error ? error.message : String(error),
          { provider: request.provider, model: request.model },
        )
      }
    })
  }

  /**
   * Read the compaction thresholds and server instructions of one Session's next request.
   * @param request - Session identity.
   * @returns the offered thresholds and the instruction estimate.
   */
  async contextBudget(request: SessionContextBudgetRequest): Promise<SessionContextBudgetValue> {
    const agent = await this.resolveAgent(request.sessionId)
    const budget = await this.compactionOf(agent)?.budget(agent, this.agents.selectionFor(agent).current)
    const prompt = agent.ctx.get('systemPrompt')
    let assembly: Awaited<ReturnType<NonNullable<typeof prompt>['assemble']>> | undefined
    try {
      assembly = await prompt?.assemble(assembleContextFor(agent))
    } catch (_promptUnavailable: unknown) {
      // An offline remote world cannot assemble its runtime context yet; compaction thresholds still answer.
      assembly = undefined
    }
    const characters = (assembly?.sections ?? [])
      .filter(section => section.name.startsWith('mcp:'))
      .reduce((total, section) => total + section.text.length, 0)
    return {
      auto: budget?.auto ?? null,
      choices: [...budget?.choices ?? []],
      serverInstructionTokens: Math.ceil(characters / 4),
    }
  }

  /**
   * Record the Session's own automatic compaction threshold.
   * @param request - Session identity and an offered choice, or null for the backend policy.
   */
  async setCompactionThreshold(request: SessionSetCompactionThresholdRequest): Promise<void> {
    const agent = await this.resolveAgent(request.sessionId)
    this.assertUnarchived(agent)
    this.assertOrdinaryUse(agent.id)
    if (request.tokens !== null) {
      const budget = await this.compactionOf(agent)?.budget(agent, this.agents.selectionFor(agent).current)
      if (budget?.choices.includes(request.tokens) !== true) {
        throw new RemoteError('session/compaction-threshold-invalid',
          `session "${agent.id}" is not offered a compaction threshold of ${request.tokens} tokens`,
          { sessionId: request.sessionId, tokens: request.tokens })
      }
    }
    agent.session.append('compaction/threshold', { tokens: request.tokens }, { ignorable: true })
  }

  /**
   * Add one folder to the Session's writable folders on a person's request.
   * @param request - Session identity and the folder.
   * @returns the canonical folder recorded in the Session log.
   */
  async allowFolder(request: SessionAllowFolderRequest): Promise<SessionAllowFolderValue> {
    const agent = await this.resolveAgent(request.sessionId)
    this.assertUnarchived(agent)
    this.assertOrdinaryUse(agent.id)
    const policy = this.ctx.get('agentPresets')?.serviceFor(agent, 'sandboxPolicy') ?? agent.ctx.get('sandboxPolicy')
    const refused = (reason: WritableFolderRefusal): RemoteError =>
      new RemoteError('session/writable-folder-refused',
        `session "${agent.id}" cannot add "${request.path}" to its writable folders: ${reason}`,
        { sessionId: request.sessionId, path: request.path, reason })
    if (policy === undefined) throw refused('unavailable')
    try {
      return { path: await policy.allowWritableFolder(agent.session, request.path) }
    } catch (error) {
      if (error instanceof WritableFolderError) throw refused(error.refusal)
      throw error
    }
  }

  /**
   * Record another working directory and execution location for a Session. When the target location is the Host,
   * the directory is validated on the Host and also added to the Session's writable folders unless policy refuses it;
   * non-Host locations commit via `relocate` without touching Host filesystem or Host sandbox permissions.
   * @param sessionId - ordinary Session identity.
   * @param target - absolute folder path on the Host, or `{ folder, location }` targeting any execution location.
   * @param signal - cancellation before the durable change.
   */
  async changeFolder(
    sessionId: SessionId,
    target: string | { readonly folder: string; readonly location?: WorkspaceLocation | undefined },
    signal: AbortSignal,
  ): Promise<void> {
    const folder = typeof target === 'string' ? target : target.folder
    const location: WorkspaceLocation = (typeof target === 'string' ? undefined : target.location) ?? { kind: 'host' }
    const agent = await this.resolveAgent(sessionId)
    this.assertUnarchived(agent)
    this.assertOrdinaryUse(agent.id)
    const rootDirectories = this.ctx.get('workingDirectory')
    const directories = rootDirectories
      ?? this.ctx.get('agentPresets')?.serviceFor(agent, 'workingDirectory')
      ?? agent.ctx.get('workingDirectory')
    if (directories === undefined) {
      throw new RemoteError('session/agent-busy', 'This conversation cannot change its folder.', { reason: 'no-working-directory' })
    }
    if (location.kind !== 'host') {
      directories.relocate(agent, { location, path: folder })
      return
    }
    let committedFolder: string
    try {
      if (directories.location(agent.session).kind === 'host') {
        committedFolder = await directories.set(agent, folder, signal)
      } else {
        committedFolder = await directories.hostFolder(folder, signal)
        directories.relocate(agent, { location: { kind: 'host' }, path: committedFolder })
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'WORKING_DIRECTORY_NOT_ON_HOST') {
        throw new RemoteError('gateway/bad-request', error.message, {}, { cause: error })
      }
      throw error
    }
    const policy = this.ctx.get('agentPresets')?.serviceFor(agent, 'sandboxPolicy') ?? this.ctx.get('sandboxPolicy')
    if (policy === undefined) return
    try {
      await policy.allowWritableFolder(agent.session, committedFolder)
    } catch (error) {
      if (!(error instanceof WritableFolderError)) throw error
    }
  }

  /** The compaction backend composed for one Agent. */
  private compactionOf(agent: Agent): CompactionEngine | undefined {
    return this.ctx.get('agentPresets')?.serviceFor(agent, 'compaction') ?? agent.ctx.get('compaction')
  }

  /**
   * Normalize and append a user-owned Session title.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  async rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    const agent = await this.resolveAgent(request.sessionId)
    const titles = this.ctx.get('sessionTitle')
    if (titles === undefined) {
      throw new RemoteError('gateway/internal', 'renaming is unavailable: this deployment mounts no session-title service', {})
    }
    try {
      this.assertOrdinaryUse(agent.id)
      const accepted = titles.rename(agent.session, request.title)
      return { title: accepted.title, seq: accepted.eventSeq }
    } catch (error) {
      if (error instanceof SessionTitleInvalidError) {
        throw new RemoteError('session/title-invalid', error.message, { sessionId: request.sessionId })
      }
      throw new RemoteError(
        'gateway/internal',
        `failed to rename session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
  }

  /**
   * Create a new ordinary Session from an exact event prefix. An explicit
   * `atSeq` is the inclusive cut; an omitted value selects the latest
   * completed-turn prefix. An open cut receives synthetic fork closers.
   * @param request - source Session and optional exact event boundary.
   * @param invocation - Remote call that names the caller; omitted by Host callers.
   * @returns the new Session identity.
   */
  async fork(request: SessionForkRequest, invocation?: RemoteInvocation): Promise<SessionForkValue> {
    const spaceRoot = readSpaceRoot(this.ctx)
    const caller = resolveSpaceCaller(this.ctx, invocation)
    const sourceSpaceId = spaceRoot?.spaceOfSession?.(request.sessionId)
    const targetSpaceId = sourceSpaceId ?? resolveCallerDefaultSpaceId(this.ctx, caller)
    assertCallerMayCreateInSpace(this.ctx, caller, targetSpaceId, 'session/fork')
    const denied = this.ctx.sessions.checkUse(request.sessionId, 'fork')
    if (denied !== undefined) throw apiSessionUseError(denied)
    if (request.allowMigration === false && this.ctx.sessions.get(request.sessionId) === undefined) {
      const stored = await this.ctx.get('sessionPersistence')?.stat(request.sessionId)
      if (stored?.formatStatus === 'migration-required' && this.ctx.sessions.get(request.sessionId) === undefined) {
        throw new RemoteError('session/migration-required', 'Open the source Session to complete migration before forking', {
          sessionId: request.sessionId,
        })
      }
    }
    let atSeq: ReturnType<typeof SessionSeq> | undefined
    try {
      atSeq = request.atSeq === undefined ? undefined : SessionSeq(request.atSeq)
    } catch {
      throw new RemoteError('gateway/bad-request', 'atSeq must be a non-negative safe integer', {})
    }
    let observed: SessionObservation
    try {
      observed = await this.ctx.sessionQuery.observeSession(request.sessionId)
    } catch (error) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, {
          sessionId: request.sessionId,
        })
      }
      throw new RemoteError(
        'gateway/internal',
        `fork source unavailable for session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
    using source = observed
    const deniedAfterRead = this.ctx.sessions.checkUse(request.sessionId, 'fork')
    if (deniedAfterRead !== undefined) throw apiSessionUseError(deniedAfterRead)
    const boundary = atSeq ?? latestCompletedPrefixBoundary(source.events)
    if (boundary === undefined || source.events[boundary]?.seq !== boundary) {
      throw new RemoteError(
        'session/fork-unavailable',
        request.atSeq === undefined
          ? `session "${request.sessionId}" has no completed turn to fork from`
          : `event ${String(request.atSeq)} does not exist in session "${request.sessionId}" (last seq: ${String(source.events.at(-1)?.seq ?? 'none')})`,
        { sessionId: request.sessionId },
      )
    }
    const seed = buildForkSeed(source.events, boundary)
    let workspace: Workspace | undefined
    try {
      workspace = await this.forkWorkspace(source.header)
    } catch (error) {
      throw new RemoteError(
        'gateway/internal',
        `failed to resolve fork workspace for session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
    const childId = brandString<SessionId>(`session-${randomUUID()}`)
    const composition = await this.agents.composeAgent(this.agents.presetForObservation(source))
    const forkLocationCarry = resolveForkLocationCarry(this.ctx, source, seed, workspace)
    const childSetup: typeof composition.setup = forkLocationCarry === undefined
      ? composition.setup
      : async (agentCtx, childAgent) => {
        childAgent.session.append('working-directory/change', forkLocationCarry)
        return await composition.setup(agentCtx, childAgent)
      }
    try {
      const { provider, model } = this.ctx.agentDefaultModel.currentSelection()
      await this.ctx.agents.create({
        sessionId: childId,
        seed,
        inheritedEventCount: SessionLogOffset(boundary + 1),
        meta: {
          ...(source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
          parentSession: source.header.id,
          isSeeded: true,
          ...(composition.agentPreset === undefined
            ? {}
            : { agentPreset: composition.agentPreset }),
        },
        agentOptions: { provider, model },
        setup: childSetup,
      })
    } catch (error) {
      throw new RemoteError(
        'gateway/internal',
        `failed to fork session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
    if (caller.kind === 'person' && targetSpaceId !== undefined) {
      await spaceRoot?.noteSessionStarter?.(targetSpaceId, childId, caller.principalId)
    } else if (sourceSpaceId !== undefined) {
      const inheritedStarter = spaceRoot?.starterOfSession?.(request.sessionId)
      if (inheritedStarter !== undefined && spaceRoot?.starterOfSession?.(childId) === undefined) {
        await spaceRoot?.noteSessionStarter?.(sourceSpaceId, childId, inheritedStarter)
      }
    }
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(childId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${childId}" was forked but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId: childId, workspaceId: workspace.id },
        )
      }
    }
    return { sessionId: childId }
  }

  /**
   * Admit one prompt after Agent and attachment validation; the Remote method
   * has already validated the content and built the durable message source.
   * @param request - Session identity, prompt content, and delivery mode.
   * @param source - the `user-rpc` source recorded on the accepted message.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  async prompt(request: SessionPromptRequest, source: MessageSource): Promise<SessionPromptValue> {
    const agent = await this.resolveAgent(request.sessionId)
    this.assertOrdinaryUse(agent.id)
    this.assertUnarchived(agent)
    if (hasPromptRequest(agent, request.requestId)) return { accepted: true }
    const hasImage = request.content.some(part => part.type === 'image')
    const admit = async (): Promise<SessionPromptValue> => {
      try {
        if (hasImage) {
          const current = this.agents.selectionFor(agent).current
          const model = await this.ctx.llm.resolveModelInfo(current.provider, current.model)
          if (model.inputModalities !== undefined && !model.inputModalities.includes('image')) {
            throw new RemoteError(
              'session/attachment-invalid',
              `Model "${current.model}" does not support image input.`,
              { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' },
            )
          }
        }
        const admission = resolvePromptFileReceipts(
          request.content,
          receiptId => this.ctx.fileUploads.resolve(agent, receiptId),
        )
        const content = await this.ctx.attachments.admitPromptContent(admission.content)
        const message: UserMessage = createUserMessage({ content, source })
        if (this.ctx.agents.get(agent.id) !== agent) {
          throw new RemoteError(
            'session/not-found',
            `session "${agent.id}" was disposed during prompt admission`,
            { sessionId: agent.id },
          )
        }
        this.assertOrdinaryUse(agent.id)
        this.assertUnarchived(agent)
        using binding = this.ctx.fileUploads.bindPrompt(agent, admission.receiptIds, request.requestId)
        if (request.mode === 'steer') agent.steer(message)
        else agent.followup(message)
        binding.commit()
      } catch (error) {
        if (remoteErrorOf(error) !== undefined) throw error
        if (error instanceof AttachmentError) {
          throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
        }
        throw new RemoteError('session/agent-busy', 'prompt rejected', { reason: String(error) })
      }
      return { accepted: true }
    }
    return hasImage ? this.agents.serializeImageAdmission(agent, admit) : admit()
  }

  private async requireModel(selection: Pick<AgentModelSelection, 'provider' | 'model'>): Promise<void> {
    if (!await modelAvailable(this.ctx, selection)) {
      throw new RemoteError('session/model-unavailable', 'Select an available model before sending a message.',
        { provider: selection.provider, model: selection.model })
    }
  }

  /**
   * Read one durable image after proving that the Session log or an open approval of the Session references it.
   * @param request - Session and attachment identities used for authorization.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  async attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    let source: SessionReadState
    try {
      source = await this.readSessionState(request.sessionId)
    } catch (error) {
      if (error instanceof ApiSessionNotFound) {
        throw new RemoteError('session/not-found', error.message, { sessionId: request.sessionId })
      }
      throw new RemoteError(
        'gateway/internal',
        `attachment authorization unavailable for session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
    const ref = referencedImage(source.events, String(request.attachmentId))
    // The person deciding may see the picture of an open approval, which is not part of the log.
    const inApproval = ref === undefined && this.ctx.get('approval')?.listPending(request.sessionId)
      .some(pending => pending.computerAct?.cropAttachmentId === String(request.attachmentId)) === true
    if (ref === undefined && !inApproval) {
      throw new RemoteError(
        'session/attachment-invalid',
        'Image is not referenced by this session.',
        { reason: 'ATTACHMENT_NOT_REFERENCED' },
      )
    }
    try {
      const stored = ref === undefined
        ? await this.ctx.attachments.findImage(request.attachmentId)
        : await this.ctx.attachments.readImage(ref)
      return {
        attachment: stored.ref,
        data: Buffer.from(stored.data).toString('base64'),
      }
    } catch (error) {
      if (error instanceof AttachmentError) {
        throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
      }
      throw new RemoteError('gateway/internal', 'Unable to read image attachment.', {})
    }
  }

  /**
   * Mutate one pending Inbox occurrence, restoring an ordinary cold Agent when needed.
   * @param request - Session, queue item, and requested mutation.
   * @param byOwner - whether the owner submitted this mutation; otherwise an edit drops the source's `ownerEntry`.
   * @returns acknowledgement that the queue mutation was applied.
   */
  async updateQueue(request: SessionUpdateQueueRequest, byOwner = false): Promise<SessionUpdateQueueValue> {
    if (request.action.kind === 'edit') {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
      if (request.action.content.some(block => block.type !== 'text')) {
        throw new RemoteError(
          'session/attachment-invalid',
          'queue edits accept text content only',
          { reason: 'QUEUE_EDIT_NON_TEXT' },
        )
      }
      if (!hasPromptContent(request.action.content)) {
        throw new RemoteError(
          'gateway/bad-request',
          'queue edit content must include non-whitespace text',
          {},
        )
      }
    }
    this.assertOrdinaryUse(request.sessionId)
    let agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined) {
      const found = await this.agents.resolveAgent(request.sessionId)
      if ('error' in found) {
        if (found.error.code !== 'session/not-found') throw found.error
        throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
      }
      agent = found.agent
    }
    this.assertOrdinaryUse(agent.id)
    this.assertUnarchived(agent)
    if (hasApiSessionSubagentOwner(this.ctx, agent.session, agent)) {
      const identity = this.ctx.sessionProjections
        .snapshot(agent.session, ['subagent'])
        .values.subagent
      if (identity?.mode !== 'continuable'
        || !agent.session.isOwnSeq(identity.seq)) {
        throw apiSessionSubagentOwnershipError(request.sessionId)
      }
    }
    const nextTurn = agent.inbox.nextTurn.find(message => message.id === request.itemId)
    const nextStep = agent.inbox.nextStep.find(message => message.id === request.itemId)
    const located = nextTurn === undefined
      ? nextStep === undefined ? undefined : { target: 'next-step' as const, message: nextStep }
      : { target: 'next-turn' as const, message: nextTurn }
    if (located === undefined) {
      throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
    }
    const { target, message } = located
    if (request.action.kind === 'steer' && (target !== 'next-turn' || agent.status !== 'running')) {
      throw new RemoteError('session/steer-unavailable', 'current turn no longer accepts steering', { itemId: request.itemId })
    }
    switch (request.action.kind) {
      case 'edit':
        agent.inbox.replace(request.itemId, freezeMessage<UserMessage>({
          ...message,
          source: byOwner ? message.source : withoutOwnerEntry(message.source),
          content: [...request.action.content],
        }))
        break
      case 'remove': {
        agent.inbox.remove(request.itemId)
        const source = message.source
        if (source.kind === 'user' && 'rpcId' in source) {
          this.ctx.fileUploads.retirePrompt(agent, source.rpcId)
        }
        break
      }
      case 'steer':
        agent.inbox.remove(request.itemId)
        agent.steer(message)
        break
      /* v8 ignore next 2 -- closed-union exhaustiveness guard */
      default:
        assertNever(request.action, 'queue action')
    }
    return { accepted: true }
  }

  /**
   * Cancel one live ordinary Agent while retaining pending inbox work.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  cancel(request: SessionCancelRequest): SessionCancelValue {
    this.assertOrdinaryUse(request.sessionId)
    const agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined) {
      throw new RemoteError(
        'session/not-found',
        `session "${request.sessionId}" not found (not attached)`,
        { sessionId: request.sessionId },
      )
    }
    if (hasApiSessionSubagentOwner(this.ctx, agent.session, agent)) {
      throw apiSessionSubagentOwnershipError(request.sessionId)
    }
    agent.cancel({ kind: 'user' }, { keepInbox: true })
    return { accepted: true }
  }

  private assertOrdinaryUse(sessionId: SessionId): void {
    const denied = this.ctx.sessions.checkUse(sessionId, 'open')
    if (denied !== undefined) throw apiSessionUseError(denied)
  }

  private assertUnarchived(agent: Agent): void {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry !== undefined && Array.isArray(registry.archivedSessionIds) && underArchivedSession(this.ctx, agent)) {
      throw new RemoteError('session/agent-busy', `session "${agent.id}" is archived`, { reason: 'archived' })
    }
  }

  private async resolveAgent(sessionId: SessionId): Promise<Agent> {
    const found = await this.agents.resolveAgent(sessionId)
    if ('error' in found) throw found.error
    return found.agent
  }

  private rejectCreation(error: unknown): never {
    if (remoteErrorOf(error) !== undefined) throw error
    if (error instanceof SessionUseDenied) throw apiSessionUseError(error)
    if (error instanceof ApiSessionPresetConflict) {
      throw new RemoteError('agent-preset/conflict', error.message, {
        sessionId: error.sessionId,
        requestedPreset: error.requestedPreset,
      })
    }
    if (error instanceof ApiSessionCwdConflict) {
      throw new RemoteError('session/conflict', error.message, {
        sessionId: error.sessionId,
        requestedCwd: error.requestedCwd,
        ...(error.existingCwd === undefined ? {} : { existingCwd: error.existingCwd }),
      })
    }
    if (error instanceof ApiSessionSubagentOwnership) {
      throw apiSessionSubagentOwnershipError(error.sessionId)
    }
    throw new RemoteError('gateway/internal', `failed to create session: ${String(error)}`, {})
  }

  private async readSessionState(sessionId: SessionId): Promise<SessionReadState> {
    const attached = this.ctx.sessions.get(sessionId)
    if (attached !== undefined) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      return { id: attached.id, header: attached.header, events: attached.snapshotEvents() }
    }
    const inspected = await inspectApiSession(this.ctx, sessionId)
    return { id: inspected.meta.id, header: inspected.meta, events: inspected.events }
  }

  private async forkWorkspace(source: SessionHeader): Promise<Workspace | undefined> {
    const workspaces = this.ctx.workspaceRegistry.list()
    const direct = workspaces.find(workspace => workspace.sessionIds.includes(source.id))
    if (direct !== undefined || source.origin !== 'subagent') return direct
    const lineage = await this.ctx.sessionQuery.traceSession(source.id)
    for (const ancestor of lineage.ancestors) {
      const workspace = workspaces.find(candidate => candidate.sessionIds.includes(ancestor.header.id))
      if (workspace !== undefined) return workspace
    }
    return undefined
  }
}

function resolvePromptFileReceipts(
  content: SessionPromptRequest['content'],
  stagedFile: (receiptId: FileUploadReceiptId) => FileAttachmentRef | undefined,
): { readonly content: AttachmentAdmissionPart[]; readonly receiptIds: readonly FileUploadReceiptId[] } {
  const receiptIds = new Set<FileUploadReceiptId>()
  const resolved = content.map((part): AttachmentAdmissionPart => {
    if (part.type !== 'file') return part
    const attachment = stagedFile(part.receiptId)
    if (attachment === undefined) {
      throw new RemoteError(
        'session/attachment-invalid',
        'File was not uploaded for this session.',
        { reason: 'FILE_NOT_STAGED' },
      )
    }
    receiptIds.add(part.receiptId)
    return { type: 'file', attachment }
  })
  return { content: resolved, receiptIds: [...receiptIds] }
}

function hasPromptRequest(agent: Agent, requestId: SessionRequestId): boolean {
  const matches = (message: UserMessage): boolean => {
    const source = message.source
    return source.kind === 'user' && 'rpcId' in source && source.rpcId === requestId
  }
  if (agent.inbox.nextTurn.some(matches) || agent.inbox.nextStep.some(matches)) return true
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  return agent.session.snapshotEvents().some((event) => {
    if (event.type !== 'user/message') return false
    const source = event.data.source
    return source.kind === 'user' && 'rpcId' in source && source.rpcId === requestId
  })
}
function imageBlockIn(
  content: unknown,
  match: (ref: ImageAttachmentRef) => boolean,
): ImageAttachmentRef | undefined {
  if (!Array.isArray(content)) return undefined
  for (const value of content) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const block = value as { readonly type?: unknown; readonly attachment?: unknown }
    if (block.type === 'image' && typeof block.attachment === 'object' && block.attachment !== null) {
      const ref = block.attachment as ImageAttachmentRef
      if (match(ref)) return ref
    }
  }
  return undefined
}

/** Read only first-party declared content fields; unknown event payloads stay opaque. */
function imageInEvent(
  event: SessionEvent,
  match: (ref: ImageAttachmentRef) => boolean,
): ImageAttachmentRef | undefined {
  const data = event.data as {
    readonly content?: unknown
    readonly message?: { readonly content?: unknown }
    readonly inserted?: unknown
    readonly summary?: unknown
    readonly rawOutput?: unknown
  }
  // First-party event payloads can be present without their producer plugin mounted.
  const type: string = event.type
  switch (type) {
    case 'user/message':
    case 'tool/ptc-dispatch':
      return imageBlockIn(data.content, match)
    case 'system/message':
    case 'developer/message':
    case 'tool/result':
    case 'team/message/queued':
      return imageBlockIn(data.message?.content, match)
    case 'agent/inbox/spliced': {
      const messages = data.inserted
      if (!Array.isArray(messages)) return undefined
      for (const message of messages as readonly unknown[]) {
        if (typeof message !== 'object' || message === null || Array.isArray(message)) continue
        const found = imageBlockIn((message as { readonly content?: unknown }).content, match)
        if (found !== undefined) return found
      }
      return undefined
    }
    case 'compaction/summary':
      return imageBlockIn(data.summary, match) ?? imageBlockIn(data.rawOutput, match)
    case 'assistant/message': {
      const found = imageBlockIn(data.message?.content, match)
      if (found !== undefined) return found
      break
    }
    case 'assistant/attempt': break
    default: return undefined
  }
  const assistant = event as SessionEvent<'assistant/message' | 'assistant/attempt'>
  for (const chunk of assistantStreamChunks(assistant.data.stream, 'block-end')) {
    const found = imageBlockIn([chunk.block], match)
    if (found !== undefined) return found
  }
  return undefined
}

function referencedImage(
  events: readonly SessionEvent[],
  attachmentId: string,
): ImageAttachmentRef | undefined {
  for (const event of events) {
    const found = imageInEvent(event, ref => String(ref.attachmentId) === attachmentId)
    if (found !== undefined) return found
  }
  return undefined
}

function normalizeRemotePosix(value: string): string {
  const normalized = posix.normalize(value)
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

function inferLegacyRemoteFromEvents(
  events: readonly SessionEvent[],
  expectedCwd: string | undefined,
): WorkspaceLocation | undefined {
  if (expectedCwd === undefined) return undefined
  const normalizedCwd = normalizeRemotePosix(expectedCwd)
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event === undefined) continue
    const candidate = boundEnvironmentOf(event.type, event.data)
    if (candidate === undefined) continue
    const bound = candidate as {
      readonly environmentId?: unknown
      readonly provider?: unknown
      readonly isolation?: unknown
      readonly image?: unknown
      readonly workspacePath?: unknown
      readonly owner?: { readonly kind?: unknown; readonly id?: unknown }
    }
    if (bound.isolation === 'same-world') continue
    if (typeof bound.workspacePath !== 'string' || normalizeRemotePosix(bound.workspacePath) !== normalizedCwd) continue
    if (bound.provider === 'ssh') {
      const aliasMatch = typeof bound.image === 'string' ? /^ssh\/([^@]+)/u.exec(bound.image) : null
      const profileId = bound.owner?.kind === 'ssh-profile' && typeof bound.owner.id === 'string'
        ? bound.owner.id
        : aliasMatch?.[1]
      if (profileId !== undefined && profileId.length > 0) {
        return {
          kind: 'ssh',
          profileId,
          ...(aliasMatch?.[1] === undefined ? {} : { hostLabel: aliasMatch[1] }),
        }
      }
    }
    if (typeof bound.environmentId === 'string' && bound.environmentId.length > 0) {
      return { kind: 'environment', environmentId: bound.environmentId }
    }
  }
  return undefined
}

function resolveForkLocationCarry(
  ctx: Context,
  source: SessionObservation,
  seed: readonly SessionEvent[],
  workspace: Workspace | undefined,
): { readonly cwd: string; readonly location: WorkspaceLocation } | undefined {
  let parentPath: string | undefined
  let parentLocation: WorkspaceLocation | undefined
  for (let index = source.events.length - 1; index >= 0; index--) {
    const event = source.events[index]
    if (event?.type === 'working-directory/change') {
      parentPath = event.data.cwd
      parentLocation = event.data.location ?? { kind: 'host' }
      break
    }
  }
  if (parentLocation === undefined) {
    const currentCwd = source.projections?.values.workingDirectory ?? source.header.cwd
    const nonHostWorkspaceLocation = workspace?.location !== undefined && workspace.location.kind !== 'host'
      ? workspace.location
      : ctx.workspaceRegistry.locationOfSession(source.header.id, source.header.cwd)
    const inferredLocation = nonHostWorkspaceLocation ?? inferLegacyRemoteFromEvents(source.events, currentCwd)
    if (inferredLocation !== undefined && currentCwd !== undefined) {
      parentLocation = inferredLocation
      parentPath = currentCwd
    }
  }
  if (parentLocation === undefined || parentPath === undefined) return undefined

  let seedPath = source.header.cwd
  let seedLocation: WorkspaceLocation = { kind: 'host' }
  for (let index = seed.length - 1; index >= 0; index--) {
    const event = seed[index]
    if (event?.type === 'working-directory/change') {
      seedPath = event.data.cwd
      seedLocation = event.data.location ?? { kind: 'host' }
      break
    }
  }
  if (parentLocation.kind === 'host' && seedLocation.kind === 'host') return undefined
  if (sameLocationDevice(seedLocation, parentLocation) && seedPath === parentPath) return undefined
  return { cwd: parentPath, location: parentLocation }
}
