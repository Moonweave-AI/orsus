/**
 * User-facing permission presets over the independent sandbox-mode and
 * approval-policy knobs. A switch records the selected preset, then writes
 * changed knobs through their canonical setters. Execution, prompt narration,
 * and replay keep reading their knob folds. The preset event preserves user
 * intent when two presets share a bundle. The Auto review integration may
 * publish one fixed, current-session-only preset with a synchronous admission
 * check; settings defaults remain limited to the configured table. The read
 * side exposes a process catalog plus the current-value-only `permissions`
 * Session projection; the write side ships as the `/permission` command.
 *
 * @module orsus-permission-presets
 */
import type {} from '@moonweaveai/orsus-settings'

import type { Volatile } from '@moonweaveai/cordis'

import { Context } from '@moonweaveai/cordis'
import { CommandDefinitionId } from '@moonweaveai/orsus-commands/brand'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import { Remote, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import type { SandboxMode } from '@moonweaveai/orsus-sandbox'
import { SANDBOX_MODES, setSandboxMode } from '@moonweaveai/orsus-sandbox-policy'
// Side-effect type import: declaration-merges `ctx.shell` (the capability fact
// `sandboxMode` this service reads), without a value dependency on the seam.
import type {} from '@moonweaveai/orsus-shell'
import type {
  ApprovalDecisionScope, ApprovalPolicy, ApprovalRequestId, PendingApprovalSnapshot,
} from '@moonweaveai/orsus-user-approval'
import { APPROVAL_POLICIES, setApprovalPolicy } from '@moonweaveai/orsus-user-approval'
// Type-only: resolves the required projection service and optional settings/command children.
import type {} from '@moonweaveai/orsus-session-projection'
import type {} from '@moonweaveai/orsus-commands'
import type { PermissionCatalog, PermissionInheritanceSource, PermissionSelection, PresetOption } from './types.ts'

export type * from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    permissionPresets: PermissionPresetService
  }
}

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Latest logged permission overrides and constructor-seed status. */
    permissions: PermissionProjectionState
  }
}

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /**
     * Records the selected preset as durable, log-only user intent. The knob
     * events follow in the same turn and control execution; this event stays
     * out of the model transcript and lets the permission projection unit
     * preserve a selection when bundles match.
     */
    'permission/preset': { preset: string }
  }
}

/** The part of `ctx.systemPrompt` this plugin uses when it is mounted. */
interface PromptContexts {
  getContextOrder(key: 'SANDBOX_POLICY'): number
  context(context: {
    readonly name: string
    readonly order: number
    readonly text: (request: { readonly agent?: { readonly session: Session } | undefined }) => string
  }): unknown
}

/** One preset's sandbox/approval bundle and optional client presentation. */
export interface PresetSpec {
  /** The `sandbox/mode` value the preset writes through. */
  sandbox: SandboxMode
  /** The `approval/policy` value the preset writes through. */
  approval: ApprovalPolicy
  /** The display label a client shows for this preset; the raw table key when omitted. */
  name?: string
  /** One user-facing sentence on what the preset means; omitted when not configured. */
  description?: string
}

/**
 * Returned when effective knob values match no available preset. Clients may
 * show it as the current value, but it is never a switch target or event payload.
 */
export const CUSTOM_PRESET = 'custom'

/** Canonical identity of the experimental per-call review preset. */
export const AUTO_PRESET = 'auto'

/**
 * Fixed execution bundle for the live Auto integration. `ask` routes reviewer
 * denials to the user; a stored Auto identity also matches `never`, which a
 * delegated child pins so its reviewer denials stay final.
 */
const AUTO_PRESET_SPEC: PresetSpec = {
  sandbox: 'danger-full-access',
  approval: 'ask',
}

/**
 * The projection unit's knob state: the last seen value of each knob event,
 * null before an override (composition defaults apply at view time).
 */
export interface KnobState {
  /** Last `permission/preset` payload, or null. */
  preset: string | null
  /** Last `sandbox/mode` payload, or null. */
  sandbox: SandboxMode | null
  /** Last `approval/policy` payload, or null. */
  approval: ApprovalPolicy | null
}

/**
 * Who last moved a knob away from the value the log first recorded: nobody
 * (the values written when the Session was created), an agent or another
 * plugin, or a person through the `/permission` command.
 */
