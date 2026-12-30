/**
 * `environment-binding` preset row: leases an environment for each Agent, logs the facts the model
 * sees as `environment/bound` and `environment/changed`, and serves the `/environment` command.
 * @module @moonweaveai/orsus-experimental-environment/binding
 */

import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Context, Service } from '@moonweaveai/cordis'
import type { Agent, PreStepDecision } from '@moonweaveai/orsus-agent'
import type { Session } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-system-prompt'
import type {} from '@moonweaveai/orsus-commands'
import type {} from '@moonweaveai/orsus-session-projection'
import type { PresetOverlay } from '@moonweaveai/orsus-agent-preset-registry'
import type { FileSystem } from '@moonweaveai/orsus-fs'
import type { RemoteHelperPtcLaunch } from '@moonweaveai/orsus-remote-helper'
import type {} from '@moonweaveai/orsus-terminal'
import type {} from '@moonweaveai/orsus-ptc-runtime'
import type {} from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-working-directory'
import { brandString } from '@moonweaveai/orsus-brand'
import type { CommandDefinitionId } from '@moonweaveai/orsus-commands'
import z from '@moonweaveai/schemastery'
import { environmentSectionSchema } from '@moonweaveai/orsus-experimental-resident'
import {
  ENVIRONMENT_BINDING_MODES,
  isEnvironmentBindingMode,
  type EnvironmentBindingMode,
  type EnvironmentBindingState,
  type EnvironmentBindingSection,
  type EnvironmentBindingSource,
  type EnvironmentBoundData,
  type EnvironmentChangedData,
  type EnvironmentChangeReason,
  type EnvironmentDegradedReason,
  type EnvironmentFacts,
} from './binding-types.ts'
import { EPHEMERAL_ACTOR } from './ephemeral.ts'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentLease } from './host-types.ts'
import { EnvironmentSnapshotId, type EnvironmentId } from './ids.ts'
import type { EnvironmentRecord, EnvironmentOwner, EnvironmentRequest } from './types.ts'
import './session-events.ts'
import { bindResidentEnvironment } from './resident-binding.ts'
import { environmentBindingProjection } from './projection.ts'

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

/** Validated row configuration schema; the constructor rejects a malformed `request` when the row loads. */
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
  /** An explicit device selection must lease this record or fail without provisioning a substitute. */
  readonly environmentId?: EnvironmentId | undefined
  /** Structured degradation reason when an isolated request fell back to the Host world. */
  readonly degradedReason?: EnvironmentDegradedReason | undefined
  /** Original isolated section to upgrade to once a container runtime becomes available. */
  readonly desiredSection?: EnvironmentBindingSection | undefined
  /** Optional absolute workspace directory override inside the bound environment. */
  readonly workspacePath?: string | undefined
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
  /**
   * True when the Agent's file, process and sandbox providers and the tools that use them run on this binding's helper
   * connection; false for a binding in the Host world.
   */
  readonly mounted: boolean
  /** Structured degradation reason when this binding fell back to Host because no container runtime was available. */
  readonly degradedReason?: EnvironmentDegradedReason | undefined
  /** Original isolated section retained so {@link EnvironmentBindings.upgradeDegraded} can upgrade cleanly. */
  readonly desiredSection?: EnvironmentBindingSection | undefined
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

/** Owner id of the Host world's shared environment; project owners are hashes or caller ids that never equal it. */
const HOST_OWNER_ID = '@host'
const SSH_ALIAS_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/
const SSH_SENTINEL_DIGEST = `sha256:${'0'.repeat(64)}`
const COMMAND_USAGE = 'Usage: /environment [show|bind <own|project|host|ephemeral|ssh:<alias>>|rebind|release|snapshot [label]|restore <snapshotId>|start|stop|stats]'

/** Services the Agent's realm always isolates for an environment binding. */
const ISOLATED_SERVICES = ['fs', 'subprocess', 'sandbox', 'shell', 'sandboxPolicy', 'workingDirectory'] as const

/** What an isolated binding mounts beyond the file, process, sandbox, and shell providers. */
export interface EnvironmentOverlayWorld {
  /** Absolute workspace path inside the environment, from the helper's `hello`. */
  readonly workspacePath: string
  /** Mount persistent terminals in the environment; `false` when the Host has no `terminals` service. */
  readonly terminals: boolean
  /** Helper invocation of the PTC worker in the environment, or `undefined` when the Host has no `ptcRuntime`. */
  readonly ptcLaunch: RemoteHelperPtcLaunch | undefined
}

/**
 * Resolve a provider package to the file URL the preset loader imports, so the rows work from any profile.
 * @param specifier - package name of an installed provider.
 * @returns the module URL.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the package is not installed.
 */
function providerModule(specifier: string): string {
  try {
    return import.meta.resolve(specifier)
  } catch (cause) {
    /* v8 ignore next -- an optional peer package that is absent from the install cannot be simulated in the workspace. */
    throw new EnvironmentError(`Isolated environments need ${specifier}, which is not installed.`, 'ENVIRONMENT_INVALID_STATE', { cause })
  }
}

/**
 * The rows an isolated binding adds around the Agent's preset rows: the sandbox policy and working directory in the
 * environment's path semantics, remote file, process and sandbox providers on the named helper connection, the shell
 * executor that runs through them, and, where the Host has them, terminals and the PTC runtime over the same providers.
 * The terminal and PTC rows run with their package defaults; the Host's own settings for them do not carry over.
 * @param connection - name of the helper connection registered in `ctx.remoteHelper`.
 * @param world - the environment workspace and the optional terminal and PTC mounts.
 * @returns the overlay for `ctx.agentPresets.overlay`.
 */
