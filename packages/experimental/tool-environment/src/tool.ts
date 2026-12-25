/**
 * The `environment` model tool: reports the bound environment (including unified target kind
 * and SSH health), snapshots and restores it, requests approved changes or target switches,
 * and forwards a dev-server port to the Host.
 * @module @moonweaveai/orsus-experimental-tool-environment/tool
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import {
  EnvironmentSnapshotId, ImageRef,
  type EnvironmentActor, type EnvironmentBinding, type EnvironmentId, type EnvironmentRecord, type EnvironmentSnapshotRecord,
} from '@moonweaveai/orsus-experimental-environment'
import type { EgressPolicyRecord, EgressService } from '@moonweaveai/orsus-experimental-environment-egress'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/orsus-tools'
import { assertNever, type JsonValue } from '@moonweaveai/orsus-util-values'
import { systemClock } from '@moonweaveai/orsus-util-time'
import type { ApprovalLedger } from './approver.ts'
import { EnvironmentToolError, reportFailure } from './errors.ts'
import type { ForwardRegistry } from './forward.ts'
import {
  describeChange, ENVIRONMENT_ACTION_CLASSES, resolveRequest, sshAliasOfEnvironmentImage, targetKindOf,
  type EnvironmentChange, type EnvironmentTakeoverSurface, type EnvironmentTargetKind,
  type EnvironmentToolArguments, type EnvironmentToolRequest, type WideningRequest,
} from './request.ts'
import { ENVIRONMENT_OUTPUT, ENVIRONMENT_PARAMETERS } from './schemas.ts'

/** Registered name of the tool. */
export const ENVIRONMENT_TOOL_NAME = 'environment'

const SSH_IMAGE_DIGEST = `sha256:${'0'.repeat(64)}`

const DESCRIPTION = [
  'Inspect and manage the environment your tools run in. Actions:',
  '- status: facts of the environment (including targetKind: host | container | ssh, SSH host/latency/health, available SSH targets, snapshots, forwarded ports, and pending changes).',
  '- snapshot: save the environment state; optional label.',
  '- restore: replace the environment state with a snapshot (snapshotId from status). Asks for approval; applies when your next turn starts.',
  '- request_change: change = widen_network (domains), add_gpu (gpus = total wanted), change_image (image = digest-pinned reference), or switch_target (target = host | container | ssh, plus sshProfile when target = ssh), with a reason. Asks for approval.',
  '- request_change with takeover = browser (and a reason) asks a human to take over your browser, for example to sign in. Never type their passwords yourself. When they approve, your later tool calls wait until they return control; then you see a summary of the pages visited, the cookies set by domain (names only), and the files touched.',
  '- forward_port: expose a server listening on port inside a container or SSH environment as a URL the Host browser can open; close: true ends the forward.',
].join('\n')

/** Canonical result value of the tool. */
type ToolValue = { action: string } & Record<string, JsonValue>

interface ToolDeps {
  readonly forwards: ForwardRegistry
  /** Approving principals of the calls that asked, read when a widening is audited. */
  readonly approvals: ApprovalLedger
  /** Snapshot ids a restore step is running for; the restore-approval answerer consumes them. */
  readonly approvedRestores: Set<string>
}

interface SshHealthSnapshot {
  readonly ok: boolean
  readonly latencyMs: number
  readonly checkedAt: number
  readonly remoteOs?: string | undefined
  readonly hasNode?: boolean | undefined
  readonly hasHelper?: boolean | undefined
  readonly error?: string | undefined
}

interface SshProfileSnapshot {
  readonly id: string
  readonly alias: string
  readonly host: string
  readonly port: number
  readonly username: string
  readonly connectionState?: string | undefined
  readonly lastHealth?: SshHealthSnapshot | undefined
}

interface SshProfilesClient {
  listProfiles?(): Promise<readonly SshProfileSnapshot[]>
  getProfile?(idOrAlias: string): SshProfileSnapshot | undefined
  bindSessionToSsh?(
    agent: Agent,
    profileIdOrAlias: string,
    signal?: AbortSignal,
  ): Promise<{ readonly status: 'applied' | 'queued'; readonly alias: string; readonly profileId: string; readonly environmentId?: string | undefined }>
  unbindSessionSsh?(agent: Agent, signal?: AbortSignal): Promise<{ readonly status: 'applied' | 'queued' | 'already-unbound' }>
}

