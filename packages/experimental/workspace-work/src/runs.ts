/**
 * The `run` entity kind and its `startRun`, `updateRun`, `stopRun`, and `resumeRun` actions.
 * @module @moonweaveai/orsus-experimental-workspace-work/runs
 */

import {
  EntityId, WorkspaceActionInvalid,
  type EntitySummary, type KindDescriptor, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedKey } from '@moonweaveai/orsus-storage-domain'
import { dayOf, opaqueId } from './ids.ts'
import { ACCESS, Changes, adapterOf, applyPatch, entityOf, ownRow, spaceRows, undoPatch, type WorkDomain } from './kernel.ts'
import { RUN_STATUS, type AutomationRecord, type BlockRecord, type ProjectRecord, type RunRecord, type ScheduleRecord, type TaskRecord } from './schema.ts'
import type { ResolveCallerOriginPort, ResolvePersonIdPort } from './tasks.ts'

/** Kind name of agent runs. */
export const RUN_KIND = 'run'

/** Parameters delivered to the host task-session launcher when a run starts. */
export interface TaskSessionLaunchRequest {
  readonly spaceId: string
  readonly runId: string
  readonly agentId: string
  readonly title: string
  readonly actor?: WorkspaceActor | undefined
  readonly sessionId?: string | undefined
  readonly task?: TaskRecord | undefined
  readonly project?: ProjectRecord | undefined
}

/** Session identity returned by the host task-session launcher. */
export interface TaskSessionLaunchResult {
  readonly sessionId: string
  /** Optional human-readable Session title resolved or applied during launch. */
  readonly title?: string | undefined
  /** Optional prompt dispatch callback invoked once the run row commits durably. */
  readonly dispatch?: (() => void) | undefined
}

/** Optional host port that creates or resumes a durable agent Session, binds it, and dispatches the task prompt. */
export type LaunchTaskSessionPort = (request: TaskSessionLaunchRequest) => Promise<TaskSessionLaunchResult | undefined>

/** Optional host port that resolves a human-readable title for a run and its calendar block. */
export type ResolveRunTitlePort = (
  spaceId: string,
  agentId: string,
  task: TaskRecord | undefined,
  sessionId: string | undefined,
  explicitTitle: string | undefined,
) => string | undefined

/** Optional host hook notified after `startRun` durably commits a run record. */
export type OnRunStartedPort = (
  run: RunRecord,
  task: TaskRecord | undefined,
  actor: WorkspaceActor,
) => Promise<void> | void

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const OPAQUE_ID_RE = /^(?:ses|session|run)[-_][a-z0-9][a-z0-9_-]*$/i
const LEADING_UUID_PREFIX_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*:\s*(.*)$/i
const GENERIC_SESSION_TITLES = new Set(['新会话', 'new session'])

/**
 * Detect whether a string is a raw opaque identifier (UUID, `run_*`/`run-*`, or generated session id) rather than a
 * human-readable title.
 * @param value - candidate string.
 * @returns true when the trimmed value matches a UUID, `run_*`/`run-*`, `ses-*`/`ses_*`, or `session-*` identifier.
 */
export function isOpaqueId(value: string): boolean {
  const trimmed = value.trim()
  return trimmed !== '' && (UUID_RE.test(trimmed) || OPAQUE_ID_RE.test(trimmed))
}

/**
 * Parse a leading `${uuid}: <rest>` prefix from a run or block title.
 * @param title - raw title text.
 * @returns the leading UUID and remaining text, or undefined when the title does not carry a UUID prefix.
 */
export function parseUuidPrefixedTitle(title: string): { readonly id: string; readonly rest: string } | undefined {
  const match = LEADING_UUID_PREFIX_RE.exec(title.trim())
  if (match === null) return undefined
  return { id: match[1] as string, rest: (match[2] ?? '').trim() }
}

/**
 * Normalize a candidate Session title, rejecting empty strings, opaque identifiers, UUID-prefixed strings, and generic
 * placeholder labels (`新会话`, `New session`).
 * @param value - candidate title text.
 * @returns clean human-readable title, or undefined when unsuitable.
 */
export function cleanHumanTitle(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === '' || isOpaqueId(trimmed) || parseUuidPrefixedTitle(trimmed) !== undefined) return undefined
  if (GENERIC_SESSION_TITLES.has(trimmed.toLowerCase())) return undefined
  return trimmed
}

