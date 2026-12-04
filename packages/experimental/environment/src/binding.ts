/**
 * `environment-binding` preset row: leases an environment for each Agent, logs the facts the model
 * sees as `environment/bound` and `environment/changed`, and serves the `/environment` command.
 * @module @moonweaveai/dsh-experimental-environment/binding
 */

import { Context, Service } from '@moonweaveai/cordis'
import type { Agent, PreStepDecision } from '@moonweaveai/dsh-agent'
import type { Session } from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-system-prompt'
import type {} from '@moonweaveai/dsh-commands'
import { brandString } from '@moonweaveai/dsh-brand'
import type { CommandDefinitionId } from '@moonweaveai/dsh-commands'
import z from '@moonweaveai/schemastery'
import {
  ENVIRONMENT_BINDING_MODES,
  isEnvironmentBindingMode,
  type EnvironmentBindingMode,
  type EnvironmentBindingSection,
  type EnvironmentBindingSource,
  type EnvironmentBoundData,
  type EnvironmentChangedData,
  type EnvironmentChangeReason,
  type EnvironmentFacts,
} from './binding-types.ts'
import { EPHEMERAL_ACTOR } from './ephemeral.ts'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentLease } from './host-types.ts'
import type { EnvironmentId } from './ids.ts'
import type { EnvironmentRecord, EnvironmentOwner, EnvironmentRequest } from './types.ts'
import './session-events.ts'
import { bindResidentEnvironment } from './resident-binding.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Agent environment binding: lease ownership, logged facts, and the `/environment` command. */
    environmentBindings: EnvironmentBindings
  }
}

/** Row configuration; `mode: 'none'` leaves unbound Agents in their Host world and keeps the command. */
export interface EnvironmentBindingConfig {
  /** Mode applied to Agents that no caller bound at creation. */
  mode: EnvironmentBindingMode | 'none'
  /** Request overrides for the default binding. */
  request?: EnvironmentRequest | undefined
  /** Project id used by `project` mode when the caller names none; defaults to the Session working directory. */
  projectId?: string | undefined
}

/** Validated row configuration schema. */
export const EnvironmentBindingConfig: z<Partial<EnvironmentBindingConfig>, EnvironmentBindingConfig> = z.object({
  mode: z.union([...ENVIRONMENT_BINDING_MODES.map(mode => z.const(mode)), z.const('none')]).default('host'),
  request: z.any(),
  projectId: z.union([z.string().min(1), z.const(undefined)]),
})

/** Caller options of {@link EnvironmentBindings.bind}. */
export interface EnvironmentBindOptions {
  /** What starts the binding. */
  readonly source: EnvironmentBindingSource
  /** Resident that owns the Agent; selects the resident as `own` owner. */
  readonly residentId?: string | undefined
  /** Project id for `project` mode. */
  readonly projectId?: string | undefined
  /** Owner to lease from instead of the one the mode selects; inheriting Agents use their parent's. */
  readonly owner?: EnvironmentOwner | undefined
}

/** One live binding. */
export interface EnvironmentBinding {
  /** Facts logged for this binding. */
  readonly data: EnvironmentBoundData
  /** Lease held until the binding is released or the Agent is disposed. */
  readonly lease: EnvironmentLease
  /** Mode and request that produced the binding. */
  readonly section: EnvironmentBindingSection
  /** Resident that owns the Agent, when any. */
  readonly residentId: string | undefined
}

/** One piece of work that runs while an Agent holds no lease on its environment. */
export interface EnvironmentMaintenanceStep {
  /** Short description reported in the outcome; it carries no credential values or Host paths. */
  readonly label: string
  /**
   * Run after the Agent's lease is released and before it leases again.
   * @param environmentId - the environment the Agent was bound to.
   * @returns resolution once the work is done; a rejection is recorded as a failed outcome.
   */
  run(environmentId: EnvironmentId): Promise<void>
}

/** Result of one {@link EnvironmentMaintenanceStep}: it completed, or it failed with a message. */
export type EnvironmentMaintenanceOutcome =
  | { /** Label of the step. */ readonly label: string; readonly ok: true }
  | { /** Label of the step. */ readonly label: string; readonly ok: false; /** Failure message of the step. */ readonly message: string }

