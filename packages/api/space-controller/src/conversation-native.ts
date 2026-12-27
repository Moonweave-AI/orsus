import { assertHelperScope } from './delegation.ts'
import { nativeGraphCapabilities } from './native-graph.ts'
import { nativeDataCapabilities, nativeDataReferenceReadable, type NativeDataAuthority } from './native-data.ts'
/** Native application access authorized by the latest local-owner RPC prompt. @module orsus-api-space-controller/conversation-native */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-user-approval'
import { ContentCapabilityError, createContentCapabilities, createNativeAgencyExecution, createNativeProjectExecution,
  createNativeTeamExecution, createNativeWorkExecution } from '@moonweaveai/orsus-workspace-tools'
import type { OrsusArguments, OrsusExecution, OrsusOperation, NativeAgencyContext } from '@moonweaveai/orsus-workspace-tools'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/orsus-space'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { intersectPreset } from './gates.ts'
import { sessionDomainActor, sessionLedgerActor, type SessionDomainActor } from './session-member.ts'
import { nativeReviewObservation } from './native-review-observation.ts'
import { selectNativeConversationContext } from './native-conversation-context.ts'
import type {} from './native-conversation-context.ts'

type Runtime = Pick<NativeAgencyContext, 'message' | 'cancel' | 'resume' | 'runtimeEvents' | 'readArtifactFile'> & {
  readonly reviewRequest: OrsusExecution['reviewRequest']
  readonly projectRun: OrsusExecution['projectRun']
  readonly dispatch: (...args: [...Parameters<NativeAgencyContext['dispatch']>, requestId: string | null]) => Promise<void>
}

interface ConversationAuthorization {
  readonly localOwner: boolean
  readonly modelId: string | null
  readonly requestId: string | null
  readonly continuationAllowed: boolean
  readonly spaceId: string | null
  readonly projectId: string | null
  readonly pageId: string | null
  readonly attempts: Record<string, {
    taskId: string
    spaceId: string
    sessionId: string
    requestId: string
    notifiedRevision: number
    notifiedPhase: string
  }>
}

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Current caller, product selection, and delivered native attempt notices reconstructed from the Session. */
    nativeConversationAuthorization: ConversationAuthorization
  }
}

/** Message sources written by the Host from its own state; they preserve current local-owner authorization. */
const HOST_INTERNAL_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'goal', 'inbox_decision', 'user-approval', 'runtime-context', 'system-prompt', 'agent-instructions',
  'skill-catalog', 'skill-invocation', 'plan-mode', 'model-selection', 'tool-registry',
  'working-directory', 'time-context', 'tmux-context', 'repeat-tool-reminder', 'compact-checkpoint',
])

/** Request id prefix of ancestor-recovery relays that never establish a fresh owner prompt. */
const RELAYED_PROMPT_PREFIX = 'canti-ancestor-recovery:'

/** External ingress prefixes on `duty-trigger` sources that stay unauthorized unless explicitly verified. */
const EXTERNAL_TRIGGER_SOURCE = /^(?:web|webhook|external|email|http|https):/iu

interface PromptSourceLike {
  readonly kind: string
  readonly rpcId?: unknown
  readonly principal?: { readonly kind: string } | undefined
  readonly author?: unknown
  readonly channelId?: unknown
  readonly source?: unknown
  readonly trust?: unknown
}

function isLocalOwnerUserSource(source: PromptSourceLike): boolean {
  if (source.kind === 'user') {
    if (typeof source.rpcId === 'string' && source.rpcId.startsWith(RELAYED_PROMPT_PREFIX)) return false
    if (source.principal === undefined) return true
    return source.principal.kind === 'owner'
  }
  if (source.kind === 'space-chat' || source.kind === 'work' || source.kind === 'schedule') {
    return source.trust !== 'untrusted'
  }
  if (source.kind === 'chat') {
    // Chat delivery stamps `verified` only for an author with active owner standing; anything else fails closed.
    return source.trust === 'verified' && typeof source.author === 'string' && source.author.startsWith('human:')
  }
  if (source.kind === 'duty-trigger') {
    if (source.trust === 'untrusted') return false
    if (typeof source.source === 'string' && EXTERNAL_TRIGGER_SOURCE.test(source.source) && source.trust !== 'verified') {
      return false
    }
    return true
  }
  return false
}

interface ResidentBindingsFace {
  boundResidentId(sessionId: string): string | undefined
}

interface ResidentsFace {
  get(id: string): { readonly charter?: { readonly personaPage?: { readonly spaceId?: string } } } | undefined
}

function isBlankOrLiteralNull(value: JsonValue | undefined): boolean {
  if (typeof value !== 'string') return true
  const normalized = value.trim().toLowerCase()
  return normalized === '' || normalized === 'null' || normalized === 'undefined'
}

/**
 * Resolve the persona Space id bound to one Resident Session, when resident services are mounted.
 * @param ctx - Host context that may carry `residentBindings` and `residents`.
 * @param sessionId - Session id to inspect.
 * @returns the non-empty persona Space id, or undefined when unbound.
 */
export function residentPersonaSpaceId(ctx: Context, sessionId: string): string | undefined {
  const bindingsRaw: unknown = ctx.get('residentBindings' as string)
  if (typeof bindingsRaw !== 'object' || bindingsRaw === null || !('boundResidentId' in bindingsRaw)
    || typeof bindingsRaw.boundResidentId !== 'function') return undefined
  const residentId: unknown = (bindingsRaw as ResidentBindingsFace).boundResidentId(sessionId)
  if (typeof residentId !== 'string' || residentId.trim() === '') return undefined
  const residentsRaw: unknown = ctx.get('residents' as string)
  if (typeof residentsRaw !== 'object' || residentsRaw === null || !('get' in residentsRaw)
    || typeof residentsRaw.get !== 'function') return undefined
  const resident = (residentsRaw as ResidentsFace).get(residentId)
  const spaceId = resident?.charter?.personaPage?.spaceId
  return typeof spaceId === 'string' && !isBlankOrLiteralNull(spaceId) ? spaceId.trim() : undefined
}

function resolveAncestorChain(ctx: Context, agent: Agent): readonly Agent[] | undefined {
  const agents = ctx.get('agents')
  if (agents === undefined) return undefined
  const roots = agents.roots()
  const chain: Agent[] = [agent]
  const seen = new Set<string>([String(agent.id)])
  let current: Agent = agent
  while (current.session.header.origin === 'subagent') {
    const parentId = current.session.header.parentSession
    if (parentId === undefined || seen.has(String(parentId))) return undefined
    const parent = agents.get(parentId)
    if (parent === undefined) return undefined
    seen.add(String(parent.id))
    chain.unshift(parent)
    current = parent
  }
  if (!roots.includes(current) || (current.session.header.delegationDepth ?? 0) > 0) return undefined
  return chain
}

function explicitSpaceHintFromFields(registry: SpaceRegistry, fields: Record<string, JsonValue>): string | undefined {
  const rawSpaceId = fields['spaceId']
  if (typeof rawSpaceId === 'string' && !isBlankOrLiteralNull(rawSpaceId)) return rawSpaceId.trim()
  for (const key of ['projectId', 'taskId', 'targetId', 'nodeId', 'parentNodeId'] as const) {
    const value = fields[key]
    if (typeof value !== 'string' || isBlankOrLiteralNull(value)) continue
    const page = registry.getPage(value.trim())
    if (page !== undefined) return page.spaceId
  }
  const refs = fields['refs']
  if (Array.isArray(refs)) {
    const first = refs[0]
    if (first !== null && typeof first === 'object' && !Array.isArray(first)) {
      if (typeof first['spaceId'] === 'string' && !isBlankOrLiteralNull(first['spaceId'])) {
        return first['spaceId'].trim()
      }
      if (typeof first['nodeId'] === 'string' && !isBlankOrLiteralNull(first['nodeId'])) {
        const page = registry.getPage(first['nodeId'].trim())
        if (page !== undefined) return page.spaceId
      }
    }
  }
  const dataRoot = fields['target']
    ?? (fields['reference'] !== null && typeof fields['reference'] === 'object' && !Array.isArray(fields['reference'])
      ? fields['reference']['target'] : undefined)
    ?? (Array.isArray(fields['roots']) ? fields['roots'][0] : undefined)
    ?? (Array.isArray(fields['operations']) && fields['operations'][0] !== null && typeof fields['operations'][0] === 'object'
      && !Array.isArray(fields['operations'][0]) ? fields['operations'][0]['target'] : undefined)
  if (dataRoot !== null && typeof dataRoot === 'object' && !Array.isArray(dataRoot)
    && typeof dataRoot['scopeId'] === 'string' && !isBlankOrLiteralNull(dataRoot['scopeId'])) {
    const scopeId = dataRoot['scopeId'].trim()
    try {
      return dataRoot['sourceKind'] === 'files' ? registry.authorizeMount(scopeId, 'owner').spaceId : scopeId
    } catch (_error: unknown) {
      // Invalid mount ids are validated downstream by the actual tool handler.
    }
  }
  return undefined
}

