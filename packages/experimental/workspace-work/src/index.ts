/**
 * Work area of the workspace domain: projects, tasks, milestones, saved views, and calendar blocks, with the lab's
 * actions on them. The kinds register with `ctx.workspaceDomain`, so the `workspace` Remote serves them.
 * @module @moonweaveai/orsus-experimental-workspace-work
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { localDayOf, systemClock } from '@moonweaveai/orsus-util-time'
import {
  WorkspaceActionInvalid, type CollabCoordinatorService, type ExecuteWorkNodeRequest,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-storage-domain'
import { workspaceRecordId, workspaceRecordPath } from '@moonweaveai/orsus-space'
import { registerAutomations, type AutomationsServicePort } from './automations.ts'
import { registerBlocks, registerMilestones, registerViews } from './planning.ts'
import {
  reconcileProjectGoalLinks, registerProjects, syncProjectsFromObjectiveChange,
  type ObjectiveSyncChange, type ObjectivesSyncPort,
} from './projects.ts'
import {
  buildTaskRunPrompt, cleanHumanTitle, healOpaqueRunAndBlockTitles, isOpaqueId, parseUuidPrefixedTitle,
  amendRunResult, receiveRunNote, registerRuns, settleRunsBySession, stopUnreadRun, sweepZombieRuns,
  syncRunAndBlockTitlesBySession,
  type LaunchTaskSessionPort, type OnRunStartedPort, type RegisterRunsOptions, type ResolveRunTitlePort, type TaskSessionLaunchRequest,
} from './runs.ts'
import { RunResultDrafts, runResultOf, withLateChanges, type ResultSessionEvent, type TurnChangesSummary } from './run-result.ts'
import { workDomainMigration, workDomainSpec } from './schema.ts'
import {
  normalizeLegacyTaskActors, registerTasks, syncTaskSubtasksFromWave,
  type CallerOriginInfo, type RegisterTasksOptions, type ResolveCallerOriginPort, type ResolvePersonIdPort,
} from './tasks.ts'
import { connectTasksToAutomations, type TaskEventEngine } from './task-events.ts'
import { startPlannedRuns, type PlannedRunFailure } from './planned-runs.ts'
import { workMessage } from './locales.ts'

export * from './schema.ts'
export { blockFallsOn, plannedRunsDue, startPlannedRuns, type DueRun, type PlannedRunFailure, type PlannedRunOptions } from './planned-runs.ts'
export {
  PROJECT_KIND, projectTaskCounts, reconcileProjectGoalLinks, registerProjects, syncProjectsFromObjectiveChange,
  type ObjectiveSyncChange, type ObjectiveSyncRecord, type ObjectivesSyncPort, type ProjectTaskCounts,
} from './projects.ts'
export {
  TASK_KIND, assertNoTaskDependencyCycle, computeTaskBlocked, isActiveWorkTask, mergeWaveCompletedSteps, normalizeLegacyTaskActors,
  registerTasks, syncTaskSubtasksFromWave,
  type CallerOriginInfo, type RegisterTasksOptions, type ResolveCallerOriginPort, type ResolvePersonIdPort,
  type TaskSubtask, type WorkTaskActivityFields,
} from './tasks.ts'
export { MILESTONE_KIND, VIEW_KIND, BLOCK_ENTITY_KIND, registerMilestones, registerViews, registerBlocks } from './planning.ts'
export {
  RUN_KIND, buildTaskRunPrompt, cleanHumanTitle, healOpaqueRunAndBlockTitles, isOpaqueId, parseUuidPrefixedTitle,
  amendRunResult, receiveRunNote, registerRuns, settleRunsBySession, stopUnreadRun, sweepZombieRuns,
  syncRunAndBlockTitlesBySession,
  type LaunchTaskSessionPort, type OnRunStartedPort, type RegisterRunsOptions, type ResolveRunTitlePort,
  type TaskSessionLaunchRequest, type TaskSessionLaunchResult,
} from './runs.ts'
export {
  SCHEDULE_KIND, AUTOMATION_KIND, AutomationCompensationError, compensateAutomationEnabled, registerAutomations,
  type AutomationToggleEntry, type AutomationsServicePort,
} from './automations.ts'
export { ACCESS, Changes, adapterOf, applyPatch, entityOf, ownRow, spaceRows, undoPatch, type Access, type ListedAccess, type WorkDomain } from './kernel.ts'
export { DAY_MS, dayOf, freshId, opaqueId, slug } from './ids.ts'

/** Cordis plugin name. */
export const name = 'workspace-work'

/** Cordis injected services. */
export const inject = ['storageDomain', 'workspaceDomain']

/** Settings of the work area. */
export interface Config {
  /** Total token budget for a new agent action built from an owner and instruction. */
  automationTokenBudget: number
  /** Seconds between two looks for calendar runs whose time has come. */
  plannedRunCheckSeconds: number
  /** Minutes after its planned time during which a calendar run still starts, for example after the computer woke up. */
  plannedRunLateMinutes: number
}

/** Settings as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  automationTokenBudget: z.natural().min(1).default(65_536),
  plannedRunCheckSeconds: z.natural().min(1).max(3600).default(20),
  plannedRunLateMinutes: z.natural().min(1).max(1440).default(30),
})

interface LiveAgentPort {
  readonly id: string
  readonly status?: string
  followup?(message: {
    readonly id: string
    readonly role: 'user'
    readonly content: readonly { readonly type: 'text'; readonly text: string }[]
    readonly source: Readonly<Record<string, unknown>>
  }): void
}

interface AgentsServicePort {
  get?(sessionId: string): LiveAgentPort | undefined
  list?(): readonly LiveAgentPort[]
  create?(options: {
    readonly sessionId: string
    readonly meta?: { readonly cwd?: string }
  }): Promise<{ readonly agent?: LiveAgentPort } | LiveAgentPort | undefined>
  resume?(options: { readonly resumeSessionId: string }): Promise<{ readonly agent?: LiveAgentPort } | LiveAgentPort | undefined>
}

interface SessionControllerPort {
  create?(request: { readonly workspaceId?: string; readonly cwd?: string }): Promise<{ readonly sessionId?: string } | undefined>
  rename?(request: { readonly sessionId: string; readonly title: string }): Promise<unknown>
  forWork?(request: {
    readonly kind: 'task' | 'project'
    readonly ref: string
    readonly title?: string
    readonly workspaceId?: string
    readonly cwd?: string
    readonly keep?: string
  }): Promise<{ readonly sessionId: string; readonly created: boolean }>
  resolveAgent?(sessionId: string): Promise<{ readonly agent?: LiveAgentPort | undefined } | { readonly error?: unknown }>
}

interface SessionTitlePort {
  get?(session: unknown): { readonly title?: string } | undefined
  rename?(session: unknown, title: string): unknown
}

interface SessionProjectionsPort {
  stateOf?(session: unknown, key: 'title'): string | null | undefined
  stateOf?(session: unknown, key: 'agentTeam'): {
    readonly tasks?: readonly {
      readonly id?: string
      readonly subject?: string
      readonly status?: string
    }[]
  } | null | undefined
}

interface SessionsStorePort {
  get?(sessionId: string): unknown
}

interface ResidentThreadPort {
  readonly sessionId?: string
  readonly topicKey?: string
  readonly updatedAt?: number
}

interface ResidentsPort {
  get?(id: string): { readonly id?: string; readonly name?: string } | undefined
  list?(): readonly { readonly id?: string; readonly name?: string }[]
  threads?(id: string): readonly ResidentThreadPort[]
}

interface ResidentBindingsPort {
  boundResidentId?(sessionId: string): string | undefined
  registerSessionBinding?(sessionId: string, residentId: string): () => void
}

interface WorkspaceCommsPort {
  boundResidentId?(sessionId: string): string | undefined
}

interface WorkspaceRecordPort {
  readonly sessionIds?: readonly string[]
  readonly id?: string
  readonly workspaceId?: string
  readonly path?: string
  readonly cwd?: string
  attachSession?(sessionId: string): Promise<void>
}

interface WorkspaceRegistryPort {
  readonly archivedSessionIds?: readonly string[]
  get?(id: string): WorkspaceRecordPort | undefined
  list?(): readonly WorkspaceRecordPort[]
}

interface SpaceRegistryPort {
  getSpace?(spaceId: string): { readonly mountWorkspaceId?: string | null } | undefined
  getPrincipal?(id: string): { readonly id?: string; readonly displayName?: string } | undefined
  listMembers?(spaceId: string): readonly {
    readonly principalId?: string
    readonly displayName?: string
    readonly role?: string
  }[]
  hasLeftSpace?(spaceId: string, principalId: string): boolean
  isLocalOwnerPrincipal?(principalId: string): boolean
  getAccountScope?():
    | { readonly mode: 'unrestricted' }
    | { readonly mode: 'account'; readonly principalId: string }
    | { readonly mode: 'signed-out' }
}

interface ResolvedSpaceWorkspace {
  readonly cwd: string
  readonly workspaceId?: string
  readonly workspace?: WorkspaceRecordPort
}

/** The Host's per-turn changed-file summaries, when `workspaceChanges` is mounted. */
interface TurnChangesPort {
  summary(sessionId: string, seq: number): TurnChangesSummary | undefined
}