/** Maintenance of one Agent: steps waiting for the next turn boundary and the outcomes of the last run. */
export interface EnvironmentMaintenanceState {
  /** Labels of the queued steps, oldest first. */
  readonly queued: readonly string[]
  /** Outcomes of the steps that ran at the latest turn boundary. */
  readonly outcomes: readonly EnvironmentMaintenanceOutcome[]
}

interface Pending {
  readonly section: EnvironmentBindingSection | undefined
  readonly options: EnvironmentBindOptions
  readonly reason: EnvironmentChangeReason
}

const OPEN_RECORD_STATES: ReadonlySet<EnvironmentRecord['state']> = new Set(['provisioning', 'running', 'suspended', 'stopped'])

/**
 * Latest logged facts of a Session, read from its `environment/*` records.
 * @param session - the Session whose event log is read.
 * @returns the facts of the newest `environment/bound` or `environment/changed` record, or undefined when none is logged.
 */
export function loggedBinding(session: Session): EnvironmentBoundData | undefined {
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const events = session.snapshotEvents()
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event?.type === 'environment/bound') return event.data
    if (event?.type === 'environment/changed') return event.data.current
  }
  return undefined
}

/**
 * Render environment facts as the runtime-context text shown to the model.
 * @param data - the logged environment facts, or undefined when the Agent has no binding.
 * @returns the multi-line text, or the empty string when `data` is undefined.
 */
export function formatEnvironment(data: EnvironmentBoundData | undefined): string {
  if (data === undefined) return ''
  return [
    `Your tools run in environment ${data.environmentId} (provider ${data.provider}, ${data.isolation}).`,
    `Operating system: ${data.os}. Workspace: ${data.workspacePath}. Image: ${data.image}.`,
    `Virtual display: ${data.display}. Network egress: ${data.egress.posture} (${data.egress.allow} allowed, ${data.egress.deny} denied domains).`,
  ].join('\n')
}

/** Service that binds Agents to environments; mounted by the `environment-binding` preset row. */
export class EnvironmentBindings extends Service {
  static inject = ['environments', 'agents', 'systemPrompt']
  static Config = EnvironmentBindingConfig

  private readonly bindings = new Map<Agent, EnvironmentBinding>()
  private readonly pending = new Map<Agent, Pending>()
  private readonly declined = new WeakSet<Agent>()
  private readonly queue = new Map<Agent, EnvironmentMaintenanceStep[]>()
  private readonly outcomes = new Map<Agent, readonly EnvironmentMaintenanceOutcome[]>()

  constructor(ctx: Context, private readonly config: EnvironmentBindingConfig) {
    super(ctx, 'environmentBindings')
    ctx.systemPrompt.context({
      name: 'environment:facts',
      order: ctx.systemPrompt.getContextOrder('RESIDENT_IDENTITY') + 1,
      required: true,
      interpolate: false,
      text: ({ agent }) => agent === undefined ? '' : formatEnvironment(loggedBinding(agent.session)),
    })
    ctx.on('resident/charter-attach', async (attachment) => {
      attachment.claim()
      await bindResidentEnvironment(this, attachment)
      return undefined
    })
    ctx.on('agent/created', async ({ agent }) => {
      await this.createdDefault(agent)
      return undefined
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.pending.delete(agent)
      this.queue.delete(agent)
      this.outcomes.delete(agent)
      void this.drop(agent)
    })
    ctx.on('agent/pre-step', async ({ agent }, next): Promise<PreStepDecision> => {
      const decision = await next()
      if (decision.kind === 'enter') await this.applyPending(agent)
      return decision
    })
    const close = async (): Promise<void> => {
      const live = [...this.bindings.entries()]
      this.bindings.clear()
      await Promise.all(live.map(([agent, binding]) => this.destroyEphemeral(agent, binding)))
    }
    ctx.effect(function* () { yield close }, 'environment-binding.close')
    ctx.inject(['commands'], (child) => {
      child.commands.register({
        definitionId: brandString<CommandDefinitionId>('@moonweaveai/dsh-experimental-environment'),
        name: 'environment',
        description: 'Show, bind, or release the environment of this Session',
        input: { hint: '[show|bind <own|project|host|ephemeral>|release]' },
        handler: ({ agent, rawInput }) => this.command(agent, rawInput),
      })
    })
  }