async function ensureDelegatedSubagentWorkSet(
  ctx: Context,
  registry: SpaceRegistry,
  agent: Agent,
  fields: Record<string, JsonValue>,
): Promise<void> {
  if (agent.session.header.origin !== 'subagent') return
  if (registry.getSessionWorkSet(String(agent.id)) !== undefined || registry.getSessionRun(String(agent.id)) !== undefined) return
  const chain = resolveAncestorChain(ctx, agent)
  if (chain === undefined || chain.length < 2) return
  const root = chain[0]
  if (root === undefined) return
  if (registry.getSessionRun(String(root.id)) !== undefined) return
  let parentSet = registry.getSessionWorkSet(String(root.id))
  if (parentSet?.aiMemberId != null) return
  const rootAuth = ctx.get('sessionProjections')?.stateOf(root.session, 'nativeConversationAuthorization')
  if (rootAuth?.localOwner !== true) return
  const permissions = ctx.get('permissionPresets')
  if (permissions === undefined) return
  if (parentSet === undefined) {
    const isActiveVisible = (id: string | null | undefined): id is string => {
      if (typeof id !== 'string' || id.trim() === '') return false
      const space = registry.getSpace(id)
      return space !== undefined && space.lifecycle === 'active' && !space.archived
    }
    const hint = explicitSpaceHintFromFields(registry, fields)
    const residentSpace = residentPersonaSpaceId(ctx, String(root.id))
    const activeVisible = registry.visibleSpaces('owner').filter(space => !space.archived)
    const spaceId = isActiveVisible(hint)
      ? hint
      : isActiveVisible(rootAuth.spaceId)
        ? rootAuth.spaceId
        : isActiveVisible(residentSpace)
          ? residentSpace
          : activeVisible.length === 1 ? activeVisible[0]?.id : undefined
    if (spaceId === undefined) return
    parentSet = await registry.bindWorkSet({
      spaceId, authorizedBy: sessionLedgerActor(ctx, registry, root, spaceId), aiMemberId: null, runId: null,
      sessionId: String(root.id), purpose: 'conversation', spaceReadable: true, spaceWritable: true,
      readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
      toolPreset: permissions.current(root.session), maxTokens: null, instruction: null,
    })
    root.session.append('space/context', {
      spaceId, taskPageId: null, runId: null, workSetRevision: parentSet.revision,
      readablePageIds: [], toolPreset: parentSet.toolPreset,
    }, { ignorable: true })
  }
  for (const child of chain.slice(1)) {
    let childSet = registry.getSessionWorkSet(String(child.id))
    if (childSet === undefined) {
      if (parentSet.authorizedBy === null) return
      const { id: _id, revision: _revision, ...scope } = parentSet
      childSet = await registry.bindWorkSet({
        ...scope, authorizedBy: parentSet.authorizedBy, runId: null, sessionId: String(child.id), purpose: null,
      })
      child.session.append('space/context', {
        spaceId: childSet.spaceId, taskPageId: null, runId: null, workSetRevision: childSet.revision,
        readablePageIds: [...childSet.readablePageIds], toolPreset: childSet.toolPreset,
      }, { ignorable: true })
    }
    parentSet = childSet
  }
}

interface WorkspaceDomainQueryFace {
  query(
    kind: string,
    filter: { readonly limit?: number },
    actor: SessionDomainActor,
  ): { readonly items: readonly Record<string, JsonValue>[]; readonly nextCursor: string | null }
  get?(
    kind: string,
    id: string,
    actor: SessionDomainActor,
  ): Record<string, JsonValue> | undefined
  act?(
    action: string,
    input: Record<string, JsonValue>,
    actor: SessionDomainActor,
    options?: { readonly sessionId: string },
  ): Promise<{
    readonly ok: boolean
    readonly value?: JsonValue
    readonly status?: string
    readonly itemId?: string
    readonly error?: { readonly message?: string; readonly code?: string }
  }>
}

function workspaceDomainOf(ctx: Context): WorkspaceDomainQueryFace | undefined {
  const raw: unknown = ctx.get('workspaceDomain' as string)
  if (typeof raw !== 'object' || raw === null || !('query' in raw) || typeof raw.query !== 'function') return undefined
  return raw as WorkspaceDomainQueryFace
}

function formatV7Task(item: Record<string, JsonValue>, spaceId: string): Record<string, JsonValue> {
  const id = typeof item['id'] === 'string' ? item['id'] : ''
  return {
    taskId: id,
    id,
    spaceId,
    title: item['title'] ?? item['name'] ?? id,
    description: item['desc'] ?? item['description'] ?? '',
    status: item['status'] ?? item['col'] ?? 'todo',
    priority: item['prio'] ?? item['priority'] ?? null,
    assignee: item['assignee'] ?? item['who'] ?? null,
    projectId: item['project'] ?? item['projectId'] ?? null,
    milestone: item['milestone'] ?? null,
    due: item['due'] ?? null,
    labels: Array.isArray(item['labels']) ? item['labels'] : [],
    blocked: item['blocked'] ?? false,
    blockedBy: Array.isArray(item['blockedBy']) ? item['blockedBy'] : [],
    relates: Array.isArray(item['relates']) ? item['relates'] : [],
    sessionId: item['sessionId'] ?? null,
    revision: typeof item['rev'] === 'number' ? item['rev'] : 1,
    source: 'workspace-domain',
  }
}

function formatV7Project(item: Record<string, JsonValue>, spaceId: string): Record<string, JsonValue> {
  const id = typeof item['id'] === 'string' ? item['id'] : ''
  return {
    projectId: id,
    id,
    spaceId,
    title: item['name'] ?? item['title'] ?? id,
    description: item['description'] ?? item['summary'] ?? item['desc'] ?? '',
    status: item['archived'] === true ? 'archived' : (item['status'] ?? 'active'),
    health: item['health'] ?? 'unknown',
    lead: item['lead'] ?? null,
    members: Array.isArray(item['members']) ? item['members'] : [],
    goalId: item['goalId'] ?? null,
    due: item['due'] ?? null,
    revision: typeof item['rev'] === 'number' ? item['rev'] : 1,
    source: 'workspace-domain',
  }
}

function formatV7Person(item: Record<string, JsonValue>): Record<string, JsonValue> {
  const id = typeof item['id'] === 'string' ? item['id'] : ''
  return {
    id,
    kind: item['kind'] === 'agent' ? 'ai' : 'human',
    name: item['name'] ?? id,
    status: item['status'] ?? 'active',
    role: item['title'] ?? item['role'] ?? null,
    model: item['model'] ?? null,
    source: 'workspace-domain',
  }
}

function lookupV7Entity(
  domain: WorkspaceDomainQueryFace,
  kind: 'task' | 'project' | 'person' | 'doc',
  id: string,
  actor: SessionDomainActor,
): Record<string, JsonValue> | undefined {
  const trimmed = id.trim()
  if (trimmed === '') return undefined
  if (typeof domain.get === 'function') {
    try {
      const direct = domain.get(kind, trimmed, actor)
      if (direct !== undefined) return direct
    } catch (_error: unknown) {
      // Kind may not be mounted in isolated test hosts.
    }
  }
  try {
    const items = domain.query(kind, { limit: 200 }, actor).items
    const lower = trimmed.toLowerCase()
    return items.find(item => typeof item['id'] === 'string' && item['id'].toLowerCase() === lower)
  } catch (_error: unknown) {
    // Kind may not be mounted in isolated test hosts.
    return undefined
  }
}

