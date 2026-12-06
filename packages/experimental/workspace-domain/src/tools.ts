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
import type { WorkspaceDomainService } from './definition.ts'
import { WorkspaceKindUnknown } from './errors.ts'
import { EntityId, type EntityFilter, type WorkspaceActor } from './types.ts'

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
  'writeDoc', 'deleteDoc', 'renameDoc', 'moveDoc', 'restoreDoc',
])

function normalizeWorkspaceAction(service: WorkspaceDomainService, action: string): string {
  if (service.listActions().includes(action)) return action
  const alias = DOC_ACTION_ALIASES[action]
  return alias !== undefined && service.listActions().includes(alias) ? alias : action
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
  return changed ? cleaned : input
}

/** The trimmed space id a `space/context` event carries; absent payloads and blank or literal-null ids yield undefined. */
function contextEventSpaceId(data: object | null | undefined): string | undefined {
  if (data === null || data === undefined || !('spaceId' in data) || typeof data.spaceId !== 'string') return undefined
  return isBlankOrLiteralNull(data.spaceId) ? undefined : data.spaceId.trim()
}

function sessionSpaceId(ctx: Context, exec: ToolRunContext): string | undefined {
  const agent = exec.agent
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

function boundResidentOf(ctx: Context, exec: ToolRunContext): string | undefined {
  const agent = exec.agent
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
  const explicitSpace = normalizeSpaceId(requestedSpaceId)
  const residentId = boundResidentOf(ctx, exec)
  if (residentId !== undefined) {
    const resident = ctx.residents.get(residentId as never)
    const spaceId = explicitSpace ?? resident?.charter.personaPage.spaceId ?? defaultSpaceId(ctx)
    if (spaceId === undefined) throw new Error('No active workspace Space is available for this agent.')
    return { kind: 'agent', id: residentId, spaceId }
  }
  const spaceId = explicitSpace ?? sessionSpaceId(ctx, exec) ?? defaultSpaceId(ctx)
  if (spaceId === undefined) throw new Error('No active workspace Space is available.')
  const activeMembers = ctx.spaceRegistry.listMembers(spaceId).filter(member => member.status === 'active')
  const principal = activeMembers.find(member => member.role === 'owner')
    ?? activeMembers.find(member => member.role === 'admin')
    ?? activeMembers.find(member => member.role === 'member')
    ?? activeMembers[0]
  if (principal === undefined) throw new Error(`No active member found in workspace Space '${spaceId}'.`)
  return { kind: 'human', id: principal.principalId, spaceId }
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
      const actOptions = {
        ...(args.force === undefined ? {} : { force: args.force }),
        ...(exec.agent === undefined ? {} : { sessionId: String(exec.agent.id) }),
      }
      const actionName = normalizeWorkspaceAction(service, args.action)
      const result = await service.act(
        actionName,
        sanitizeActionInput(args.input, actionName),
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

/**
 * Register the workspace domain model tools when `ctx.tools` is mounted, declare their autonomy classes when
 * `ctx.autonomy` is mounted, and register concise tool usage guidance when `ctx.systemPrompt` is mounted.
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
    scope.systemPrompt.section({
      name: 'workspace-domain.tools',
      order: 45,
      interpolate: false,
      text: () => {
        const kinds = service.listKinds()
        const kindsLine = kinds.length > 0 ? `\nRegistered entity kinds: ${kinds.join(', ')}.` : ''
        return [
          '## Workspace Tools',
          'Use `workspace_list`, `workspace_get`, `workspace_act`, and `workspace_activity` to inspect or modify workspace entities in the active Space.',
          'Key actions by area:',
          '- Tasks, Projects & Runs: `createTask`, `updateTask`, `moveTask`, `deleteTask`, `addSubtask`, `toggleSubtask`, `createProject`, `updateProject`, `createMilestone`, `startRun`, `updateRun`, `stopRun`.',
          '- Calendar: `createBlock`, `updateBlock`, `moveBlock`, `deleteBlock`.',
          '- Goals: `createGoal`, `updateGoal`, `createKeyResult`, `updateKeyResult`, `checkIn`, `linkProject`.',
          '- Docs & Comments: `createDoc` (`{ title, kind?, parent? }`), `writeDoc` (`{ id, text, expectedHeadId? }`), `renameDoc` (`{ id, title }`), `moveDoc` (`{ id, parent }`), `deleteDoc` (`{ id }` — moves a duplicate or obsolete doc to trash), `restoreDoc` (`{ id }`), `createComment`.',
          '- People & Agents: `createAgent`, `createRole`, `createTeam`, `sendMessage`.',
          '- Automations: `createSchedule`, `updateSchedule`, `createAutomation`, `updateAutomation`, `runNow`.',
          '- Customize Plugins & Skills: `installPlugin`, `enablePlugin`, `setAccess`, `createSkill`.',
          'Read current state with `workspace_list` or `workspace_get` before making changes with `workspace_act`. If `workspace_act` returns `pending-approval`, report the Human Inbox `itemId` to the user and wait for approval.',
        ].join('\n') + kindsLine
      },
    })
  })
}
