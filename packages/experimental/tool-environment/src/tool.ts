/**
 * The `environment` model tool: reports the bound environment, snapshots and restores it, requests approved
 * changes, and forwards a dev-server port to the Host. `restore` and `request_change` are `environment-widen`
 * calls: {@link registerApprovalGate} asks for approval with the change diff before the tool body runs.
 * @module @moonweaveai/dsh-experimental-tool-environment/tool
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import {
  EnvironmentSnapshotId, ImageRef,
  type EnvironmentActor, type EnvironmentBinding, type EnvironmentId, type EnvironmentRecord,
} from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-experimental-environment-egress'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/dsh-tools'
import { assertNever, type JsonValue } from '@moonweaveai/dsh-util-values'
import { systemClock } from '@moonweaveai/dsh-util-time'
import type { ForwardRegistry } from './forward.ts'
import {
  describeChange, ENVIRONMENT_ACTION_CLASSES, resolveRequest,
  type EnvironmentChange, type EnvironmentToolArguments, type EnvironmentToolRequest, type WideningRequest,
} from './request.ts'
import { ENVIRONMENT_OUTPUT, ENVIRONMENT_PARAMETERS } from './schemas.ts'

/** Registered name of the tool. */
export const ENVIRONMENT_TOOL_NAME = 'environment'

/** Principal recorded when the approval path, not a named person, approved a widening. */
const APPROVER = { kind: 'system', id: 'tool-environment' } as const

const DESCRIPTION = [
  'Inspect and manage the environment your tools run in. Actions:',
  '- status: facts of the environment, its snapshots, forwarded ports, and pending changes.',
  '- snapshot: save the environment state; optional label.',
  '- restore: replace the environment state with a snapshot (snapshotId from status). Asks for approval; applies when your next turn starts.',
  '- request_change: change = widen_network (domains), add_gpu (gpus = total wanted), or change_image (image = digest-pinned reference), with a reason. Asks for approval. Network changes apply at the next request; GPU and image changes restart the environment when your next turn starts.',
  '- forward_port: expose a server listening on port inside the environment as a URL the Host browser can open; close: true ends the forward.',
].join('\n')

/** Canonical result value of the tool. */
type ToolValue = { action: string } & Record<string, JsonValue>

interface ToolDeps {
  readonly forwards: ForwardRegistry
  /** Snapshot ids a restore step is running for; the restore-approval answerer consumes them. */
  readonly approvedRestores: Set<string>
}

/**
 * Key of one approved restore.
 * @param environmentId - environment being restored.
 * @param snapshotId - snapshot being restored.
 * @returns the key shared by the tool body and the restore-approval answerer.
 */
export function restoreKey(environmentId: string, snapshotId: string): string {
  return `${environmentId}\u0000${snapshotId}`
}

function agentOf(exec: ToolRunContext): Agent {
  if (exec.agent === undefined) throw new Error('The environment tool needs a calling Agent.')
  exec.signal.throwIfAborted()
  return exec.agent
}

function recordOf(ctx: Context, id: EnvironmentId): EnvironmentRecord {
  const record = ctx.environments.get(id)
  if (record === undefined) throw new Error(`Environment ${id} no longer exists.`)
  return record
}

function actorOf(binding: EnvironmentBinding, agent: Agent): EnvironmentActor {
  return binding.residentId === undefined
    ? { kind: 'system', id: `session:${agent.id}` }
    : { kind: 'resident', id: binding.residentId }
}

function boundOf(ctx: Context, agent: Agent): EnvironmentBinding {
  const binding = ctx.environmentBindings.current(agent)
  if (binding === undefined) throw new Error('This Session is not bound to an environment; bind one with the /environment command first.')
  return binding
}

/** Refuse changes that restart or replace the environment when the binding cannot survive one. */
function assertRestartable(binding: EnvironmentBinding, what: string): void {
  const { provider, mode } = binding.data
  if (provider === 'host') throw new Error(`${what} does not apply to the Host environment; it is the Host's own world.`)
  if (mode === 'ephemeral') throw new Error(`${what} does not apply to an ephemeral environment; it is destroyed when the Session ends.`)
}