function mapTransitionToV7Status(transition: string): { readonly status: string; readonly blocked?: boolean } | undefined {
  switch (transition) {
    case 'ready':
    case 'reopen':
      return { status: 'todo', blocked: false }
    case 'start':
    case 'resume':
      return { status: 'progress', blocked: false }
    case 'request_review':
      return { status: 'review' }
    case 'block':
      return { status: 'backlog', blocked: true }
    case 'pause':
      return { status: 'backlog' }
    case 'cancel':
      return { status: 'canceled' }
    default:
      return undefined
  }
}

function clampV7Priority(value: JsonValue | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(4, Math.max(0, Math.trunc(value)))
}

function isNotFoundError(error: unknown): boolean {
  if (error instanceof SpaceStateError) {
    return error.code === 'page/not-found' || error.code === 'not-member'
  }
  if (error instanceof ContentCapabilityError) {
    return error.code === 'NOT_FOUND'
  }
  if (error instanceof Error) {
    return /\bdoes not exist\b|\bnot found\b|\bis unavailable\b/iu.test(error.message)
  }
  return false
}

/** Apply a task patch through the workspace domain and return the stored task projection, or undefined when the update or re-read fails. */
async function applyV7TaskPatch(
  domain: WorkspaceDomainQueryFace,
  act: NonNullable<WorkspaceDomainQueryFace['act']>,
  taskId: string,
  patch: Record<string, JsonValue>,
  actor: SessionDomainActor,
  spaceId: string,
): Promise<JsonValue | undefined> {
  const updated = await act('updateTask', { id: taskId, patch }, actor)
  if (!updated.ok) return undefined
  const stored = lookupV7Entity(domain, 'task', taskId, actor)
  if (stored === undefined) return undefined
  const task = formatV7Task(stored, spaceId)
  return json({ task, ...task })
}

async function tryV7WorkspaceOperation(
  ctx: Context,
  registry: SpaceRegistry,
  agent: Agent,
  operation: OrsusOperation,
  fields: Record<string, JsonValue>,
  spaceId: string,
  assertMutation: () => void,
): Promise<JsonValue | undefined> {
  const domain = workspaceDomainOf(ctx)
  if (domain === undefined) return undefined
  const actor = sessionDomainActor(ctx, registry, agent, spaceId)

  if (operation === 'taskQuery') {
    const view = fields['view']
    const taskId = typeof fields['taskId'] === 'string' ? fields['taskId'].trim() : ''
    if ((view === 'get' || view === 'graph') && taskId !== '') {
      const item = lookupV7Entity(domain, 'task', taskId, actor)
      if (item === undefined) return undefined
      const task = formatV7Task(item, spaceId)
      if (view === 'graph') {
        return json({ task, nodes: [task], edges: [], source: 'workspace-domain' })
      }
      return json({ task, ...task })
    }
    return undefined
  }

  if (operation === 'projectQuery') {
    const view = fields['view']
    const projectId = typeof fields['projectId'] === 'string' ? fields['projectId'].trim() : ''
    if ((view === 'get' || view === 'overview' || view === 'graph') && projectId !== '') {
      const item = lookupV7Entity(domain, 'project', projectId, actor)
      if (item === undefined) return undefined
      const project = formatV7Project(item, spaceId)
      let tasks: Record<string, JsonValue>[] = []
      try {
        tasks = domain.query('task', { limit: 200 }, actor).items
          .filter(task => (task['project'] ?? task['projectId']) === project['id'])
          .map(task => formatV7Task(task, spaceId))
      } catch (_error: unknown) {
        // Task kind is optional in minimal domain configurations.
      }
      if (view === 'graph') {
        return json({ project, nodes: [project, ...tasks], edges: [], totalTasks: tasks.length, source: 'workspace-domain' })
      }
      return json({ project, ...project, tasks, taskCount: tasks.length })
    }
    return undefined
  }

  if (operation === 'teamQuery') {
    const memberId = typeof fields['memberId'] === 'string' ? fields['memberId'].trim() : ''
    if (fields['view'] === 'get' && memberId !== '') {
      const item = lookupV7Entity(domain, 'person', memberId, actor)
      if (item === undefined) return undefined
      const member = formatV7Person(item)
      return json({ member, ...member })
    }
    return undefined
  }

  if (operation === 'contentRead') {
    const refs = Array.isArray(fields['refs']) ? fields['refs'] : []
    const items: Record<string, JsonValue>[] = []
    for (const ref of refs) {
      if (ref === null || typeof ref !== 'object' || Array.isArray(ref)) continue
      const nodeId = typeof ref['nodeId'] === 'string' ? ref['nodeId'].trim() : ''
      if (nodeId === '') continue
      const doc = lookupV7Entity(domain, 'doc', nodeId, actor)
      if (doc === undefined) continue
      const body = typeof doc['body'] === 'string' ? doc['body'] : ''
      items.push({
        nodeId,
        id: nodeId,
        spaceId,
        title: doc['title'] ?? doc['name'] ?? nodeId,
        body,
        text: body,
        revision: typeof doc['rev'] === 'number' ? String(doc['rev']) : '1',
        source: 'workspace-domain',
      })
    }
    if (items.length === 0) return undefined
    return json({ items, source: 'workspace-domain' })
  }

  if (typeof domain.act !== 'function') return undefined
  const run = domain.act.bind(domain)
  // A waiting or refused action is told to the agent; read as "nothing happened" it would be tried another way.
  const act: typeof run = async (action, input, by) => {
    const done = await run(action, input, by, { sessionId: String(agent.id) })
    if (!done.ok && done.status === 'pending') {
      throw new SpaceStateError('page/forbidden', `Action '${action}' waits for a person's approval in the Inbox (item ${String(done.itemId)}). Do not repeat it.`)
    }
    if (!done.ok && done.status === 'forbidden') {
      throw new SpaceStateError('page/forbidden', `Action '${action}' is not permitted for this Session.`)
    }
    return done
  }

  if (operation === 'taskApply') {
    assertMutation()
    const action = fields['action']
    const taskInput = fields['task'] !== null && typeof fields['task'] === 'object' && !Array.isArray(fields['task'])
      ? fields['task'] as Record<string, JsonValue>
      : undefined
    const assigneeInput = fields['assignee'] !== null && typeof fields['assignee'] === 'object' && !Array.isArray(fields['assignee'])
      ? fields['assignee'] as Record<string, JsonValue>
      : undefined
    const assigneeId = fields['assignee'] === null
      ? null
      : typeof assigneeInput?.['principalId'] === 'string'
        ? assigneeInput['principalId'].trim()
        : undefined
    if (action === 'create') {
      const title = typeof taskInput?.['title'] === 'string' ? taskInput['title'].trim() : ''
      if (title === '') return undefined
      const projectIds = Array.isArray(fields['projectIds'])
        ? fields['projectIds'].filter((value): value is string => typeof value === 'string' && value.trim() !== '')
        : []
      const primaryProject = typeof fields['primaryProjectId'] === 'string' && !isBlankOrLiteralNull(fields['primaryProjectId'])
        ? fields['primaryProjectId'].trim()
        : projectIds[0]
      const prio = clampV7Priority(taskInput?.['priority'])
      const createPayload: Record<string, JsonValue> = {
        title,
        ...primaryProject === undefined ? {} : { project: primaryProject },
        ...typeof taskInput?.['objective'] === 'string' ? { desc: taskInput['objective'] } : {},
        ...prio === undefined ? {} : { prio },
        ...assigneeId === undefined ? {} : { assignee: assigneeId },
      }
      const created = await act('createTask', createPayload, actor)
      if (!created.ok) return undefined
      const createdId = typeof created.value === 'string'
        ? created.value
        : (created.value !== null && typeof created.value === 'object' && !Array.isArray(created.value) && typeof created.value['id'] === 'string'
          ? created.value['id']
          : '')
      const stored = createdId === '' ? undefined : lookupV7Entity(domain, 'task', createdId, actor)
      const task = stored !== undefined ? formatV7Task(stored, spaceId) : { taskId: createdId, id: createdId, title, spaceId, source: 'workspace-domain' }
      return json({ task, ...task })
    }
    const taskId = typeof fields['taskId'] === 'string' ? fields['taskId'].trim() : ''
    if (taskId === '' || lookupV7Entity(domain, 'task', taskId, actor) === undefined) return undefined
    const patch: Record<string, JsonValue> = {}
    if (typeof taskInput?.['title'] === 'string' && taskInput['title'].trim() !== '') patch['title'] = taskInput['title'].trim()
    if (typeof taskInput?.['objective'] === 'string') patch['desc'] = taskInput['objective']
    const prio = clampV7Priority(taskInput?.['priority'])
    if (prio !== undefined) patch['prio'] = prio
    if (assigneeId !== undefined) patch['assignee'] = assigneeId
    const relations = fields['relations'] !== null && typeof fields['relations'] === 'object' && !Array.isArray(fields['relations'])
      ? fields['relations'] as Record<string, JsonValue>
      : undefined
    if (Array.isArray(relations?.['dependencyTaskIds'])) {
      patch['blockedBy'] = relations['dependencyTaskIds'].filter((value): value is string => typeof value === 'string')
    }
    if (Object.keys(patch).length === 0) {
      const current = lookupV7Entity(domain, 'task', taskId, actor)
      return current === undefined ? undefined : json({ task: formatV7Task(current, spaceId), ...formatV7Task(current, spaceId) })
    }
    return applyV7TaskPatch(domain, act, taskId, patch, actor, spaceId)
  }

  if (operation === 'taskTransition') {
    assertMutation()
    const taskId = typeof fields['taskId'] === 'string' ? fields['taskId'].trim() : ''
    const transition = typeof fields['transition'] === 'string' ? fields['transition'].trim() : ''
    const mapped = mapTransitionToV7Status(transition)
    if (taskId === '' || mapped === undefined || lookupV7Entity(domain, 'task', taskId, actor) === undefined) return undefined
    const patch: Record<string, JsonValue> = {
      status: mapped.status,
      ...mapped.blocked === undefined ? {} : { blocked: mapped.blocked },
      ...transition === 'cancel' && typeof fields['reason'] === 'string' ? { canceledReason: fields['reason'] } : {},
    }
    return applyV7TaskPatch(domain, act, taskId, patch, actor, spaceId)
  }

  if (operation === 'projectApply') {
    assertMutation()
    const action = fields['action']
    const projectInput = fields['project'] !== null && typeof fields['project'] === 'object' && !Array.isArray(fields['project'])
      ? fields['project'] as Record<string, JsonValue>
      : undefined
    const projectId = typeof fields['projectId'] === 'string' ? fields['projectId'].trim() : ''
    if (action === 'update' && projectId !== '' && lookupV7Entity(domain, 'project', projectId, actor) !== undefined) {
      if (typeof projectInput?.['title'] === 'string' && projectInput['title'].trim() !== '') {
        await act('renameProject', { id: projectId, name: projectInput['title'].trim() }, actor)
      }
      const patch: Record<string, JsonValue> = {}
      if (typeof projectInput?.['description'] === 'string') patch['description'] = projectInput['description']
      if (projectInput?.['leadPersonId'] === null || typeof projectInput?.['leadPersonId'] === 'string') {
        patch['lead'] = projectInput['leadPersonId']
      }
      if (Array.isArray(projectInput?.['memberPersonIds'])) {
        patch['members'] = projectInput['memberPersonIds'].filter((value): value is string => typeof value === 'string')
      }
      if (Object.keys(patch).length > 0) {
        await act('updateProject', { id: projectId, patch }, actor)
      }
      const stored = lookupV7Entity(domain, 'project', projectId, actor)
      if (stored === undefined) return undefined
      const project = formatV7Project(stored, spaceId)
      return json({ project, ...project })
    }
    return undefined
  }

  if (operation === 'contentEdit') {
    assertMutation()
    const nodeId = typeof fields['nodeId'] === 'string' ? fields['nodeId'].trim() : ''
    if (nodeId === '' || lookupV7Entity(domain, 'doc', nodeId, actor) === undefined) return undefined
    const props = fields['properties'] !== null && typeof fields['properties'] === 'object' && !Array.isArray(fields['properties'])
      ? fields['properties'] as Record<string, JsonValue>
      : undefined
    const nextTitle = typeof fields['title'] === 'string' && fields['title'].trim() !== ''
      ? fields['title'].trim()
      : (typeof props?.['title'] === 'string' && props['title'].trim() !== '' ? props['title'].trim() : undefined)
    let touched = false
    if (nextTitle !== undefined) {
      const renamed = await act('renameDoc', { id: nodeId, title: nextTitle }, actor)
      if (renamed.ok) touched = true
    }
    if (typeof fields['text'] === 'string') {
      const written = await act('writeDoc', { id: nodeId, text: fields['text'] }, actor)
      if (written.ok) touched = true
    }
    if (!touched) return undefined
    const stored = lookupV7Entity(domain, 'doc', nodeId, actor)
    if (stored === undefined) return undefined
    return json({
      nodeId,
      id: nodeId,
      spaceId,
      title: stored['title'] ?? nodeId,
      revision: typeof stored['rev'] === 'number' ? String(stored['rev']) : '1',
      source: 'workspace-domain',
    })
  }

  return undefined
}

