/**
 * Model-facing tools and system prompt guidance for the v7 workspace domain:
 * `workspace_list`, `workspace_get`, `workspace_act`, and `workspace_activity`.
 * @module @moonweaveai/dsh-experimental-workspace-domain/tools
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-autonomy'
import { residentBindingForSession } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-space'
import type {} from '@moonweaveai/dsh-system-prompt'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/dsh-tools'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/dsh-util-values'
import type { ActOptions, WorkspaceDomainService } from './definition.ts'
import { WorkspaceKindUnknown } from './errors.ts'
import { EntityId, type EntityFilter, type WorkspaceActor, type WorkspaceEntity } from './types.ts'

/** Package identifier used to attest workspace domain tools. */
export const WORKSPACE_DOMAIN_PLUGIN = '@moonweaveai/dsh-experimental-workspace-domain'

const DEFAULT_LIST_LIMIT = 50
const MAX_LIST_LIMIT = 100
const DEFAULT_ACTIVITY_LIMIT = 20
const MAX_ACTIVITY_LIMIT = 100
const QUERY_SCAN_MIN = 200

const LIST_PARAMETERS = {
  kind: {
    type: 'string',
    required: true,
    description: "Entity kind to list (e.g. 'task', 'project', 'milestone', 'run', 'block', 'goal', 'doc', 'person', 'team', 'role', 'group', 'message', 'schedule', 'automation', 'plugin', 'skill', 'inbox', 'label').",
  },
  spaceId: {
    type: 'string',
    description: 'Optional Space ID; defaults to the active Space.',
  },
  query: {
    type: 'string',
    description: 'Optional case-insensitive text filter matched against entity fields.',
  },
  where: {
    type: 'object',
    additionalProperties: true,
    description: 'Optional exact field filter passed to the entity kind adapter.',
  },
  limit: {
    type: 'integer',
    description: 'Maximum entities to return (default 50, max 100).',
  },
  cursor: {
    type: 'string',
    description: 'Optional pagination cursor from a previous workspace_list call.',
  },
} as const

/** Output properties both paged tools report. */
const PAGE_PROPERTIES = {
  count: { type: 'integer', required: true },
  items: { type: 'array', required: true },
  nextCursor: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
} as const

const LIST_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    spaceId: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    ...PAGE_PROPERTIES,
  },
} as const

const GET_PARAMETERS = {
  kind: {
    type: 'string',
    required: true,
    description: 'Entity kind to read.',
  },
  id: {
    type: 'string',
    required: true,
    description: 'Entity ID to read.',
  },
  spaceId: {
    type: 'string',
    description: 'Optional Space ID; defaults to the active Space.',
  },
} as const

const GET_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    spaceId: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    id: { type: 'string', required: true },
    entity: { type: 'object', additionalProperties: true, required: true },
  },
} as const

const ACT_PARAMETERS = {
  action: {
    type: 'string',
    required: true,
    description: "Registered workspace action name (e.g. 'createTask', 'updateTask', 'addSubtask', 'toggleSubtask', 'moveTask', 'createProject', 'updateProject', 'createMilestone', 'startRun', 'updateRun', 'createBlock', 'updateBlock', 'moveBlock', 'createGoal', 'updateGoal', 'createKeyResult', 'updateKeyResult', 'checkIn', 'createDoc', 'writeDoc', 'renameDoc', 'moveDoc', 'deleteDoc', 'restoreDoc', 'createComment', 'sendMessage', 'createSchedule', 'createAutomation', 'installPlugin', 'enablePlugin', 'setAccess', 'createSkill').",
  },
  input: {
    type: 'object',
    additionalProperties: true,
    required: true,
    description: 'JSON input object for the workspace action.',
  },
  spaceId: {
    type: 'string',
    description: 'Optional Space ID; defaults to the active Space.',
  },
  force: {
    type: 'boolean',
    description: 'Optional force flag when overriding active entity bindings.',
  },
} as const

const ACT_OUTPUT = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean', required: true },
    spaceId: { type: 'string', required: true },
    action: { type: 'string', required: true },
  },
} as const

const ACTIVITY_PARAMETERS = {
  spaceId: {
    type: 'string',
    description: 'Optional Space ID; defaults to the active Space.',
  },
  limit: {
    type: 'integer',
    description: 'Maximum activity rows to return (default 20, max 100).',
  },
  entityKind: {
    type: 'string',
    description: 'Optional filter by entity kind.',
  },
  entityId: {
    type: 'string',
    description: 'Optional filter by entity ID.',
  },
  op: {
    type: 'string',
    description: 'Optional filter by action name.',
  },
} as const

const ACTIVITY_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    spaceId: { type: 'string', required: true },
    ...PAGE_PROPERTIES,
  },
} as const

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.trunc(value), 1), max)
}

function isBlankOrLiteralNull(value: unknown): boolean {
  if (typeof value !== 'string') return true
  const normalized = value.trim().toLowerCase()
  return normalized === '' || normalized === 'null' || normalized === 'undefined'
}

function normalizeSpaceId(spaceId: string | undefined): string | undefined {
  if (spaceId === undefined || isBlankOrLiteralNull(spaceId)) return undefined
  return spaceId.trim()
}

function sanitizeWhere(
  where: Readonly<Record<string, JsonValue>> | undefined,
): Readonly<Record<string, JsonValue>> | undefined {
  if (where === undefined) return undefined
  if (!Object.hasOwn(where, 'spaceId') || !isBlankOrLiteralNull(where['spaceId'])) return where
  const cleaned: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(where)) {
    if (key === 'spaceId') continue
    cleaned[key] = value
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined
}