function assertIsolated(binding: EnvironmentBinding, what: string): void {
  if (binding.data.provider === 'host') throw new Error(`${what} does not apply to the Host environment; it is the Host's own world.`)
}

/**
 * Parse model arguments for the approval gate, which runs before argument validation.
 * @param value - the call's JSON arguments.
 * @returns the typed fields that are present with the right type, or `undefined` when the arguments are not an object with a known action.
 */
export function readArguments(value: unknown): EnvironmentToolArguments | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const fields: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(value))
  const { action, change } = fields
  if (typeof action !== 'string' || !Object.hasOwn(ENVIRONMENT_ACTION_CLASSES, action)) return undefined
  const text = (key: string): string | undefined => typeof fields[key] === 'string' ? fields[key] : undefined
  const { domains, gpus, port, close } = fields
  return {
    action: action as EnvironmentToolArguments['action'],
    label: text('label'),
    snapshotId: text('snapshotId'),
    change: typeof change === 'string' ? change as EnvironmentToolArguments['change'] : undefined,
    domains: Array.isArray(domains) ? domains.filter((entry): entry is string => typeof entry === 'string') : undefined,
    gpus: typeof gpus === 'number' ? gpus : undefined,
    image: text('image'),
    reason: text('reason'),
    port: typeof port === 'number' ? port : undefined,
    close: typeof close === 'boolean' ? close : undefined,
  }
}

/**
 * Approval prompt for a call, or `undefined` when the call needs none or cannot run anyway.
 * @param ctx - context with the environment services.
 * @param agent - the calling Agent.
 * @param request - validated request.
 * @returns the prompt text with the environment change diff.
 */
export function approvalPrompt(ctx: Context, agent: Agent, request: WideningRequest): string | undefined {
  const binding = ctx.environmentBindings.current(agent)
  if (binding === undefined) return undefined
  const record = ctx.environments.get(binding.data.environmentId)
  if (record === undefined) return undefined
  if (request.action === 'restore') {
    const snapshot = ctx.environments.getSnapshot(EnvironmentSnapshotId(request.snapshotId))
    if (snapshot?.environmentId !== record.id) return undefined
    return [
      `Environment ${record.id} (provider ${record.provider}, revision ${record.revision})`,
      `Restore snapshot "${snapshot.label}" (${snapshot.id}). Everything written since the snapshot is replaced.`,
      'Takes effect when your next turn starts: the environment restarts and its running processes end.',
    ].join('\n')
  }
  const policy = ctx.get('egress')?.getPolicy(record.id)
  return describeChange(record, request.change, {
    allow: (policy?.allow ?? record.network.allow ?? []).length,
    posture: policy?.posture ?? record.network.posture,
  })
}

async function queue(
  ctx: Context, agent: Agent, label: string, run: (environmentId: EnvironmentId) => Promise<void>,
): Promise<'queued' | 'applied'> {
  const outcome = await ctx.environmentBindings.maintain(agent, { label, run })
  if (outcome === 'applied') {
    const failed = ctx.environmentBindings.maintenance(agent).outcomes.find(entry => entry.label === label && !entry.ok)
    if (failed?.ok === false) throw new Error(`${label} failed: ${failed.message}`)
  }
  return outcome
}