function queryTextOf(fields: Record<string, JsonValue>): string {
  if (typeof fields['query'] === 'string') return fields['query'].trim().toLowerCase()
  const filters = fields['filters']
  if (filters !== null && typeof filters === 'object' && !Array.isArray(filters) && typeof filters['query'] === 'string') {
    return filters['query'].trim().toLowerCase()
  }
  return ''
}

function fallbackV7QueryResult(
  ctx: Context,
  registry: SpaceRegistry,
  agent: Agent,
  operation: OrsusOperation,
  fields: Record<string, JsonValue>,
  spaceId: string,
  result: JsonValue,
): JsonValue {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return result
  const existing = result['items']
  if (!Array.isArray(existing) || existing.length > 0) return result
  const domain = workspaceDomainOf(ctx)
  if (domain === undefined) return result

  let kind: 'task' | 'project' | 'person' | 'doc' | undefined
  if (operation === 'taskQuery' && (fields['view'] === 'list' || fields['view'] === 'progress' || fields['view'] === 'inbox')) {
    kind = 'task'
  } else if (operation === 'projectQuery' && fields['view'] === 'list') {
    kind = 'project'
  } else if (operation === 'teamQuery' && fields['view'] === 'list') {
    kind = 'person'
  } else if (operation === 'contentFind' && fields['operation'] !== 'relations') {
    kind = 'doc'
  }
  if (kind === undefined) return result

  const limit = typeof fields['limit'] === 'number' && Number.isFinite(fields['limit'])
    ? Math.min(Math.max(Math.trunc(fields['limit']), 1), 100)
    : 50
  let rawItems: readonly Record<string, JsonValue>[]
  try {
    rawItems = domain.query(kind, { limit: Math.max(limit * 2, 100) }, sessionDomainActor(ctx, registry, agent, spaceId)).items
  } catch {
    return result
  }
  if (rawItems.length === 0) return result

  const needle = queryTextOf(fields)
  const filtered = needle === ''
    ? rawItems
    : rawItems.filter(item => JSON.stringify(item).toLowerCase().includes(needle))
  const sliced = filtered.slice(0, limit)
  if (sliced.length === 0) return result

  const projected: JsonValue[] = sliced.map((item) => {
    const id = typeof item['id'] === 'string' ? item['id'] : ''
    if (kind === 'task') {
      return {
        taskId: id,
        id,
        title: item['title'] ?? item['name'] ?? id,
        status: item['status'] ?? item['col'] ?? 'todo',
        priority: item['priority'] ?? null,
        assignee: item['assignee'] ?? item['who'] ?? null,
        projectId: item['project'] ?? item['projectId'] ?? null,
        due: item['due'] ?? null,
        source: 'workspace-domain',
      }
    }
    if (kind === 'project') {
      return {
        projectId: id,
        id,
        title: item['name'] ?? item['title'] ?? id,
        description: item['summary'] ?? item['desc'] ?? '',
        status: item['status'] ?? 'active',
        lead: item['lead'] ?? null,
        source: 'workspace-domain',
      }
    }
    if (kind === 'person') {
      return formatV7Person(item)
    }
    const body = typeof item['body'] === 'string' ? item['body'] : null
    const summary = body !== null ? body.slice(0, 160) : (typeof item['summary'] === 'string' ? item['summary'] : null)
    return {
      nodeId: id,
      id,
      spaceId,
      title: item['title'] ?? item['name'] ?? id,
      type: 'doc',
      summary,
      source: 'workspace-domain',
    }
  })

  return json({ ...result, items: projected, total: projected.length, nextCursor: null })
}