function isGenericRunTitle(title: string): boolean {
  const trimmed = title.trim()
  if (trimmed === '' || isOpaqueId(trimmed) || parseUuidPrefixedTitle(trimmed) !== undefined) return true
  const lower = trimmed.toLowerCase()
  return lower === 'run' || lower.endsWith(': run') || GENERIC_SESSION_TITLES.has(lower)
}

function needsTitleHealing(title: string): boolean {
  const trimmed = title.trim()
  return trimmed === '' || isOpaqueId(trimmed) || parseUuidPrefixedTitle(trimmed) !== undefined
}

function fallbackRunTitle(
  agentId: string,
  task: TaskRecord | undefined,
  explicitTitle: string | undefined,
): string {
  if (explicitTitle !== undefined) {
    const trimmed = explicitTitle.trim()
    const prefixed = parseUuidPrefixedTitle(trimmed)
    if (prefixed !== undefined) {
      if (task !== undefined) return `${task.id}: ${task.title}`
      if (prefixed.rest !== '' && !isOpaqueId(prefixed.rest) && prefixed.rest.toLowerCase() !== 'run') return prefixed.rest
      return 'Agent: run'
    }
    if (trimmed !== '' && !isOpaqueId(trimmed)) return trimmed
  }
  if (task !== undefined) return `${task.id}: ${task.title}`
  const label = isOpaqueId(agentId) || agentId.trim() === '' ? 'Agent' : agentId.trim()
  return `${label}: run`
}

function runStatusTone(status: unknown): EntitySummary['statusTone'] {
  if (status === 'done') return 'success'
  if (status === 'running') return 'info'
  if (status === 'stopped' || status === 'planned') return 'neutral'
  return undefined
}

function summarizeRun(entity: WorkspaceEntity): EntitySummary {
  const title = typeof entity['title'] === 'string' && entity['title'].trim() !== ''
    ? entity['title'].trim()
    : 'Agent run'
  const status = typeof entity['status'] === 'string' ? entity['status'] : undefined
  const statusTone = runStatusTone(status)
  return {
    title,
    ...(status === undefined ? {} : { badge: status }),
    icon: RUN_KIND,
    ...(statusTone === undefined ? {} : { statusTone }),
    href: `orsus://${RUN_KIND}/${String(entity.id)}`,
  }
}

/**
 * Format the structured task execution prompt dispatched into a live agent Session.
 * @param request - task, project, and run metadata.
 * @returns non-empty markdown prompt text for the agent.
 */
export function buildTaskRunPrompt(request: TaskSessionLaunchRequest): string {
  const lines: string[] = [
    request.task !== undefined ? `Task ${request.task.id}: ${request.task.title}` : request.title,
    `Run ID: ${request.runId}`,
  ]
  if (request.task !== undefined) {
    lines.push(`Task ID: ${request.task.id}`, `Status: ${request.task.status}`)
  }
  if (request.project !== undefined) {
    lines.push(`Project: ${request.project.name} (${request.project.id})`)
    if (request.project.description !== undefined && request.project.description.trim() !== '') {
      lines.push(`Project Context: ${request.project.description.trim()}`)
    }
  }
  if (request.task?.desc !== undefined && request.task.desc.trim() !== '') {
    lines.push('', 'Description:', request.task.desc.trim())
  }
  if (request.task?.subs !== undefined && request.task.subs.length > 0) {
    lines.push('', 'Subtasks:')
    for (const [index, sub] of request.task.subs.entries()) {
      lines.push(`${index + 1}. [${sub.done ? 'x' : ' '}] ${sub.title}`)
    }
  }
  lines.push(
    '',
    'Please execute this task thoroughly. Use workspace tools (`workspace_list`, `workspace_get`, `workspace_act`) to update subtasks, post progress comments, and update the task status when finished.',
  )
  return lines.join('\n')
}

/** Optional extra host ports for {@link registerRuns}. */
export interface RegisterRunsOptions {
  /** Resolve the caller's active session or Comms origin when `startRun` omits `session`. */
  readonly resolveCallerOrigin?: ResolveCallerOriginPort | undefined
  /** Resolve a person/resident display name in `agent` to its canonical id. */
  readonly resolvePersonId?: ResolvePersonIdPort | undefined
}