type PermissionOrigin = 'creation' | 'agent' | 'person'

/** Projection state for permission overrides and constructor-seed status. */
interface PermissionProjectionState extends KnobState {
  /** Whether the log contains a constructor-seed boundary. */
  seeded: boolean
  /** Who last changed the permission. */
  origin: PermissionOrigin
  /** Command id of the `/permission` run that has not settled, or null. */
  command: string | null
}

const permissionStateSchema: zod.ZodType<PermissionProjectionState> = zod.object({
  preset: zod.string().nullable(),
  sandbox: zod.union([
    zod.literal('read-only'),
    zod.literal('workspace-write'),
    zod.literal('danger-full-access'),
  ]).nullable(),
  approval: zod.union([zod.literal('ask'), zod.literal('auto'), zod.literal('never')]).nullable(),
  seeded: zod.boolean(),
  origin: zod.union([zod.literal('creation'), zod.literal('agent'), zod.literal('person')]),
  command: zod.string().nullable(),
}).strict()

/** State for the empty log: every knob at its composition default. */
const EMPTY_KNOBS: KnobState = { preset: null, sandbox: null, approval: null }

/**
 * The origin after one knob write. A first write records a value the Session
 * starts with, so it changes nothing unless a person or a delegating agent
 * made it. A delegation also replaces the origin a fork seed carried.
 * @param state - the folded state before the write.
 * @param previous - the knob's earlier value, or null before its first write.
 * @param next - the written value.
 * @param delegated - whether a delegating agent wrote the value.
 * @returns the origin after the write.
 */
function originAfter(
  state: PermissionProjectionState,
  previous: string | null,
  next: string,
  delegated: boolean,
): PermissionOrigin {
  if (state.command !== null) return 'person'
  if (delegated) return 'agent'
  if (state.origin === 'person') return 'person'
  return previous !== null && previous !== next ? 'agent' : state.origin
}

/**
 * One-event permission-state transition (the projection unit's `apply`). Unrelated
 * events return the same reference — the registry's change gate.
 * @param state - the folded knob state before `event`.
 * @param event - one committed session event.
 * @param presets - the configured preset table.
 * @returns the next state; the same reference when the event is unrelated.
 */
function applyPermissionEvent(
  state: PermissionProjectionState,
  event: SessionEvent,
  presets: Readonly<Record<string, PresetSpec>>,
): PermissionProjectionState {
  switch (event.type) {
    case 'permission/preset':
      return { ...state, preset: event.data.preset, origin: originAfter(state, state.preset, event.data.preset, false) }
    case 'sandbox/mode':
      return {
        ...state,
        sandbox: event.data.mode,
        origin: originAfter(state, state.sandbox, event.data.mode, event.data.source === 'delegation'),
      }
    case 'approval/policy': {
      const delegated = event.data.source === 'delegation'
      // The Host restores a preset's own policy on a Session stored with an older bundle; nobody overrode it.
      const realigned = !delegated && state.command === null && state.preset !== null
        && presets[state.preset]?.approval === event.data.policy
      return {
        ...state,
        approval: event.data.policy,
        origin: realigned ? state.origin : originAfter(state, state.approval, event.data.policy, delegated),
      }
    }
    // A bare `/permission` only reports; a run naming a preset is a person's choice, also of the current one.
    case 'command/run':
      return event.data.name === 'permission' && event.data.args?.trim()
        ? { ...state, command: event.data.commandId }
        : state
    case 'command/done':
      if (event.data.commandId !== state.command) return state
      return { ...state, command: null, origin: event.data.kind === 'success' ? 'person' : state.origin }
    case 'session/end-seed':
      // A run cut off by a crash or a fork boundary never settles.
      return { ...state, seeded: true, command: null }
    default:
      return state
  }
}

/** The inheritance source a client shows for each origin. */
const INHERITANCE_SOURCE = {
  creation: 'workspace_default',
  agent: 'agent_override',
  person: 'session_override',
} as const satisfies Record<PermissionOrigin, PermissionInheritanceSource>

/** User setting resolved when a new session receives its initial permission. */
export interface PermissionSettings {
  /** Preset pinned into a newly created session. */
  defaultPreset: string
}