const DOC_ACTION_ALIASES: Readonly<Record<string, string>> = {
  archiveDoc: 'deleteDoc',
  trashDoc: 'deleteDoc',
  removeDoc: 'deleteDoc',
  updateDoc: 'writeDoc',
  editDoc: 'writeDoc',
}

const DOC_ID_ACTIONS: ReadonlySet<string> = new Set([
  'writeDoc', 'deleteDoc', 'renameDoc', 'moveDoc', 'restoreDoc', 'setDocMeta',
])

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000

const PRIORITY_NAMES: Readonly<Record<string, number>> = {
  urgent: 4,
  p0: 4,
  high: 3,
  p1: 3,
  medium: 2,
  med: 2,
  p2: 2,
  low: 1,
  p3: 1,
  none: 0,
  p4: 0,
}

const TASK_STATUS_ALIASES: Readonly<Record<string, string>> = {
  in_progress: 'progress',
  'in-progress': 'progress',
  'in progress': 'progress',
  doing: 'progress',
  active: 'progress',
  working: 'progress',
  completed: 'done',
  complete: 'done',
  finished: 'done',
  cancelled: 'canceled',
  to_do: 'todo',
  'to-do': 'todo',
  open: 'todo',
  in_review: 'review',
  'in-review': 'review',
}

const UPDATE_TASK_PATCH_FIELDS: ReadonlySet<string> = new Set([
  'title', 'name', 'status', 'prio', 'priority', 'assignee', 'labels', 'start', 'due',
  'est', 'blocked', 'blockedBy', 'relates', 'desc', 'description', 'subs', 'recurring',
  'milestone', 'canceledReason', 'sessionId',
])

const UPDATE_PROJECT_PATCH_FIELDS: ReadonlySet<string> = new Set([
  'name', 'title', 'lead', 'members', 'health', 'due', 'hue', 'description', 'desc', 'goalId', 'goal', 'kr',
])

const UPDATE_GOAL_PATCH_FIELDS: ReadonlySet<string> = new Set([
  'title', 'name', 'desc', 'description', 'owner', 'end', 'people', 'confidence', 'health', 'done',
])

const UPDATE_KR_PATCH_FIELDS: ReadonlySet<string> = new Set([
  'name', 'title', 'current', 'target',
])

function isPlainRecord(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isoDateToUtcDay(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!ISO_DATE_RE.test(trimmed)) return undefined
  const parsed = Date.parse(`${trimmed}T00:00:00Z`)
  return Number.isNaN(parsed) ? undefined : Math.floor(parsed / DAY_MS)
}

function utcDayToIsoDate(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined
  return new Date(value * DAY_MS).toISOString().slice(0, 10)
}

function renameField(target: Record<string, JsonValue>, from: string, to: string): boolean {
  if (target[to] !== undefined || target[from] === undefined) return false
  target[to] = target[from]
  Reflect.deleteProperty(target, from)
  return true
}

function normalizeTaskFields(target: Record<string, JsonValue>): boolean {
  let changed = false
  if (renameField(target, 'name', 'title')) changed = true
  if (renameField(target, 'description', 'desc')) changed = true
  if (renameField(target, 'priority', 'prio')) changed = true
  if (typeof target['prio'] === 'string') {
    const mapped = PRIORITY_NAMES[target['prio'].trim().toLowerCase()]
    if (mapped !== undefined) {
      target['prio'] = mapped
      changed = true
    }
  }
  if (typeof target['status'] === 'string') {
    const mapped = TASK_STATUS_ALIASES[target['status'].trim().toLowerCase()]
    if (mapped !== undefined) {
      target['status'] = mapped
      changed = true
    }
  }
  for (const field of ['due', 'start'] as const) {
    const day = isoDateToUtcDay(target[field])
    if (day !== undefined) {
      target[field] = day
      changed = true
    }
  }
  return changed
}

function normalizeProjectFields(target: Record<string, JsonValue>): boolean {
  let changed = false
  if (renameField(target, 'title', 'name')) changed = true
  if (renameField(target, 'desc', 'description')) changed = true
  const due = isoDateToUtcDay(target['due'])
  if (due !== undefined) {
    target['due'] = due
    changed = true
  }
  return changed
}

function normalizeGoalFields(target: Record<string, JsonValue>, allowConfidenceAlias: boolean): boolean {
  let changed = false
  if (renameField(target, 'name', 'title')) changed = true
  if (renameField(target, 'description', 'desc')) changed = true
  if (allowConfidenceAlias && renameField(target, 'health', 'confidence')) changed = true
  const isoEnd = utcDayToIsoDate(target['end'])
  if (isoEnd !== undefined) {
    target['end'] = isoEnd
    changed = true
  }
  return changed
}

function wrapPatchFields(
  target: Record<string, JsonValue>,
  patchFieldNames: ReadonlySet<string>,
): { readonly patch: Record<string, JsonValue> | undefined; readonly changed: boolean } {
  if (isPlainRecord(target['patch'])) {
    const copy: Record<string, JsonValue> = { ...target['patch'] }
    target['patch'] = copy
    return { patch: copy, changed: false }
  }
  const patch: Record<string, JsonValue> = {}
  let moved = false
  for (const key of Object.keys(target)) {
    if (!patchFieldNames.has(key)) continue
    const value = target[key]
    if (value === undefined) continue
    patch[key] = value
    Reflect.deleteProperty(target, key)
    moved = true
  }
  if (!moved) return { patch: undefined, changed: false }
  target['patch'] = patch
  return { patch, changed: true }
}