/**
 * Register the `run` kind and its `startRun`, `updateRun`, `stopRun`, and `resumeRun` actions.
 * @param workspace - workspace domain service.
 * @param domain - open work storage domain.
 * @param now - clock in epoch milliseconds.
 * @param getLaunchTaskSession - optional host port getter to provision and dispatch live agent Sessions.
 * @param resolveRunTitle - optional host port resolving human-readable run and block titles.
 * @param onRunStarted - optional host hook notified after a run record commits durably.
 * @param options - optional caller origin and person id resolvers.
 * @returns one disposer that removes every registration.
 */
export function registerRuns(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  now: () => number,
  getLaunchTaskSession?: () => LaunchTaskSessionPort | undefined,
  resolveRunTitle?: ResolveRunTitlePort,
  onRunStarted?: OnRunStartedPort,
  options?: RegisterRunsOptions,
): () => void {
  const resolveCallerOrigin = options?.resolveCallerOrigin
  const resolvePersonId = options?.resolvePersonId
  const sk = workspace.schemaKit
  const idStr = sk.string({ min: 1, max: 120 })
  const runIdField = sk.entityRef(RUN_KIND, { aliases: ['runId'] })
  const titleField = sk.string({ trim: true, min: 1, max: 200, aliases: ['name'] })
  const sessionField = sk.string({ min: 1, max: 120, aliases: ['sessionId'] })
  const statusField = sk.enum(RUN_STATUS)

  const startRunInput = sk.object({
    id: sk.optional(idStr),
    agent: sk.optional(sk.string({ min: 1, max: 120, aliases: ['agentId', 'resident'] })),
    task: sk.optional(sk.entityRef('task', { aliases: ['taskId'] })),
    project: sk.optional(sk.entityRef('project', { aliases: ['projectId'] })),
    session: sk.optional(sessionField),
    title: sk.optional(titleField),
    day: sk.optional(sk.utcDay()),
    start: sk.optional(sk.number()),
    dur: sk.optional(sk.number({ min: 1 })),
  }, { description: 'Start an agent run for a task, project, or ad-hoc goal.' })

  const updateRunInput = sk.patchEnvelope(
    { id: runIdField },
    {
      session: sk.optional(sk.nullable(sessionField)),
      status: sk.optional(statusField),
      title: sk.optional(titleField),
    },
    { description: 'Update status, title, or bound session on an agent run.' },
  )

  const stopRunInput = sk.object({ id: runIdField }, { description: 'Stop an active agent run.' })
  const resumeRunInput = sk.object({
    id: runIdField,
    status: statusField,
    blocks: sk.array(sk.entityRef('block')),
  }, { description: 'Restore a stopped agent run and its running calendar blocks.' })

  const runLock = (input: { readonly id: string }, actor: WorkspaceActor) => [`run:${actor.spaceId}:${input.id}`]

  const descriptor: KindDescriptor = {
    summary: 'Agent execution run linked to a task, project, or session.',
    searchableFields: ['title', 'status', 'agent', 'task', 'project'],
    summarize: summarizeRun,
  }

  const disposers = [
    workspace.registerKind(RUN_KIND, adapterOf(domain, ACCESS.run, () => true, descriptor)),
    workspace.registerAction('startRun', {
      authority: 'routine',
      kind: RUN_KIND,
      area: 'work',
      summary: 'Start an agent run for a task, project, or ad-hoc goal.',
      input: startRunInput,
      plan(input, actor) {
        const task = input.task === undefined ? undefined : ownRow(domain, ACCESS.task, input.task, actor, 'task.not-found')
        const rawAgent = input.agent ?? task?.assignee ?? actor.id
        const resolvedAgent = resolvePersonId?.(actor.spaceId, rawAgent)?.trim()
        const agent = resolvedAgent !== undefined && resolvedAgent !== '' ? resolvedAgent : rawAgent
        const project = input.project ?? task?.project
        const inferredOrigin = resolveCallerOrigin?.(actor)
        const hasExplicitTitle = input.title !== undefined
          && !isOpaqueId(input.title)
          && parseUuidPrefixedTitle(input.title) === undefined
        const title = resolveRunTitle?.(actor.spaceId, agent, task, input.session ?? inferredOrigin?.sessionId, input.title)
          ?? fallbackRunTitle(agent, task, input.title)
        const runId = input.id ?? opaqueId('run')
        const startedAt = now()
        return {
          target: { kind: RUN_KIND, id: EntityId(runId), label: title },
          text: { key: 'run.started', params: { title } },
          async apply() {
            const projectRow = project === undefined ? undefined : ACCESS.project.get(domain, actor.spaceId, project)
            let sessionId = input.session
            let finalTitle = title
            let launched: TaskSessionLaunchResult | undefined
            const launcher = getLaunchTaskSession?.()
            if (launcher !== undefined) {
              launched = await launcher({
                spaceId: actor.spaceId,
                runId,
                agentId: agent,
                title,
                actor,
                ...(sessionId === undefined ? {} : { sessionId }),
                ...(task === undefined ? {} : { task }),
                ...(projectRow === undefined ? {} : { project: projectRow }),
              })
              if (sessionId === undefined && launched?.sessionId !== undefined && launched.sessionId.trim() !== '') {
                sessionId = launched.sessionId.trim()
              }
              const launchedTitle = cleanHumanTitle(launched?.title)
              if (launchedTitle !== undefined && (!hasExplicitTitle || isGenericRunTitle(finalTitle))) {
                finalTitle = launchedTitle
              } else if (sessionId !== undefined && sessionId !== input.session && (!hasExplicitTitle || isGenericRunTitle(finalTitle))) {
                const resolvedAfterLaunch = cleanHumanTitle(resolveRunTitle?.(actor.spaceId, agent, task, sessionId, input.title))
                if (resolvedAfterLaunch !== undefined) finalTitle = resolvedAfterLaunch
              }
            } else if (sessionId === undefined && inferredOrigin?.sessionId !== undefined) {
              sessionId = inferredOrigin.sessionId
            }
            const run: RunRecord = {
              id: runId,
              spaceId: actor.spaceId,
              agent,
              title: finalTitle,
              status: 'running',
              startedAt,
              rev: 1,
              ...(task === undefined ? {} : { task: task.id }),
              ...(project === undefined ? {} : { project }),
              ...(sessionId === undefined ? {} : { session: sessionId }),
            }
            const block: BlockRecord = {
              id: opaqueId('b'),
              spaceId: actor.spaceId,
              title: finalTitle,
              day: dayOf(startedAt),
              from: 11,
              to: 12,
              who: agent,
              kind: 'run',
              state: 'running',
              by: actor.id,
              run: runId,
              rev: 1,
              ...(task === undefined ? {} : { task: task.id }),
              ...(project === undefined ? {} : { project }),
              ...(sessionId === undefined ? {} : { session: sessionId }),
            }
            const changes = new Changes(domain)
              .put(RUN_KIND, ACCESS.run, undefined, run)
              .put('block', ACCESS.block, undefined, block)
            if (task !== undefined && (sessionId !== undefined || inferredOrigin !== undefined)) {
              const latestTask = ACCESS.task.get(domain, actor.spaceId, task.id)
              if (latestTask !== undefined && latestTask.spaceId === actor.spaceId) {
                const nextSessionId = sessionId ?? latestTask.sessionId
                const nextTurnSeq = nextSessionId !== undefined && nextSessionId === inferredOrigin?.sessionId
                  ? (inferredOrigin.sessionTurnSeq ?? latestTask.sessionTurnSeq)
                  : latestTask.sessionTurnSeq
                const nextOriginChannelId = latestTask.originChannelId ?? inferredOrigin?.originChannelId
                const nextOriginMessageId = latestTask.originMessageId
                  ?? (nextOriginChannelId !== undefined && nextOriginChannelId === inferredOrigin?.originChannelId
                    ? inferredOrigin.originMessageId
                    : undefined)
                const taskChanged = nextSessionId !== latestTask.sessionId
                  || nextTurnSeq !== latestTask.sessionTurnSeq
                  || nextOriginChannelId !== latestTask.originChannelId
                  || nextOriginMessageId !== latestTask.originMessageId
                if (taskChanged) {
                  changes.put('task', ACCESS.task, latestTask, {
                    ...latestTask,
                    ...(nextSessionId === undefined ? {} : { sessionId: nextSessionId }),
                    ...(nextTurnSeq === undefined ? {} : { sessionTurnSeq: nextTurnSeq }),
                    ...(nextOriginChannelId === undefined ? {} : { originChannelId: nextOriginChannelId }),
                    ...(nextOriginMessageId === undefined ? {} : { originMessageId: nextOriginMessageId }),
                    lastBy: actor.id,
                    rev: latestTask.rev + 1,
                  })
                }
              }
            }
            const outcome = await changes.apply(entityOf(run))
            if (onRunStarted !== undefined) {
              await onRunStarted(run, task, actor)
            }
            const dispatch = launched?.dispatch
            if (dispatch !== undefined) {
              queueMicrotask(() => { dispatch() })
            }
            return outcome
          },
          inverse: () => ({ action: 'stopRun', input: { id: runId } }),
        }
      },
    }),
    workspace.registerAction('updateRun', {
      authority: 'routine',
      kind: RUN_KIND,
      area: 'work',
      summary: 'Update status, title, or bound session on an agent run.',
      lockKeys: runLock,
      input: updateRunInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.run, input.id, actor, 'run.not-found')
        const taskRow = before.task === undefined ? undefined : ACCESS.task.get(domain, actor.spaceId, before.task)
        const rawPatchTitle = input.patch.title
        const nextSession = input.patch.session !== undefined
          ? (input.patch.session ?? undefined)
          : before.session
        const sanitizedTitle = rawPatchTitle === undefined
          ? undefined
          : (cleanHumanTitle(rawPatchTitle)
            ?? resolveRunTitle?.(actor.spaceId, before.agent, taskRow, nextSession, rawPatchTitle)
            ?? fallbackRunTitle(before.agent, taskRow, rawPatchTitle))
        const patch = {
          ...input.patch,
          ...(sanitizedTitle === undefined ? {} : { title: sanitizedTitle }),
        }
        const after: RunRecord = { ...applyPatch(before, patch), rev: before.rev + 1 }
        const blocks = spaceRows(domain, ACCESS.block, actor).filter(block => block.run === before.id)
        return {
          target: { kind: RUN_KIND, id: EntityId(before.id), label: after.title },
          text: { key: 'run.updated', params: { title: after.title } },
          apply: () => {
            const changes = new Changes(domain).put(RUN_KIND, ACCESS.run, before, after)
            const blockPatch: Record<string, unknown> = {}
            if (patch.session !== undefined) blockPatch['session'] = patch.session
            if (patch.title !== undefined) blockPatch['title'] = patch.title
            if (patch.status !== undefined) {
              blockPatch['state'] = patch.status === 'stopped' ? 'canceled' : patch.status
            }
            if (Object.keys(blockPatch).length > 0) {
              for (const block of blocks) {
                changes.put('block', ACCESS.block, block, { ...applyPatch(block, blockPatch), rev: block.rev + 1 })
              }
            }
            if (patch.session !== undefined && taskRow !== undefined && taskRow.spaceId === actor.spaceId) {
              const nextTask = patch.session === null
                ? applyPatch(taskRow, { sessionId: null })
                : { ...taskRow, sessionId: patch.session }
              changes.put('task', ACCESS.task, taskRow, { ...nextTask, lastBy: actor.id, rev: taskRow.rev + 1 })
            }
            return changes.apply(entityOf(after))
          },
          inverse: () => ({ action: 'updateRun', input: { id: before.id, patch: undoPatch(before, patch) } }),
        }
      },
    }),
    workspace.registerAction('stopRun', {
      authority: 'routine',
      kind: RUN_KIND,
      area: 'work',
      summary: 'Stop an active agent run and cancel its running calendar blocks.',
      lockKeys: runLock,
      input: stopRunInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.run, input.id, actor, 'run.not-found')
        const after: RunRecord = { ...before, status: 'stopped', rev: before.rev + 1 }
        const blocks = spaceRows(domain, ACCESS.block, actor).filter(block => block.run === before.id && block.state === 'running')
        return {
          target: { kind: RUN_KIND, id: EntityId(before.id), label: before.title },
          text: { key: 'run.stopped', params: { title: before.title } },
          apply: () => {
            const changes = new Changes(domain).put(RUN_KIND, ACCESS.run, before, after)
            for (const block of blocks) {
              changes.put('block', ACCESS.block, block, { ...block, state: 'canceled', rev: block.rev + 1 })
            }
            return changes.apply(entityOf(after))
          },
          inverse: () => ({ action: 'resumeRun', input: { id: before.id, status: before.status, blocks: blocks.map(block => block.id) } }),
        }
      },
    }),
    workspace.registerAction('resumeRun', {
      authority: 'routine',
      kind: RUN_KIND,
      area: 'work',
      summary: 'Restore a stopped agent run and its calendar blocks.',
      lockKeys: runLock,
      input: resumeRunInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.run, input.id, actor, 'run.not-found')
        const after: RunRecord = { ...before, status: input.status, rev: before.rev + 1 }
        return {
          target: { kind: RUN_KIND, id: EntityId(before.id), label: before.title },
          text: { key: 'run.resumed', params: { title: before.title } },
          apply: () => {
            const changes = new Changes(domain).put(RUN_KIND, ACCESS.run, before, after)
            for (const blockId of input.blocks) {
              const block = ownRow(domain, ACCESS.block, blockId, actor, 'block.not-found')
              changes.put('block', ACCESS.block, block, { ...block, state: 'running', rev: block.rev + 1 })
            }
            return changes.apply(entityOf(after))
          },
        }
      },
    }),
  ]
  return () => { for (const dispose of disposers.toReversed()) dispose() }
}