/**
 * Register replayable caller identity without retaining arbitrary Session history.
 * @param ctx - Controller owner of this projection registration.
 */
export function registerConversationAuthorization(ctx: Context): void {
  ctx.inject(['sessionProjections'], (scope) => {
    scope.sessionProjections.register({ key: 'nativeConversationAuthorization', stateVersion: 5,
      stateSchema: z.object({ localOwner: z.boolean(), modelId: z.string().nullable(), requestId: z.string().nullable(),
        continuationAllowed: z.boolean(), spaceId: z.string().nullable(), projectId: z.string().nullable(), pageId: z.string().nullable(),
        attempts: z.record(z.string(), z.object({ taskId: z.string(), spaceId: z.string(), sessionId: z.string(),
          requestId: z.string(), notifiedRevision: z.number().int().nonnegative(), notifiedPhase: z.string() })) }),
      init: () => ({ localOwner: false, modelId: null, requestId: null, continuationAllowed: false,
        spaceId: null, projectId: null, pageId: null, attempts: {} }),
      apply(state, event) {
        if (event.type === 'session/end-seed' && event.data.inherited === true) {
          return { ...state, localOwner: false, requestId: null, continuationAllowed: false, attempts: {} }
        }
        if (event.type === 'space/context') return { ...state, spaceId: event.data.spaceId,
          projectId: state.spaceId === event.data.spaceId ? state.projectId : null,
          pageId: state.spaceId === event.data.spaceId ? state.pageId : null }
        if (event.type === 'turn/end' && (event.data.reason.kind === 'aborted' || event.data.reason.kind === 'error')) {
          return { ...state, continuationAllowed: false }
        }
        if (event.type === 'request/header') {
          const { provider, model } = event.data.header.config
          return { ...state, modelId: `${provider}/${model}` }
        }
        const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted
          : event.type === 'user/message' ? [event.data] : []
        for (const message of messages) {
          const source = message.source
          if (source.kind === 'native-context') {
            state = { ...state, spaceId: source.spaceId, projectId: source.projectId, pageId: source.pageId ?? null }
          } else if (source.kind === 'native-attempt') {
            const previous = state.attempts[source.attemptId]
            if (previous === undefined && source.stage !== 'started' || previous !== undefined
              && previous.notifiedRevision >= source.revision) continue
            state = { ...state, attempts: { ...state.attempts, [source.attemptId]: { taskId: source.taskId,
              spaceId: source.spaceId, sessionId: source.sessionId, requestId: source.requestId,
              notifiedRevision: source.revision, notifiedPhase: source.phase } } }
          } else if (event.type === 'agent/inbox/spliced' && source.kind === 'user') {
            state = { ...state, continuationAllowed: false,
              localOwner: isLocalOwnerUserSource(source) ? state.localOwner : false }
          } else if (event.type === 'agent/inbox/spliced' && 'form' in source && source.form === 'recall') {
            state = { ...state, localOwner: false, continuationAllowed: false }
          } else if (event.type === 'agent/inbox/spliced' && 'form' in source && source.form === 'relay') {
            // Intra-team / Swarm relays preserve an already-authorized local-owner Lead conversation.
            state = source.kind === 'agent-message'
              ? { ...state, localOwner: state.localOwner }
              : { ...state, localOwner: false, continuationAllowed: false }
          }
        }
        if (event.type !== 'user/message') return state
        const source = event.data.source
        const sourceLike: PromptSourceLike = source
        const isInChannelAgentChat = sourceLike.kind === 'chat'
          && sourceLike.trust !== 'untrusted'
          && typeof sourceLike.author === 'string' && sourceLike.author.startsWith('agent:')
          && typeof sourceLike.channelId === 'string' && sourceLike.channelId.length > 0
        if ('form' in source && (source.form === 'snapshot' || source.form === 'notice'
          || source.form === 'instructions' || source.form === 'catalog')
          || HOST_INTERNAL_SOURCE_KINDS.has(source.kind)
          || source.kind === 'agent-message'
          || isInChannelAgentChat) return state
        const localOwner = isLocalOwnerUserSource(source)
        return { ...state, localOwner, continuationAllowed: localOwner,
          requestId: source.kind === 'user' && 'rpcId' in source ? source.rpcId : null }
      },
    })
  })
}

function json(value: unknown): JsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new Error('native conversation result is not JSON')
  return result as JsonValue
}

/**
 * Bind ordinary root conversations to the actual local RPC authorizer. Delegated
 * Sessions must use their work-set provider instead. Each callback checks the
 * latest admitted caller again, including durable command replay.
 * @param ctx - Host lifecycle, permission, and sandbox services.
 * @param registry - Native application ledger.
 * @param agent - Exact root conversation receiving the tools.
 * @param runtime - Actual native attempt execution and control operations.
 * @returns Semantic callbacks that retain the Session's existing model and permissions.
 */