function sshProfilesOf(ctx: Context): SshProfilesClient | undefined {
  const candidate: unknown = ctx.get('sshProfiles' as string)
  if (typeof candidate !== 'object' || candidate === null) return undefined
  return candidate
}

function serializeHealth(health: SshHealthSnapshot | undefined): JsonValue {
  if (health === undefined) return null
  return {
    ok: health.ok,
    latencyMs: health.latencyMs,
    checkedAt: health.checkedAt,
    ...(health.remoteOs === undefined ? {} : { remoteOs: health.remoteOs }),
    ...(health.hasNode === undefined ? {} : { hasNode: health.hasNode }),
    ...(health.hasHelper === undefined ? {} : { hasHelper: health.hasHelper }),
    ...(health.error === undefined ? {} : { error: health.error }),
  }
}

function serializeSshProfile(profile: SshProfileSnapshot): Record<string, JsonValue> {
  return {
    id: profile.id,
    alias: profile.alias,
    host: profile.host,
    port: profile.port,
    username: profile.username,
    ...(profile.connectionState === undefined ? {} : { connectionState: profile.connectionState }),
    health: serializeHealth(profile.lastHealth),
  }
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
  if (exec.agent === undefined) throw new EnvironmentToolError('The environment tool needs a calling Agent.')
  exec.signal.throwIfAborted()
  return exec.agent
}

function recordOf(ctx: Context, id: EnvironmentId): EnvironmentRecord {
  const record = ctx.environments.get(id)
  if (record === undefined) throw new EnvironmentToolError(`Environment ${id} no longer exists.`)
  return record
}

function actorOf(binding: EnvironmentBinding, agent: Agent): EnvironmentActor {
  return binding.residentId === undefined
    ? { kind: 'system', id: `session:${agent.id}` }
    : { kind: 'resident', id: binding.residentId }
}

function boundOf(ctx: Context, agent: Agent): EnvironmentBinding {
  const binding = ctx.environmentBindings.current(agent)
  if (binding === undefined) {
    throw new EnvironmentToolError('This Session is not bound to an environment; bind one with the /environment command first.')
  }
  return binding
}

/** Refuse changes that restart or replace the environment when the binding cannot survive one. */
function assertRestartable(binding: EnvironmentBinding, what: string): void {
  const { provider, mode } = binding.data
  if (provider === 'host') throw new EnvironmentToolError(`${what} does not apply to the Host environment; it is the Host's own world.`)
  if (mode === 'ephemeral') {
    throw new EnvironmentToolError(`${what} does not apply to an ephemeral environment; it is destroyed when the Session ends.`)
  }
}

function assertIsolated(binding: EnvironmentBinding, what: string): void {
  if (binding.data.provider === 'host') {
    throw new EnvironmentToolError(`${what} does not apply to the Host environment; it is the Host's own world.`)
  }
}

/**
 * Parse model arguments for the approval gate, which runs before argument validation.
 * @param value - the call's JSON arguments.
 * @returns the typed fields that are present with the right type, or `undefined` when the arguments are not an object with a known action.
 */
export function readArguments(value: unknown): EnvironmentToolArguments | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const fields: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(value))
  const { action, change, takeover, target } = fields
  if (typeof action !== 'string' || !Object.hasOwn(ENVIRONMENT_ACTION_CLASSES, action)) return undefined
  const text = (key: string): string | undefined => typeof fields[key] === 'string' ? fields[key] : undefined
  const { domains, gpus, port, close } = fields
  return {
    action: action as EnvironmentToolArguments['action'],
    label: text('label'),
    snapshotId: text('snapshotId'),
    change: typeof change === 'string' ? change as EnvironmentToolArguments['change'] : undefined,
    takeover: typeof takeover === 'string' ? takeover as EnvironmentToolArguments['takeover'] : undefined,
    domains: Array.isArray(domains) ? domains.filter((entry): entry is string => typeof entry === 'string') : undefined,
    gpus: typeof gpus === 'number' ? gpus : undefined,
    image: text('image'),
    target: typeof target === 'string' ? target as EnvironmentTargetKind : undefined,
    sshProfile: text('sshProfile'),
    reason: text('reason'),
    port: typeof port === 'number' ? port : undefined,
    close: typeof close === 'boolean' ? close : undefined,
  }
}

function ownSnapshot(ctx: Context, environmentId: EnvironmentId, snapshotId: string): EnvironmentSnapshotRecord {
  const snapshot = ctx.environments.getSnapshot(EnvironmentSnapshotId(snapshotId))
  if (snapshot?.environmentId !== environmentId) {
    throw new EnvironmentToolError(`Snapshot ${snapshotId} does not belong to your environment; use status to list its snapshots.`)
  }
  return snapshot
}