function hasOnlyProjectNameChange(input: Readonly<Record<string, JsonValue>>): boolean {
  if (typeof input['id'] !== 'string' || input['id'].trim() === '') return false
  if (isPlainRecord(input['patch'])) {
    const keys = Object.keys(input['patch'])
    const extraKeys = Object.keys(input).filter(key => key !== 'id' && key !== 'patch' && key !== 'spaceId')
    return extraKeys.length === 0 && keys.length === 1 && (keys[0] === 'name' || keys[0] === 'title')
  }
  const mutable = Object.keys(input).filter(key => key !== 'id' && key !== 'spaceId')
  return mutable.length === 1 && (mutable[0] === 'name' || mutable[0] === 'title')
}

function normalizeWorkspaceAction(
  service: WorkspaceDomainService,
  action: string,
  input: Readonly<Record<string, JsonValue>>,
): string {
  const actions = service.listActions()
  if (action === 'moveTask') {
    const hasProject = input['project'] !== undefined || input['projectId'] !== undefined
    const hasStatus = input['status'] !== undefined || (isPlainRecord(input['patch']) && input['patch']['status'] !== undefined)
    if (!hasProject && hasStatus && actions.includes('updateTask')) return 'updateTask'
  }
  if (action === 'updateProject' && hasOnlyProjectNameChange(input) && actions.includes('renameProject')) {
    return 'renameProject'
  }
  if (actions.includes(action)) return action
  const alias = DOC_ACTION_ALIASES[action]
  return alias !== undefined && actions.includes(alias) ? alias : action
}

function sanitizeActionInput(
  input: Readonly<Record<string, JsonValue>>,
  action: string,
): Readonly<Record<string, JsonValue>> {
  const cleaned: Record<string, JsonValue> = {}
  let changed = false
  for (const [key, value] of Object.entries(input)) {
    if (key === 'spaceId' && isBlankOrLiteralNull(value)) {
      changed = true
      continue
    }
    cleaned[key] = value
  }
  if (DOC_ID_ACTIONS.has(action) && cleaned['id'] === undefined) {
    const aliasId = typeof cleaned['docId'] === 'string' && cleaned['docId'].trim() !== ''
      ? cleaned['docId'].trim()
      : typeof cleaned['pageId'] === 'string' && cleaned['pageId'].trim() !== ''
        ? cleaned['pageId'].trim()
        : undefined
    if (aliasId !== undefined) {
      cleaned['id'] = aliasId
      delete cleaned['docId']
      delete cleaned['pageId']
      changed = true
    }
  }
  if (action === 'setDocMeta') {
    if (renameField(cleaned, 'projectId', 'project')) changed = true
    if (renameField(cleaned, 'goalId', 'goal')) changed = true
  }
  if (action === 'writeDoc' && cleaned['text'] === undefined) {
    const aliasText = typeof cleaned['content'] === 'string'
      ? cleaned['content']
      : typeof cleaned['body'] === 'string'
        ? cleaned['body']
        : typeof cleaned['markdown'] === 'string'
          ? cleaned['markdown']
          : undefined
    if (aliasText !== undefined) {
      cleaned['text'] = aliasText
      delete cleaned['content']
      delete cleaned['body']
      delete cleaned['markdown']
      changed = true
    }
  }
  if (action === 'createProject') {
    if (normalizeProjectFields(cleaned)) changed = true
  } else if (action === 'renameProject') {
    if (isPlainRecord(cleaned['patch']) && cleaned['name'] === undefined) {
      const patchName = cleaned['patch']['name'] ?? cleaned['patch']['title']
      if (typeof patchName === 'string') {
        cleaned['name'] = patchName
        delete cleaned['patch']
        changed = true
      }
    }
    if (renameField(cleaned, 'title', 'name')) changed = true
  } else if (action === 'updateProject') {
    const wrapped = wrapPatchFields(cleaned, UPDATE_PROJECT_PATCH_FIELDS)
    if (wrapped.changed) changed = true
    if (wrapped.patch !== undefined && normalizeProjectFields(wrapped.patch)) changed = true
  } else if (action === 'createTask') {
    if (renameField(cleaned, 'projectId', 'project')) changed = true
    if (normalizeTaskFields(cleaned)) changed = true
  } else if (action === 'updateTask') {
    const wrapped = wrapPatchFields(cleaned, UPDATE_TASK_PATCH_FIELDS)
    if (wrapped.changed) changed = true
    if (wrapped.patch !== undefined && normalizeTaskFields(wrapped.patch)) changed = true
  } else if (action === 'createMilestone') {
    if (renameField(cleaned, 'name', 'title')) changed = true
    if (renameField(cleaned, 'projectId', 'project')) changed = true
    if (renameField(cleaned, 'due', 'at')) changed = true
    if (renameField(cleaned, 'date', 'at')) changed = true
    const atDay = isoDateToUtcDay(cleaned['at'])
    if (atDay !== undefined) {
      cleaned['at'] = atDay
      changed = true
    }
  } else if (action === 'createGoal') {
    if (normalizeGoalFields(cleaned, false)) changed = true
  } else if (action === 'updateGoal') {
    const wrapped = wrapPatchFields(cleaned, UPDATE_GOAL_PATCH_FIELDS)
    if (wrapped.changed) changed = true
    if (wrapped.patch !== undefined && normalizeGoalFields(wrapped.patch, true)) changed = true
  } else if (action === 'createKeyResult') {
    if (renameField(cleaned, 'goalId', 'goal')) changed = true
    if (renameField(cleaned, 'title', 'name')) changed = true
  } else if (action === 'updateKeyResult') {
    if (renameField(cleaned, 'goalId', 'goal')) changed = true
    if (renameField(cleaned, 'krId', 'kr')) changed = true
    const wrapped = wrapPatchFields(cleaned, UPDATE_KR_PATCH_FIELDS)
    if (wrapped.changed) changed = true
    if (wrapped.patch !== undefined && renameField(wrapped.patch, 'title', 'name')) changed = true
  } else if (action === 'checkIn') {
    if (renameField(cleaned, 'goalId', 'goal')) changed = true
    if (renameField(cleaned, 'note', 'text')) changed = true
    if (renameField(cleaned, 'summary', 'text')) changed = true
  } else if (action === 'linkProject') {
    if (renameField(cleaned, 'goalId', 'goal')) changed = true
    if (renameField(cleaned, 'projectId', 'project')) changed = true
  }
  return changed ? cleaned : input
}