export function ordinaryConversationExecution(ctx: Context, registry: SpaceRegistry, agent: Agent,
  runtime: Runtime): OrsusExecution {
  let pending: Promise<unknown> = Promise.resolve()
  let closing = false
  const dispose = ctx.effect(() => async () => { closing = true; await pending.catch(() => undefined) })
  agent.ctx.effect(() => dispose)
  const authorize = (): void => {
    if (closing) throw new SpaceStateError('page/forbidden', 'native conversation access is closing')
    const delegated = registry.getSessionWorkSet(String(agent.id))
    if (agent.session.header.origin === 'subagent' && delegated !== undefined
      && delegated.aiMemberId === null && delegated.purpose === null
      && delegated.authorizedBy === sessionLedgerActor(ctx, registry, agent, delegated.spaceId)) {
      assertHelperScope(ctx, registry, agent.session, delegated)
      if (registry.getSpace(delegated.spaceId)?.lifecycle !== 'active') throw new SpaceStateError('page/forbidden', 'The delegated logical space is unavailable.')
      return
    }
    if (!ctx.get('agents')?.roots().includes(agent) || agent.session.header.origin === 'subagent'
      || (agent.session.header.delegationDepth ?? 0) > 0) {
      throw new SpaceStateError('page/forbidden', 'native application access requires a root conversation')
    }
    const set = registry.getSessionWorkSet(String(agent.id))
    if (set?.aiMemberId != null || registry.getSessionRun(String(agent.id)) !== undefined) {
      throw new SpaceStateError('page/forbidden', 'this Session requires its delegated execution authorization')
    }
    const authorization = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')
    if (authorization === undefined) throw new Error('native conversation authorization projection is unavailable')
    if (!authorization.localOwner) {
      throw new SpaceStateError('page/forbidden', 'native application access requires a current local-owner conversation prompt')
    }
  }
  const assertMutation = (): void => {
    authorize()
    const sandbox = ctx.get('sandboxPolicy')
    const permissions = ctx.get('permissionPresets')
    if (sandbox === undefined || permissions === undefined
      || sandbox.resolve({ session: agent.session }).mode === 'read-only'
      || permissions.resolve(permissions.current(agent.session)).sandbox === 'read-only') {
      throw new SpaceStateError('page/forbidden', 'the current conversation permissions permit reading only')
    }
  }
  const assertSpace = (spaceId: string): void => {
    authorize()
    if (registry.getSpace(spaceId) === undefined) throw new SpaceStateError('page/not-found', 'the logical space is unavailable')
  }
  const assertEditPolicy = (spaceId: string, confirmed = false): void => {
    assertMutation()
    if (!confirmed && registry.getSpace(spaceId)?.settings.confirm.edit === 'confirm') {
      throw new ContentCapabilityError('APPROVAL_REQUIRED', 'this space requires human confirmation before editing projects, tasks, or formal plans')
    }
  }
  const assertProfilePermissions = (toolPreset: string): void => {
    assertMutation()
    const permissions = ctx.get('permissionPresets')
    if (permissions === undefined || intersectPreset(permissions, toolPreset, permissions.current(agent.session)) !== toolPreset) {
      throw new SpaceStateError('page/forbidden', 'the Agent permissions exceed this conversation permission preset')
    }
  }
  const spaceFor = (args: Record<string, JsonValue>): string => {
    const rawSpaceId = args['spaceId']
    if (typeof rawSpaceId === 'string' && !isBlankOrLiteralNull(rawSpaceId)) return rawSpaceId.trim()
    let missingPageKey = false
    for (const key of ['projectId', 'taskId', 'targetId', 'nodeId', 'parentNodeId'] as const) {
      const value = args[key]
      if (value === undefined || value === null) continue
      if (typeof value !== 'string') throw new SpaceStateError('page/not-found', 'select an existing native page')
      if (isBlankOrLiteralNull(value)) continue
      const page = registry.getPage(value.trim())
      if (page !== undefined) return page.spaceId
      missingPageKey = true
    }
    const dataRoot = args['target'] ?? (args['reference'] !== null && typeof args['reference'] === 'object' && !Array.isArray(args['reference']) ? args['reference']['target'] : undefined)
      ?? (Array.isArray(args['roots']) ? args['roots'][0] : undefined)
      ?? (Array.isArray(args['operations']) && args['operations'][0] !== null && typeof args['operations'][0] === 'object'
        && !Array.isArray(args['operations'][0]) ? args['operations'][0]['target'] : undefined)
    if (dataRoot !== null && typeof dataRoot === 'object' && !Array.isArray(dataRoot)
      && typeof dataRoot['scopeId'] === 'string' && !isBlankOrLiteralNull(dataRoot['scopeId'])) {
      const scopeId = dataRoot['scopeId'].trim()
      return dataRoot['sourceKind'] === 'files' ? registry.authorizeMount(scopeId, 'owner').spaceId : scopeId
    }
    const refs = args['refs']
    if (Array.isArray(refs)) {
      const first = refs[0]
      if (first !== null && typeof first === 'object' && !Array.isArray(first)) {
        if (typeof first['spaceId'] === 'string' && !isBlankOrLiteralNull(first['spaceId'])) return first['spaceId'].trim()
        if (typeof first['nodeId'] === 'string' && !isBlankOrLiteralNull(first['nodeId'])) {
          const page = registry.getPage(first['nodeId'].trim())
          if (page !== undefined) return page.spaceId
        }
      }
    }
    if (typeof args['attemptId'] === 'string' && !isBlankOrLiteralNull(args['attemptId'])) {
      return registry.getRun(args['attemptId'].trim()).spaceId
    }
    const authorization = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')
    if (authorization === undefined) throw new Error('native conversation authorization projection is unavailable')
    if (authorization.spaceId !== null) {
      authorize()
      if (!registry.visibleSpaces('owner').some(space => space.id === authorization.spaceId)) {
        throw new SpaceStateError('page/not-found', 'the selected logical space is unavailable')
      }
      return authorization.spaceId
    }
    const current = registry.getSessionWorkSet(String(agent.id))
    if (current !== undefined) return current.spaceId
    const visible = registry.visibleSpaces('owner')
    const rootAncestor = agent.session.header.origin === 'subagent' ? resolveAncestorChain(ctx, agent)?.[0] : undefined
    const residentSpaceId = residentPersonaSpaceId(ctx, String(agent.id))
      ?? (rootAncestor === undefined ? undefined : residentPersonaSpaceId(ctx, String(rootAncestor.id)))
    if (residentSpaceId !== undefined && visible.some(space => space.id === residentSpaceId)) {
      return residentSpaceId
    }
    const blankOrNullSpaceArg = (Object.hasOwn(args, 'spaceId') && isBlankOrLiteralNull(args['spaceId']))
      || (Array.isArray(refs) && refs.some(item => item !== null && typeof item === 'object' && !Array.isArray(item)
        && Object.hasOwn(item, 'spaceId') && isBlankOrLiteralNull(item['spaceId'])))
    if (blankOrNullSpaceArg) {
      const activeSpaces = visible.filter(space => !space.archived)
      if (activeSpaces.length === 1 && activeSpaces[0] !== undefined) {
        return activeSpaces[0].id
      }
    }
    if (missingPageKey) throw new SpaceStateError('page/not-found', 'the native page is unavailable')
    throw new SpaceStateError('page/not-found', 'select a logical space explicitly or list spaces first')
  }
  const operations = async (spaceId: string, requestId: string | null, editConfirmed = false): Promise<OrsusExecution> => {
    assertSpace(spaceId)
    const permissions = ctx.get('permissionPresets')
    if (permissions === undefined) throw new Error('native conversations require permission presets')
    const actorId = sessionLedgerActor(ctx, registry, agent, spaceId)
    const role = actorId === 'owner' ? 'owner' : registry.listMembers(spaceId).find(member => member.principalId === actorId)?.role
    const assertNotViewer = (): void => {
      if (role === 'guest') throw new SpaceStateError('page/forbidden', 'the member of this Session may only read this logical space')
    }
    const assertManager = (): void => {
      if (role !== 'owner' && role !== 'admin') {
        throw new SpaceStateError('page/forbidden', 'only an owner or admin of this logical space may change its team or settings')
      }
    }
    let set = registry.getSessionWorkSet(String(agent.id))
    if (agent.session.header.origin === 'subagent' && (set?.spaceId !== spaceId || set.purpose !== null)) {
      throw new SpaceStateError('page/forbidden', 'Delegated operations must remain inside their retained work set.')
    }
    if (agent.session.header.origin !== 'subagent' && (set?.spaceId !== spaceId || set.toolPreset !== permissions.current(agent.session)
      || set.purpose === 'conversation' && set.authorizedBy !== actorId)) {
      set = await registry.bindWorkSet({ spaceId, authorizedBy: actorId, aiMemberId: null, runId: null,
        sessionId: String(agent.id), purpose: 'conversation', spaceReadable: true, spaceWritable: true,
        readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
        toolPreset: permissions.current(agent.session), maxTokens: null, instruction: null })
      agent.session.append('space/context', { spaceId, taskPageId: null, runId: null, workSetRevision: set.revision,
        readablePageIds: [], toolPreset: set.toolPreset }, { ignorable: true })
    }
    if (set === undefined) throw new SpaceStateError('page/forbidden', 'The execution work set is unavailable.')
    const workSetId = set.id
    const assertRead = (pageId: string, revisionId?: string): void => {
      assertSpace(spaceId)
      if (registry.getPage(pageId)?.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'the page belongs to another logical space')
      registry.assertWorkSetPage(workSetId, pageId, 'read')
      registry.assertPageAction(pageId, actorId, 'read', revisionId)
    }
    const assertWrite = (pageId: string): void => {
      assertMutation(); assertRead(pageId)
      registry.assertWorkSetPage(workSetId, pageId, 'write')
      registry.assertPageAction(pageId, actorId, 'write')
    }
    const assertDestination = (id: string, parentId: string | null): void => {
      assertMutation(); assertSpace(id); assertNotViewer()
      if (id !== spaceId) throw new SpaceStateError('page/forbidden', 'the destination belongs to another logical space')
      if (parentId !== null) assertWrite(parentId)
      else if (agent.session.header.origin === 'subagent' && !set.spaceWritable) throw new SpaceStateError('page/forbidden', 'The delegated scope does not permit root creation.')
    }
    const checkEditPolicy = (id: string): void => { assertNotViewer(); assertEditPolicy(id, editConfirmed) }
    const assertEdit = (pageId: string): void => { assertWrite(pageId); checkEditPolicy(spaceId) }
    const content = createContentCapabilities(registry, { spaceId, actorId, assertRead, assertWrite, assertDestination,
      assertSpace(id, action) { if (id !== null) assertSpace(id); if (action !== 'read') assertMutation() },
      assertRestore(pageId) { assertMutation(); registry.assertWorkSetRestorablePage(workSetId, pageId) },
      readRevision(pageId, revisionId) {
        assertRead(pageId, revisionId)
        const revision = registry.resolveWorkSetRevision(workSetId, pageId, revisionId)
        if (revision === undefined) throw new SpaceStateError('page/not-found', 'the requested page revision is unavailable')
        return revision
      } })
    const dataAuthority: NativeDataAuthority = { spaceId, actorId, workSetId,
      assertRead, assertWrite: assertEdit, assertMutation, assertCurrent: authorize,
      selectVersion: (pageId, versionId) => registry.resolveWorkSetRevision(workSetId, pageId, versionId)?.id }
    const data = nativeDataCapabilities(ctx, agent.session, dataAuthority)
    const reviewStatus = (taskId: string, sourceRunId: string | null) => nativeReviewObservation(ctx, actorId, taskId, sourceRunId,
      reference => nativeDataReferenceReadable(ctx, agent.session, dataAuthority, reference))
    const graph = nativeGraphCapabilities(ctx, { spaceId, actorId, scopeKey: `${agent.id}:${workSetId}`, selectVersion: id => registry.resolveWorkSetRevision(workSetId, id)?.id,
      assertCurrent: authorize, assertRead,
      canReadVersion: (id, revision) => registry.resolveWorkSetRevision(workSetId, id, revision) !== undefined, assertWrite: assertEdit })
    return { ...content, ...data.execution, ...graph.execution,
      ...createNativeProjectExecution({ registry, graph: ctx.projectGraph, graphScopeKey: `${agent.id}:${workSetId}`, graphSelectVersion: id => registry.resolveWorkSetRevision(workSetId, id)?.id, graphCanReadVersion: (id, revision) => registry.resolveWorkSetRevision(workSetId, id, revision) !== undefined, spaceId, actorId, assertRead, assertWrite: assertEdit,
        assertDestination: (id, parent) => { assertDestination(id, parent); checkEditPolicy(id) },
        assertManageSpace: (id) => { assertSpace(id); assertManager(); checkEditPolicy(id) } }),
      ...createNativeWorkExecution({ registry, spaceId, actorId, workSetId, executingAgentId: null,
        reviewAuthority: 'none', assertWrite, assertDestination, verifyDataEvidence: data.verifyDataEvidence,
        reviewStatus }),
      ...createNativeTeamExecution({ registry, spaceId, actorId, assertSpace, assertRead,
        assertManageTeam: (id) => { assertManager(); checkEditPolicy(id) },
        assertProfile: (profile) => { assertProfilePermissions(profile.toolPreset) },
        createAgent: request => registry.createDirectoryAgent(spaceId, request),
        undoActivity: request => registry.undoActivity({ spaceId, actorId, source: 'agent', ...request }) }),
      ...createNativeAgencyExecution({ registry, spaceId, actorId, workSetId, executingAgentId: null,
        assertRead, assertWrite, ...runtime, verifyDataEvidence: data.verifyDataEvidence,
        dispatch: (...args) => runtime.dispatch(...args, requestId) }),
      reviewRequest: runtime.reviewRequest, projectRun: runtime.projectRun,
      taskApply: (args, signal) => {
        checkEditPolicy(spaceId)
        return createNativeWorkExecution({ registry, spaceId, actorId, workSetId, executingAgentId: null,
          reviewAuthority: 'none', assertWrite: assertEdit, verifyDataEvidence: data.verifyDataEvidence,
          reviewStatus,
          assertDestination: (id, parent) => { assertDestination(id, parent); checkEditPolicy(id) } }).taskApply(args, signal)
      },
      taskPlan: (args, signal) => {
        checkEditPolicy(spaceId)
        return createNativeWorkExecution({ registry, spaceId, actorId, workSetId, executingAgentId: null,
          reviewAuthority: 'none', assertWrite: assertEdit, verifyDataEvidence: data.verifyDataEvidence, assertDestination,
          reviewStatus }).taskPlan(args, signal)
      },
    }
  }
  const forward = <K extends OrsusOperation>(operation: K): OrsusExecution[K] =>
    ((args, signal, call) => {
      const execute = async (): Promise<JsonValue> => {
        signal.throwIfAborted()
        const fields = args as Record<string, JsonValue>
        await ensureDelegatedSubagentWorkSet(ctx, registry, agent, fields)
        authorize()
        if (operation === 'reviewDecide') throw new SpaceStateError('page/forbidden', 'Only the admitted independent reviewer Session can record this decision. The coordinator can request AI review with canti_review_request, or start canti_project_run for authorized full-project acceptance.')
        const requestId = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')?.requestId ?? null
        if (operation === 'spaceApply' && fields['action'] === 'create') {
          assertMutation()
          const creation = createContentCapabilities(registry, { spaceId: `host-conversation:${agent.id}`, actorId: 'owner',
            assertRead(pageId, revisionId) { authorize(); registry.assertPageAction(pageId, 'owner', 'read', revisionId) },
            assertWrite(pageId) { assertMutation(); registry.assertPageAction(pageId, 'owner', 'write') },
            assertDestination(id, parentId) { assertMutation(); assertSpace(id); if (parentId !== null) registry.assertPageAction(parentId, 'owner', 'write') },
            assertSpace(id, action) { authorize(); if (id !== null) assertSpace(id); if (action !== 'read') assertMutation() },
            assertRestore(pageId) { assertMutation(); registry.assertPageAction(pageId, 'owner', 'write') },
            readRevision(pageId, revisionId) {
              authorize()
              const revision = registry.resolveReadableRevision(pageId, 'owner', revisionId)
              if (revision === undefined) throw new SpaceStateError('page/not-found', 'the requested page revision is unavailable')
              return revision
            } })
          const result = await creation.spaceApply(fields as OrsusArguments<'spaceApply'>, signal)
          if (result !== null && typeof result === 'object' && !Array.isArray(result) && typeof result['spaceId'] === 'string') {
            selectNativeConversationContext(ctx, registry, agent, result['spaceId'], null)
          }
          return result
        }
        if (operation === 'reviewRequest' || operation === 'projectRun' && fields['action'] !== 'observe') assertMutation()
        if (operation === 'teamApply') {
          if (agent.session.header.origin === 'subagent') throw new SpaceStateError('page/forbidden', 'Delegate team configuration to the authorized coordinator.')
          const profile = fields['profile']
          if (profile !== null && typeof profile === 'object' && !Array.isArray(profile)
            && typeof profile['modelId'] === 'string' && typeof profile['toolPreset'] === 'string') {
            assertProfilePermissions(profile['toolPreset'])
            const split = profile['modelId'].indexOf('/')
            if (split < 1) throw new SpaceStateError('page/forbidden', 'select an available provider/model for the Agent')
            const llm = ctx.get('llm')
            if (llm === undefined) throw new Error('native Agent configuration requires the model registry')
            await llm.resolveModelInfo(profile['modelId'].slice(0, split), profile['modelId'].slice(split + 1))
          }
        }
        if (operation === 'agentDispatch' || operation === 'agentControl'
          && fields['action'] !== 'cancel') {
          const memberId = typeof fields['agentProfile'] === 'string' ? fields['agentProfile']
            : typeof fields['attemptId'] === 'string' ? registry.getRun(fields['attemptId']).ownerPrincipalId : null
          const member = memberId === null ? undefined : registry.getAgent(memberId)
          if (member === undefined) throw new SpaceStateError('page/not-found', 'the task-owning Agent is unavailable')
          assertProfilePermissions(member.toolPreset)
        }
        if (operation === 'spaceQuery' && fields['view'] === 'list') {
          const rights = new Map<string, string>()
          for (const space of registry.visibleSpaces('owner')) {
            try {
              const actorId = sessionLedgerActor(ctx, registry, agent, space.id)
              if (actorId === 'owner' || registry.visibleSpaces(actorId).some(seen => seen.id === space.id)) rights.set(space.id, actorId)
            } catch (error) {
              if (!(error instanceof SpaceStateError)) throw error
            }
          }
          const spaces = registry.visibleSpaces('owner').filter(space => rights.has(space.id))
            .sort((left, right) => left.id.localeCompare(right.id))
          const cursor = fields['cursor']
          const start = typeof cursor === 'string' ? Math.max(0, spaces.findIndex(space => space.id === cursor) + 1) : 0
          const limit = typeof fields['limit'] === 'number' ? fields['limit'] : 50
          const selected = spaces.slice(start, start + limit)
          const authorization = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')
          const modelId = authorization?.modelId ?? (agent.options.provider !== undefined && agent.options.model !== undefined
            ? `${agent.options.provider}/${agent.options.model}` : null)
          return json({ items: selected.map(space => ({ spaceId: space.id, title: space.title, revision: space.revision,
            dataRoot: { sourceKind: 'space', scopeId: space.id, objectId: 'root' },
            sessionRoot: { sourceKind: 'session', scopeId: space.id, objectId: 'root' },
            fileRoots: registry.snapshot(space.id, rights.get(space.id) ?? 'owner').mounts.filter(mount => mount.status === 'active').map(mount =>
              ({ sourceKind: 'files', scopeId: mount.id, objectId: 'root', name: mount.label })),
            status: space.archived ? 'archived' : 'active', homeNodeId: space.homeNodeId })), total: spaces.length,
          conversation: { modelId,
            toolPreset: ctx.get('permissionPresets')?.current(agent.session) ?? null },
          nextCursor: start + selected.length < spaces.length ? selected.at(-1)?.id ?? null : null })
        }
        const spaceId = spaceFor(fields)
        const needsSpaceNormalization = Object.hasOwn(fields, 'spaceId')
          && (isBlankOrLiteralNull(fields['spaceId'])
            || (typeof fields['spaceId'] === 'string' && fields['spaceId'] !== spaceId))
        const rawRefs = fields['refs']
        const needsRefsNormalization = Array.isArray(rawRefs)
          && rawRefs.some(item => item !== null && typeof item === 'object' && !Array.isArray(item)
            && (!Object.hasOwn(item, 'spaceId') || isBlankOrLiteralNull(item['spaceId'])))
        const needsParentNormalization = Object.hasOwn(fields, 'parentNodeId')
          && typeof fields['parentNodeId'] === 'string' && isBlankOrLiteralNull(fields['parentNodeId'])
        const normalizedArgs = (needsSpaceNormalization || needsRefsNormalization || needsParentNormalization)
          ? {
            ...args,
            ...needsSpaceNormalization ? { spaceId } : {},
            ...needsParentNormalization ? { parentNodeId: null } : {},
            ...needsRefsNormalization && Array.isArray(rawRefs)
              ? {
                refs: rawRefs.map(item => (item !== null && typeof item === 'object' && !Array.isArray(item)
                  && (!Object.hasOwn(item, 'spaceId') || isBlankOrLiteralNull(item['spaceId']))
                  ? { ...item, spaceId }
                  : item)),
              }
              : {},
          }
          : args
        const normalizedFields = normalizedArgs as Record<string, JsonValue>
        const bound = await operations(spaceId, requestId)
        let rawResult: JsonValue
        try {
          rawResult = await bound[operation](normalizedArgs, signal, call)
        } catch (error) {
          if (isNotFoundError(error)) {
            const bridged = await tryV7WorkspaceOperation(ctx, registry, agent, operation, normalizedFields, spaceId, assertMutation)
            if (bridged !== undefined) {
              rawResult = bridged
            } else {
              throw error
            }
          } else {
            if (!(error instanceof ContentCapabilityError) || error.code !== 'APPROVAL_REQUIRED') throw error
            const approval = ctx.get('approval')
            if (approval === undefined) throw error
            let outcome: Awaited<ReturnType<typeof approval.request>>
            try {
              outcome = await approval.request({
                agent,
                toolName: `canti:${operation}`,
                ...(call?.callId === undefined ? {} : { callId: call.callId }),
                reason: error.message,
                signal,
              })
            } catch {
              throw error
            }
            if (outcome !== 'allowed-once') throw error
            const confirmedBound = await operations(spaceId, requestId, true)
            rawResult = await confirmedBound[operation](normalizedArgs, signal, call)
          }
        }
        const result = fallbackV7QueryResult(ctx, registry, agent, operation, normalizedFields, spaceId, rawResult)
        const value = result !== null && typeof result === 'object' && !Array.isArray(result) ? result : null
        const resource = value?.['executionResource']
        const resourceProjectId = resource !== null && typeof resource === 'object' && !Array.isArray(resource)
          && typeof resource['projectId'] === 'string' && !isBlankOrLiteralNull(resource['projectId'])
          ? resource['projectId'] : undefined
        const selectedProjectId = typeof normalizedFields['projectId'] === 'string' && !isBlankOrLiteralNull(normalizedFields['projectId'])
          ? normalizedFields['projectId']
          : typeof value?.['projectId'] === 'string' && !isBlankOrLiteralNull(value['projectId'])
            ? value['projectId']
            : typeof normalizedFields['primaryProjectId'] === 'string' && !isBlankOrLiteralNull(normalizedFields['primaryProjectId'])
              ? normalizedFields['primaryProjectId'] : resourceProjectId
        const currentSpace = registry.getSpace(spaceId)
        if (currentSpace !== undefined && !currentSpace.archived && agent.session.header.origin !== 'subagent') {
          const project = selectedProjectId === undefined ? undefined : registry.getPage(selectedProjectId)
          const nativeProjectSelection = project === undefined
            ? undefined
            : project.spaceId === spaceId && project.organizationRole === 'project' && project.lifecycle === 'active'
              ? selectedProjectId
              : null
          selectNativeConversationContext(ctx, registry, agent, spaceId, nativeProjectSelection)
        }
        return result
      }
      const result = pending.catch(() => undefined).then(execute)
      pending = result
      return result
    }) as OrsusExecution[K]
  return forwardedExecution(forward)
}