/** The part of the environment view's takeover service this tool uses. */
interface TakeoverStarter {
  start(agent: Agent, surface: EnvironmentTakeoverSurface): { readonly id: string }
}

function isTakeoverStarter(value: unknown): value is TakeoverStarter {
  return typeof value === 'object' && value !== null && 'start' in value && typeof value.start === 'function'
}

function takeoverOf(ctx: Context): TakeoverStarter {
  const starter: unknown = ctx.get('environmentTakeover')
  if (!isTakeoverStarter(starter)) throw new EnvironmentToolError('takeover needs the environment view, which is not mounted.')
  return starter
}

function egressPolicyOf(ctx: Context, environmentId: EnvironmentId): { egress: EgressService; policy: EgressPolicyRecord } {
  const egress = ctx.get('egress')
  if (egress === undefined) throw new EnvironmentToolError('widen_network needs the egress service, which is not mounted.')
  const policy = egress.getPolicy(environmentId)
  if (policy === undefined) throw new EnvironmentToolError('This environment has no network policy to widen.')
  return { egress, policy }
}

/**
 * Validate a `switch_target` request before approval and before execution.
 * @param ctx - context carrying environments and optional `sshProfiles`.
 * @param binding - current Agent binding, or `undefined` when unbound.
 * @param change - validated target switch change.
 * @returns current environment record when bound, or `undefined` when unbound.
 */
function preflightSwitchTarget(
  ctx: Context,
  binding: EnvironmentBinding | undefined,
  change: Extract<EnvironmentChange, { kind: 'switch_target' }>,
): EnvironmentRecord | undefined {
  if (binding?.data.source === 'charter') {
    throw new EnvironmentToolError('This environment comes from the resident charter; amend the charter to switch targets.')
  }
  const record = binding === undefined ? undefined : recordOf(ctx, binding.data.environmentId)
  const currentKind: EnvironmentTargetKind = record === undefined ? 'host' : targetKindOf(record.provider, record.isolation)
  if (change.target === 'host' && currentKind === 'host') {
    throw new EnvironmentToolError('The Session already executes on the Host target.')
  }
  if (change.target === 'container' && currentKind === 'container') {
    throw new EnvironmentToolError('The Session already executes inside a container environment.')
  }
  if (change.target === 'ssh') {
    const requested = change.sshProfile ?? ''
    const profiles = sshProfilesOf(ctx)
    const matched = profiles?.getProfile?.(requested)
    if (profiles?.getProfile !== undefined && matched === undefined) {
      throw new EnvironmentToolError(`SSH profile "${requested}" was not found; use status to list available SSH targets.`)
    }
    const targetAlias = matched?.alias ?? requested
    const currentAlias = record === undefined ? undefined : sshAliasOfEnvironmentImage(record.image)
    if (currentKind === 'ssh' && currentAlias === targetAlias) {
      throw new EnvironmentToolError(`The Session is already bound to SSH target "${targetAlias}".`)
    }
    if (!ctx.environments.listProviders().includes('ssh')) {
      throw new EnvironmentToolError('The SSH environment provider is not mounted.')
    }
  }
  return record
}

/**
 * Check that a widening request can run against the Agent's bound environment, before approval is asked and again
 * before the body acts.
 * @param ctx - context with the environment services.
 * @param binding - the Agent's binding.
 * @param request - validated request.
 * @returns the bound environment record.
 * @throws EnvironmentToolError when the request cannot run, with the reason the model needs.
 */