interface WorkSessionEventBus {
  on(event: 'session/event', listener: (session: { readonly id: string }, event: ResultSessionEvent) => void): () => void
  on(event: 'agent/disposed', listener: (payload: { readonly agent: { readonly id: string } }) => void): () => void
  on(event: 'agent/inbox/discarded', listener: (payload: { readonly message: { readonly source?: unknown } }) => void): () => void
  on(event: 'session/disposed', listener: (session: { readonly id: string }) => void): () => void
}

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Callers name the structural port read from the Host service.
function readOptionalObject<T extends object>(ctx: Context, key: string): T | undefined {
  const raw: unknown = ctx.get(key)
  return typeof raw === 'object' && raw !== null ? raw as T : undefined
}

function readAutomationsService(ctx: Context): AutomationsServicePort | undefined {
  const raw = readOptionalObject<Partial<AutomationsServicePort>>(ctx, 'automations')
  if (raw === undefined) return undefined
  if (typeof raw.list !== 'function' || typeof raw.create !== 'function' || typeof raw.onRun !== 'function') {
    return undefined
  }
  return raw as AutomationsServicePort
}

function sanitizeSpaceSegment(spaceId: string): string {
  const cleaned = spaceId.replace(/[^a-zA-Z0-9._-]+/gu, '_').replace(/^\.+|\.+$/gu, '')
  return cleaned.length > 0 ? cleaned : 'default'
}

/** The Workspace the Space mounts, with the mount id that named it; undefined when the Space mounts none the registry knows. */
function mountedWorkspaceOf(registry: WorkspaceRegistryPort | undefined, spaces: SpaceRegistryPort | undefined, spaceId: string) {
  const mountId = spaces?.getSpace?.(spaceId)?.mountWorkspaceId
  if (typeof mountId !== 'string' || mountId.trim() === '') return undefined
  const mounted = registry?.get?.(mountId) ?? registry?.list?.().find(item => workspaceRecordId(item) === mountId)
  return mounted === undefined ? undefined : { mounted, mountId }
}

interface SpaceRootPort {
  spaceOfSession?(sessionId: string): string | undefined
  starterOfSession?(sessionId: string): string | undefined
  noteSessionStarter?(spaceId: string, sessionId: string, principalId: string): Promise<void>
  canAutoMount?(): boolean
  peek?(spaceId: string): { readonly rootDir: string; readonly workspaceId?: string } | undefined
  resolveDirSync?(spaceId: string, options?: { readonly createIfMissing?: boolean }): string | undefined
  ensure?(spaceId: string): Promise<{ readonly rootDir: string; readonly workspaceId?: string }>
}

function resolveSpaceWorkspace(ctx: Context, spaceId: string): ResolvedSpaceWorkspace {
  const registry = readOptionalObject<WorkspaceRegistryPort>(ctx, 'workspaceRegistry')
  const spaceRoot = readOptionalObject<SpaceRootPort>(ctx, 'spaceRoot')
  const peeked = spaceRoot?.peek?.(spaceId)
  if (peeked !== undefined) {
    const workspace = peeked.workspaceId === undefined
      ? undefined
      : registry?.get?.(peeked.workspaceId) ?? registry?.list?.().find(item => workspaceRecordId(item) === peeked.workspaceId)
    return {
      cwd: peeked.rootDir,
      ...(peeked.workspaceId === undefined ? {} : { workspaceId: peeked.workspaceId }),
      ...(workspace === undefined ? {} : { workspace }),
    }
  }
  const spaces = readOptionalObject<SpaceRegistryPort>(ctx, 'spaceRegistry')
  const mount = mountedWorkspaceOf(registry, spaces, spaceId)
  const mountedPath = workspaceRecordPath(mount?.mounted)
  if (mount !== undefined && mountedPath !== undefined) {
    return { cwd: mountedPath, workspaceId: workspaceRecordId(mount.mounted) ?? mount.mountId, workspace: mount.mounted }
  }
  const first = registry?.list?.().find(item => workspaceRecordPath(item) !== undefined)
  const firstPath = workspaceRecordPath(first)
  if (first !== undefined && firstPath !== undefined) {
    const firstId = workspaceRecordId(first)
    return {
      cwd: firstPath,
      ...(firstId === undefined ? {} : { workspaceId: firstId }),
      workspace: first,
    }
  }
  const ensuredSync = spaceRoot?.resolveDirSync?.(spaceId, { createIfMissing: true })
  if (ensuredSync !== undefined) return { cwd: ensuredSync }
  const orsusHome = process.env['ORSUS_HOME']?.trim() || process.env['DSH_HOME']?.trim() || join(homedir(), '.orsus')
  const dir = join(orsusHome, 'workspaces', sanitizeSpaceSegment(spaceId))
  mkdirSync(dir, { recursive: true })
  return { cwd: dir }
}

/**
 * Resolve the host directory path for a Space's mounted or default Workspace, creating a fallback directory under
 * `ORSUS_HOME/workspaces` only when no Workspace is registered.
 * @param ctx - Host context.
 * @param spaceId - Space identity.
 * @returns absolute directory path for the Space.
 */