export function environmentOverlay(connection: string, world: EnvironmentOverlayWorld): PresetOverlay {
  const provider = (id: string, specifier: string, config: Record<string, unknown> = {}): PresetOverlay['rows'][number] =>
    ({ id: `environment-${id}`, name: providerModule(specifier), config })
  const { workspacePath } = world
  return {
    isolate: [...ISOLATED_SERVICES, ...world.terminals ? ['terminals'] : [], ...world.ptcLaunch === undefined ? [] : ['ptcRuntime']],
    rows: [
      provider('sandbox-policy', '@moonweaveai/orsus-experimental-environment/sandbox-world', { workspacePath }),
      provider('fs', '@moonweaveai/orsus-fs-remote-helper', { connection }),
      provider('subprocess', '@moonweaveai/orsus-subprocess-remote-helper', { connection }),
      provider('sandbox', '@moonweaveai/orsus-sandbox-remote-helper', { connection }),
      provider('working-directory', '@moonweaveai/orsus-experimental-environment/directory-world', { workspacePath }),
      provider('shell', '@moonweaveai/orsus-bash-sandbox'),
      ...world.terminals
        ? [provider('terminals', '@moonweaveai/orsus-terminal'), provider('terminal-bash', '@moonweaveai/orsus-terminal-bash')]
        : [],
      ...world.ptcLaunch === undefined ? [] : [provider('ptc-runtime', '@moonweaveai/orsus-ptc-runtime-node', { launch: world.ptcLaunch })],
    ],
  }
}

const OPEN_RECORD_STATES: ReadonlySet<EnvironmentRecord['state']> = new Set(['provisioning', 'running', 'suspended', 'stopped', 'failed'])

/**
 * Prefer the bound record, then a running desktop over an unused sibling from an earlier creation race.
 * @param records - Candidates already filtered by owner and provider.
 * @param bound - Current Session target, if known.
 * @returns Preferred record, retaining registration order for ties.
 */
export function preferredEnvironmentRecord(records: readonly EnvironmentRecord[], bound?: EnvironmentId): EnvironmentRecord | undefined {
  return records.find(record => record.id === bound)
    ?? records.find(record => record.state === 'running')
    ?? records.find(record => record.state === 'suspended' || record.state === 'stopped')
    ?? records.find(record => record.state === 'provisioning')
    ?? records[0]
}


/**
 * Latest logged facts of a Session, read from the `environmentBinding` projection of its `environment/*` records.
 * @param projections - the Session projection registry.
 * @param session - the Session whose log is folded.
 * @returns the binding state, or undefined when the projection is not registered.
 */
export function loggedBinding(projections: Pick<Context['sessionProjections'], 'stateOf'>, session: Session): EnvironmentBindingState | undefined {
  return projections.stateOf(session, 'environmentBinding')
}

/**
 * Render environment facts as the runtime-context text shown to the model.
 * @param data - the logged environment facts, or undefined when the Agent has no binding.
 * @returns the multi-line text, or the empty string when `data` is undefined.
 */
export function formatEnvironment(data: EnvironmentBoundData | undefined): string {
  if (data === undefined) return ''
  // A same-world environment shares the Host network, which no egress proxy filters. Elsewhere `disabled` means no
  // outbound network: Docker attaches an internal network and Apple containers run offline.
  const egressLine = data.egress.posture === 'disabled' && data.isolation === 'same-world'
    ? 'Network egress: unrestricted (direct host network; egress proxy filter disabled).'
    : `Network egress: ${data.egress.posture} (${data.egress.allow} allowed, ${data.egress.deny} denied domains).`
  const lines = [
    `Your tools run in environment ${data.environmentId} (provider ${data.provider}, ${data.isolation}).`,
    `Operating system: ${data.os}. Workspace: ${data.workspacePath}. Image: ${data.image}.`,
    `Virtual display: ${data.display}. ${egressLine}`,
  ]
  if (data.isolation !== 'same-world') {
    lines.push(
      `Active project directory: ${data.workspacePath} (inspect files and code here with filesystem/shell tools when asked about the project).`,
    )
  }
  if (data.notice !== undefined) lines.push(data.notice)
  if (data.degradedReason !== undefined) {
    lines.push(
      `Status: degraded to Host (${data.degradedReason}); start Podman, Apple container, Docker Engine, Colima, or OrbStack and run /environment rebind to upgrade.`,
    )
  }
  return lines.join('\n')
}

/** Service that binds Agents to environments; mounted by the `environment-binding` preset row. */
export class EnvironmentBindings extends Service {
  static inject = ['environments', 'agents', 'systemPrompt', 'sessionProjections']
  static Config = EnvironmentBindingConfig

  private readonly bindings = new Map<Agent, EnvironmentBinding>()
  private readonly unmounts = new Map<Agent, { readonly unmount: () => Promise<void>; readonly unregisterOnly: () => Promise<void> }>()
  private readonly chains = new Map<Agent, Promise<unknown>>()
  private readonly pending = new Map<Agent, Pending>()
  private readonly declined = new WeakSet<Agent>()
  private readonly queue = new Map<Agent, EnvironmentMaintenanceStep[]>()
  private readonly outcomes = new Map<Agent, readonly EnvironmentMaintenanceOutcome[]>()

