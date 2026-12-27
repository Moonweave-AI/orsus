/**
 * Model-facing tools and system prompt guidance for the workspace domain v2:
 * `workspace_list`, `workspace_get`, `workspace_act`, `workspace_batch`, `workspace_schema`, and `workspace_activity`.
 * All action input normalization, aliasing, and self-healing remediation live declaratively in `schemaKit` and
 * `ActionDefinition`, with zero procedural `if-else` action ladders here.
 * @module @moonweaveai/orsus-experimental-workspace-domain/tools
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type {} from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-system-prompt'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/orsus-tools'
import { localDayOf } from '@moonweaveai/orsus-util-time'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/orsus-util-values'
import type { ActOptions, WorkspaceDomainService } from './definition.ts'
import { WorkspaceKindUnknown } from './errors.ts'
import { ExecutionEnvelopeService } from './execution-envelope.ts'
import { EntityId, type BatchOperationInput, type EntityFilter, type WorkspaceActor, type WorkspaceEntity } from './types.ts'

/** Package identifier used to attest workspace domain tools. */
export const WORKSPACE_DOMAIN_PLUGIN = '@moonweaveai/orsus-experimental-workspace-domain'

const DEFAULT_LIST_LIMIT = 50
const MAX_LIST_LIMIT = 100
const DEFAULT_ACTIVITY_LIMIT = 20
const MAX_ACTIVITY_LIMIT = 100
const QUERY_SCAN_MIN = 200
const DAY_MS = 86_400_000

const LIST_PARAMETERS = {
  kind: {
    type: 'string',
    required: true,
    description: "Registered entity kind to list (e.g. 'task', 'project', 'milestone', 'run', 'block', 'goal', 'doc', 'file', 'person', 'team', 'role', 'group', 'message', 'session', 'schedule', 'automation', 'plugin', 'skill', 'inbox', 'label').",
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

/** Output properties paged tools report. */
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
    description: 'Entity ID (or orsus://<kind>/<id> URI) to read.',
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
    summary: { type: 'object', additionalProperties: true },
    backlinks: { type: 'array' },
  },
} as const

const ACT_PARAMETERS = {
  action: {
    type: 'string',
    required: true,
    description: 'Registered workspace action name or alias. Call workspace_schema to inspect exact fields and examples for any action.',
  },
  input: {
    type: 'object',
    additionalProperties: true,
    required: true,
    description: 'JSON input object matching the action schema.',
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

const BATCH_PARAMETERS = {
  operations: {
    type: 'array',
    required: true,
    description: 'Ordered array of { id?, action, input, force? } steps executed atomically. Later inputs may reference prior step outputs via "$ops.<id>.<field>" or "$ops.<index>.<field>". If any step fails, all prior steps roll back in reverse order.',
  },
  spaceId: {
    type: 'string',
    description: 'Optional Space ID; defaults to the active Space.',
  },
  force: {
    type: 'boolean',
    description: 'Optional force flag applied to all batch steps.',
  },
} as const

const BATCH_OUTPUT = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean', required: true },
    spaceId: { type: 'string', required: true },
  },
} as const

const SCHEMA_PARAMETERS = {
  action: {
    type: 'string',
    description: 'Optional action name (or alias) to inspect its exact fields, aliases, enum values, and JSON example.',
  },
  kind: {
    type: 'string',
    description: 'Optional entity kind to inspect its searchable fields and associated actions.',
  },
} as const