export function resolveSpaceWorkspaceDir(ctx: Context, spaceId: string): string {
  return resolveSpaceWorkspace(ctx, spaceId).cwd
}

function unwrapAgentHandle(handle: { readonly agent?: LiveAgentPort | undefined } | LiveAgentPort | undefined): LiveAgentPort | undefined {
  if (handle === undefined) return undefined
  if ('agent' in handle && handle.agent !== undefined) return handle.agent
  if ('id' in handle && typeof handle.id === 'string') return handle
  return undefined
}

function isSessionActivelyRunning(ctx: Context, sessionId: string | undefined): boolean {
  if (sessionId === undefined || sessionId.trim() === '') return false
  const agents = readOptionalObject<AgentsServicePort>(ctx, 'agents')
  const live = agents?.get?.(sessionId)
  return live !== undefined && live.status === 'running'
}

function resolveDisplayName(ctx: Context, id: string): string | undefined {
  const trimmed = id.trim()
  if (trimmed === '') return undefined
  const residents = readOptionalObject<ResidentsPort>(ctx, 'residents')
  const residentName = residents?.get?.(trimmed)?.name?.trim()
  if (residentName !== undefined && residentName !== '' && !isOpaqueId(residentName)) {
    return residentName
  }
  const spaces = readOptionalObject<SpaceRegistryPort>(ctx, 'spaceRegistry')
  const principalName = spaces?.getPrincipal?.(trimmed)?.displayName?.trim()
  if (principalName !== undefined && principalName !== '' && !isOpaqueId(principalName)) {
    return principalName
  }
  return undefined
}

function resolveSessionTitle(ctx: Context, spaceId: string, sessionId: string | undefined): string | undefined {
  const trimmedId = sessionId?.trim()
  if (trimmedId === undefined || trimmedId === '') return undefined
  const sessions = readOptionalObject<SessionsStorePort>(ctx, 'sessions')
  const liveSession = sessions?.get?.(trimmedId)
  if (liveSession !== undefined) {
    const sessionTitle = readOptionalObject<SessionTitlePort>(ctx, 'sessionTitle')
    const fromTitleService = cleanHumanTitle(sessionTitle?.get?.(liveSession)?.title)
    if (fromTitleService !== undefined) return fromTitleService
    const projections = readOptionalObject<SessionProjectionsPort>(ctx, 'sessionProjections')
    const projected = projections?.stateOf?.(liveSession, 'title')
    const fromProjection = cleanHumanTitle(typeof projected === 'string' ? projected : undefined)
    if (fromProjection !== undefined) return fromProjection
  }
  if (typeof ctx.workspaceDomain.query === 'function') {
    try {
      const viewer = { kind: 'agent' as const, id: 'system', spaceId }
      const page = ctx.workspaceDomain.query('session', {}, viewer)
      const match = page.items.find(item => item['id'] === trimmedId || item['sessionId'] === trimmedId)
      const rawTitle = match !== undefined && typeof match['title'] === 'string' ? match['title'] : undefined
      const fromDomain = cleanHumanTitle(rawTitle)
      if (fromDomain !== undefined) return fromDomain
    } catch (_error: unknown) {
      // The `session` kind may not be mounted in isolated Host configurations.
    }
  }
  return undefined
}

function createRunTitleResolver(ctx: Context): ResolveRunTitlePort {
  return (spaceId, agentId, task, sessionId, explicitTitle) => {
    const agentName = resolveDisplayName(ctx, agentId)
    const sessionTitle = resolveSessionTitle(ctx, spaceId, sessionId)
    if (explicitTitle !== undefined) {
      const trimmed = explicitTitle.trim()
      const prefixed = parseUuidPrefixedTitle(trimmed)
      if (prefixed !== undefined) {
        if (sessionTitle !== undefined) return sessionTitle
        const prefixName = resolveDisplayName(ctx, prefixed.id) ?? agentName
        const rest = prefixed.rest
        if (rest !== '' && !isOpaqueId(rest) && rest.toLowerCase() !== 'run') {
          if (prefixName !== undefined) return `${prefixName}: ${rest}`
          if (task !== undefined) return `${task.id}: ${task.title}`
          return rest
        }
        if (task !== undefined) return `${task.id}: ${task.title}`
        return `${prefixName ?? 'Agent'}: run`
      }
      if (trimmed !== '' && !isOpaqueId(trimmed)) return trimmed
    }
    if (sessionTitle !== undefined) return sessionTitle
    if (task !== undefined) return `${task.id}: ${task.title}`
    const displayAgent = agentName ?? (isOpaqueId(agentId) || agentId.trim() === '' ? 'Agent' : agentId.trim())
    return `${displayAgent}: run`
  }
}

function mayMemberUseSession(
  ctx: Context,
  spaceId: string,
  sessionId: string,
  memberId: string | undefined,
): boolean {
  const sessionRoot = readOptionalObject<SpaceRootPort>(ctx, 'spaceRoot')
  const space = sessionRoot?.spaceOfSession?.(sessionId)
  if (space !== undefined && space !== spaceId) return false
  if (memberId === undefined) return true
  const spaces = readOptionalObject<SpaceRegistryPort>(ctx, 'spaceRegistry')
  if (spaces?.hasLeftSpace?.(spaceId, memberId) === true) return false
  const starter = sessionRoot?.starterOfSession?.(sessionId)
  if (starter !== undefined) {
    if (starter === memberId) return true
    const starterLocal = starter === 'owner' || spaces?.isLocalOwnerPrincipal?.(starter) === true
    const memberLocal = memberId === 'owner' || spaces?.isLocalOwnerPrincipal?.(memberId) === true
    return starterLocal && memberLocal
  }
  if (spaces === undefined) return true
  const account = spaces.getAccountScope?.()
  if (account?.mode === 'signed-out') return false
  if (account?.mode === 'account') {
    if (memberId === account.principalId) return true
    if (memberId === 'owner') {
      return (spaces.listMembers?.(spaceId) ?? [])
        .some(member => member.principalId === account.principalId && member.role === 'owner')
    }
    return false
  }
  if (memberId === 'owner' || spaces.isLocalOwnerPrincipal?.(memberId) === true) return true
  const members = spaces.listMembers?.(spaceId) ?? []
  if (members.length === 0) return true
  if (members.some(member => member.principalId !== undefined && spaces.isLocalOwnerPrincipal?.(member.principalId) === true)) {
    return false
  }
  const owners = members.filter(member => member.role === 'owner')
  return owners.length === 1 && owners[0]?.principalId === memberId
}