/** The trimmed space id a `space/context` event carries; absent payloads and blank or literal-null ids yield undefined. */
function contextEventSpaceId(data: object | null | undefined): string | undefined {
  if (data === null || data === undefined || !('spaceId' in data) || typeof data.spaceId !== 'string') return undefined
  return isBlankOrLiteralNull(data.spaceId) ? undefined : data.spaceId.trim()
}

interface OptionalApprovalFace {
  effectivePolicy?(session: unknown): 'ask' | 'never'
  request?(req: {
    readonly agent: NonNullable<ToolRunContext['agent']>
    readonly toolName: string
    readonly callId?: ToolRunContext['callId']
    readonly reason?: string
    readonly capability?: string
    readonly signal: AbortSignal
  }): Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>
}

interface OptionalWorkspacesFace {
  get?(id: string): { readonly path?: string | null } | undefined
}

interface OptionalWorkingDirectoryFace {
  get?(session: unknown): string | null | undefined
}

function sessionHasOpenTurn(session: NonNullable<ToolRunContext['agent']>['session']): boolean {
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const events = session.snapshotEvents()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const type: string | undefined = events[index]?.type
    if (type === 'turn/start') return true
    if (type === 'turn/end') return false
  }
  return false
}

function sessionSpaceIdOfAgent(ctx: Context, agent: ToolRunContext['agent']): string | undefined {
  if (agent === undefined) return undefined
  const workSet = ctx.spaceRegistry.getSessionWorkSet(String(agent.id))
  if (workSet !== undefined) return workSet.spaceId
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const events = agent.session.snapshotEvents()
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    const type: string | undefined = event?.type
    if (event !== undefined && type === 'space/context') {
      const spaceId = contextEventSpaceId(event.data)
      if (spaceId !== undefined) return spaceId
    }
  }
  return undefined
}

function defaultSpaceId(ctx: Context): string | undefined {
  const spaces = ctx.spaceRegistry.listSpaces()
  return (spaces.find(space => !space.archived) ?? spaces[0])?.id
}

function boundResidentOfAgent(ctx: Context, agent: ToolRunContext['agent']): string | undefined {
  if (agent === undefined) return undefined
  const bindings = ctx.get('residentBindings')
  if (bindings !== undefined) {
    try {
      const bound = residentBindingForSession(bindings, agent.session, id => ctx.get('sessions')?.get(id))
      if (bound !== undefined) return bound.residentId
    } catch {
      const direct = bindings.boundResidentId(agent.session.id)
      if (direct !== undefined) return direct
    }
  }
  const teamService: unknown = ctx.get('agentTeams' as string)
  if (typeof teamService === 'object' && teamService !== null && 'tryMembership' in teamService
    && typeof teamService.tryMembership === 'function') {
    try {
      const membership: unknown = (teamService as { tryMembership(target: unknown): unknown }).tryMembership(agent)
      if (typeof membership === 'object' && membership !== null && 'orgIdentity' in membership) {
        const orgIdentity = (membership as { readonly orgIdentity?: { readonly residentId?: unknown } }).orgIdentity
        if (typeof orgIdentity?.residentId === 'string' && orgIdentity.residentId.trim() !== '') {
          return orgIdentity.residentId.trim()
        }
      }
    } catch (_error: unknown) {
      // Optional team membership lookup failed; continue checking resident threads.
    }
  }
  const residents = ctx.get('residents')
  if (residents !== undefined && typeof residents.list === 'function' && typeof residents.threads === 'function') {
    for (const resident of residents.list()) {
      if (residents.threads(resident.id).some(thread => thread.sessionId === agent.session.id)) {
        return resident.id
      }
    }
  }
  return undefined
}