  constructor(ctx: Context, private readonly config: EnvironmentBindingConfig) {
    super(ctx, 'environmentBindings')
    if (config.request !== undefined) {
      const parsed = environmentSectionSchema.safeParse({ mode: 'host', request: config.request })
      if (!parsed.success) {
        throw new EnvironmentError(`environment-binding config 'request' is invalid: ${parsed.error.issues.map(issue => `${issue.path.slice(1).join('.')} ${issue.message}`).join('; ')}`, 'ENVIRONMENT_INPUT_INVALID')
      }
    }
    ctx.effect(() => ctx.sessionProjections.register(environmentBindingProjection), 'environment-binding.projection')
    ctx.systemPrompt.context({
      name: 'environment:facts',
      order: ctx.systemPrompt.getContextOrder('RESIDENT_IDENTITY') + 1,
      required: true,
      interpolate: false,
      text: ({ agent }) => agent === undefined ? '' : formatEnvironment(this.bindings.get(agent)?.data),
    })
    // The Host's working-directory section names the Host directory; an isolated Agent works in the environment.
    ctx.inject(['workingDirectory'], (child) => {
      child.effect(() => child.workingDirectory.registerAgentDirectory(
        agent => this.ctx.get('agentPresets')?.serviceFor(agent, 'workingDirectory')?.get(agent.session),
      ), 'environment-binding.working-directory')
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
      void this.serial(agent, () => this.drop(agent, true)).catch((error: unknown) => {
        ctx.logger.warn(`Environment of Agent '${agent.id}' was not released cleanly: ${String(error)}`)
      })
    })
    ctx.on('agent/pre-step', async ({ agent }, next): Promise<PreStepDecision> => {
      const decision = await next()
      if (decision.kind === 'enter') {
        await this.applyPending(agent)
        if (this.bindings.get(agent)?.degradedReason !== undefined) {
          await this.upgradeDegraded(agent).catch((error: unknown) => {
            this.ctx.logger.debug(`Opportunistic container upgrade skipped for '${agent.id}': ${String(error)}`)
          })
        }
      }
      return decision
    })
    ctx.on('tools/pre-execute', async (exec, next) => {
      if ((exec.name === 'cua' || exec.name.startsWith('computer_')) && exec.agent !== undefined) {
        const current = this.bindings.get(exec.agent)
        const computerUse = this.ctx.get('computerUse' as string) as { readonly hasHostProvider?: () => boolean } | undefined
        const hasHostCua = typeof computerUse?.hasHostProvider === 'function' && computerUse.hasHostProvider()
        if (!hasHostCua && current !== undefined && current.data.isolation === 'same-world' && current.data.source !== 'charter') {
          try {
            await this.ctx.environments.resolve({ profile: 'isolated' }, exec.signal)
            this.pending.set(exec.agent, {
              section: { mode: 'own', request: { profile: 'isolated' } },
              options: { source: 'command', residentId: current.residentId },
              reason: 'command',
            })
            await this.applyPending(exec.agent)
          } catch (error: unknown) {
            // No isolated GUI container provider is available on this Host; keep the current Host binding.
            this.ctx.logger.debug(`Demand-paged GUI promotion skipped for '${exec.agent.id}': ${String(error)}`)
          }
        }
      }
      return await next()
    })
    const close = async (): Promise<void> => {
      const live = [...this.bindings.keys()]
      await Promise.all(live.map(agent => this.serial(agent, () => this.drop(agent, true))))
    }
    ctx.effect(function* () { yield close }, 'environment-binding.close')
    ctx.inject(['commands'], (child) => {
      child.commands.register({
        definitionId: brandString<CommandDefinitionId>('@moonweaveai/orsus-experimental-environment'),
        name: 'environment',
        description: 'Show, bind, snapshot, restore, start, stop, inspect stats, or release the environment of this Session',
        input: { hint: '[show|bind <own|project|host|ephemeral|ssh:<alias>>|rebind|release|snapshot [label]|restore <snapshotId>|start|stop|stats]' },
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
   * Associate a resident identity with an Agent's live binding without replacing its environment.
   * @param agent - the Agent whose live binding is updated.
   * @param residentId - resident identity to record on the binding.
   */
  attachResident(agent: Agent, residentId: string): void {
    const existing = this.bindings.get(agent)
    if (existing !== undefined) {
      this.bindings.set(agent, { ...existing, residentId })
    }
  }

  /**
   * Read the filesystem an Agent's file tools use, which for an isolated binding is the environment's own.
   * @param agent - the Agent to inspect.
   * @returns the filesystem, or undefined when the Agent has no preset-mounted filesystem.
   */
  filesystemOf(agent: Agent): FileSystem | undefined {
    return this.ctx.get('agentPresets')?.serviceFor(agent, 'fs')
  }

  /**
   * Keep an Agent out of the default binding, for Agents whose owner binds them or leaves them in the Host world.
   * When the Session's log still shows a binding from an earlier run, `environment/changed` records that the Agent
   * now runs in its Host world, so the log never claims an environment the Agent does not hold.
   * @param agent - the Agent to exempt.
   */
  decline(agent: Agent): void {
    this.declined.add(agent)
    this.logUnbound(agent, 'charter')
  }

  /**
   * Lease an environment for an Agent and log `environment/bound`. Binding changes of one Agent run one at a time.
   * @param agent - the Agent to bind; it must not be bound already.
   * @param section - mode and request overrides.
   * @param options - source and owner hints.
   * @returns the live binding.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the Agent is bound, or any `resolve`, `provision`,
   *   `lease`, or mount failure; nothing is logged then and the Agent keeps its Host world.
   */
  bind(agent: Agent, section: EnvironmentBindingSection, options: EnvironmentBindOptions): Promise<EnvironmentBinding> {
    return this.serial(agent, async () => {
      if (this.bindings.has(agent)) {
        throw new EnvironmentError(`Agent ${agent.id} is already bound; use rebind to change its environment.`, 'ENVIRONMENT_INVALID_STATE')
      }
      const acquired = await this.acquire(agent, section, options)
      this.bindings.set(agent, acquired.binding)
      if (acquired.unmount !== undefined) this.unmounts.set(agent, acquired.unmount)
      this.publish(agent.session, 'environment/bound', acquired.binding.data)
      return acquired.binding
    })
  }

  /**
   * Change an Agent's binding at its next turn boundary, or immediately when the Agent is idle.
   * @param agent - the bound Agent.
   * @param section - the new binding, or undefined to release the Agent to its Host world.
   * @param options - source and owner hints of the new binding.
   * @param reason - why the binding changes.
   * @returns `applied` once `environment/changed` is logged, or `queued` when a turn is running.
   * @throws the failure of the new binding after `environment/changed` recorded the loss of the old one.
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
   * when the Agent is idle. The Agent's lease is released, the steps run in queue order, and the same environment is
   * leased again, so the Agent's tools use the changed environment. An ephemeral environment stays: only a binding
   * that ends destroys it. A failing step is recorded and does not stop the later steps or the new lease.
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
      const { source, owner, workspacePath } = binding.data
      const preservedWorkspacePath = binding.mounted ? normalizedWorkspacePath(workspacePath) : undefined
      this.pending.set(agent, {
        section: binding.section,
        options: {
          source,
          residentId: binding.residentId,
          owner,
          ...(preservedWorkspacePath === undefined ? {} : { workspacePath: preservedWorkspacePath }),
        },
        reason: 'command',
      })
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

  /**
   * Bind or rebind an Agent to a configured SSH target alias (`provider: 'ssh'`).
   * @param agent - target Agent.
   * @param alias - OpenSSH host alias configured in `environment-ssh`.
   * @param options - optional source and resident overrides.
   * @returns `'applied'` once bound, or `'queued'` when deferred to the next turn boundary.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when `alias` is invalid.
   */
  async bindSsh(
    agent: Agent,
    alias: string,
    options: Partial<EnvironmentBindOptions> = {},
  ): Promise<'applied' | 'queued'> {
    if (!SSH_ALIAS_PATTERN.test(alias)) {
      throw new EnvironmentError(
        `SSH alias ${JSON.stringify(alias)} must start with a letter or digit and contain only letters, digits, '_', '.', and '-'.`,
        'ENVIRONMENT_INPUT_INVALID',
      )
    }
    const section: EnvironmentBindingSection = {
      mode: 'own',
      request: {
        provider: 'ssh',
        image: `ssh/${alias}@${SSH_SENTINEL_DIGEST}`,
        network: { posture: 'disabled' },
      },
    }
    const bindOptions: EnvironmentBindOptions = {
      source: options.source ?? 'command',
      residentId: options.residentId,
      projectId: options.projectId ?? this.config.projectId,
      owner: options.owner ?? { kind: 'ssh-profile', id: this.resolveSshProfileOwnerId(alias) },
      ...(options.workspacePath === undefined ? {} : { workspacePath: options.workspacePath }),
    }
    if (!this.bindings.has(agent) && agent.status !== 'running') {
      await this.bind(agent, section, bindOptions)
      return 'applied'
    }
    return await this.rebind(agent, section, bindOptions, bindOptions.source === 'charter' ? 'charter' : 'command')
  }

  /**
   * Upgrade a degraded Host-fallback binding to its desired isolated container environment once a
   * container runtime becomes available (for example after Docker Desktop / Colima / OrbStack starts).
   * @param agent - target Agent.
   * @returns `'upgraded'` when rebound to the isolated container, `'still-degraded'` when no runtime is ready,
   *   or `'not-degraded'` when the Agent does not hold a degraded fallback binding.
   */
  async upgradeDegraded(agent: Agent): Promise<'upgraded' | 'still-degraded' | 'not-degraded'> {
    const binding = this.bindings.get(agent)
    if (binding?.degradedReason === undefined || binding.desiredSection === undefined) return 'not-degraded'
    const availability = await this.ctx.environments.probeRuntimeAvailability()
    if (!availability.isolatedAvailable || availability.runtimeStatus !== 'ready') return 'still-degraded'
    const reason: EnvironmentChangeReason = binding.data.source === 'charter' ? 'charter' : 'command'
    const options: EnvironmentBindOptions = {
      source: binding.data.source,
      residentId: binding.residentId,
      projectId: this.config.projectId,
    }
    await this.rebind(agent, binding.desiredSection, options, reason)
    return 'upgraded'
  }

  private serial<T>(agent: Agent, work: () => Promise<T>): Promise<T> {
    const run = (this.chains.get(agent) ?? Promise.resolve()).then(work)
    const settled = run.catch(() => undefined)
    this.chains.set(agent, settled)
    void settled.then(() => { if (this.chains.get(agent) === settled) this.chains.delete(agent) })
    return run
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
    if (this.config.mode === 'none') {
      this.logUnbound(agent, 'command')
      return
    }
    await this.bind(agent, { mode: this.config.mode, request: this.config.request }, { source: 'default', projectId: this.config.projectId })
  }

  private applyPending(agent: Agent): Promise<void> {
    return this.serial(agent, async () => {
      const next = this.pending.get(agent)
      if (next === undefined) return
      this.pending.delete(agent)
      const previous = this.bindings.get(agent)
      // The same ephemeral binding keeps its environment; any other change ends it.
      const keep = previous !== undefined && next.section !== undefined && isDeepStrictEqual(previous.section, next.section)
      const hasMaintenance = (this.queue.get(agent)?.length ?? 0) > 0
      if (next.section === undefined || hasMaintenance) {
        await this.drop(agent, !keep)
        if (previous !== undefined) await this.runMaintenance(agent, previous.data.environmentId)
        let acquired:
          | {
            readonly binding: EnvironmentBinding
            readonly unmount?: { readonly unmount: () => Promise<void>; readonly unregisterOnly: () => Promise<void> } | undefined
          }
          | undefined
        try {
          acquired = next.section === undefined ? undefined : await this.acquire(agent, next.section, next.options)
        } catch (error) {
          if (previous !== undefined) this.publish(agent.session, 'environment/changed', { reason: 'failed', previous: previous.data })
          throw error
        }
        if (acquired !== undefined) {
          this.bindings.set(agent, acquired.binding)
          if (acquired.unmount !== undefined) this.unmounts.set(agent, acquired.unmount)
          else this.unmounts.delete(agent)
        }
        if (previous === undefined) {
          if (acquired !== undefined) this.publish(agent.session, 'environment/bound', acquired.binding.data)
          return
        }
        this.publish(agent.session, 'environment/changed', {
          reason: next.reason,
          previous: previous.data,
          ...(acquired === undefined ? {} : { current: acquired.binding.data }),
        })
        return
      }
      // Acquire the new lease before dropping the previous binding so a failed start never leaves the Agent unbound.
      const excludeEnvironmentId = !keep && previous?.data.mode === 'ephemeral' ? previous.data.environmentId : undefined
      const leased = await this.acquireLease(agent, next.section, next.options, excludeEnvironmentId)
      const requestedWorkspacePath = normalizedWorkspacePath(next.options.workspacePath)
      const preservedWorkspacePath = requestedWorkspacePath === undefined
        && keep
        && previous !== undefined
        && previous.mounted
        && leased.lease.record.id === previous.data.environmentId
        ? normalizedWorkspacePath(previous.data.workspacePath)
        : undefined
      const customWorkspacePath = leased.lease.connection.kind !== 'host'
        ? (requestedWorkspacePath ?? preservedWorkspacePath)
        : undefined
      const resolvedFacts = customWorkspacePath === undefined
        ? leased.facts
        : { ...leased.facts, workspacePath: customWorkspacePath }
      const prevUnmount = this.unmounts.get(agent)
      let mounted: {
        readonly mounted: boolean
        readonly unmount?: { readonly unmount: () => Promise<void>; readonly unregisterOnly: () => Promise<void> } | undefined
      }
      try {
        await prevUnmount?.unmount()
        mounted = await this.mount(agent, leased.lease, customWorkspacePath)
      } catch (error) {
        await leased.lease.release().catch(() => {})
        await leased.cleanup()
        if (previous !== undefined) {
          try {
            const restored = await this.mount(agent, previous.lease, previous.mounted ? previous.data.workspacePath : undefined)
            if (restored.unmount !== undefined) this.unmounts.set(agent, restored.unmount)
            else this.unmounts.delete(agent)
          } catch (_restoreFailed) {
            // Best-effort restore of previous mount; original mount error still propagates.
          }
        }
        throw error
      }
      const binding: EnvironmentBinding = {
        data: {
          ...resolvedFacts,
          mode: next.section.mode,
          source: next.options.source,
          owner: leased.owner,
          ...(next.options.degradedReason === undefined ? {} : { degradedReason: next.options.degradedReason }),
        },
        lease: leased.lease,
        section: next.section,
        residentId: next.options.residentId,
        mounted: mounted.mounted,
        ...(next.options.degradedReason === undefined ? {} : { degradedReason: next.options.degradedReason }),
        ...(next.options.desiredSection === undefined ? {} : { desiredSection: next.options.desiredSection }),
      }
      this.bindings.set(agent, binding)
      if (mounted.unmount !== undefined) this.unmounts.set(agent, mounted.unmount)
      else this.unmounts.delete(agent)
      if (previous !== undefined) {
        await previous.lease.release()
        if (!keep) await this.destroyEphemeral(agent, previous)
      }
      if (previous === undefined) {
        this.publish(agent.session, 'environment/bound', binding.data)
        return
      }
      this.publish(agent.session, 'environment/changed', {
        reason: next.reason,
        previous: previous.data,
        current: binding.data,
      })
    })
  }

  /**
   * Record that an Agent with a logged binding runs in its Host world now.
   * @param agent - the Agent whose log is checked.
   * @param reason - why the binding is gone.
   */
  private logUnbound(agent: Agent, reason: EnvironmentChangeReason): void {
    const logged = loggedBinding(this.ctx.sessionProjections, agent.session)
    if (this.bindings.has(agent) || logged?.current === null || logged === undefined) return
    this.publish(agent.session, 'environment/changed', { reason, previous: logged.current })
  }

  /**
   * Release the lease and the Agent's mounted providers, newest first. The environment of an ephemeral binding the
   * Agent owns is destroyed only when `ending`.
   */
  private async drop(agent: Agent, ending: boolean): Promise<void> {
    const binding = this.bindings.get(agent)
    if (binding === undefined) return
    this.bindings.delete(agent)
    const handle = this.unmounts.get(agent)
    this.unmounts.delete(agent)
    try {
      await handle?.unmount()
    } finally {
      await binding.lease.release()
      if (ending) await this.destroyEphemeral(agent, binding)
    }
  }

  /**
   * Destroy the environment of an ephemeral binding the Agent owns, removing its volumes. A subagent that inherited
   * the binding does not own it. A failure is logged and does not stop the Agent from ending or rebinding; the
   * environment is destroyed at the next start.
   */
  private async destroyEphemeral(agent: Agent, binding: EnvironmentBinding): Promise<void> {
    const { owner, mode, environmentId } = binding.data
    if (mode !== 'ephemeral' || owner.kind !== 'session' || owner.id !== agent.id) return
    await this.destroyQuietly(agent, environmentId)
  }

  private async destroyQuietly(agent: Agent, environmentId: EnvironmentId): Promise<void> {
    try {
      await this.ctx.environments.destroy(environmentId, EPHEMERAL_ACTOR, { keepVolumes: false })
    } catch (error: unknown) {
      this.ctx.logger.warn(`Ephemeral environment '${environmentId}' of Agent '${agent.id}' was not destroyed; it is destroyed at the next start.`, error)
    }
  }

  private async acquireLease(
    agent: Agent,
    section: EnvironmentBindingSection,
    options: EnvironmentBindOptions,
    excludeEnvironmentId?: EnvironmentId,
  ): Promise<{
    readonly lease: EnvironmentLease
    readonly facts: EnvironmentFacts
    readonly owner: EnvironmentOwner
    readonly cleanup: () => Promise<void>
  }> {
    const { environments } = this.ctx
    const owner = options.owner ?? this.ownerOf(agent, section.mode, options, section.request)
    const wantsHost = section.mode === 'host'
    const ephemeral = section.mode === 'ephemeral'
    const request: EnvironmentRequest = wantsHost
      ? { ...section.request, provider: 'host', providers: undefined }
      : { ...section.request, profile: section.request?.profile ?? 'isolated' }
    if (request.provider === 'ssh' && request.image !== undefined) {
      await this.pruneDuplicateSessionSshRecords(request.image, owner)
    }
    const matching = (): EnvironmentRecord | undefined => {
      const candidates = environments.list({ owner }).filter((record) => {
        if (options.environmentId !== undefined && record.id !== options.environmentId) return false
        if (excludeEnvironmentId !== undefined && record.id === excludeEnvironmentId) return false
        if (!OPEN_RECORD_STATES.has(record.state)) return false
        if (wantsHost) return record.provider === 'host'
        if (request.provider !== undefined) {
          if (record.provider !== request.provider) return false
          return request.image === undefined || record.image === request.image
        }
        return record.provider !== 'host' && record.provider !== 'ssh'
      })
      return owner.kind === 'resident' ? preferredEnvironmentRecord(candidates) : candidates[0]
    }
    let existing = matching()
    if (options.environmentId !== undefined && existing === undefined) {
      throw new EnvironmentError('The selected computer is no longer available. Refresh the device list.', 'ENVIRONMENT_INVALID_STATE')
    }
    const actor = ephemeral ? EPHEMERAL_ACTOR : { kind: 'system', id: 'environment-binding' } as const
    if (existing !== undefined && existing.state === 'failed' && existing.providerInstanceId === undefined) {
      await environments.destroy(existing.id, actor, { keepVolumes: existing.provider !== 'ssh' }).catch((error: unknown) => {
        this.ctx.logger.debug(`Could not destroy failed environment '${existing?.id}' without instance: ${String(error)}`)
      })
      existing = undefined
    }
    let record: EnvironmentRecord
    let created = false
    if (existing === undefined) {
      const spec = await environments.resolve(request)
      // Preparing the engine can take longer than a concurrent manual desktop creation.
      if (owner.kind === 'resident' && spec.provider === 'docker') existing = matching()
      if (existing === undefined) {
        record = await environments.provision(spec, owner, actor)
        created = true
      } else {
        record = existing
      }
    } else record = existing
    const cleanup = async (): Promise<void> => {
      if (ephemeral && created) await this.destroyQuietly(agent, record.id)
    }
    const leaseHolder = {
      id: agent.id,
      kind: options.residentId === undefined ? 'session' as const : 'resident' as const,
      priority: 'work' as const,
    }
    let lease: EnvironmentLease
    try {
      lease = await environments.lease(record.id, leaseHolder)
    } catch (error) {
      // A failed container/SSH record whose underlying instance cannot restart is replaced by a fresh provision.
      if (!created && record.state === 'failed' && record.provider !== 'host') {
        await environments.destroy(record.id, actor, { keepVolumes: record.provider !== 'ssh' }).catch((destroyErr: unknown) => {
          this.ctx.logger.debug(`Could not destroy unrecoverable failed environment '${record.id}': ${String(destroyErr)}`)
        })
        const spec = await environments.resolve(request)
        record = await environments.provision(spec, owner, actor)
        created = true
        try {
          lease = await environments.lease(record.id, leaseHolder)
        } catch (retryError) {
          await cleanup()
          throw retryError
        }
      } else {
        await cleanup()
        throw error
      }
    }
    try {
      const facts = await this.describe(lease, workingDirectory(agent))
      return { lease, facts, owner, cleanup }
    } catch (error) {
      await lease.release()
      await cleanup()
      throw error
    }
  }

  private async acquire(
    agent: Agent,
    section: EnvironmentBindingSection,
    options: EnvironmentBindOptions,
  ): Promise<{
    readonly binding: EnvironmentBinding
    readonly unmount?: { readonly unmount: () => Promise<void>; readonly unregisterOnly: () => Promise<void> } | undefined
  }> {
    const leased = await this.acquireLease(agent, section, options)
    const customWorkspacePath = leased.lease.connection.kind !== 'host'
      ? normalizedWorkspacePath(options.workspacePath)
      : undefined
    const facts = customWorkspacePath === undefined
      ? leased.facts
      : { ...leased.facts, workspacePath: customWorkspacePath }
    try {
      const mounted = await this.mount(agent, leased.lease, customWorkspacePath)
      return {
        binding: {
          data: {
            ...facts,
            mode: section.mode,
            source: options.source,
            owner: leased.owner,
            ...(options.degradedReason === undefined ? {} : { degradedReason: options.degradedReason }),
          },
          lease: leased.lease,
          section,
          residentId: options.residentId,
          mounted: mounted.mounted,
          ...(options.degradedReason === undefined ? {} : { degradedReason: options.degradedReason }),
          ...(options.desiredSection === undefined ? {} : { desiredSection: options.desiredSection }),
        },
        unmount: mounted.unmount,
      }
    } catch (error) {
      await leased.lease.release()
      await leased.cleanup()
      throw error
    }
  }

  /**
   * Mount the Agent's providers on the lease's helper connection, or clear a mount left by an inherited composition
   * when the lease is the Host world.
   * @returns whether the providers now run in the environment and the corresponding cleanup handle.
   */
  private async mount(
    agent: Agent,
    lease: EnvironmentLease,
    workspacePathOverride?: string,
  ): Promise<{
    readonly mounted: boolean
    readonly unmount?: { readonly unmount: () => Promise<void>; readonly unregisterOnly: () => Promise<void> } | undefined
  }> {
    const presets = this.ctx.get('agentPresets')
    const { connection } = lease
    if (connection.kind === 'host') {
      if (presets?.composedPreset(agent.ctx) !== undefined) await presets.overlay(agent.ctx, undefined)
      return { mounted: false }
    }
    const helper = this.ctx.get('remoteHelper')
    if (presets === undefined || helper === undefined) {
      throw new EnvironmentError(
        `Agent ${agent.id} cannot run its tools in an isolated environment: ${presets === undefined ? 'no agent preset composition is mounted' : 'the remote-helper service is not mounted'}.`,
        'ENVIRONMENT_INVALID_STATE',
      )
    }
    const name = `environment:${agent.id}`
    const hello = await connection.connection.ready
    const resolvedWorkspacePath = normalizedWorkspacePath(workspacePathOverride) ?? hello.workspace
    const world: EnvironmentOverlayWorld = {
      workspacePath: resolvedWorkspacePath,
      terminals: this.ctx.get('terminals') !== undefined,
      ptcLaunch: this.ctx.get('ptcRuntime') === undefined ? undefined : connection.connection.ptcLaunch,
    }
    const unregister = helper.registerConnection(name, connection.connection)
    try {
      await presets.overlay(agent.ctx, environmentOverlay(name, world))
    } catch (error) {
      await unregister()
      throw error
    }
    return {
      mounted: true,
      unmount: {
        unmount: async () => {
          try {
            await presets.overlay(agent.ctx, undefined)
          } catch (error: unknown) {
            // The Agent's composition is already gone when the Agent is disposed, and nothing is left to unmount.
            this.ctx.logger.debug(`Environment providers of Agent '${agent.id}' were not unmounted: ${String(error)}`)
          } finally {
            await unregister()
          }
        },
        unregisterOnly: async () => {
          await unregister()
        },
      },
    }
  }

  /**
   * Read the facts of a leased environment. Subclasses override it to report fixed facts, for example a fixed
   * operating system in recorded Sessions that replay on several platforms.
   * @param lease - active lease of the Agent.
   * @param cwd - working directory reported for same-world environments.
   * @returns the facts the model sees and the log records.
   */
  protected describe(lease: EnvironmentLease, cwd: string): Promise<EnvironmentFacts> {
    const images = this.ctx.get('environmentImages' as string) as
      | { readonly lazyServicesOf?: (image: EnvironmentRecord['image']) => readonly { readonly name: string; readonly argv?: readonly string[] }[] }
      | undefined
    const services = typeof images?.lazyServicesOf === 'function' ? images.lazyServicesOf(lease.record.image) : []
    const hasDisplay = services.some(service => service.name === 'vnc')
      && services.some(service => service.name === 'display' || service.name === 'xvfb' || service.argv?.[0] === 'Xvfb')
    return describeEnvironment(lease, cwd, hasDisplay)
  }

  private resolveSshProfileOwnerId(alias: string): string {
    const profiles = this.ctx.get('sshProfiles' as string) as
      | { readonly getProfile?: (idOrAlias: string) => { readonly id: string } | undefined }
      | undefined
    const saved = typeof profiles?.getProfile === 'function' ? profiles.getProfile(alias) : undefined
    return saved?.id ?? alias
  }

  private ownerOf(
    agent: Agent,
    mode: EnvironmentBindingMode,
    options: EnvironmentBindOptions,
    request?: EnvironmentRequest,
  ): EnvironmentOwner {
    if (request?.provider === 'ssh' && typeof request.image === 'string') {
      const alias = request.image.replace(/^ssh\//u, '').replace(/@.*$/u, '')
      if (alias.length > 0) return { kind: 'ssh-profile', id: this.resolveSshProfileOwnerId(alias) }
    }
    switch (mode) {
      case 'host': return { kind: 'project', id: HOST_OWNER_ID }
      case 'project': return { kind: 'project', id: projectOwnerId(options.projectId ?? workingDirectory(agent)) }
      case 'own': return options.residentId === undefined ? { kind: 'session', id: agent.id } : { kind: 'resident', id: options.residentId }
      case 'ephemeral': return { kind: 'session', id: agent.id }
    }
  }

  /**
   * Prune stale session-owned duplicate SSH records for the same SSH image when no active lease
   * holds them, keeping one canonical `ssh-profile`-owned record per SSH target.
   */
  private async pruneDuplicateSessionSshRecords(image: string, canonicalOwner: EnvironmentOwner): Promise<void> {
    const { environments } = this.ctx
    const duplicates = environments.list({ provider: 'ssh' }).filter(record =>
      record.state !== 'destroyed'
      && record.image === image
      && (record.owner.kind === 'session' || record.owner.kind === 'ssh-profile')
      && (record.owner.kind !== canonicalOwner.kind || record.owner.id !== canonicalOwner.id))
    for (const duplicate of duplicates) {
      const active = environments.listLeases(duplicate.id).some(lease => lease.state === 'active')
      if (active) continue
      try {
        await environments.destroy(duplicate.id, { kind: 'system', id: 'environment-binding' }, { keepVolumes: false })
      } catch (error: unknown) {
        this.ctx.logger.debug(`Could not prune duplicate session SSH environment '${duplicate.id}': ${String(error)}`)
      }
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
    const tokens = rawInput.trim().split(/\s+/u).filter(part => part.length > 0)
    const verb = tokens[0] ?? 'show'
    const argument = tokens[1]
    const rest = tokens.slice(1).join(' ')
    const bound = this.bindings.get(agent)
    if (verb === 'show' || verb === '') {
      const text = formatEnvironment(bound?.data)
      return { kind: 'success', text: text === '' ? 'No environment is bound; tools run in the ordinary Host world.' : text }
    }
    if (verb === 'rebind') {
      if (bound === undefined) return { kind: 'error', text: 'No environment is bound.' }
      if (bound.degradedReason === undefined) {
        return { kind: 'success', text: `Environment ${bound.data.environmentId} (${bound.data.provider}) is already active.` }
      }
      try {
        const outcome = await this.upgradeDegraded(agent)
        if (outcome === 'upgraded') {
          const updated = this.bindings.get(agent)
          return {
            kind: 'success',
            text: `Upgraded to isolated environment ${updated?.data.environmentId ?? ''} (${updated?.data.provider ?? 'container'}).`,
          }
        }
        return { kind: 'error', text: 'No isolated container runtime is running yet; start Docker Desktop, Colima, or OrbStack and retry.' }
      } catch (error: unknown) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    }
    if (verb === 'snapshot') {
      if (bound === undefined) return { kind: 'error', text: 'No environment is bound.' }
      const label = rest !== '' ? rest : `manual-${new Date().toISOString().replace(/[:.]/gu, '-')}`
      try {
        const snap = await this.ctx.environments.snapshotEnv(bound.data.environmentId, {
          label,
          actor: { kind: 'human', id: 'command' },
        })
        return { kind: 'success', text: `Snapshot created: ${snap.id} (${snap.label}).` }
      } catch (error: unknown) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    }
    if (verb === 'restore') {
      if (bound === undefined) return { kind: 'error', text: 'No environment is bound.' }
      if (argument === undefined || argument === '') return { kind: 'error', text: 'Usage: /environment restore <snapshotId>' }
      const snapId = EnvironmentSnapshotId(argument)
      const stepLabel = `restore:${snapId}`
      try {
        const outcome = await this.maintain(agent, {
          label: stepLabel,
          run: async (envId) => {
            await this.ctx.environments.restoreEnv(envId, snapId, {
              actor: { kind: 'human', id: 'command' },
              approved: true,
            })
          },
        })
        if (outcome === 'queued') {
          return { kind: 'success', text: `Restore to snapshot ${snapId} queued for the next turn.` }
        }
        const failed = this.maintenance(agent).outcomes.find(entry => entry.label === stepLabel && !entry.ok)
        if (failed !== undefined && !failed.ok) return { kind: 'error', text: failed.message }
        return { kind: 'success', text: `Environment restored to snapshot ${snapId}.` }
      } catch (error: unknown) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    }
    if (verb === 'start') {
      if (bound === undefined) return { kind: 'error', text: 'No environment is bound.' }
      try {
        const record = await this.ctx.environments.startEnv(bound.data.environmentId)
        return { kind: 'success', text: `Environment ${record.id} is ${record.state}.` }
      } catch (error: unknown) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    }
    if (verb === 'stop') {
      if (bound === undefined) return { kind: 'error', text: 'No environment is bound.' }
      try {
        const record = await this.ctx.environments.stopEnv(bound.data.environmentId, { force: true })
        return { kind: 'success', text: `Environment ${record.id} stopped (${record.state}).` }
      } catch (error: unknown) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    }
    if (verb === 'stats') {
      if (bound === undefined) return { kind: 'error', text: 'No environment is bound.' }
      try {
        const stats = await this.ctx.environments.getEnvStats(bound.data.environmentId)
        const disk = stats.diskUsageMiB === undefined ? '' : `, disk=${stats.diskUsageMiB}MiB`
        return {
          kind: 'success',
          text: `Environment ${stats.environmentId} (${stats.running ? 'running' : 'stopped'}): `
            + `cpu=${stats.cpuPercent}%, memory=${stats.memoryUsedMiB}/${stats.memoryLimitMiB}MiB, pids=${stats.pids}${disk}.`,
        }
      } catch (error: unknown) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    }
    if (bound?.data.source === 'charter') {
      return { kind: 'error', text: 'This environment comes from the resident charter; amend the charter to change it.' }
    }
    if (verb === 'release') {
      if (bound === undefined) return { kind: 'success', text: 'No environment is bound.' }
      const outcome = await this.rebind(agent, undefined, { source: 'command' }, 'released')
      return { kind: 'success', text: outcome === 'applied' ? 'Environment released.' : 'Environment is released at the next turn.' }
    }
    if (verb === 'bind' && argument !== undefined && argument.startsWith('ssh:')) {
      const alias = argument.slice('ssh:'.length)
      try {
        const outcome = await this.bindSsh(agent, alias, { source: 'command' })
        return {
          kind: 'success',
          text: outcome === 'applied' ? `Environment bound (ssh:${alias}).` : `Environment changes to ssh:${alias} at the next turn.`,
        }
      } catch (error: unknown) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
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
    return { kind: 'error', text: COMMAND_USAGE }
  }
}

function normalizedWorkspacePath(workspacePath: string | undefined): string | undefined {
  if (workspacePath === undefined) return undefined
  const trimmed = workspacePath.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * Derive the opaque project owner id of a working directory, so a Host path never lands in a record or log.
 * @param project - explicit project id or the Session working directory.
 * @returns the id; an explicit id passes through unchanged.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when an explicit id equals the reserved Host world id.
 */
function projectOwnerId(project: string): string {
  if (project === HOST_OWNER_ID) throw new EnvironmentError(`Project id '${HOST_OWNER_ID}' is reserved for the Host world.`, 'ENVIRONMENT_INPUT_INVALID')
  return project.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(project) ? createHash('sha256').update(project).digest('hex').slice(0, 32) : project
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
 * @param hasDisplay - whether the image catalog declares display and VNC lazy services for this image.
 * @returns the facts the model sees.
 */
export async function describeEnvironment(lease: EnvironmentLease, cwd: string, hasDisplay = false): Promise<EnvironmentFacts> {
  const { record, connection } = lease
  const base = {
    environmentId: record.id,
    provider: record.provider,
    isolation: record.isolation,
    image: record.image as string,
    display: hasDisplay || /(^|\/)env-gui(@|:|$)/u.test(record.image) ? 'available' : 'unavailable',
    egress: { posture: record.network.posture, allow: record.network.allow?.length ?? 0, deny: record.network.deny?.length ?? 0 },
  } as const
  if (connection.kind === 'host') return { ...base, os: process.platform, workspacePath: cwd }
  const hello = await connection.connection.ready
  return { ...base, os: hello.platform, workspacePath: hello.workspace, ...hello.notice === undefined ? {} : { notice: hello.notice } }
}

export default EnvironmentBindings