function status(ctx: Context, deps: ToolDeps, agent: Agent): ToolValue {
  const binding = ctx.environmentBindings.current(agent)
  if (binding === undefined) return { action: 'status', bound: false }
  const id = binding.data.environmentId
  const record = recordOf(ctx, id)
  const policy = ctx.get('egress')?.getPolicy(id)
  const { queued, outcomes } = ctx.environmentBindings.maintenance(agent)
  return {
    action: 'status',
    bound: true,
    environmentId: id,
    provider: record.provider,
    isolation: record.isolation,
    state: record.state,
    revision: record.revision,
    image: record.image,
    resources: { ...record.resources },
    network: {
      posture: policy?.posture ?? record.network.posture,
      allow: [...policy?.allow ?? record.network.allow ?? []],
      deny: [...policy?.deny ?? record.network.deny ?? []],
    },
    gui: ctx.environments.guiStatus(id).running,
    snapshots: ctx.environments.listSnapshots(id).map(snapshot => ({
      id: snapshot.id, label: snapshot.label, createdAt: snapshot.createdAt,
    })),
    forwards: deps.forwards.list(agent).map(forward => ({ port: forward.port, url: forward.url })),
    pendingChanges: [...queued],
    lastChanges: outcomes.map(outcome => outcome.ok
      ? { label: outcome.label, ok: true }
      : { label: outcome.label, ok: false, message: outcome.message }),
  }
}

async function snapshot(ctx: Context, agent: Agent, label: string | undefined, signal: AbortSignal): Promise<ToolValue> {
  const binding = boundOf(ctx, agent)
  const taken = await ctx.environments.snapshot(
    binding.data.environmentId, label ?? `snapshot-${systemClock.now().toISOString()}`, actorOf(binding, agent), signal,
  )
  return { action: 'snapshot', environmentId: taken.environmentId, snapshotId: taken.id, label: taken.label }
}

async function restore(ctx: Context, deps: ToolDeps, agent: Agent, snapshotId: string): Promise<ToolValue> {
  const binding = boundOf(ctx, agent)
  assertRestartable(binding, 'restore')
  const target = ctx.environments.getSnapshot(EnvironmentSnapshotId(snapshotId))
  if (target?.environmentId !== binding.data.environmentId) {
    throw new Error(`Snapshot ${snapshotId} does not belong to your environment; use status to list its snapshots.`)
  }
  const actor = actorOf(binding, agent)
  const key = restoreKey(target.environmentId, target.id)
  const applied = await queue(ctx, agent, `restore ${target.label}`, async (environmentId) => {
    await ctx.environments.suspend(environmentId)
    await ctx.environments.snapshotBeforeAction(environmentId, 'environment-widen', actor)
    deps.approvedRestores.add(key)
    try {
      await ctx.environments.restore(environmentId, target.id, actor)
    } finally {
      deps.approvedRestores.delete(key)
    }
  })
  return { action: 'restore', environmentId: target.environmentId, snapshotId: target.id, applied }
}

async function widenNetwork(
  ctx: Context, agent: Agent, change: Extract<EnvironmentChange, { kind: 'widen_network' }>,
): Promise<ToolValue> {
  const binding = boundOf(ctx, agent)
  assertIsolated(binding, 'widen_network')
  const egress = ctx.get('egress')
  if (egress === undefined) throw new Error('widen_network needs the egress service, which is not mounted.')
  const id = binding.data.environmentId
  const policy = egress.getPolicy(id)
  if (policy === undefined) throw new Error('This environment has no network policy to widen.')
  await ctx.environments.snapshotBeforeAction(id, 'environment-widen', actorOf(binding, agent))
  await egress.widenPolicy(id, policy.revision, { allowDomains: change.domains, approvedBy: APPROVER, reason: change.reason })
  const record = recordOf(ctx, id)
  const allow = [...new Set([...record.network.allow ?? [], ...change.domains])]
  try {
    await ctx.environments.updateRecord(id, record.revision, { network: { ...record.network, allow } })
  } catch (error: unknown) {
    throw new Error(`The network is widened, but the environment record was not updated: ${error instanceof Error ? error.message : String(error)}`)
  }
  return { action: 'request_change', change: change.kind, environmentId: id, applied: 'now', allowed: [...change.domains] }
}