async function settleRunRecord(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  run: RunRecord,
  nextStatus: 'done' | 'stopped',
): Promise<boolean> {
  const after: RunRecord = { ...run, status: nextStatus, rev: run.rev + 1 }
  const blockState = nextStatus === 'done' ? 'done' : 'canceled'
  const blocks = ACCESS.block.values(domain, run.spaceId).filter(
    block => block.spaceId === run.spaceId && block.run === run.id && block.state === 'running',
  )
  const changes = new Changes(domain).put(RUN_KIND, ACCESS.run, run, after)
  for (const block of blocks) {
    changes.put('block', ACCESS.block, block, { ...block, state: blockState, rev: block.rev + 1 })
  }
  try {
    const outcome = await changes.apply(entityOf(after))
    workspace.announce(run.spaceId, outcome.patches)
    return true
  } catch (error: unknown) {
    // Concurrent settlement or user stop already moved this run out of `running`.
    if (error instanceof WorkspaceActionInvalid) return false
    throw error
  }
}

/**
 * Settle every `running` run bound to `sessionId` and its active calendar blocks when the Session turn finishes or stops.
 * @param workspace - workspace domain service announcing entity patches to clients.
 * @param domain - open work storage domain.
 * @param sessionId - product Session id whose turn settled.
 * @param nextStatus - terminal run status (`done` on clean completion, `stopped` on error, abort, or disposal).
 * @returns number of runs transitioned out of `running`.
 */