function resolveActorForAgent(ctx: Context, agent: ToolRunContext['agent'], requestedSpaceId?: string): WorkspaceActor {
  const explicitSpace = normalizeSpaceId(requestedSpaceId)
  const residentId = boundResidentOfAgent(ctx, agent)
  if (residentId !== undefined) {
    const resident = ctx.residents.get(residentId as never)
    const spaceId = explicitSpace ?? resident?.charter.personaPage.spaceId ?? defaultSpaceId(ctx)
    if (spaceId === undefined) throw new Error('No active workspace Space is available for this agent.')
    return { kind: 'agent', id: residentId, spaceId }
  }
  const spaceId = explicitSpace ?? sessionSpaceIdOfAgent(ctx, agent) ?? defaultSpaceId(ctx)
  if (spaceId === undefined) throw new Error('No active workspace Space is available.')
  const activeMembers = ctx.spaceRegistry.listMembers(spaceId).filter(member => member.status === 'active')
  const principal = activeMembers.find(member => member.role === 'owner')
    ?? activeMembers.find(member => member.role === 'admin')
    ?? activeMembers.find(member => member.role === 'member')
    ?? activeMembers[0]
  if (principal === undefined) throw new Error(`No active member found in workspace Space '${spaceId}'.`)
  return { kind: 'human', id: principal.principalId, spaceId }
}

function approvingPrincipalFor(ctx: Context, spaceId: string): string {
  const members = ctx.spaceRegistry.listMembers(spaceId).filter(member => member.status === 'active')
  return members.find(member => member.role === 'owner')?.principalId
    ?? members.find(member => member.role === 'admin')?.principalId
    ?? members[0]?.principalId
    ?? 'owner'
}

/**
 * Resolve the calling {@link WorkspaceActor} from the executing agent session and Space registry.
 * Resident sessions resolve to `{ kind: 'agent', id, spaceId }`; ordinary sessions resolve to the
 * active Space owner or member principal.
 * @param ctx - Host context holding `spaceRegistry`, `residents`, and optional `residentBindings`.
 * @param exec - tool execution context.
 * @param requestedSpaceId - optional explicit Space ID from tool arguments.
 * @returns the resolved workspace actor.
 */
export function resolveWorkspaceActor(ctx: Context, exec: ToolRunContext, requestedSpaceId?: string): WorkspaceActor {
  return resolveActorForAgent(ctx, exec.agent, requestedSpaceId)
}

function toJsonValue(value: unknown): JsonValue {
  const snapshot = snapshotJsonValue(value)
  return snapshot === undefined ? null : snapshot as JsonValue
}

function unknownKindMessage(kind: string, service: WorkspaceDomainService): string {
  const available = service.listKinds()
  return available.length === 0
    ? `Workspace entity kind '${kind}' is not registered.`
    : `Workspace entity kind '${kind}' is not registered. Available kinds: ${available.join(', ')}.`
}

/**
 * Build the four model-facing workspace domain tools: `workspace_list`, `workspace_get`,
 * `workspace_act`, and `workspace_activity`.
 * @param ctx - Host context used to resolve the calling actor and Space.
 * @param service - workspace domain service backing queries, actions, and activity reads.
 * @returns tool definitions in registration order.
 */