  /**
   * Read the live binding of an Agent.
   * @param agent - the Agent to inspect.
   * @returns its binding, or undefined when it runs in its ordinary Host world.
   */
  current(agent: Agent): EnvironmentBinding | undefined {
    return this.bindings.get(agent)
  }

  /**
   * Keep an Agent out of the default binding, for Agents whose owner binds them or leaves them in the Host world.
   * @param agent - the Agent to exempt.
   */
  decline(agent: Agent): void {
    this.declined.add(agent)
  }

  /**
   * Lease an environment for an Agent and log `environment/bound`.
   * @param agent - the Agent to bind; it must not be bound already.
   * @param section - mode and request overrides.
   * @param options - source and owner hints.
   * @returns the live binding.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the Agent is bound, or any `resolve`, `provision`,
   *   or `lease` failure; nothing is logged then.
   */
  async bind(agent: Agent, section: EnvironmentBindingSection, options: EnvironmentBindOptions): Promise<EnvironmentBinding> {
    if (this.bindings.has(agent)) {
      throw new EnvironmentError(`Agent ${agent.id} is already bound; use rebind to change its environment.`, 'ENVIRONMENT_INVALID_STATE')
    }
    const binding = await this.acquire(agent, section, options)
    this.bindings.set(agent, binding)
    this.publish(agent.session, 'environment/bound', binding.data)
    return binding
  }

  /**
   * Change an Agent's binding at its next turn boundary, or immediately when the Agent is idle.
   * @param agent - the bound Agent.
   * @param section - the new binding, or undefined to release the Agent to its Host world.
   * @param options - source and owner hints of the new binding.
   * @param reason - why the binding changes.
   * @returns `applied` once `environment/changed` is logged, or `queued` when a turn is running.
   */
  async rebind(
    agent: Agent,
    section: EnvironmentBindingSection | undefined,
    options: EnvironmentBindOptions,
    reason: EnvironmentChangeReason,
  ): Promise<'applied' | 'queued'> {
    this.pending.set(agent, { section, options, reason })
    if (agent.status === 'running') return 'queued'
    await this.applyPending(agent)
    return 'applied'
  }

  /**
   * Run work on the Agent's environment while the Agent holds no lease on it: at the next turn boundary, or at once
   * when the Agent is idle. The Agent's binding is released, the steps run in queue order, and the same binding is
   * leased again, so the Agent's tools use the changed environment. A failing step is recorded and does not stop
   * the later steps or the new lease.
   * @param agent - the bound Agent.
   * @param step - the work to run.
   * @returns `applied` once the steps ran, or `queued` when a turn is running.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the Agent is not bound.
   */
  async maintain(agent: Agent, step: EnvironmentMaintenanceStep): Promise<'applied' | 'queued'> {
    const binding = this.bindings.get(agent)
    if (binding === undefined) {
      throw new EnvironmentError(`Agent ${agent.id} is not bound to an environment.`, 'ENVIRONMENT_INVALID_STATE')
    }
    const steps = this.queue.get(agent) ?? []
    steps.push(step)
    this.queue.set(agent, steps)
    if (!this.pending.has(agent)) {
      const { source, owner } = binding.data
      this.pending.set(agent, { section: binding.section, options: { source, residentId: binding.residentId, owner }, reason: 'command' })
    }
    if (agent.status === 'running') return 'queued'
    await this.applyPending(agent)
    return 'applied'
  }

  /**
   * Read the maintenance of an Agent.
   * @param agent - the Agent to inspect.
   * @returns queued step labels and the outcomes of the latest run.
   */
  maintenance(agent: Agent): EnvironmentMaintenanceState {
    return { queued: (this.queue.get(agent) ?? []).map(step => step.label), outcomes: this.outcomes.get(agent) ?? [] }
  }