function preflight(ctx: Context, binding: EnvironmentBinding, request: WideningRequest): EnvironmentRecord {
  const record = recordOf(ctx, binding.data.environmentId)
  if (request.action === 'restore') {
    assertRestartable(binding, 'restore')
    ownSnapshot(ctx, record.id, request.snapshotId)
    return record
  }
  const { change } = request
  if (change.kind === 'widen_network') {
    assertIsolated(binding, 'widen_network')
    egressPolicyOf(ctx, record.id)
    return record
  }
  if (change.kind === 'takeover') {
    assertIsolated(binding, 'takeover')
    takeoverOf(ctx)
    if (binding.data.display !== 'available') {
      throw new EnvironmentToolError('takeover needs an environment image with a virtual display.')
    }
    return record
  }
  if (change.kind === 'switch_target') {
    preflightSwitchTarget(ctx, binding, change)
    return record
  }
  assertRestartable(binding, change.kind)
  if (change.kind === 'add_gpu' && change.gpus <= record.resources.gpus) {
    throw new EnvironmentToolError(`The environment already has ${record.resources.gpus} GPUs; ask for a larger total.`)
  }
  if (change.kind === 'change_image' && change.image === record.image) {
    throw new EnvironmentToolError('The environment already uses that image.')
  }
  return record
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
  if (request.action === 'request_change' && request.change.kind === 'switch_target') {
    let record: EnvironmentRecord | undefined
    try {
      record = preflightSwitchTarget(ctx, binding, request.change)
    } catch (error: unknown) {
      if (error instanceof EnvironmentToolError) return undefined
      throw error
    }
    return describeChange(record, request.change, { allow: 0, posture: 'disabled' })
  }
  if (binding === undefined) return undefined
  let record: EnvironmentRecord
  try {
    record = preflight(ctx, binding, request)
  } catch (error: unknown) {
    // The body refuses the same call with the same message, so the approver is not asked.
    if (error instanceof EnvironmentToolError) return undefined
    throw error
  }
  if (request.action === 'restore') {
    const snapshot = ownSnapshot(ctx, record.id, request.snapshotId)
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
  // The step's failure text is stored and shown to the model, so it is reduced to fixed text here.
  const guarded = async (environmentId: EnvironmentId): Promise<void> => {
    try {
      await run(environmentId)
    } catch (error: unknown) {
      throw reportFailure(ctx, error, label)
    }
  }
  const outcome = await ctx.environmentBindings.maintain(agent, { label, run: guarded })
  if (outcome === 'applied') {
    const failed = ctx.environmentBindings.maintenance(agent).outcomes.find(entry => entry.label === label && !entry.ok)
    if (failed?.ok === false) throw new EnvironmentToolError(failed.message)
  }
  return outcome
}

async function status(ctx: Context, deps: ToolDeps, agent: Agent): Promise<ToolValue> {
  const binding = ctx.environmentBindings.current(agent)
  const sshProfiles = sshProfilesOf(ctx)
  const availableSsh = sshProfiles?.listProfiles !== undefined
    ? await sshProfiles.listProfiles()
    : undefined

  if (binding === undefined) {
    if (availableSsh === undefined) return { action: 'status', bound: false }
    return {
      action: 'status',
      bound: false,
      targetKind: 'host',
      sshTargets: availableSsh.map(serializeSshProfile),
    }
  }
  const id = binding.data.environmentId
  const record = recordOf(ctx, id)
  const policy = ctx.get('egress')?.getPolicy(id)
  const { queued, outcomes } = ctx.environmentBindings.maintenance(agent)
  const targetKind = targetKindOf(record.provider, record.isolation)
  const sshAlias = targetKind === 'ssh' ? sshAliasOfEnvironmentImage(record.image) : undefined
  const activeSshProfile = sshAlias === undefined
    ? undefined
    : availableSsh?.find(profile => profile.alias === sshAlias) ?? sshProfiles?.getProfile?.(sshAlias)

  return {
    action: 'status',
    bound: true,
    targetKind,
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
    ...(targetKind === 'ssh'
      ? {
        ssh: {
          ...(sshAlias === undefined ? {} : { alias: sshAlias }),
          ...(activeSshProfile === undefined ? {} : serializeSshProfile(activeSshProfile)),
        },
      }
      : {}),
    ...(availableSsh === undefined ? {} : { sshTargets: availableSsh.map(serializeSshProfile) }),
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

async function restore(
  ctx: Context, deps: ToolDeps, agent: Agent, request: Extract<WideningRequest, { action: 'restore' }>,
): Promise<ToolValue> {
  const binding = boundOf(ctx, agent)
  const record = preflight(ctx, binding, request)
  const target = ownSnapshot(ctx, record.id, request.snapshotId)
  const actor = actorOf(binding, agent)
  const key = restoreKey(target.environmentId, target.id)
  const applied = await queue(ctx, agent, `restore ${target.label}`, async (environmentId) => {
    await deps.forwards.closeAgent(agent)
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
  ctx: Context, deps: ToolDeps, agent: Agent, callId: ToolRunContext['callId'], request: Extract<WideningRequest, { action: 'request_change' }>,
  change: Extract<EnvironmentChange, { kind: 'widen_network' }>,
): Promise<ToolValue> {
  const binding = boundOf(ctx, agent)
  const record = preflight(ctx, binding, request)
  const approval = deps.approvals.approvalOf(agent.session, callId)
  if (approval === undefined) {
    throw new EnvironmentToolError('widen_network needs an approved request; no approval is recorded for this call.')
  }
  const { egress, policy } = egressPolicyOf(ctx, record.id)
  const id = record.id
  await ctx.environments.snapshotBeforeAction(id, 'environment-widen', actorOf(binding, agent))
  const widened = await egress.widenPolicy(id, policy.revision, {
    allowDomains: change.domains, approvedBy: approval.approver, reason: `${change.reason} (approval ${approval.requestId})`,
  })
  const latest = recordOf(ctx, id)
  try {
    await ctx.environments.updateRecord(id, latest.revision, { network: { ...latest.network, allow: [...widened.allow] } })
  } catch (error: unknown) {
    ctx.logger.warn('environment tool: syncing the widened network into the environment record failed.', error)
    throw new EnvironmentToolError('The network is widened, but the environment record was not updated; the Host log has the details.')
  }
  return { action: 'request_change', change: change.kind, environmentId: id, applied: 'now', allowed: [...change.domains] }
}

/** Fixed text of the takeover failures the model can act on, keyed by the `code` of the environment view's error. */
const TAKEOVER_FAILURES: Readonly<Record<string, string>> = {
  VIEW_TAKEOVER_ACTIVE: 'A takeover is already in progress for this Session.',
  VIEW_NOT_BOUND: 'This Session is not bound to an environment.',
  VIEW_UNSUPPORTED: 'Only an isolated environment can be taken over.',
  VIEW_CLOSED: 'The takeover service is stopping.',
  VIEW_LOG_FAILED: 'The takeover start could not be saved to the Session.',
  VIEW_SURFACE_UNAVAILABLE: 'The environment image has no virtual display.',
}

function takeover(
  ctx: Context, deps: ToolDeps, agent: Agent, callId: ToolRunContext['callId'], request: Extract<WideningRequest, { action: 'request_change' }>,
  change: Extract<EnvironmentChange, { kind: 'takeover' }>,
): ToolValue {
  const binding = boundOf(ctx, agent)
  preflight(ctx, binding, request)
  if (deps.approvals.approvalOf(agent.session, callId) === undefined) {
    throw new EnvironmentToolError('takeover needs an approved request; no approval is recorded for this call.')
  }
  let started: { readonly id: string }
  try {
    started = takeoverOf(ctx).start(agent, change.surface)
  } catch (error: unknown) {
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
    const text = code !== undefined && Object.hasOwn(TAKEOVER_FAILURES, code) ? TAKEOVER_FAILURES[code] : undefined
    if (text === undefined) throw error
    throw new EnvironmentToolError(`takeover failed: ${text}`)
  }
  return {
    action: 'request_change', change: 'takeover', surface: change.surface, environmentId: binding.data.environmentId,
    takeoverId: started.id, applied: 'now',
    note: 'The approved browser takeover has started. Your later tool calls wait until the human returns control.',
  }
}

/** Bind an unbound idle agent directly; otherwise rebind, which may wait for the running turn. */
async function applySection(
  ctx: Context,
  agent: Agent,
  binding: ReturnType<Context['environmentBindings']['current']>,
  section: Parameters<Context['environmentBindings']['bind']>[1],
  options: NonNullable<Parameters<Context['environmentBindings']['bind']>[2]>,
) {
  const applied = binding === undefined && agent.status !== 'running'
    ? (await ctx.environmentBindings.bind(agent, section, options), 'applied' as const)
    : await ctx.environmentBindings.rebind(agent, section, options, 'command')
  return { applied, after: ctx.environmentBindings.current(agent) }
}

async function switchTarget(
  ctx: Context,
  deps: ToolDeps,
  agent: Agent,
  callId: ToolRunContext['callId'],
  change: Extract<EnvironmentChange, { kind: 'switch_target' }>,
  signal: AbortSignal,
): Promise<ToolValue> {
  const binding = ctx.environmentBindings.current(agent)
  preflightSwitchTarget(ctx, binding, change)
  if (deps.approvals.approvalOf(agent.session, callId) === undefined) {
    throw new EnvironmentToolError('switch_target needs an approved request; no approval is recorded for this call.')
  }
  await deps.forwards.closeAgent(agent)
  const options = { source: 'command' as const, residentId: binding?.residentId }

  if (change.target === 'ssh') {
    const requested = change.sshProfile ?? ''
    const sshProfiles = sshProfilesOf(ctx)
    if (sshProfiles?.bindSessionToSsh !== undefined) {
      const bound = await sshProfiles.bindSessionToSsh(agent, requested, signal)
      return {
        action: 'request_change',
        change: 'switch_target',
        target: 'ssh',
        sshProfile: bound.alias,
        applied: bound.status,
        ...(bound.environmentId === undefined ? {} : { environmentId: bound.environmentId }),
      }
    }
    const image = ImageRef(`ssh/${requested}@${SSH_IMAGE_DIGEST}`)
    const section = { mode: 'own' as const, request: { provider: 'ssh', image } }
    const { applied, after } = await applySection(ctx, agent, binding, section, options)
    return {
      action: 'request_change',
      change: 'switch_target',
      target: 'ssh',
      sshProfile: requested,
      applied,
      ...(after === undefined ? {} : { environmentId: after.data.environmentId }),
    }
  }

  const section = change.target === 'host'
    ? { mode: 'host' as const }
    : { mode: 'own' as const, request: { profile: 'isolated' as const } }
  const { applied, after } = await applySection(ctx, agent, binding, section, options)
  return {
    action: 'request_change',
    change: 'switch_target',
    target: change.target,
    applied,
    ...(after === undefined ? {} : { environmentId: after.data.environmentId }),
  }
}

async function restartingChange(
  ctx: Context, deps: ToolDeps, agent: Agent, request: Extract<WideningRequest, { action: 'request_change' }>,
  change: Exclude<EnvironmentChange, { kind: 'widen_network' | 'takeover' | 'switch_target' }>,
): Promise<ToolValue> {
  const binding = boundOf(ctx, agent)
  const id = binding.data.environmentId
  preflight(ctx, binding, request)
  const actor = actorOf(binding, agent)
  const applied = await queue(ctx, agent, change.kind, async (environmentId) => {
    await deps.forwards.closeAgent(agent)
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
    throw new EnvironmentToolError(`The Host environment shares the Host network; open http://127.0.0.1:${request.port} directly.`)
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
      try {
        return await run(ctx, deps, agent, exec, request)
      } catch (error: unknown) {
        // A cancelled call keeps its abort error; every other foreign failure is reduced to fixed text.
        if (exec.signal.aborted) throw error
        throw reportFailure(ctx, error, `environment ${request.action}`, request.action === 'request_change' && request.change.kind === 'takeover')
      } finally {
        deps.approvals.forget(agent.session, exec.callId)
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: callTitle(args) }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: callTitle(args) },
  })
}

function run(ctx: Context, deps: ToolDeps, agent: Agent, exec: ToolRunContext, request: EnvironmentToolRequest): Promise<ToolValue> {
  switch (request.action) {
    case 'status': return status(ctx, deps, agent)
    case 'snapshot': return snapshot(ctx, agent, request.label, exec.signal)
    case 'restore': return restore(ctx, deps, agent, request)
    case 'request_change': {
      const { change } = request
      if (change.kind === 'widen_network') return widenNetwork(ctx, deps, agent, exec.callId, request, change)
      if (change.kind === 'takeover') return Promise.resolve(takeover(ctx, deps, agent, exec.callId, request, change))
      if (change.kind === 'switch_target') return switchTarget(ctx, deps, agent, exec.callId, change, exec.signal)
      return restartingChange(ctx, deps, agent, request, change)
    }
    case 'forward_port': return forwardPort(ctx, deps, agent, request, exec.signal)
    /* v8 ignore next -- closed EnvironmentToolRequest union. */
    default: return assertNever(request, 'EnvironmentToolRequest')
  }
}

const RESULT_FACT_KEYS = [
  'action', 'environmentId', 'snapshotId', 'label', 'change', 'applied', 'port', 'hostPort', 'surface', 'takeoverId',
  'target', 'sshProfile', 'targetKind',
]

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
    case 'request_change':
      if (args.takeover !== undefined) return `Request ${args.takeover} takeover`
      return `Request environment change${args.change === undefined ? '' : `: ${args.change}`}`
    case 'forward_port': return `Forward port${args.port === undefined ? '' : ` ${args.port}`}`
    /* v8 ignore next -- closed EnvironmentAction union; the tool schema validates the enum first. */
    default: return assertNever(args.action, 'EnvironmentAction')
  }
}