/** The {@link PermissionPresetService} config: preset table and composition default. */
export interface Config {
  /**
   * The preset table: name → knob bundle. Defaults to `workspace-write`
   * (workspace-write + ask) and `danger-full-access` (danger-full-access +
   * never). The names `custom` and `auto` are reserved for derived state and
   * the Auto review integration respectively.
   */
  presets: Record<string, PresetSpec>
  /**
   * Default for new sessions. When omitted, the preset matching the composed
   * sandbox and approval defaults is used.
   */
  defaultPreset: Volatile<string | undefined>
}

/**
 * Owns the deployment's configured permission presets, the fixed Auto
 * integration hook, and their write path. Requires a confining `ctx.shell` executor and
 * `ctx.approval`; unmatched knob values are reported as
 * {@link CUSTOM_PRESET}, not an error.
 */
export class PermissionPresetService extends TypertRemoteService {
  // Inline schema call: the config catalog walks `static Config` statically.
  static Config = z.object({
    presets: z.dict(z.object({
      sandbox: z.union(SANDBOX_MODES as SandboxMode[]).required(),
      approval: z.union(APPROVAL_POLICIES as ApprovalPolicy[]).required(),
      name: z.string(),
      description: z.string(),
    })).default({
      'read-only': {
        sandbox: 'read-only', approval: 'ask',
        name: 'Ask for approval', description: 'Reading, searching, and work in the workspace run; you are asked about the rest.',
      },
      'workspace-write': {
        sandbox: 'workspace-write', approval: 'auto',
        name: 'Approve for me', description: 'Agent judges and approves safe actions on its own, asking only when risky or ambiguous actions are detected.',
      },
      'danger-full-access': {
        sandbox: 'danger-full-access', approval: 'never',
        name: 'Full access', description: 'Full workspace access within hard limits, mandatory human confirmations, and OS permissions.',
      },
    }),
    defaultPreset: z.string().volatile(),
  })

  static inject = ['shell', 'approval', 'sessions', 'sessionProjections']

  private readonly presets: Record<string, PresetSpec>
  private autoAdmit: (() => void) | undefined
  private defaultSettings: () => PermissionSettings