async function restartingChange(
  ctx: Context, agent: Agent, change: Exclude<EnvironmentChange, { kind: 'widen_network' }>,
): Promise<ToolValue> {
  const binding = boundOf(ctx, agent)
  const id = binding.data.environmentId
  assertRestartable(binding, change.kind)
  const record = recordOf(ctx, id)
  if (change.kind === 'add_gpu' && change.gpus <= record.resources.gpus) {
    throw new Error(`The environment already has ${record.resources.gpus} GPUs; ask for a larger total.`)
  }
  if (change.kind === 'change_image' && change.image === record.image) throw new Error('The environment already uses that image.')
  const actor = actorOf(binding, agent)
  const applied = await queue(ctx, agent, change.kind, async (environmentId) => {
    await ctx.environments.suspend(environmentId)
    await ctx.environments.snapshotBeforeAction(environmentId, 'environment-widen', actor)
    const current = recordOf(ctx, environmentId)
    await ctx.environments.updateRecord(
      environmentId, current.revision,
      change.kind === 'add_gpu' ? { resources: { ...current.resources, gpus: change.gpus } } : { image: ImageRef(change.image) },
    )
  })
  return { action: 'request_change', change: change.kind, environmentId: id, applied }
}

async function forwardPort(
  ctx: Context, deps: ToolDeps, agent: Agent, request: Extract<EnvironmentToolRequest, { action: 'forward_port' }>, signal: AbortSignal,
): Promise<ToolValue> {
  const binding = boundOf(ctx, agent)
  if (binding.data.provider === 'host') {
    throw new Error(`The Host environment shares the Host network; open http://127.0.0.1:${request.port} directly.`)
  }
  if (request.close) return { action: 'forward_port', port: request.port, closed: await deps.forwards.close(agent, request.port) }
  const forward = await deps.forwards.open(agent, request.port, signal)
  return { action: 'forward_port', port: forward.port, url: forward.url }
}

/**
 * Build the `environment` tool.
 * @param ctx - context with `environments` and `environmentBindings`.
 * @param deps - forward registry and the approved-restore set shared with the restore-approval answerer.
 * @returns the tool definition.
 */
export function createEnvironmentTool(ctx: Context, deps: ToolDeps): ToolDefinition {
  return defineTool({
    name: ENVIRONMENT_TOOL_NAME,
    description: DESCRIPTION,
    parameters: ENVIRONMENT_PARAMETERS,
    output: {
      schema: ENVIRONMENT_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => resultFacts(value),
    },
    async execute(args, exec) {
      const agent = agentOf(exec)
      const request = resolveRequest(args)
      switch (request.action) {
        case 'status': return status(ctx, deps, agent)
        case 'snapshot': return snapshot(ctx, agent, request.label, exec.signal)
        case 'restore': return restore(ctx, deps, agent, request.snapshotId)
        case 'request_change': {
          const { change } = request
          return change.kind === 'widen_network' ? widenNetwork(ctx, agent, change) : restartingChange(ctx, agent, change)
        }
        case 'forward_port': return forwardPort(ctx, deps, agent, request, exec.signal)
        /* v8 ignore next -- closed EnvironmentToolRequest union. */
        default: return assertNever(request, 'EnvironmentToolRequest')
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: callTitle(args) }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: callTitle(args) },
  })
}

const RESULT_FACT_KEYS = ['action', 'environmentId', 'snapshotId', 'label', 'change', 'applied', 'port', 'hostPort']

/** The identifiers and outcome of a result, kept in the log for UI cards without the full status listing. */
function resultFacts(value: JsonValue): JsonValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const facts: Record<string, JsonValue> = {}
  for (const key of RESULT_FACT_KEYS) {
    const fact = value[key]
    if (fact !== undefined) facts[key] = fact
  }
  return facts
}

function callTitle(args: EnvironmentToolArguments): string {
  switch (args.action) {
    case 'status': return 'Environment status'
    case 'snapshot': return 'Snapshot environment'
    case 'restore': return 'Restore environment'
    case 'request_change': return `Request environment change${args.change === undefined ? '' : `: ${args.change}`}`
    case 'forward_port': return `Forward port${args.port === undefined ? '' : ` ${args.port}`}`
    /* v8 ignore next -- closed EnvironmentAction union; the tool schema validates the enum first. */
    default: return assertNever(args.action, 'EnvironmentAction')
  }
}