export async function settleRunsBySession(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  sessionId: string,
  nextStatus: 'done' | 'stopped',
): Promise<number> {
  const running = ACCESS.run.rows(domain).filter(row => row.status === 'running' && row.session === sessionId)
  let settled = 0
  for (const run of running) {
    if (await settleRunRecord(workspace, domain, run, nextStatus)) settled += 1
  }
  return settled
}

/**
 * Settle persisted `running` runs whose Session is not actively running in the live runtime, preventing stale runs from
 * remaining stuck across restarts or orphaned threads.
 * @param workspace - workspace domain service announcing entity patches to clients.
 * @param domain - open work storage domain.
 * @param isSessionActive - returns true only when the given Session id has a live running Agent.
 * @returns number of orphaned runs settled to `stopped`.
 */
export async function sweepZombieRuns(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  isSessionActive: (sessionId: string | undefined) => boolean,
): Promise<number> {
  const orphans = ACCESS.run.rows(domain).filter(row => row.status === 'running' && !isSessionActive(row.session))
  let settled = 0
  for (const run of orphans) {
    if (await settleRunRecord(workspace, domain, run, 'stopped')) settled += 1
  }
  return settled
}

async function applyTitleUpdates(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  spaceId: string,
  runs: readonly { readonly before: RunRecord; readonly title: string }[],
  blocks: readonly { readonly before: BlockRecord; readonly title: string }[],
  schedules: readonly { readonly before: ScheduleRecord; readonly title: string }[] = [],
  automations: readonly { readonly before: AutomationRecord; readonly title: string }[] = [],
): Promise<number> {
  if (runs.length === 0 && blocks.length === 0 && schedules.length === 0 && automations.length === 0) return 0
  const changes = new Changes(domain)
  for (const entry of runs) {
    changes.put(RUN_KIND, ACCESS.run, entry.before, { ...entry.before, title: entry.title, rev: entry.before.rev + 1 })
  }
  for (const entry of blocks) {
    changes.put('block', ACCESS.block, entry.before, { ...entry.before, title: entry.title, rev: entry.before.rev + 1 })
  }
  for (const entry of schedules) {
    changes.put('schedule', ACCESS.schedule, entry.before, { ...entry.before, title: entry.title, rev: entry.before.rev + 1 })
  }
  for (const entry of automations) {
    changes.put('automation', ACCESS.automation, entry.before, { ...entry.before, title: entry.title, rev: entry.before.rev + 1 })
  }
  try {
    const outcome = await changes.apply(null)
    workspace.announce(spaceId, outcome.patches)
    return runs.length + blocks.length + schedules.length + automations.length
  } catch (error: unknown) {
    // Concurrent edit bumped a row revision; skip stale batch without throwing.
    if (error instanceof WorkspaceActionInvalid) return 0
    throw error
  }
}