export function createWorkspaceTools(ctx: Context, service: WorkspaceDomainService): ToolDefinition[] {
  const listTool = defineTool({
    name: 'workspace_list',
    description: 'List workspace entities of a registered kind (tasks, projects, milestones, blocks, docs, people, teams, roles, groups, messages, automations, plugins, skills, inbox, labels) in the active Space.',
    parameters: LIST_PARAMETERS,
    output: {
      schema: LIST_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ summary: `${value.count} ${value.kind}(s)` }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const actor = resolveWorkspaceActor(ctx, exec, args.spaceId)
      const limit = clampLimit(args.limit, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT)
      const needle = args.query?.trim().toLowerCase() ?? ''
      const where = sanitizeWhere(args.where)
      const filter: EntityFilter = {
        limit: needle === '' ? limit : Math.max(limit * 4, QUERY_SCAN_MIN),
        ...(where === undefined ? {} : { where }),
        ...(args.cursor === undefined || needle !== '' ? {} : { cursor: args.cursor }),
      }
      let page
      try {
        page = service.query(args.kind, filter, actor)
      } catch (error) {
        if (error instanceof WorkspaceKindUnknown) throw new Error(unknownKindMessage(args.kind, service))
        throw error
      }
      const matched = needle === ''
        ? page.items
        : page.items.filter(item => JSON.stringify(item).toLowerCase().includes(needle)).slice(0, limit)
      return Promise.resolve({
        spaceId: actor.spaceId,
        kind: args.kind,
        count: matched.length,
        items: matched.map(item => toJsonValue(item)),
        nextCursor: needle === '' ? page.nextCursor : null,
      })
    },
    presentCall: args => ({ card: 'generic', kind: 'read', title: `List ${args.kind}` }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: `List ${args.kind}` },
  })

  const getTool = defineTool({
    name: 'workspace_get',
    description: 'Read one workspace entity by kind and ID in the active Space.',
    parameters: GET_PARAMETERS,
    output: {
      schema: GET_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ summary: `${value.kind}/${value.id}` }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const actor = resolveWorkspaceActor(ctx, exec, args.spaceId)
      let entity
      try {
        entity = service.get(args.kind, EntityId(args.id), actor)
      } catch (error) {
        if (error instanceof WorkspaceKindUnknown) throw new Error(unknownKindMessage(args.kind, service))
        throw error
      }
      if (entity === undefined) {
        throw new Error(`Workspace entity '${args.kind}/${args.id}' was not found in Space '${actor.spaceId}'.`)
      }
      return Promise.resolve({
        spaceId: actor.spaceId,
        kind: args.kind,
        id: args.id,
        entity: toJsonValue(entity) as Record<string, JsonValue>,
      })
    },
    presentCall: args => ({ card: 'generic', kind: 'read', title: `Get ${args.kind}` }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: `Get ${args.kind}` },
  })

  const actTool = defineTool({
    name: 'workspace_act',
    description: 'Run a registered workspace domain action (such as createTask, updateTask, moveTask, createProject, updateProject, createDoc, writeDoc, renameDoc, deleteDoc, createBlock, or sendMessage). Sensitive agent actions are governed by workspace autonomy and Human Inbox approvals.',
    parameters: ACT_PARAMETERS,
    output: {
      schema: ACT_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({
        summary: value.ok
          ? `${value.action}: ok`
          : `${value.action}: ${typeof value['status'] === 'string' ? value['status'] : 'failed'}`,
      }),
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const actor = resolveWorkspaceActor(ctx, exec, args.spaceId)
      let actOptions: ActOptions = {
        ...(args.force === undefined ? {} : { force: args.force }),
        ...(exec.agent === undefined ? {} : { sessionId: String(exec.agent.id) }),
      }
      const actionName = normalizeWorkspaceAction(service, args.action, args.input)
      const sanitizedInput = sanitizeActionInput(args.input, actionName)
      if (actor.kind === 'agent' && exec.agent !== undefined && typeof service.inspectApproval === 'function') {
        const approval = ctx.get('approval' as string) as OptionalApprovalFace | undefined
        if (approval?.request !== undefined
          && approval.effectivePolicy?.(exec.agent.session) !== 'never'
          && sessionHasOpenTurn(exec.agent.session)) {
          const requirement = await service.inspectApproval(actionName, sanitizedInput, actor, actOptions)
          if (requirement !== undefined) {
            const label = requirement.target.label ?? requirement.target.id
            const decision = await approval.request({
              agent: exec.agent,
              toolName: 'workspace_act',
              callId: exec.callId,
              reason: `Allow agent to run workspace action '${actionName}' on ${requirement.target.kind} '${label}' (${requirement.ask.key})?`,
              ...(requirement.capability === undefined ? {} : { capability: requirement.capability }),
              signal: exec.signal,
            })
            if (decision === 'allowed-once') {
              actOptions = { ...actOptions, approvedBy: approvingPrincipalFor(ctx, actor.spaceId) }
            } else if (decision === 'rejected' || decision === 'cancelled') {
              return {
                ok: false,
                spaceId: actor.spaceId,
                action: actionName,
                status: 'refused',
                reason: { key: 'act.denied', params: { action: actionName } },
                message: `Action '${actionName}' was ${decision} by the user.`,
              }
            }
          }
        }
      }
      const result = await service.act(
        actionName,
        sanitizedInput,
        actor,
        Object.keys(actOptions).length === 0 ? undefined : actOptions,
      )
      if (result.ok) {
        return {
          ok: true,
          spaceId: actor.spaceId,
          action: actionName,
          activityId: result.id,
          value: toJsonValue(result.value),
          patches: result.patches.map(patch => ({ kind: patch.kind, id: patch.id, rev: patch.rev, op: patch.op })),
          ...(result.undo === undefined ? {} : { undoId: result.undo.id }),
        }
      }
      if (result.status === 'pending') {
        return {
          ok: false,
          spaceId: actor.spaceId,
          action: args.action,
          status: 'pending-approval',
          itemId: result.itemId,
          reason: toJsonValue(result.reason),
          message: `Action '${args.action}' requires human approval and was queued in the Human Inbox (itemId: ${result.itemId}). Wait for a human member to decide it.`,
        }
      }
      if (result.status === 'in-use') {
        return {
          ok: false,
          spaceId: actor.spaceId,
          action: args.action,
          status: 'in-use',
          reason: toJsonValue(result.reason),
          bindings: toJsonValue(result.bindings),
          message: `Action '${args.action}' is blocked by ${result.bindings.length} active binding(s). Pass force: true only after confirming.`,
        }
      }
      const available = result.reason.key === 'act.unknown-action' ? service.listActions() : undefined
      const detail = result.reason.params === undefined ? '' : ` (${JSON.stringify(result.reason.params)})`
      const suffix = available !== undefined && available.length > 0 ? ` Available actions: ${available.join(', ')}.` : ''
      return {
        ok: false,
        spaceId: actor.spaceId,
        action: args.action,
        status: result.status,
        reason: toJsonValue(result.reason),
        ...(available === undefined ? {} : { availableActions: [...available] }),
        message: `Action '${args.action}' failed (${result.status}: ${result.reason.key}${detail}).${suffix}`,
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'execute', title: `Workspace ${args.action}` }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: `Workspace ${args.action}` },
  })

  const activityTool = defineTool({
    name: 'workspace_activity',
    description: 'Read recent workspace activity rows in the active Space, newest first.',
    parameters: ACTIVITY_PARAMETERS,
    output: {
      schema: ACTIVITY_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ summary: `${value.count} activity row(s)` }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const actor = resolveWorkspaceActor(ctx, exec, args.spaceId)
      const limit = clampLimit(args.limit, DEFAULT_ACTIVITY_LIMIT, MAX_ACTIVITY_LIMIT)
      const page = service.activity({
        limit,
        ...(args.entityKind === undefined ? {} : { entityKind: args.entityKind }),
        ...(args.entityId === undefined ? {} : { entityId: EntityId(args.entityId) }),
        ...(args.op === undefined ? {} : { op: args.op }),
      }, actor)
      return Promise.resolve({
        spaceId: actor.spaceId,
        count: page.items.length,
        items: page.items.map(item => toJsonValue(item)),
        nextCursor: page.nextCursor,
      })
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'Workspace activity' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Workspace activity' },
  })

  return [listTool, getTool, actTool, activityTool]
}