  constructor(ctx: Context, config: Config) {
    super(ctx, 'permissionPresets')

    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    // The schema defaulted the table — the cast records that runtime fact.
    this.presets = config.presets
    if (CUSTOM_PRESET in this.presets) {
      throw new Error(`permission: "${CUSTOM_PRESET}" is reserved for the derived not-a-preset state and cannot name a table entry`)
    }
    if (AUTO_PRESET in this.presets) {
      throw new Error(`permission: "${AUTO_PRESET}" is reserved and cannot name a configured preset`)
    }
    if (ctx.shell.sandboxMode === undefined) {
      throw new Error('permission: the mounted bash executor does not confine (no sandboxMode) — presets bundle a sandbox mode, so composing this plugin over an unconfined executor is a misconfiguration')
    }
    const inferredDefault = this.derive(EMPTY_KNOBS)
    const defaultPreset = config.defaultPreset.get() ?? inferredDefault
    if (defaultPreset === CUSTOM_PRESET) {
      throw new Error('permission: composed sandbox and approval defaults match no preset; configure defaultPreset explicitly')
    }
    this.resolve(defaultPreset)
    this.defaultSettings = () => {
      const defaultPreset = config.defaultPreset.get() ?? inferredDefault
      if (!Object.hasOwn(this.presets, defaultPreset)) throw new Error(`permission: unknown default preset "${defaultPreset}"`)
      return { defaultPreset }
    }

    const selectionSchema = zod.object({
      currentValue: zod.string().min(1),
      source: zod.union([
        zod.literal('workspace_default'),
        zod.literal('agent_override'),
        zod.literal('session_override'),
      ]).optional(),
    }) as zod.ZodType<PermissionSelection>
    ctx.sessionProjections.register({
      key: 'permissions',
      stateVersion: 3,
      stateSchema: permissionStateSchema,
      init: () => ({ ...EMPTY_KNOBS, seeded: false, origin: 'creation', command: null }),
      apply: (state, event) => applyPermissionEvent(state, event, this.presets),
      wire: {
        viewSchema: selectionSchema,
        view: state => ({
          currentValue: this.announced(state),
          source: INHERITANCE_SOURCE[state.origin],
        }),
      },
    })
    // A mode changed after the Session began is told to the agent, so it does not go by what was refused before.
    ctx.inject(['systemPrompt'], (scope: Context) => {
      const { systemPrompt } = scope as Context & { readonly systemPrompt: PromptContexts }
      systemPrompt.context({
        name: 'permission:mode',
        order: systemPrompt.getContextOrder('SANDBOX_POLICY') + 1,
        text: ({ agent }) => {
          const session = agent?.session
          if (session === undefined) return ''
          const state = ctx.sessionProjections.stateOf(session, 'permissions')
          if (state === undefined || state.origin === 'creation') return ''
          const name = this.presets[this.current(session)]?.name
          return name === undefined
            ? ''
            : `The permission mode of this session was changed to "${name}". It applies from now on, also to calls that were refused or asked about before.`
        },
      })
    })
    ctx.on('session/created', (session) => {
      this.pinInitialPermission(session)
    })
    for (const session of ctx.sessions.list()) {
      this.pinInitialPermission(session)
    }

    // The /permission command: the one write path a web client uses (the
    // popup contribution submits the picked preset as this line). The child
    // activates only when a command registry is composed.
    ctx.inject(['commands'], (commandCtx) => {
      commandCtx.commands.register({
        definitionId: CommandDefinitionId('@moonweaveai/orsus-permission-presets'),
        name: 'permission',
        description: 'Switch the permission preset (sandbox mode + approval policy)',
        input: { hint: '<preset>' },
        // No settlement text labels its value with this command's own name: a
        // surface that renders `name · text` (the web command row) would
        // otherwise read `permission · Permission preset: workspace-write.`
        handler: ({ agent, rawInput }) => {
          const name = rawInput.trim()
          if (name === '') {
            return { kind: 'success', text: `current preset ${this.current(agent.session)} (available: ${this.names.join(', ')})` }
          }
          if (!this.names.includes(name)) {
            return { kind: 'error', text: `unknown preset "${name}" (available: ${this.names.join(', ')})` }
          }
          this.apply(agent.session, name, (policy) => { this.ctx.approval.setPolicy(agent, policy) })
          return { kind: 'success', text: `preset ${name}` }
        },
      })
    })
  }

  /**
   * The advertised preset names: configured entries in declaration order,
   * followed by Auto while its integration is live.
   * @returns every switchable preset name.
   */
  get names(): readonly string[] {
    return [...Object.keys(this.presets), ...(this.autoAdmit === undefined ? [] : [AUTO_PRESET])]
  }

  /**
   * Read the complete process-level catalog exposed to current-session UI.
   * @returns every currently selectable preset in contribution order.
   */
  @Remote('catalog')
  catalog(): PermissionCatalog {
    return {
      options: this.names.map(name => this.optionOf(name)),
      defaultOptions: Object.keys(this.presets).map(name => this.optionOf(name)),
      defaultPreset: this.defaultSettings().defaultPreset,
    }
  }

  /**
   * List active in-flight approval requests for a Session (including its delegated child Sessions).
   * @param sessionId - Session (or root Session) whose live pending approvals to query.
   * @returns detached snapshots of live pending approvals.
   */
  @Remote('pendingApprovals')
  pendingApprovals(sessionId: SessionId): PendingApprovalSnapshot[] {
    return this.ctx.approval.listPending(sessionId)
  }

  /**
   * Settle one in-flight approval request from a Client UI, optionally carrying a remembered grant scope.
   * @param requestId - identifier of the pending approval request.
   * @param outcome - interactive decision chosen by the user.
   * @param scope - optional remembered scope (`'once' | 'session' | 'always'`); defaults to `'once'`.
   * @returns true when the pending approval was still live and settled.
   */
  @Remote('resolvePendingApproval')
  resolvePendingApproval(
    requestId: ApprovalRequestId,
    outcome: 'allowed-once' | 'rejected',
    scope?: ApprovalDecisionScope,
  ): boolean {
    const normalizedScope: ApprovalDecisionScope = scope === 'session' || scope === 'always' || scope === 'once'
      ? scope
      : 'once'
    return this.ctx.approval.resolvePending(requestId, { outcome, scope: normalizedScope })
  }