/**
 * Propagate a Session's updated human-readable title to every `run` and calendar `block` linked to that Session.
 * @param workspace - workspace domain service announcing entity patches to clients.
 * @param domain - open work storage domain.
 * @param sessionId - product Session id whose title changed.
 * @param nextTitle - candidate title text; empty, opaque, or generic placeholder titles are ignored.
 * @returns number of rows (runs and blocks) whose title was updated.
 */
export async function syncRunAndBlockTitlesBySession(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  sessionId: string,
  nextTitle: string,
): Promise<number> {
  const clean = cleanHumanTitle(nextTitle)
  if (clean === undefined) return 0
  const matchedRuns = ACCESS.run.rows(domain).filter(row => row.session === sessionId)
  const matchedRunKeys = new Set(matchedRuns.map(row => scopedKey(row.spaceId, row.id)))
  const matchedBlocks = ACCESS.block.rows(domain).filter(
    block => block.session === sessionId || (block.run !== undefined && matchedRunKeys.has(scopedKey(block.spaceId, block.run))),
  )
  const bySpace = new Map<string, {
    runs: { readonly before: RunRecord; readonly title: string }[]
    blocks: { readonly before: BlockRecord; readonly title: string }[]
  }>()
  const bucketOf = (spaceId: string) => {
    let bucket = bySpace.get(spaceId)
    if (bucket === undefined) {
      bucket = { runs: [], blocks: [] }
      bySpace.set(spaceId, bucket)
    }
    return bucket
  }
  for (const run of matchedRuns) {
    if (run.title !== clean) bucketOf(run.spaceId).runs.push({ before: run, title: clean })
  }
  for (const block of matchedBlocks) {
    if (block.title !== clean) bucketOf(block.spaceId).blocks.push({ before: block, title: clean })
  }
  let updated = 0
  for (const [spaceId, bucket] of bySpace) {
    updated += await applyTitleUpdates(workspace, domain, spaceId, bucket.runs, bucket.blocks)
  }
  return updated
}