function safeQueryKind(
  service: WorkspaceDomainService,
  kind: string,
  filter: EntityFilter,
  actor: WorkspaceActor,
): readonly WorkspaceEntity[] {
  try {
    return service.query(kind, filter, actor).items
  } catch (error: unknown) {
    if (error instanceof WorkspaceKindUnknown) return []
    throw error
  }
}

function buildWorkspaceContextText(ctx: Context, service: WorkspaceDomainService, context: object): string {
  const agent = 'agent' in context ? (context as { readonly agent?: ToolRunContext['agent'] }).agent : undefined
  if (agent === undefined) return ''
  if (agent.session.header.origin === 'subagent' || (agent.session.header.delegationDepth ?? 0) > 0) return ''
  let actor: WorkspaceActor
  try {
    actor = resolveActorForAgent(ctx, agent)
  } catch {
    return ''
  }
  const space = ctx.spaceRegistry.getSpace(actor.spaceId)
  if (space === undefined || space.archived) return ''
  const workspaces = ctx.get('workspaces' as string) as OptionalWorkspacesFace | undefined
  const workingDir = ctx.get('workingDirectory' as string) as OptionalWorkingDirectoryFace | undefined
  const mountedPath = (space.mountWorkspaceId === null ? undefined : workspaces?.get?.(space.mountWorkspaceId)?.path)
    ?? workingDir?.get?.(agent.session)
    ?? agent.session.header.cwd
    ?? null
  const nowMs = Date.now()
  const todayUtcDay = Math.floor(nowMs / DAY_MS)
  const todayIso = new Date(nowMs).toISOString().slice(0, 10)

  const sessionId = String(agent.id)
  let projectId: string | undefined
  let taskId: string | undefined
  const sessions = safeQueryKind(service, 'session', { limit: 50 }, actor)
  const linkedSession = sessions.find(row => row['sessionId'] === sessionId)
  if (linkedSession !== undefined) {
    if (typeof linkedSession['project'] === 'string') projectId = linkedSession['project']
    if (typeof linkedSession['task'] === 'string') taskId = linkedSession['task']
  }
  if (taskId === undefined || projectId === undefined) {
    const runs = safeQueryKind(service, 'run', { limit: 50 }, actor)
    const linkedRun = runs.find(row => row['session'] === sessionId)
    if (linkedRun !== undefined) {
      if (taskId === undefined && typeof linkedRun['task'] === 'string') taskId = linkedRun['task']
      if (projectId === undefined && typeof linkedRun['project'] === 'string') projectId = linkedRun['project']
    }
  }

  const goals = safeQueryKind(service, 'goal', { limit: 24 }, actor)
    .filter(goal => goal['trashedAt'] === undefined && goal['archived'] !== true)
    .slice(0, 8)
    .map(goal => ({
      id: goal.id,
      title: goal['title'],
      ...(goal['confidence'] === undefined ? {} : { confidence: goal['confidence'] }),
      krs: Array.isArray(goal['krs'])
        ? goal['krs'].slice(0, 6).map((kr) => {
          const item = kr as Record<string, unknown>
          return { id: item['id'], name: item['name'], current: item['current'], target: item['target'] }
        })
        : [],
    }))

  const projects = safeQueryKind(service, 'project', { limit: 30 }, actor)
    .filter(project => project['status'] === 'active')
    .slice(0, 10)
    .map(project => ({
      id: project.id,
      name: project['name'],
      health: project['health'],
      ...(project['goalId'] === undefined ? {} : { goalId: project['goalId'] }),
    }))

  const tasks = safeQueryKind(service, 'task', { limit: 60 }, actor)
    .filter(task => task['trashed'] !== true && task['archived'] !== true && task['status'] !== 'done' && task['status'] !== 'canceled')
    .slice(0, 12)
    .map(task => ({
      id: task.id,
      title: task['title'],
      status: task['status'],
      project: task['project'],
      assignee: task['assignee'],
      prio: task['prio'],
    }))

  const docs = safeQueryKind(service, 'doc', { limit: 30 }, actor)
    .filter(doc => doc['trashed'] !== true)
    .slice(0, 10)
    .map(doc => ({
      id: doc.id,
      title: doc['title'],
      kind: doc['kind'],
    }))

  const snapshot = {
    space: { id: space.id, title: space.title, mountedPath },
    todayUtcDay,
    todayIso,
    ...(projectId === undefined ? {} : { projectId }),
    ...(taskId === undefined ? {} : { taskId }),
    goals,
    projects,
    tasks,
    docs,
  }
  return `Live Space workspace context: ${JSON.stringify(snapshot)}`
}

/**
 * Register the workspace domain model tools when `ctx.tools` is mounted, declare their autonomy classes when
 * `ctx.autonomy` is mounted, and register concise tool usage guidance and live Space context when `ctx.systemPrompt` is mounted.
 * @param ctx - Host plugin context.
 * @param service - workspace domain service.
 */