  /**
   * Replay all live pending approvals for a Session across the `approval/request` waterfall.
   * @param sessionId - Session (or root Session) that just attached in the UI.
   * @returns number of live approvals re-dispatched.
   */
  @Remote('replayPendingApprovals')
  replayPendingApprovals(sessionId: SessionId): number {
    return this.ctx.approval.replayPending(sessionId)
  }

  /**
   * Publish the fixed current-session Auto preset for the calling
   * integration's effect lifetime.
   * @param admit - synchronous gate run before live Auto selection or restore.
   * @returns the async effect disposer that removes Auto.
   */
  registerAuto(admit: () => void): () => Promise<void> {
    return this.ctx.effect(() => {
      if (this.autoAdmit !== undefined) throw new Error('permission: preset "auto" is already registered')
      this.autoAdmit = admit
      this.emitCatalogChanged()
      return () => {
        this.autoAdmit = undefined
        this.emitCatalogChanged()
      }
    }, 'permissionPresets.registerAuto()')
  }

  /**
   * The preset currently selected as the default for future sessions.
   * @returns the resolved settings value, or the composition default without
   * a mounted settings provider.
   */
  get defaultPreset(): string {
    return this.defaultSettings().defaultPreset
  }

  private permissionState(session: Session): PermissionProjectionState {
    const state = this.ctx.sessionProjections.stateOf(session, 'permissions')
    if (state === undefined) throw new Error('permission: permissions session projection is not registered')
    return state
  }

  /**
   * Resolve the preset matching the effective knob values. A still-matching
   * last selection wins shared-bundle ties, and a still-selected Auto also
   * matches the `never` approval policy; otherwise the first configured
   * match wins. Returns
   * {@link CUSTOM_PRESET} when no available preset matches.
   * @param session - the session whose knob state is read.
   * @returns the effective preset name, or `custom` when nothing matches.
   */
  current(session: Session): string {
    return this.derive(this.permissionState(session))
  }

  /**
   * The preset announced to clients. A Session records its preset before the two settings of that preset, so a state
   * that still misses a setting announces the preset being written, not another one the composition defaults match.
   */
  private announced(state: PermissionProjectionState): string {
    const { preset, sandbox, approval, seeded } = state
    if (preset !== null && (sandbox === null || approval === null) && this.specOf(preset) !== undefined) return preset
    if (preset === null && sandbox === null && approval === null && !seeded) return this.defaultPreset
    return this.derive(state)
  }

  /** Resolve the preset for one folded knob state (the shared mathematics of `current` and the projection unit). */
  private derive(state: KnobState): string {
    const sandbox = state.sandbox ?? this.ctx.shell.sandboxMode
    const approval = state.approval ?? this.ctx.approval.config.policy ?? 'ask'
    const matches = (spec: PresetSpec): boolean => spec.sandbox === sandbox && spec.approval === approval
    if (state.preset !== null) {
      const spec = this.specOf(state.preset)
      if (spec !== undefined && matches(spec)) return state.preset
      if (state.preset === AUTO_PRESET && spec?.sandbox === sandbox && approval === 'never') return AUTO_PRESET
    }
    for (const [name, spec] of Object.entries(this.presets)) {
      if (matches(spec)) return name
    }
    return CUSTOM_PRESET
  }

  /**
   * Resolve an available preset's knob bundle.
   * @param name - the preset name to resolve.
   * @returns the configured bundle.
   * @throws when `name` is neither configured nor the currently live Auto preset.
   */
  resolve(name: string): PresetSpec {
    const spec = this.specOf(name)
    if (spec === undefined) {
      throw new Error(`permission: unknown preset "${name}" (known: ${this.names.join(', ')})`)
    }
    return spec
  }

  /**
   * Build the client option for an available preset or {@link CUSTOM_PRESET}.
   * A missing label falls back to the preset key.
   * @param name - a configured preset key, live `auto`, or `custom`.
   * @returns the option a client renders.
   * @throws when `name` is neither a configured preset, live `auto`, nor `custom`.
   */
  optionOf(name: string): PresetOption {
    if (name === CUSTOM_PRESET) {
      return { value: CUSTOM_PRESET, name: 'Custom', description: 'Current sandbox and approval settings do not match a preset.' }
    }
    const spec = this.resolve(name)
    return { value: name, name: spec.name ?? name, ...spec.description !== undefined ? { description: spec.description } : {} }
  }