  private async runMaintenance(agent: Agent, environmentId: EnvironmentId): Promise<void> {
    const steps = this.queue.get(agent) ?? []
    this.queue.delete(agent)
    const results: EnvironmentMaintenanceOutcome[] = []
    for (const step of steps) {
      try {
        await step.run(environmentId)
        results.push({ label: step.label, ok: true })
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        this.ctx.logger.warn(`Environment maintenance '${step.label}' of Agent '${agent.id}' failed: ${message}`)
        results.push({ label: step.label, ok: false, message })
      }
    }
    if (results.length > 0) this.outcomes.set(agent, results)
  }

  private async createdDefault(agent: Agent): Promise<void> {
    if (this.bindings.has(agent) || this.declined.has(agent)) return
    const header = agent.session.header
    const parent = header.parentSession === undefined ? undefined : this.ctx.agents.get(header.parentSession)
    const inherited = parent === undefined ? undefined : this.bindings.get(parent)
    if (inherited !== undefined) {
      await this.bind(agent, inherited.section, {
        source: header.isSeeded ? 'fork' : 'inherited',
        residentId: inherited.residentId,
        owner: inherited.data.owner,
      })
      return
    }
    if (this.config.mode === 'none') return
    await this.bind(agent, { mode: this.config.mode, request: this.config.request }, { source: 'default', projectId: this.config.projectId })
  }

  private async applyPending(agent: Agent): Promise<void> {
    const next = this.pending.get(agent)
    if (next === undefined) return
    this.pending.delete(agent)
    const previous = this.bindings.get(agent)
    await this.drop(agent)
    if (previous !== undefined) await this.runMaintenance(agent, previous.data.environmentId)
    const binding = next.section === undefined ? undefined : await this.acquire(agent, next.section, next.options)
    if (binding !== undefined) this.bindings.set(agent, binding)
    if (previous === undefined) {
      if (binding !== undefined) this.publish(agent.session, 'environment/bound', binding.data)
      return
    }
    this.publish(agent.session, 'environment/changed', { reason: next.reason, previous: previous.data, current: binding?.data })
  }

  private async drop(agent: Agent): Promise<void> {
    const binding = this.bindings.get(agent)
    if (binding === undefined) return
    this.bindings.delete(agent)
    await binding.lease.release()
    await this.destroyEphemeral(agent, binding)
  }

  /**
   * Destroy the environment of an ephemeral binding the Agent owns, removing its volumes. A subagent that inherited
   * the binding does not own it. A failure is logged and does not stop the Agent from ending or rebinding; the
   * environment is destroyed at the next start.
   */
  private async destroyEphemeral(agent: Agent, binding: EnvironmentBinding): Promise<void> {
    const { owner, mode, environmentId } = binding.data
    if (mode !== 'ephemeral' || owner.kind !== 'session' || owner.id !== agent.id) return
    try {
      await this.ctx.environments.destroy(environmentId, EPHEMERAL_ACTOR, { keepVolumes: false })
    } catch (error: unknown) {
      this.ctx.logger.warn(`Ephemeral environment '${environmentId}' of Agent '${agent.id}' was not destroyed; it is destroyed at the next start.`, error)
    }
  }

  private async acquire(agent: Agent, section: EnvironmentBindingSection, options: EnvironmentBindOptions): Promise<EnvironmentBinding> {
    const { environments } = this.ctx
    const owner = options.owner ?? this.ownerOf(agent, section.mode, options)
    const wantsHost = section.mode === 'host'
    const request: EnvironmentRequest = wantsHost
      ? { ...section.request, provider: 'host', providers: undefined }
      : { ...section.request, profile: section.request?.profile ?? 'isolated' }
    const existing = environments.list({ owner }).find(record => OPEN_RECORD_STATES.has(record.state)
      && (wantsHost ? record.provider === 'host' : record.provider !== 'host' || request.provider === 'host'))
    const actor = section.mode === 'ephemeral' ? EPHEMERAL_ACTOR : { kind: 'system', id: 'environment-binding' } as const
    const record = existing ?? await environments.provision(await environments.resolve(request), owner, actor)
    const lease = await environments.lease(record.id, {
      id: agent.id,
      kind: options.residentId === undefined ? 'session' : 'resident',
      priority: 'work',
    })
    try {
      const facts = await describeEnvironment(lease, workingDirectory(agent))
      return {
        data: { ...facts, mode: section.mode, source: options.source, owner },
        lease,
        section,
        residentId: options.residentId,
      }
    } catch (error) {
      await lease.release()
      throw error
    }
  }