export function registerWorkspaceTools(ctx: Context, service: WorkspaceDomainService): void {
  ctx.inject(['tools'], (scope) => {
    for (const tool of createWorkspaceTools(ctx, service)) {
      scope.tools.register(tool)
      if (tool.name === 'workspace_act') {
        scope.tools.attestEffect(tool, { plugin: WORKSPACE_DOMAIN_PLUGIN, effect: 'write' })
      } else {
        scope.tools.attestEffect(tool, { plugin: WORKSPACE_DOMAIN_PLUGIN, effect: 'read', intrinsic: true })
      }
    }
  })

  ctx.inject(['autonomy'], (scope) => {
    scope.effect(function* () {
      yield scope.autonomy.declare('workspace_list', 'read')
      yield scope.autonomy.declare('workspace_get', 'read')
      yield scope.autonomy.declare('workspace_activity', 'read')
      yield scope.autonomy.declare('workspace_act', 'write-domain')
    }, 'workspace-domain.autonomy')
  })

  ctx.inject(['systemPrompt'], (scope) => {
    scope.systemPrompt.context({
      name: 'workspace-domain:context',
      order: scope.systemPrompt.getContextOrder('TEAM_IDENTITY'),
      interpolate: false,
      text: context => buildWorkspaceContextText(ctx, service, context),
    })

    scope.systemPrompt.section({
      name: 'workspace-domain.tools',
      order: 45,
      interpolate: false,
      text: () => {
        const kinds = service.listKinds()
        const kindsLine = kinds.length > 0 ? `\nRegistered entity kinds: ${kinds.join(', ')}.` : ''
        return [
          '## Workspace Tools',
          'Use `workspace_list`, `workspace_get`, `workspace_act`, and `workspace_activity` to inspect or modify Space entities (see live IDs and `todayUtcDay`/`todayIso` in `workspace-domain:context`).',
          'Exact action inputs by area:',
          '- Space OKR Goals (distinct from session-local loop `create_goal`/`update_goal`): `createGoal` (`{ title, desc?, owner?, end?: "YYYY-MM-DD", projects? }`), `updateGoal` (`{ id, patch: { title?, desc?, owner?, end?, confidence?: "on"|"risk"|"off", done? } }`), `createKeyResult` (`{ goal, name, start, target, unit?, current? }`), `updateKeyResult` (`{ goal, kr, patch: { name?, current?, target? } }`), `checkIn` (`{ goal, health: "on"|"risk"|"off", text }`), `linkProject` (`{ goal, project, unlink? }`).',
          '- Projects & Milestones: `createProject` (`{ name, health?: "on"|"risk"|"off", due?: utcDay, goalId?, description? }`), `updateProject` (`{ id, patch: { name?, health?, due?, lead?, members?, goalId?, description? } }`), `renameProject` (`{ id, name }`), `createMilestone` (`{ project, title, at: utcDay }`), `updateMilestone` (`{ id, patch: { title?, at? } }`).',
          '- Tasks (`CAN-*`) & Runs: `createTask` (`{ title, project?, status?: "backlog"|"todo"|"progress"|"review"|"done"|"canceled", prio?: 0..4, assignee?, due?: utcDay, milestone?, desc? }`), `updateTask` (`{ id, patch: { title?, status?, prio?, assignee?, due?, start?, milestone?, desc? } }`), `moveTask` (`{ id, project, milestone? }`), `deleteTask` (`{ id }`), `addSubtask` (`{ id, title, done? }`), `toggleSubtask` (`{ id, index, done? }`), `startRun` (`{ task?, project?, agent?, title? }`), `updateRun` (`{ id, status?, title? }`), `stopRun` (`{ id }`).',
          '- Calendar: `createBlock` (`{ title, day: utcDay, from, to, who?, kind?, task? }`), `updateBlock` (`{ id, patch }`), `moveBlock` (`{ id, day, from?, to? }`), `deleteBlock` (`{ id }`).',
          '- Docs & Database Rows: `createDoc` (`{ title, kind?: "page"|"db"|"folder", parent? }`), `writeDoc` (`{ id, text, expectedHeadId? }`), `setDocMeta` (`{ id, status?, project?, owner?, goal?, fav? }`), `renameDoc` (`{ id, title }`), `moveDoc` (`{ id, parent }`), `deleteDoc` (`{ id }`), `restoreDoc` (`{ id }`), `createComment` (`{ doc, text }`), `createDbRow` (`{ docId, title, status?, owner?, date?, area?, risk?, values? }`), `updateDbRow` (`{ docId, rowId, patch }`), `deleteDbRows` (`{ docId, rowIds }`).',
          '- People, Messages & Automations: `createAgent`, `createRole`, `createTeam`, `sendMessage`, `createSchedule`, `updateSchedule`, `createAutomation`, `updateAutomation`, `runNow`, `installPlugin`, `enablePlugin`, `setAccess`, `createSkill`.',
          'Space upkeep: reconcile rather than accumulate — inspect existing Space Docs (`workspace_list`/`workspace_get`) before creating new ones, merge new evidence into the canonical page (`writeDoc`), preserve unrelated sections, read back broad rewrites to verify structure, and trash redundant duplicate pages (`deleteDoc`). Advance Tasks `todo` -> `progress` -> `done` only when deliverables are verified (keep `blocked`/`blockedBy` separate from `status`), and sync Project `health` and Goal KR `current` (`updateKeyResult`/`checkIn`) with real progress.',
          'Sensitive actions pause for inline user approval and continue in the same turn once approved.',
        ].join('\n') + kindsLine
      },
    })
  })
}