  /**
   * Record a changed preset, then update each changed knob through its own
   * setter. Selecting the effective preset again appends nothing. A refused
   * sandbox change, such as one made while a terminal is open, is rethrown;
   * a preset that asks has then already set the approval policy to ask.
   * @param session - the session the switch belongs to.
   * @param name - the preset to switch to; unknown names throw.
   */
  set(session: Session, name: string): void {
    this.apply(session, name, (policy) => { setApprovalPolicy(session, policy) })
  }

  /** Apply one preset through its durable identity and canonical knob setters. */
  private apply(session: Session, name: string, setApproval: (policy: ApprovalPolicy) => void): void {
    const spec = this.resolve(name)
    if (name === AUTO_PRESET) this.autoAdmit?.()
    const current = this.current(session)
    const knobs = this.permissionState(session)
    const updateApproval = (): void => {
      if (spec.approval !== (knobs.approval ?? this.ctx.approval.config.policy ?? 'ask')) setApproval(spec.approval)
    }
    if (current !== name) session.append('permission/preset', { preset: name })
    try {
      if (spec.sandbox !== (knobs.sandbox ?? this.ctx.shell.sandboxMode)) setSandboxMode(session, spec.sandbox)
    } catch (error) {
      if (spec.approval === 'ask') updateApproval()
      throw error
    }
    updateApproval()
  }

  /**
   * Fill every missing permission fact before a session is published. A
   * genuinely fresh session uses the current user default; seeded or partially
   * initialized sessions preserve their effective knob values and only gain
   * the missing durable facts. A stored Auto identity requires its live
   * integration and passes its admission check before
   * publication.
   */
  private pinInitialPermission(session: Session): void {
    const state = this.permissionState(session)
    const { preset, sandbox, approval, seeded } = state
    if (preset === AUTO_PRESET) {
      if (this.autoAdmit === undefined) {
        throw new Error('permission: cannot restore preset "auto" without its active integration')
      }
      this.autoAdmit()
    }
    if (preset === null && sandbox === null && approval === null && !seeded) {
      const name = this.defaultPreset
      const spec = this.resolve(name)
      session.append('permission/preset', { preset: name })
      setSandboxMode(session, spec.sandbox)
      setApprovalPolicy(session, spec.approval)
      return
    }

    const configuredPreset = preset !== null && Object.hasOwn(this.presets, preset) ? this.presets[preset] : undefined
    if (
      configuredPreset !== undefined
      && session.header.parentSession === undefined
      && configuredPreset.sandbox === sandbox
      && approval !== null
      && approval !== configuredPreset.approval
    ) {
      setApprovalPolicy(session, configuredPreset.approval)
      return
    }
    const effective = this.derive(state)
    if (preset === null && effective !== CUSTOM_PRESET) {
      session.append('permission/preset', { preset: effective })
    }
    if (sandbox === null) {
      setSandboxMode(session, this.ctx.shell.sandboxMode as SandboxMode)
    }
    if (approval === null) {
      setApprovalPolicy(session, this.ctx.approval.config.policy ?? 'ask')
    }
  }

  /** Publish a non-vetoing payload-free catalog invalidation. */
  private emitCatalogChanged(): void {
    for (const listener of this.ctx.events.dispatch('emit', ['permission-presets/catalog-changed']) as Array<() => unknown>) {
      try {
        const returned = listener()
        if (returned != null && typeof (returned as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(returned as PromiseLike<unknown>).catch((error: unknown) => {
            this.ctx.logger.warn(`permission: catalog-changed listener failed: ${error instanceof Error ? error.message : String(error)}`)
          })
        }
      } catch (error: unknown) {
        this.ctx.logger.warn(`permission: catalog-changed listener failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /** Resolve one configured or currently live fixed preset without throwing. */
  private specOf(name: string): PresetSpec | undefined {
    return this.presets[name]
      ?? (name === AUTO_PRESET && this.autoAdmit !== undefined ? AUTO_PRESET_SPEC : undefined)
  }
}

export default PermissionPresetService