  private ownerOf(agent: Agent, mode: EnvironmentBindingMode, options: EnvironmentBindOptions): EnvironmentOwner {
    switch (mode) {
      case 'host': return { kind: 'project', id: 'host' }
      case 'project': return { kind: 'project', id: options.projectId ?? workingDirectory(agent) }
      case 'own': return options.residentId === undefined ? { kind: 'session', id: agent.id } : { kind: 'resident', id: options.residentId }
      case 'ephemeral': return { kind: 'session', id: agent.id }
    }
  }

  private publish<K extends 'environment/bound' | 'environment/changed'>(
    session: Session,
    type: K,
    data: K extends 'environment/bound' ? EnvironmentBoundData : EnvironmentChangedData,
  ): void {
    // The overloads of append and emit key on the literal type, which the conditional parameter does not carry.
    if (type === 'environment/bound') {
      const bound = data as EnvironmentBoundData
      session.append('environment/bound', bound)
      this.ctx.emit('environment/bound', session.id, bound)
      return
    }
    const changed = data as EnvironmentChangedData
    session.append('environment/changed', changed)
    this.ctx.emit('environment/changed', session.id, changed)
  }

  private async command(agent: Agent, rawInput: string): Promise<{ kind: 'success' | 'error'; text: string }> {
    const [verb = 'show', argument] = rawInput.trim().split(/\s+/u)
    const bound = this.bindings.get(agent)
    if (verb === 'show' || verb === '') {
      const text = formatEnvironment(loggedBinding(agent.session))
      return { kind: 'success', text: text === '' ? 'No environment is bound; tools run in the ordinary Host world.' : text }
    }
    if (bound?.data.source === 'charter') {
      return { kind: 'error', text: 'This environment comes from the resident charter; amend the charter to change it.' }
    }
    if (verb === 'release') {
      if (bound === undefined) return { kind: 'success', text: 'No environment is bound.' }
      const outcome = await this.rebind(agent, undefined, { source: 'command' }, 'released')
      return { kind: 'success', text: outcome === 'applied' ? 'Environment released.' : 'Environment is released at the next turn.' }
    }
    if (verb === 'bind' && argument !== undefined && isEnvironmentBindingMode(argument)) {
      const options = { source: 'command', projectId: this.config.projectId } as const
      try {
        const outcome = bound === undefined && agent.status !== 'running'
          ? (await this.bind(agent, { mode: argument }, options), 'applied')
          : await this.rebind(agent, { mode: argument }, options, 'command')
        return { kind: 'success', text: outcome === 'applied' ? `Environment bound (${argument}).` : `Environment changes to ${argument} at the next turn.` }
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    }
    return { kind: 'error', text: 'Usage: /environment [show|bind <own|project|host|ephemeral>|release]' }
  }
}

function workingDirectory(agent: Agent): string {
  const { cwd } = agent.session.header
  if (cwd === undefined) throw new EnvironmentError(`Session ${agent.id} has no working directory to name its project or workspace.`, 'ENVIRONMENT_INPUT_INVALID')
  return cwd
}

/**
 * Read the facts of a leased environment.
 * @param lease - active lease whose record and connection describe the environment.
 * @param cwd - working directory reported for same-world environments.
 * @returns the facts the model sees.
 */
export async function describeEnvironment(lease: EnvironmentLease, cwd: string): Promise<EnvironmentFacts> {
  const { record, connection } = lease
  const base = {
    environmentId: record.id,
    provider: record.provider,
    isolation: record.isolation,
    image: record.image as string,
    display: /(^|\/)env-gui(@|:|$)/u.test(record.image) ? 'available' : 'unavailable',
    egress: { posture: record.network.posture, allow: record.network.allow?.length ?? 0, deny: record.network.deny?.length ?? 0 },
  } as const
  if (connection.kind === 'host') return { ...base, os: process.platform, workspacePath: cwd }
  const hello = await connection.connection.ready
  return { ...base, os: hello.platform, workspacePath: hello.workspace }
}

export default EnvironmentBindings