/**
 * Build the full tool execution table from one per-operation forwarder.
 * @param forward - returns the handler for the named operation.
 * @returns a handler for every Orsus tool operation.
 */
export function forwardedExecution(
  forward: <K extends OrsusOperation>(operation: K) => OrsusExecution[K],
): OrsusExecution {
  return {
    spaceQuery: forward('spaceQuery'), spaceApply: forward('spaceApply'), projectQuery: forward('projectQuery'),
    projectApply: forward('projectApply'), projectPlan: forward('projectPlan'), contentFind: forward('contentFind'),
    contentRead: forward('contentRead'), contentEdit: forward('contentEdit'), contentOrganize: forward('contentOrganize'),
    taskQuery: forward('taskQuery'), taskApply: forward('taskApply'), taskPlan: forward('taskPlan'),
    taskTransition: forward('taskTransition'), reviewDecide: forward('reviewDecide'), reviewRequest: forward('reviewRequest'), projectRun: forward('projectRun'), teamQuery: forward('teamQuery'),
    teamApply: forward('teamApply'), activityUndo: forward('activityUndo'), agentDispatch: forward('agentDispatch'), agentObserve: forward('agentObserve'),
    agentControl: forward('agentControl'), artifactSubmit: forward('artifactSubmit'),
    projectGraphOverview: forward('projectGraphOverview'),
    projectGraphExpand: forward('projectGraphExpand'),
    projectGraphPath: forward('projectGraphPath'),
    projectGraphInspect: forward('projectGraphInspect'),
    projectGraphChanges: forward('projectGraphChanges'),
    projectExecutionNext: forward('projectExecutionNext'),
    projectCheckpoint: forward('projectCheckpoint'),
    dataTreeQuery: forward('dataTreeQuery'),
    dataObjectRead: forward('dataObjectRead'),
    dataReferenceResolve: forward('dataReferenceResolve'),
    dataChangeApply: forward('dataChangeApply'),
    dataHistoryQuery: forward('dataHistoryQuery'),
    dataSnapshotCreate: forward('dataSnapshotCreate'),
    dataChangeObserve: forward('dataChangeObserve'),
  }
}