const SCHEMA_OUTPUT = {
  type: 'object',
  additionalProperties: true,
  properties: {
    found: { type: 'boolean', required: true },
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
  originOf?(req: object): { readonly by?: string | undefined } | undefined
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

function resolveEnvelopeForAgent(ctx: Context, agent: ToolRunContext['agent'], requestedSpaceId?: string) {
  const service = ctx.get('executionEnvelope') ?? new ExecutionEnvelopeService(ctx)
  return service.resolve({ agent, requestedSpaceId })
}

function resolveActorForAgent(ctx: Context, agent: ToolRunContext['agent'], requestedSpaceId?: string): WorkspaceActor {
  return resolveEnvelopeForAgent(ctx, agent, requestedSpaceId).actor
}

/**
 * The person whose allowance of a chat card lets an agent's action run: who really answered, else the member behind
 * the Session, else, with nothing recorded, the person at this computer. Only a person who may also decide the request
 * in the Inbox, an active owner or admin of the Space, counts.
 */
function cardApprover(
  ctx: Context, spaceId: string, agent: ToolRunContext['agent'], answeredBy: string | undefined,
): string | undefined {
  const members = ctx.spaceRegistry.listMembers(spaceId).filter(member => member.status === 'active')
  const account = ctx.spaceRegistry.getAccountScope()
  const service = ctx.get('executionEnvelope') ?? new ExecutionEnvelopeService(ctx)
  const person = answeredBy
    ?? service.memberBehind(spaceId, agent)
    ?? (account.mode === 'account' ? account.principalId : members.find(member => member.role === 'owner')?.principalId)
  return members.find(member => member.principalId === person && (member.role === 'owner' || member.role === 'admin'))?.principalId
}

/**
 * Resolve the calling {@link WorkspaceActor} from the executing agent session and Space registry via
 * `ctx.executionEnvelope`.
 * @param ctx - Host context holding `spaceRegistry`, `residents`, and optional `executionEnvelope`.
 * @param exec - tool execution context.
 * @param requestedSpaceId - optional explicit Space ID from tool arguments.
 * @returns the resolved workspace actor.
 */
export function resolveWorkspaceActor(ctx: Context, exec: ToolRunContext, requestedSpaceId?: string): WorkspaceActor {
  return resolveActorForAgent(ctx, exec.agent, requestedSpaceId)
}

function writingActor(ctx: Context, exec: ToolRunContext, spaceId?: string): WorkspaceActor {
  const actor = resolveWorkspaceActor(ctx, exec, spaceId)
  if (actor.kind !== 'human') return actor
  // The principal only carries the rights of the write; it is named as "for" only where a record says so.
  const service = ctx.get('executionEnvelope') ?? new ExecutionEnvelopeService(ctx)
  const forMember = service.memberBehind(actor.spaceId, exec.agent)
  return { ...actor, agentAuthored: true, ...forMember === undefined ? {} : { forMember } }
}

function toJsonValue(value: unknown): JsonValue {
  const snapshot = snapshotJsonValue(value)
  return snapshot === undefined ? null : snapshot as JsonValue
}

function parseBatchOperations(raw: unknown): BatchOperationInput[] {
  if (!Array.isArray(raw)) return []
  const out: BatchOperationInput[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    if (typeof rec['action'] !== 'string') continue
    const id = typeof rec['id'] === 'string' ? rec['id'] : undefined
    const force = typeof rec['force'] === 'boolean' ? rec['force'] : undefined
    const input = toJsonValue(rec['input'] ?? {})
    out.push({
      ...(id === undefined ? {} : { id }),
      action: rec['action'],
      input,
      ...(force === undefined ? {} : { force }),
    })
  }
  return out
}

function unknownKindMessage(kind: string, service: WorkspaceDomainService): string {
  const available = service.listKinds()
  return available.length === 0
    ? `Workspace entity kind '${kind}' is not registered.`
    : `Workspace entity kind '${kind}' is not registered. Available kinds: ${available.join(', ')}.`
}

/**
 * Build the six model-facing workspace domain tools: `workspace_list`, `workspace_get`,
 * `workspace_act`, `workspace_batch`, `workspace_schema`, and `workspace_activity`.
 * @param ctx - Host context used to resolve the calling actor and Space.
 * @param service - workspace domain service.
 * @returns tool definitions ready to register on `ctx.tools`.
 */
export function createWorkspaceTools(ctx: Context, service: WorkspaceDomainService): ToolDefinition[] {
  const listTool = defineTool({
    name: 'workspace_list',
    description: 'List workspace entities of a registered kind in the active Space.',
    parameters: LIST_PARAMETERS,
    output: {
      schema: LIST_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (args, value) => ({ summary: `${value.count} ${args.kind}(s)` }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const actor = resolveWorkspaceActor(ctx, exec, args.spaceId)
      const limit = clampLimit(args.limit, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT)
      const queryText = args.query?.trim().toLowerCase()
      const where = sanitizeWhere(args.where)
      const filter: EntityFilter = {
        ...(where === undefined ? {} : { where }),
        limit: queryText === undefined || queryText === '' ? limit : Math.max(limit, QUERY_SCAN_MIN),
        ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
      }
      let page
      try {
        page = service.query(args.kind, filter, actor)
      } catch (error) {
        if (error instanceof WorkspaceKindUnknown) throw new Error(unknownKindMessage(args.kind, service))
        throw error
      }
      const matched = queryText === undefined || queryText === ''
        ? page.items
        : page.items.filter(item => JSON.stringify(item).toLowerCase().includes(queryText)).slice(0, limit)
      return Promise.resolve({
        spaceId: actor.spaceId,
        kind: args.kind,
        count: matched.length,
        items: matched.map(item => toJsonValue(item)),
        nextCursor: queryText === undefined || queryText === '' ? page.nextCursor : null,
      })
    },
    presentCall: args => ({ card: 'generic', kind: 'read', title: `List ${args.kind}` }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: `List ${args.kind}` },
  })

  const getTool = defineTool({
    name: 'workspace_get',
    description: 'Read one workspace entity by kind and ID (including its summary and inbound backlinks) in the active Space.',
    parameters: GET_PARAMETERS,
    output: {
      schema: GET_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: args => ({ summary: `${args.kind}/${args.id}` }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const actor = resolveWorkspaceActor(ctx, exec, args.spaceId)
      let entity: WorkspaceEntity | undefined
      try {
        entity = service.get(args.kind, EntityId(args.id), actor)
      } catch (error) {
        if (error instanceof WorkspaceKindUnknown) throw new Error(unknownKindMessage(args.kind, service))
        throw error
      }
      if (entity === undefined) {
        throw new Error(`Workspace entity '${args.kind}/${args.id}' was not found in Space '${actor.spaceId}'.`)
      }
      const summary = service.summarizeEntity(args.kind, entity.id, actor)
      const backlinks = service.backlinksOf({ kind: args.kind, id: entity.id }, actor)
      return Promise.resolve({
        spaceId: actor.spaceId,
        kind: args.kind,
        id: args.id,
        entity: toJsonValue(entity) as Record<string, JsonValue>,
        ...(summary === undefined ? {} : { summary: toJsonValue(summary) as Record<string, JsonValue> }),
        ...(backlinks.length === 0 ? {} : { backlinks: backlinks.map(entry => toJsonValue(entry)) }),
      })
    },
    presentCall: args => ({ card: 'generic', kind: 'read', title: `Get ${args.kind}` }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: `Get ${args.kind}` },
  })

  const actTool = defineTool({
    name: 'workspace_act',
    description: 'Run one registered workspace action in the active Space. Declarative schemas validate inputs, resolve aliases, serialize concurrent entity writes, and return structured remediation hints on error.',
    parameters: ACT_PARAMETERS,
    output: {
      schema: ACT_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (args, value) => ({
        summary: `${args.action}: ${value.ok ? 'applied' : (typeof value['status'] === 'string' ? value['status'] : 'failed')}`,
      }),
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const actor = writingActor(ctx, exec, args.spaceId)
      let actOptions: ActOptions = {
        ...(args.force === true ? { force: true } : {}),
        ...(exec.agent === undefined ? {} : { sessionId: String(exec.agent.id) }),
        requestId: String(exec.callId),
      }
      if (actor.kind === 'agent' && exec.agent !== undefined && typeof service.inspectApproval === 'function') {
        const approval = ctx.get('approval' as string) as OptionalApprovalFace | undefined
        if (approval?.request !== undefined
          && approval.effectivePolicy?.(exec.agent.session) !== 'never'
          && sessionHasOpenTurn(exec.agent.session)) {
          const requirement = await service.inspectApproval(args.action, args.input, actor, actOptions)
          if (requirement !== undefined) {
            const label = requirement.target.label ?? requirement.target.id
            const card = {
              agent: exec.agent,
              toolName: 'workspace_act',
              callId: exec.callId,
              // The values of the request follow the question, so the person sees what runs, such as the steps of a rule.
              reason: [
                `Allow agent to run workspace action '${args.action}' on ${requirement.target.kind} '${label}' (${requirement.ask.key})?`,
                ...Object.entries(requirement.ask.params ?? {}).map(([name, value]) => `${name}: ${String(value)}`),
              ].join('\n'),
              ...(requirement.capability === undefined ? {} : { capability: requirement.capability }),
              signal: exec.signal,
            }
            const decision = await approval.request(card)
            if (decision === 'allowed-once') {
              // Without an approver's allowance the action below waits in the Inbox, as it does without a card.
              const approvedBy = cardApprover(ctx, actor.spaceId, exec.agent, approval.originOf?.(card)?.by)
              if (approvedBy !== undefined) actOptions = { ...actOptions, approvedBy }
            } else if (decision === 'rejected' || decision === 'cancelled') {
              return {
                ok: false,
                spaceId: actor.spaceId,
                action: args.action,
                status: 'refused',
                reason: { key: 'act.denied', params: { action: args.action } },
                message: `Action '${args.action}' was ${decision} by the user.`,
              }
            }
          }
        }
      }
      const result = await service.act(args.action, args.input, actor, actOptions)
      if (result.ok) {
        return {
          ok: true,
          spaceId: actor.spaceId,
          action: args.action,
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
      const hint = result.remediation === undefined ? '' : ` Remediation: ${result.remediation.hint}`
      return {
        ok: false,
        spaceId: actor.spaceId,
        action: args.action,
        status: result.status,
        reason: toJsonValue(result.reason),
        ...(result.remediation === undefined ? {} : { remediation: toJsonValue(result.remediation) }),
        ...(available === undefined ? {} : { availableActions: [...available] }),
        message: `Action '${args.action}' failed (${result.status}: ${result.reason.key}${detail}).${hint}`,
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'execute', title: `Workspace ${args.action}` }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: `Workspace ${args.action}` },
  })

  const batchTool = defineTool({
    name: 'workspace_batch',
    description: 'Atomically execute multiple dependent workspace actions in one transaction. Later steps may reference prior outputs via "$ops.<stepId>.<field>" or "$ops.<index>.<field>"; if any step fails, all prior steps roll back in reverse order.',
    parameters: BATCH_PARAMETERS,
    output: {
      schema: BATCH_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (args, value) => ({
        summary: `${Array.isArray(args.operations) ? args.operations.length : 0} op(s): ${value.ok ? 'committed' : 'rolled back'}`,
      }),
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const actor = writingActor(ctx, exec, args.spaceId)
      const ops = parseBatchOperations(args.operations)
      const result = await service.actBatch(ops, actor, {
        ...(args.force === true ? { force: true } : {}),
        ...(exec.agent === undefined ? {} : { sessionId: String(exec.agent.id) }),
      })
      if (result.ok) {
        return {
          ok: true,
          spaceId: actor.spaceId,
          activityId: result.id,
          ...(result.undoId === undefined ? {} : { undoId: result.undoId }),
          results: result.results.map(step => toJsonValue(step)),
          patches: result.patches.map(patch => ({ kind: patch.kind, id: patch.id, rev: patch.rev, op: patch.op })),
        }
      }
      return {
        ok: false,
        spaceId: actor.spaceId,
        failedIndex: result.failedIndex,
        ...(result.failedId === undefined ? {} : { failedId: result.failedId }),
        rolledBackCount: result.rolledBackCount,
        failure: toJsonValue(result.failure),
        message: `Batch failed at step ${result.failedId ?? result.failedIndex} (${result.failure.status}: ${result.failure.reason.key}); rolled back ${result.rolledBackCount} prior step(s).`,
      }
    },
    presentCall: args => ({
      card: 'generic',
      kind: 'execute',
      title: `Workspace batch (${Array.isArray(args.operations) ? args.operations.length : 0})`,
    }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Workspace batch' },
  })

  const schemaTool = defineTool({
    name: 'workspace_schema',
    description: 'Inspect the live schema, accepted fields, aliases, enum values, and JSON example of any registered workspace action or entity kind (or list all kinds and actions when called with no arguments).',
    parameters: SCHEMA_PARAMETERS,
    output: {
      schema: SCHEMA_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: args => ({ summary: args.action ?? args.kind ?? 'workspace catalog' }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      if (args.action !== undefined && args.action.trim() !== '') {
        const info = service.describeAction(args.action.trim())
        if (info === undefined) {
          return Promise.resolve({
            found: false,
            action: args.action.trim(),
            availableActions: [...service.listActions()],
          })
        }
        return Promise.resolve({
          found: true,
          schema: toJsonValue(info),
        })
      }
      if (args.kind !== undefined && args.kind.trim() !== '') {
        const info = service.describeKind(args.kind.trim())
        if (info === undefined) {
          return Promise.resolve({
            found: false,
            kind: args.kind.trim(),
            availableKinds: [...service.listKinds()],
          })
        }
        return Promise.resolve({
          found: true,
          schema: toJsonValue(info),
        })
      }
      return Promise.resolve({
        found: true,
        kinds: [...service.listKinds()],
        actions: [...service.listActions()],
      })
    },
    presentCall: args => ({ card: 'generic', kind: 'read', title: `Schema ${args.action ?? args.kind ?? 'catalog'}` }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Workspace schema' },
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

  return [listTool, getTool, actTool, batchTool, schemaTool, activityTool]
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
  const envelopeService = ctx.get('executionEnvelope') ?? new ExecutionEnvelopeService(ctx)
  let envelope
  try {
    envelope = envelopeService.resolve({ agent })
  } catch (_envError: unknown) {
    return ''
  }
  if (envelope.origin === 'subagent') {
    return envelopeService.formatSubagentAnchor(envelope)
  }
  const actor = envelope.actor
  const space = ctx.spaceRegistry.getSpace(actor.spaceId)
  if (space === undefined || space.archived) return ''
  const mountedPath = envelope.rootDir
  const nowMs = Date.now()
  // Dates of tasks are calendar days, so "today" is the day the member sees, written as the day number the actions take.
  const todayUtcDay = localDayOf(nowMs)
  const todayIso = new Date(todayUtcDay * DAY_MS).toISOString().slice(0, 10)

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
      if (tool.name === 'workspace_act' || tool.name === 'workspace_batch') {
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
      yield scope.autonomy.declare('workspace_schema', 'read')
      yield scope.autonomy.declare('workspace_activity', 'read')
      yield scope.autonomy.declare('workspace_act', 'write-domain')
      yield scope.autonomy.declare('workspace_batch', 'write-domain')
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
          'Use `workspace_list`, `workspace_get`, `workspace_act`, `workspace_batch`, `workspace_schema`, and `workspace_activity` to inspect or modify Space entities (see live IDs and `todayUtcDay`/`todayIso` in `workspace-domain:context`).',
          '- **Schema discovery**: Before guessing unfamiliar action parameters, call `workspace_schema({ action })` or `workspace_schema({ kind })` to get exact fields, aliases, enum values, and a valid JSON example.',
          '- **Atomic multi-step mutations**: Prefer `workspace_batch` when creating linked entities (e.g. a Project + Tasks + Doc). Reference earlier outputs with `"$ops.<stepId>.id"`; any failure rolls back prior steps automatically.',
          '- **One-shot docs & concurrent edits**: Pass initial `text` (or `schema`/`views`/`rows` for `kind: "db"`) directly to `createDoc`. Use `writeDoc` with `mode: "append"` or `mode: "replace-section"` (with `sectionHeading`) when multiple agents edit the same doc concurrently. Pass multi-segment relative `path` with `upsert: true` to `createFile`.',
          '- **Semantic entity citations (CRITICAL)**: Whenever citing a Space task, doc, database, file, goal, project, session, or person in replies, docs, comments, or messages, ALWAYS emit a canonical link `[Human Title](orsus://<kind>/<id>)` (or a standalone `orsus://<kind>/<id>` line for an interactive embed card). NEVER paste bare raw UUIDs or opaque session IDs in user-facing prose.',
          '- **Space upkeep**: Reconcile rather than accumulate — inspect existing Space Docs before creating duplicates, advance Tasks `todo` -> `progress` -> `done` only when deliverables are verified, and keep Project `health` and Goal KR `current` synchronized with real progress.',
          '- **Approvals**: Sensitive actions pause for inline user approval and continue in the same turn once approved.',
        ].join('\n') + kindsLine
      },
    })
  })
}