function readLaunchTaskSession(ctx: Context): LaunchTaskSessionPort | undefined {
  const sessionController = readOptionalObject<SessionControllerPort>(ctx, 'sessionController')
  const agents = readOptionalObject<AgentsServicePort>(ctx, 'agents')
  const sessions = readOptionalObject<SessionsStorePort>(ctx, 'sessions')
  if (sessionController === undefined && agents === undefined && sessions === undefined) return undefined

  return async (request: TaskSessionLaunchRequest) => {
    const bindings = readOptionalObject<ResidentBindingsPort>(ctx, 'residentBindings')
    const comms = readOptionalObject<WorkspaceCommsPort>(ctx, 'workspaceComms')
    const sessionTitleText = request.task !== undefined
      ? request.task.title
      : request.project !== undefined
        ? request.project.name
        : request.title
    const sessionRoot = readOptionalObject<SpaceRootPort>(ctx, 'spaceRoot')
    // The member this run is for: an agent's run belongs to the member that agent works for.
    const runMember = request.actor?.kind === 'human' ? request.actor.id : request.actor?.forMember
    let sessionId = request.sessionId
    let liveAgent: LiveAgentPort | undefined
    /** Whether this member and agent may continue the Session: seen by them, in this Space, not another's. */
    const usable = async (id: string): Promise<boolean> => {
      const account = readOptionalObject<{
        sessionVisibleIds?(ids: readonly string[]): Promise<ReadonlySet<string>>
      }>(ctx, 'orsusAccount')
      const visible = await account?.sessionVisibleIds?.([id])
      const resident = comms?.boundResidentId?.(id)
      const bound = bindings?.boundResidentId?.(id)
      return !(visible?.has(id) === false
        || (resident !== undefined && resident !== request.agentId)
        || (bound !== undefined && bound !== request.agentId)
        || !mayMemberUseSession(ctx, request.spaceId, id, runMember))
    }
    const prepareRoot = async (): Promise<void> => {
      if (typeof sessionRoot?.ensure === 'function'
        && sessionRoot.canAutoMount?.() === true
        && sessionRoot.peek?.(request.spaceId)?.workspaceId === undefined) {
        try {
          await sessionRoot.ensure(request.spaceId)
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-work: spaceRoot.ensure failed for space ${request.spaceId}: ${String(error)}`)
          throw new WorkspaceActionInvalid({ key: 'run.agent-unavailable' })
        }
      }
    }

    // A task and a project each have one work Session; naming it here or from a page reaches the same one.
    const item = request.task !== undefined ? { kind: 'task' as const, ref: request.task.id }
      : request.project !== undefined ? { kind: 'project' as const, ref: request.project.id }
        : undefined
    const forWork = sessionController?.forWork?.bind(sessionController)
    let newWork = false
    if (item !== undefined && forWork !== undefined && (sessionId === undefined || request.continuing === true)) {
      await prepareRoot()
      const target = resolveSpaceWorkspace(ctx, request.spaceId)
      // Task and project ids repeat between Spaces, so the Space is part of the item's identity.
      const itemRef = JSON.stringify([request.spaceId, item.ref])
      const open = (ref: string, keep?: string) => forWork({
        kind: item.kind,
        ref,
        ...(sessionTitleText.trim() === '' ? {} : { title: sessionTitleText }),
        ...(target.workspaceId !== undefined ? { workspaceId: target.workspaceId } : { cwd: target.cwd }),
        ...(keep === undefined ? {} : { keep }),
      })
      try {
        let found = await open(itemRef, request.sessionId)
        // Another agent's or member's Session is never reused; theirs is kept apart under the same item.
        if (!found.created && (request.otherAgents?.includes(found.sessionId) === true || !await usable(found.sessionId))) {
          found = await open(JSON.stringify([
            itemRef, request.agentId, runMember ?? request.agentId, target.workspaceId ?? target.cwd,
          ]))
        }
        sessionId = found.sessionId
        newWork = found.created
      } catch (error: unknown) {
        ctx.logger.warn(`workspace-work: no work session for ${item.kind} ${item.ref}: ${String(error)}`)
        throw new WorkspaceActionInvalid({ key: 'run.agent-unavailable' })
      }
    }

    if (sessionId !== undefined && !newWork) {
      if (!await usable(sessionId)) {
        throw new WorkspaceActionInvalid({
          key: 'run.agent-unavailable',
          params: { detail: 'This conversation belongs to another member.' },
        })
      }
      liveAgent = agents?.get?.(sessionId)
      if (liveAgent === undefined && typeof sessionController?.resolveAgent === 'function') {
        try {
          const resolved = await sessionController.resolveAgent(sessionId)
          if ('agent' in resolved && resolved.agent !== undefined) liveAgent = resolved.agent
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-work: failed to resolve task session ${sessionId}: ${String(error)}`)
        }
      } else if (liveAgent === undefined && typeof agents?.resume === 'function') {
        try {
          liveAgent = unwrapAgentHandle(await agents.resume({ resumeSessionId: sessionId }))
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-work: failed to resume task session ${sessionId}: ${String(error)}`)
        }
      }
    } else if (sessionId !== undefined) {
      liveAgent = agents?.get?.(sessionId)
    } else {
      await prepareRoot()
      const target = resolveSpaceWorkspace(ctx, request.spaceId)
      if (typeof sessionController?.create === 'function') {
        try {
          const createRequest = target.workspaceId !== undefined
            ? { workspaceId: target.workspaceId }
            : { cwd: target.cwd }
          const created = await sessionController.create(createRequest)
          if (typeof created?.sessionId === 'string' && created.sessionId.trim() !== '') {
            sessionId = created.sessionId.trim()
            liveAgent = agents?.get?.(sessionId)
          }
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-work: sessionController.create failed: ${String(error)}`)
          throw new WorkspaceActionInvalid({ key: 'run.agent-unavailable' })
        }
        if (sessionId === undefined) throw new WorkspaceActionInvalid({ key: 'run.agent-unavailable' })
      }
      if (sessionId === undefined && typeof agents?.create === 'function') {
        const createdId = `ses-${randomUUID()}`
        try {
          const created = await agents.create({ sessionId: createdId, meta: { cwd: target.cwd } })
          liveAgent = unwrapAgentHandle(created) ?? agents.get?.(createdId)
          sessionId = liveAgent?.id ?? createdId
          if (target.workspace !== undefined && typeof target.workspace.attachSession === 'function') {
            try {
              await target.workspace.attachSession(sessionId)
            } catch (error: unknown) {
              ctx.logger.warn(`workspace-work: attachSession failed for session ${sessionId}: ${String(error)}`)
            }
          }
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-work: failed to create task session ${createdId}: ${String(error)}`)
          return undefined
        }
      }
    }

    if (sessionId === undefined) return undefined
    const fresh = newWork || request.sessionId === undefined && (item === undefined || forWork === undefined)
    if (request.continuing === true && !fresh && liveAgent?.followup === undefined) {
      throw new WorkspaceActionInvalid({ key: 'run.agent-unavailable' })
    }

    if (fresh && runMember !== undefined) {
      await sessionRoot?.noteSessionStarter?.(request.spaceId, sessionId, runMember)
    }
    const bindActor = request.actor ?? { kind: 'agent' as const, id: request.agentId, spaceId: request.spaceId }
    if (comms?.boundResidentId?.(sessionId) === undefined && ctx.workspaceDomain.listActions().includes('bindSessionAgent')) {
      try {
        const outcome = await ctx.workspaceDomain.act(
          'bindSessionAgent',
          { sessionId, agent: request.agentId, title: sessionTitleText },
          bindActor,
        )
        if (!outcome.ok) throw new WorkspaceActionInvalid({ key: 'run.agent-unavailable' })
      } catch (error: unknown) {
        ctx.logger.warn(`workspace-work: bindSessionAgent failed for session ${sessionId}: ${String(error)}`)
        throw error
      }
    }
    if (bindings?.boundResidentId?.(sessionId) === undefined) {
      bindings?.registerSessionBinding?.(sessionId, request.agentId)
    }

    if (fresh && sessionTitleText.trim() !== '') {
      if (typeof sessionController?.rename === 'function') {
        try {
          await sessionController.rename({ sessionId, title: sessionTitleText })
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-work: failed to rename task session ${sessionId}: ${String(error)}`)
        }
      } else {
        const sessionTitle = readOptionalObject<SessionTitlePort>(ctx, 'sessionTitle')
        const liveSession = sessions?.get?.(sessionId)
        if (liveSession !== undefined && typeof sessionTitle?.rename === 'function') {
          try {
            sessionTitle.rename(liveSession, sessionTitleText)
          } catch (error: unknown) {
            ctx.logger.warn(`workspace-work: failed to rename task session ${sessionId}: ${String(error)}`)
          }
        }
      }
    }

    const promptText = buildTaskRunPrompt(request)
    const dispatchAgent = liveAgent ?? agents?.get?.(sessionId)
    // A running Session already has its task prompt; only a member's note is queued behind its turn.
    const shouldDispatch = dispatchAgent !== undefined
      && typeof dispatchAgent.followup === 'function'
      && !(!fresh && dispatchAgent.status === 'running' && request.note === undefined)
    const dispatch = shouldDispatch
      ? () => {
        const message = Object.freeze({
          id: randomUUID(),
          role: 'user' as const,
          content: Object.freeze([Object.freeze({ type: 'text' as const, text: promptText })]),
          source: Object.freeze({
            kind: 'work',
            runId: request.runId,
            ...(request.task === undefined ? {} : { taskId: request.task.id }),
          }),
        })
        try {
          dispatchAgent.followup?.(message)
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-work: task prompt dispatch failed for session ${sessionId}: ${String(error)}`)
          if (request.note !== undefined) throw new WorkspaceActionInvalid({ key: 'run.note-undelivered' })
        }
      }
      : undefined

    const launchedTitle = resolveSessionTitle(ctx, request.spaceId, sessionId)
      ?? (fresh ? cleanHumanTitle(sessionTitleText) : undefined)

    return {
      sessionId,
      ...(launchedTitle === undefined ? {} : { title: launchedTitle }),
      ...(dispatch === undefined ? {} : { dispatch }),
    }
  }
}

function registeredSpaceWorkspaceDir(ctx: Context, spaceId: string): string | undefined {
  const spaceRoot = readOptionalObject<SpaceRootPort>(ctx, 'spaceRoot')
  const peeked = spaceRoot?.peek?.(spaceId)?.rootDir
  if (peeked !== undefined) return peeked
  const registry = readOptionalObject<WorkspaceRegistryPort>(ctx, 'workspaceRegistry')
  const spaces = readOptionalObject<SpaceRegistryPort>(ctx, 'spaceRegistry')
  const mountedPath = workspaceRecordPath(mountedWorkspaceOf(registry, spaces, spaceId)?.mounted)
  if (mountedPath !== undefined) return mountedPath
  return workspaceRecordPath(registry?.list?.().find(item => workspaceRecordPath(item) !== undefined))
}

function createCollabWorkNodeNotifier(ctx: Context): OnRunStartedPort {
  return async (run, task, actor) => {
    const coordinator = readOptionalObject<Partial<CollabCoordinatorService>>(ctx, 'collabCoordinator')
    if (typeof coordinator?.executeWorkNode !== 'function') return
    const workspaceDir = registeredSpaceWorkspaceDir(ctx, run.spaceId)
    const request: ExecuteWorkNodeRequest = {
      spaceId: run.spaceId,
      sourceKind: 'task',
      sourceId: run.task ?? run.id,
      sourceLabel: run.title,
      title: run.title,
      objective: task?.desc?.trim() || run.title,
      author: actor.kind === 'agent'
        ? { kind: 'agent', resident: actor.id }
        : { kind: 'human', principal: actor.id },
      assignees: [{ kind: 'agent', resident: run.agent }],
      leadAgentId: run.agent,
      ...(run.session === undefined ? {} : { threadId: run.session }),
      ...(run.project === undefined ? {} : { parentWorkNodeId: run.project }),
      ...(workspaceDir === undefined ? {} : { workspaceDir }),
    }
    try {
      await coordinator.executeWorkNode(request)
    } catch (error: unknown) {
      ctx.logger.warn(`workspace-work: collabCoordinator.executeWorkNode failed for run ${run.id}: ${String(error)}`)
    }
  }
}

function extractCompletedWaveSteps(
  ctx: Context,
  session: { readonly id: string },
  event: { readonly type: string; readonly data?: unknown },
): string[] {
  if (event.data === null || typeof event.data !== 'object') return []
  const data = event.data as Record<string, unknown>
  if (event.type === 'team/task') {
    const task = data['task']
    if (task === null || typeof task !== 'object') return []
    const rec = task as Record<string, unknown>
    if (rec['status'] !== 'completed' && rec['status'] !== 'done') return []
    const label = typeof rec['subject'] === 'string'
      ? rec['subject']
      : typeof rec['title'] === 'string'
        ? rec['title']
        : undefined
    return label === undefined ? [] : [label]
  }
  if (event.type === 'team/wave') {
    const wave = data['wave']
    if (wave === null || typeof wave !== 'object') return []
    const rec = wave as Record<string, unknown>
    const out: string[] = []
    if (Array.isArray(rec['completedSteps'])) {
      for (const item of rec['completedSteps']) {
        if (typeof item === 'string') out.push(item)
      }
    }
    if (Array.isArray(rec['steps'])) {
      for (const step of rec['steps']) {
        if (step === null || typeof step !== 'object') continue
        const s = step as Record<string, unknown>
        if (s['done'] === true || s['status'] === 'completed' || s['status'] === 'done') {
          const title = typeof s['title'] === 'string' ? s['title'] : typeof s['subject'] === 'string' ? s['subject'] : undefined
          if (title !== undefined) out.push(title)
        }
      }
    }
    if (rec['status'] === 'completed' && Array.isArray(rec['taskIds'])) {
      const ids = new Set(rec['taskIds'].filter((item): item is string => typeof item === 'string'))
      if (ids.size > 0) {
        const projections = readOptionalObject<SessionProjectionsPort>(ctx, 'sessionProjections')
        const sessions = readOptionalObject<SessionsStorePort>(ctx, 'sessions')
        const liveSession = sessions?.get?.(session.id) ?? session
        const teamState = projections?.stateOf?.(liveSession, 'agentTeam')
        for (const task of teamState?.tasks ?? []) {
          if (task.id !== undefined && ids.has(task.id) && task.status === 'completed' && typeof task.subject === 'string') {
            out.push(task.subject)
          }
        }
      }
    }
    return out
  }
  return []
}

const PERSON_URI_PREFIXES = ['orsus://person/', 'orsus://agent/', 'cantilune://person/', 'cantilune://agent/', 'dsh://person/', 'dsh://agent/'] as const

function stripPersonPrefix(raw: string): string {
  const trimmed = raw.trim()
  const lower = trimmed.toLowerCase()
  for (const prefix of PERSON_URI_PREFIXES) {
    if (lower.startsWith(prefix)) return trimmed.slice(prefix.length).trim()
  }
  return trimmed
}

function createPersonIdResolver(ctx: Context): ResolvePersonIdPort {
  return (spaceId, candidate) => {
    const clean = stripPersonPrefix(candidate)
    if (clean === '') return undefined
    const entries: { readonly id: string; readonly names: readonly string[] }[] = []
    const seenIds = new Set<string>()
    const addEntry = (id: string | undefined, names: readonly (string | undefined)[]): void => {
      const cleanId = id?.trim()
      if (cleanId === undefined || cleanId === '' || seenIds.has(cleanId)) return
      seenIds.add(cleanId)
      const validNames = names
        .map(n => n?.trim())
        .filter((n): n is string => n !== undefined && n !== '')
      entries.push({ id: cleanId, names: validNames })
    }
    if (typeof ctx.workspaceDomain.query === 'function') {
      try {
        const viewer = { kind: 'agent' as const, id: 'system', spaceId }
        const page = ctx.workspaceDomain.query('person', { limit: 500 }, viewer)
        for (const item of page.items) {
          addEntry(String(item.id), [
            typeof item['name'] === 'string' ? item['name'] : undefined,
            typeof item['handle'] === 'string' ? item['handle'] : undefined,
            typeof item['displayName'] === 'string' ? item['displayName'] : undefined,
          ])
        }
      } catch (_error: unknown) {
        // The `person` kind may not be mounted yet or in isolated Host tests.
      }
    }
    const residents = readOptionalObject<ResidentsPort>(ctx, 'residents')
    for (const resident of residents?.list?.() ?? []) {
      addEntry(resident.id, [resident.name])
    }
    const spaces = readOptionalObject<SpaceRegistryPort>(ctx, 'spaceRegistry')
    for (const member of spaces?.listMembers?.(spaceId) ?? []) {
      const principalName = member.principalId === undefined ? undefined : spaces?.getPrincipal?.(member.principalId)?.displayName
      addEntry(member.principalId, [member.displayName, principalName])
    }
    if (seenIds.has(clean)) return clean
    const exactCaseMatches = entries.filter(entry => entry.names.includes(clean))
    if (exactCaseMatches.length === 1 && exactCaseMatches[0] !== undefined) {
      return exactCaseMatches[0].id
    }
    const lower = clean.toLowerCase()
    const ciMatches = entries.filter(entry => entry.names.some(n => n.toLowerCase() === lower))
    if (ciMatches.length === 1 && ciMatches[0] !== undefined) {
      return ciMatches[0].id
    }
    return undefined
  }
}

function createCallerOriginResolver(
  ctx: Context,
  activeSessions: ReadonlySet<string>,
  turnSeqBySession: ReadonlyMap<string, number>,
): ResolveCallerOriginPort {
  return (actor) => {
    if (actor.kind !== 'agent') return undefined
    const residents = readOptionalObject<ResidentsPort>(ctx, 'residents')
    const agents = readOptionalObject<AgentsServicePort>(ctx, 'agents')
    const bindings = readOptionalObject<ResidentBindingsPort>(ctx, 'residentBindings')
    const comms = readOptionalObject<WorkspaceCommsPort>(ctx, 'workspaceComms')
    const threads = [...(residents?.threads?.(actor.id) ?? [])]
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))

    let chosenSessionId: string | undefined
    let chosenTopicKey: string | undefined

    for (const thread of threads) {
      const sid = thread.sessionId?.trim()
      if (sid === undefined || sid === '') continue
      if (activeSessions.has(sid) || agents?.get?.(sid)?.status === 'running') {
        chosenSessionId = sid
        chosenTopicKey = thread.topicKey
        break
      }
    }

    if (chosenSessionId === undefined) {
      for (const live of agents?.list?.() ?? []) {
        if (live.status !== 'running' && !activeSessions.has(live.id)) continue
        const bound = bindings?.boundResidentId?.(live.id) ?? comms?.boundResidentId?.(live.id)
        if (bound === actor.id) {
          chosenSessionId = live.id
          const matchingThread = threads.find(t => t.sessionId === live.id)
          chosenTopicKey = matchingThread?.topicKey
          break
        }
      }
    }

    if (chosenSessionId === undefined && threads.length > 0) {
      for (const sid of activeSessions) {
        const matchingThread = threads.find(t => t.sessionId === sid)
        if (matchingThread !== undefined) {
          chosenSessionId = sid
          chosenTopicKey = matchingThread.topicKey
          break
        }
      }
    }

    if (chosenSessionId === undefined) return undefined

    let originChannelId: string | undefined
    let originMessageId: string | undefined
    if (typeof chosenTopicKey === 'string' && chosenTopicKey.startsWith('chat:')) {
      const channelId = chosenTopicKey.slice('chat:'.length).trim()
      if (channelId !== '') {
        originChannelId = channelId
        if (typeof ctx.workspaceDomain.query === 'function') {
          try {
            const page = ctx.workspaceDomain.query('message', { where: { conv: channelId }, limit: 50 }, actor)
            const latest = [...page.items]
              .sort((a, b) => (typeof b['at'] === 'number' ? b['at'] : 0) - (typeof a['at'] === 'number' ? a['at'] : 0))[0]
            if (latest !== undefined && String(latest.id).trim() !== '') {
              originMessageId = String(latest.id)
            }
          } catch (_error: unknown) {
            // The `message` kind may not be mounted in isolated Host configurations.
          }
        }
      }
    }

    const turnSeq = turnSeqBySession.get(chosenSessionId)
    const origin: CallerOriginInfo = {
      sessionId: chosenSessionId,
      ...(turnSeq === undefined ? {} : { sessionTurnSeq: turnSeq }),
      ...(originChannelId === undefined ? {} : { originChannelId }),
      ...(originMessageId === undefined ? {} : { originMessageId }),
    }
    return origin
  }
}

interface SystemAlertPort {
  postSystemAlert?(alert: {
    readonly source: string
    readonly incidentId: string
    readonly to: readonly string[]
    readonly title: string
    readonly body: string
    readonly spaceId?: string
  }): Promise<unknown>
}

/** Tell the member who planned a calendar run that it did not start. */
async function alertPlannedRun(ctx: Context, { block, at, reason }: PlannedRunFailure): Promise<void> {
  ctx.logger.warn(`workspace-work: planned run ${block.id} did not start (${reason})`)
  if (block.by === undefined) return
  const time = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  await readOptionalObject<SystemAlertPort>(ctx, 'humanInbox')?.postSystemAlert?.({
    source: 'calendar',
    incidentId: `${block.spaceId}:${block.id}:${String(at)}:${reason}`,
    to: [block.by],
    title: block.title,
    body: workMessage(reason === 'missed' ? 'planned.missed' : 'planned.failed', { time }).en,
    spaceId: block.spaceId,
  })
}

/**
 * Open the work storage domain and register the work kinds and actions with the workspace domain.
 * @param ctx - Host context.
 * @param config - validated settings.
 * @returns after the domain opened and the registrations are in place.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const domain = await ctx.storageDomain.open(workDomainSpec, workDomainMigration)
  const now = (): number => systemClock.now().getTime()
  const resolveRunTitle = createRunTitleResolver(ctx)
  const notifyWorkNode = createCollabWorkNodeNotifier(ctx)
  const activeSessions = new Set<string>()
  const turnSeqBySession = new Map<string, number>()
  const resolvePersonId = createPersonIdResolver(ctx)
  const resolveCallerOrigin = createCallerOriginResolver(ctx, activeSessions, turnSeqBySession)
  await sweepZombieRuns(ctx.workspaceDomain, domain, sessionId => isSessionActivelyRunning(ctx, sessionId))
  const getAutomations = (): AutomationsServicePort | undefined => readAutomationsService(ctx)
  await healOpaqueRunAndBlockTitles(ctx.workspaceDomain, domain, resolveRunTitle, getAutomations)
  await normalizeLegacyTaskActors(ctx.workspaceDomain, domain, resolvePersonId)
  const initialObjectives = readOptionalObject<ObjectivesSyncPort>(ctx, 'objectives')
  if (initialObjectives !== undefined) {
    await reconcileProjectGoalLinks(ctx.workspaceDomain, domain, initialObjectives)
  }
  let closed = false
  let settleQueue: Promise<void> = Promise.resolve()
  const drafts = new RunResultDrafts()
  const changesOf = (sessionId: string, seq: number | undefined): TurnChangesSummary | undefined => seq === undefined
    ? undefined
    : readOptionalObject<TurnChangesPort>(ctx, 'workspaceChanges')?.summary(sessionId, seq)
  /** Rework runs whose note the Session's current turn received. */
  const notesRead = new Map<string, Set<string>>()
  const workRunOf = (source: unknown): string | undefined => {
    const origin = source as { readonly kind?: unknown; readonly runId?: unknown } | undefined
    return origin?.kind === 'work' && typeof origin.runId === 'string' ? origin.runId : undefined
  }
  const enqueueNoteChange = (change: typeof receiveRunNote, runId: string): void => {
    if (closed) return
    settleQueue = settleQueue.then(async () => {
      if (closed) return
      await change(ctx.workspaceDomain, domain, runId)
    }).catch((error: unknown) => {
      ctx.logger.warn(`workspace-work: rework note update failed for run ${runId}: ${String(error)}`)
    })
  }
  const takeNotesRead = (sessionId: string): ReadonlySet<string> => {
    const read = notesRead.get(sessionId) ?? new Set<string>()
    notesRead.delete(sessionId)
    return read
  }
  const enqueueSettle = (
    sessionId: string, nextStatus: 'done' | 'stopped', endedAt = now(), read?: ReadonlySet<string>,
  ): void => {
    const draft = drafts.take(sessionId)
    settleQueue = settleQueue.then(async () => {
      if (closed) return
      // Read inside the queue: the recorder stores a summary after its event's listeners have run.
      const result = draft === undefined ? undefined : runResultOf(draft, changesOf(sessionId, draft.changesSeq), endedAt)
      await settleRunsBySession(ctx.workspaceDomain, domain, sessionId, nextStatus, result, read)
    }).catch((error: unknown) => {
      ctx.logger.warn(`workspace-work: run settlement failed for session ${sessionId}: ${String(error)}`)
    })
  }
  const enqueueLateChanges = (sessionId: string, event: ResultSessionEvent): void => {
    const data = event.data as { readonly turn?: unknown } | undefined
    const turn = data?.turn
    if (closed || typeof turn !== 'number') return
    settleQueue = settleQueue.then(async () => {
      if (closed) return
      const changes = changesOf(sessionId, event.seq)
      if (changes === undefined) return
      await amendRunResult(ctx.workspaceDomain, domain, sessionId, turn, stored => withLateChanges(stored, changes))
    }).catch((error: unknown) => {
      ctx.logger.warn(`workspace-work: late change summary failed for session ${sessionId}: ${String(error)}`)
    })
  }
  const enqueueTitleSync = (sessionId: string, nextTitle: string): void => {
    if (closed) return
    settleQueue = settleQueue.then(async () => {
      if (closed) return
      await syncRunAndBlockTitlesBySession(ctx.workspaceDomain, domain, sessionId, nextTitle)
    }).catch((error: unknown) => {
      ctx.logger.warn(`workspace-work: session title sync failed for session ${sessionId}: ${String(error)}`)
    })
  }
  const enqueueWaveSubtaskSync = (
    sessionId: string,
    completedSteps: readonly string[],
    taskId?: string,
    spaceId?: string,
  ): void => {
    if (closed || completedSteps.length === 0) return
    settleQueue = settleQueue.then(async () => {
      if (closed) return
      await syncTaskSubtasksFromWave(ctx.workspaceDomain, domain, sessionId, completedSteps, taskId, spaceId)
    }).catch((error: unknown) => {
      ctx.logger.warn(`workspace-work: wave subtask sync failed for session ${sessionId}: ${String(error)}`)
    })
  }
  const enqueueObjectiveProjectSync = (change: ObjectiveSyncChange, objectives: ObjectivesSyncPort): void => {
    if (closed) return
    settleQueue = settleQueue.then(async () => {
      if (closed) return
      await syncProjectsFromObjectiveChange(ctx.workspaceDomain, domain, change, objectives)
    }).catch((error: unknown) => {
      ctx.logger.warn(`workspace-work: objective project sync failed: ${String(error)}`)
    })
  }
  const enqueueStartupReconcile = (task: () => Promise<unknown>, label: string): void => {
    if (closed) return
    settleQueue = settleQueue.then(async () => {
      if (closed) return
      await task()
    }).catch((error: unknown) => {
      ctx.logger.warn(`workspace-work: ${label} failed: ${String(error)}`)
    })
  }
  const bus = ctx as Context & WorkSessionEventBus
  const taskOptions: RegisterTasksOptions = { resolveCallerOrigin, resolvePersonId }
  const runOptions: RegisterRunsOptions = {
    resolveCallerOrigin, resolvePersonId,
    sessionLocation(spaceId) {
      const location = resolveSpaceWorkspace(ctx, spaceId)
      return JSON.stringify([location.workspaceId, location.cwd])
    },
    canContinue(session, agent, spaceId, actor) {
      const registry = readOptionalObject<WorkspaceRegistryPort>(ctx, 'workspaceRegistry')
      const comms = readOptionalObject<WorkspaceCommsPort>(ctx, 'workspaceComms')
      const bindings = readOptionalObject<ResidentBindingsPort>(ctx, 'residentBindings')
      const memberId = actor === undefined ? undefined : (actor.kind === 'human' ? actor.id : actor.forMember)
      return registry?.archivedSessionIds?.includes(session) !== true
        && resolveSpaceWorkspace(ctx, spaceId).workspace?.sessionIds?.includes(session) !== false
        && (comms?.boundResidentId === undefined || comms.boundResidentId(session) === agent)
        && (bindings?.boundResidentId?.(session) ?? agent) === agent
        && mayMemberUseSession(ctx, spaceId, session, memberId)
    },
    canUseSession(session, actor) {
      const memberId = actor.kind === 'human' ? actor.id : actor.forMember
      return mayMemberUseSession(ctx, actor.spaceId, session, memberId)
    },
  }
  const onSessionEvent = (session: { readonly id: string }, event: ResultSessionEvent): void => {
    const sessionId = session.id
    drafts.observe(sessionId, event)
    if (event.type === 'workspace/changes' && !activeSessions.has(sessionId)) {
      enqueueLateChanges(sessionId, event)
      return
    }
    if (event.type === 'turn/start') {
      activeSessions.add(sessionId)
      const data = event.data as { readonly seq?: unknown; readonly turnSeq?: unknown } | undefined
      const explicitSeq = typeof data?.turnSeq === 'number'
        ? data.turnSeq
        : typeof data?.seq === 'number'
          ? data.seq
          : undefined
      turnSeqBySession.set(sessionId, explicitSeq ?? (turnSeqBySession.get(sessionId) ?? 0) + 1)
      return
    }
    if (event.type === 'user/message') {
      const runId = workRunOf((event.data as { readonly source?: unknown } | undefined)?.source)
      if (runId === undefined) return
      notesRead.set(sessionId, (notesRead.get(sessionId) ?? new Set()).add(runId))
      enqueueNoteChange(receiveRunNote, runId)
      return
    }
    if (event.type === 'session/title') {
      const data = event.data as { readonly title?: unknown } | undefined
      if (typeof data?.title === 'string') {
        enqueueTitleSync(sessionId, data.title)
      }
      return
    }
    if (event.type === 'team/task' || event.type === 'team/wave') {
      const steps = extractCompletedWaveSteps(ctx, { id: sessionId }, event)
      if (steps.length > 0) enqueueWaveSubtaskSync(sessionId, steps)
      return
    }
    if (event.type === 'turn/end') {
      activeSessions.delete(sessionId)
      const data = event.data as { readonly reason?: { readonly kind?: string } } | undefined
      const reasonKind = data?.reason?.kind
      const stopped = reasonKind === 'error'
        || reasonKind === 'aborted'
        || reasonKind === 'interrupted'
        || reasonKind === 'canceled'
        || reasonKind === 'cancelled'
      enqueueSettle(sessionId, stopped ? 'stopped' : 'done', event.time ?? now(), takeNotesRead(sessionId))
      return
    }
    if (event.type === 'turn/error' || event.type === 'turn/abort' || event.type === 'session/stopped') {
      activeSessions.delete(sessionId)
      const read = takeNotesRead(sessionId)
      enqueueSettle(sessionId, 'stopped', now(), event.type === 'session/stopped' ? undefined : read)
    }
  }
  ctx.effect(function* () {
    yield () => {
      closed = true
      drafts.clear()
      activeSessions.clear()
      turnSeqBySession.clear()
      return settleQueue.then(() => domain.close())
    }
    yield registerProjects(
      ctx.workspaceDomain,
      domain,
      () => localDayOf(now()),
      now,
      () => readOptionalObject<ObjectivesSyncPort>(ctx, 'objectives'),
      getAutomations,
      pageId => readOptionalObject<{ recordSnapshot?(id: string): { readonly spaceId?: string } | undefined }>(ctx, 'spaceRegistry')
        ?.recordSnapshot?.(pageId)?.spaceId,
    )
    yield registerTasks(ctx.workspaceDomain, domain, now, taskOptions)
    yield registerMilestones(ctx.workspaceDomain, domain)
    yield registerViews(ctx.workspaceDomain, domain)
    yield registerBlocks(ctx.workspaceDomain, domain, resolveRunTitle, getAutomations)
    yield registerRuns(ctx.workspaceDomain, domain, now, () => readLaunchTaskSession(ctx), resolveRunTitle, notifyWorkNode, runOptions)
    yield registerAutomations(ctx.workspaceDomain, domain, now, getAutomations, resolveRunTitle, config.automationTokenBudget)
    yield startPlannedRuns(ctx.workspaceDomain, domain, systemClock, {
      checkSeconds: config.plannedRunCheckSeconds,
      lateStartMinutes: config.plannedRunLateMinutes,
      onFailure: failure => alertPlannedRun(ctx, failure),
      report: (error) => { ctx.logger.error(error) },
    })
    yield bus.on('session/event', onSessionEvent)
    yield bus.on('agent/disposed', ({ agent }) => {
      activeSessions.delete(agent.id)
      enqueueSettle(agent.id, 'stopped')
    })
    yield bus.on('agent/inbox/discarded', ({ message }) => {
      const runId = workRunOf(message.source)
      if (runId !== undefined) enqueueNoteChange(stopUnreadRun, runId)
    })
    yield bus.on('session/disposed', (session) => {
      activeSessions.delete(session.id)
      enqueueSettle(session.id, 'stopped')
    })
  }, 'workspace-work')
  ctx.inject(['automations'], (scope) => {
    const engine = readOptionalObject<Partial<TaskEventEngine>>(scope, 'automations')
    const { attachRecords, ingest } = engine ?? {}
    if (engine !== undefined && attachRecords !== undefined && ingest !== undefined) {
      scope.effect(() => connectTasksToAutomations(
        domain, { attachRecords: source => attachRecords.call(engine, source), ingest: event => ingest.call(engine, event) },
        listener => scope.on('workspace/changed', listener), now, (error) => { ctx.logger.error(error) },
      ), 'workspace-work: task events of automations')
    }
    enqueueStartupReconcile(() => healOpaqueRunAndBlockTitles(ctx.workspaceDomain, domain, resolveRunTitle, getAutomations), 'automation rule title healing')
  })
  ctx.inject(['residents'], () => {
    enqueueStartupReconcile(() => normalizeLegacyTaskActors(ctx.workspaceDomain, domain, resolvePersonId), 'legacy task actor normalization')
  })
  ctx.inject(['objectives'], (scope) => {
    const objectives = readOptionalObject<ObjectivesSyncPort>(scope, 'objectives')
    if (objectives === undefined) return
    enqueueStartupReconcile(() => reconcileProjectGoalLinks(ctx.workspaceDomain, domain, objectives), 'project goal link reconciliation')
    if (typeof objectives.onChange !== 'function') return
    scope.effect(() => objectives.onChange?.((change) => {
      enqueueObjectiveProjectSync(change, objectives)
    }) ?? (() => {}), 'workspace-work: objective-project-sync')
  })
  ctx.inject(['collabCoordinator'], (scope) => {
    const coordinator = readOptionalObject<Partial<CollabCoordinatorService>>(scope, 'collabCoordinator')
    if (coordinator === undefined || typeof coordinator.onWaveChange !== 'function') return
    const onWaveChange = coordinator.onWaveChange
    scope.effect(() => onWaveChange.call(coordinator, (wave) => {
      if (closed) return
      const completedSteps = wave.steps
        .filter(step => step.status === 'done')
        .map(step => step.title)
      if (completedSteps.length === 0) return
      const targetTaskId = wave.sourceKind === 'task' ? wave.sourceId : undefined
      enqueueWaveSubtaskSync(wave.threadId, completedSteps, targetTaskId, wave.spaceId)
    }), 'workspace-work: collab-wave-subs')
  })
}