/**
 * Repair persisted `run` and calendar `block` rows whose title is empty, an opaque identifier, or prefixed with a raw
 * UUID, replacing each with the linked Session's title or a human-readable task/agent fallback.
 * @param workspace - workspace domain service announcing entity patches to clients.
 * @param domain - open work storage domain.
 * @param resolveTitle - host title resolver for `(spaceId, agentId, task, sessionId, currentTitle)`.
 * @returns number of rows (runs and blocks) repaired.
 */
export async function healOpaqueRunAndBlockTitles(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  resolveTitle: ResolveRunTitlePort,
): Promise<number> {
  const bySpace = new Map<string, {
    runs: { readonly before: RunRecord; readonly title: string }[]
    blocks: { readonly before: BlockRecord; readonly title: string }[]
    schedules: { readonly before: ScheduleRecord; readonly title: string }[]
    automations: { readonly before: AutomationRecord; readonly title: string }[]
  }>()
  const bucketOf = (spaceId: string) => {
    let bucket = bySpace.get(spaceId)
    if (bucket === undefined) {
      bucket = { runs: [], blocks: [], schedules: [], automations: [] }
      bySpace.set(spaceId, bucket)
    }
    return bucket
  }
  const healedRuleTitles = new Map<string, string>()
  for (const schedule of ACCESS.schedule.rows(domain)) {
    if (!needsTitleHealing(schedule.title)) continue
    const nextTitle = resolveTitle(schedule.spaceId, schedule.owner, undefined, undefined, schedule.title)
      ?? fallbackRunTitle(schedule.owner, undefined, schedule.title)
    if (nextTitle !== schedule.title && !needsTitleHealing(nextTitle)) {
      healedRuleTitles.set(scopedKey(schedule.spaceId, schedule.id), nextTitle)
      bucketOf(schedule.spaceId).schedules.push({ before: schedule, title: nextTitle })
    }
  }
  for (const automation of ACCESS.automation.rows(domain)) {
    if (!needsTitleHealing(automation.title)) continue
    const nextTitle = resolveTitle(automation.spaceId, automation.owner, undefined, undefined, automation.title)
      ?? fallbackRunTitle(automation.owner, undefined, automation.title)
    if (nextTitle !== automation.title && !needsTitleHealing(nextTitle)) {
      healedRuleTitles.set(scopedKey(automation.spaceId, automation.id), nextTitle)
      bucketOf(automation.spaceId).automations.push({ before: automation, title: nextTitle })
    }
  }
  const healedRunTitles = new Map<string, string>()
  for (const run of ACCESS.run.rows(domain)) {
    if (!needsTitleHealing(run.title)) continue
    const task = run.task === undefined ? undefined : ACCESS.task.get(domain, run.spaceId, run.task)
    const nextTitle = resolveTitle(run.spaceId, run.agent, task, run.session, run.title)
      ?? fallbackRunTitle(run.agent, task, run.title)
    if (nextTitle !== run.title && !needsTitleHealing(nextTitle)) {
      healedRunTitles.set(scopedKey(run.spaceId, run.id), nextTitle)
      bucketOf(run.spaceId).runs.push({ before: run, title: nextTitle })
    }
  }
  for (const block of ACCESS.block.rows(domain)) {
    if (!needsTitleHealing(block.title)) continue
    const linkedRun = block.run === undefined ? undefined : ACCESS.run.get(domain, block.spaceId, block.run)
    const linkedRule = block.run === undefined
      ? undefined
      : ACCESS.schedule.get(domain, block.spaceId, block.run) ?? ACCESS.automation.get(domain, block.spaceId, block.run)
    const linkedRuleTitle = block.run === undefined
      ? undefined
      : healedRuleTitles.get(scopedKey(block.spaceId, block.run)) ?? cleanHumanTitle(linkedRule?.title)
    const taskId = block.task ?? linkedRun?.task
    const task = taskId === undefined ? undefined : ACCESS.task.get(domain, block.spaceId, taskId)
    const sessionId = block.session ?? linkedRun?.session
    const agentId = block.who ?? linkedRun?.agent ?? linkedRule?.owner ?? ''
    const resolved = resolveTitle(block.spaceId, agentId, task, sessionId, block.title)
    const resolvedIsGeneric = resolved === undefined || isGenericRunTitle(resolved)
    const nextTitle = resolved !== undefined && !needsTitleHealing(resolved) && (!resolvedIsGeneric || linkedRuleTitle === undefined)
      ? resolved
      : linkedRuleTitle
        ?? (block.run !== undefined ? healedRunTitles.get(scopedKey(block.spaceId, block.run)) : undefined)
        ?? fallbackRunTitle(agentId, task, block.title)
    if (nextTitle !== block.title && !needsTitleHealing(nextTitle)) {
      bucketOf(block.spaceId).blocks.push({ before: block, title: nextTitle })
    }
  }
  let healed = 0
  for (const [spaceId, bucket] of bySpace) {
    healed += await applyTitleUpdates(workspace, domain, spaceId, bucket.runs, bucket.blocks, bucket.schedules, bucket.automations)
  }
  return healed
}
