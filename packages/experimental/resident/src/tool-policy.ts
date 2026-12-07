/** Invocation policy registration owned by the opt-in Resident service. */

import type { Session, SessionId } from '@moonweaveai/cantilune-session'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { ToolDefinition, ToolEffect, ToolExecution } from '@moonweaveai/cantilune-tools'
import { residentBindingForSession, type ResidentBindingService } from './binding.ts'
import type { ResidentId } from './types.ts'

const POLICY_UNAVAILABLE = 'Resident tool policy is unavailable.'

/**
 * Authorize the exact body about to enter on behalf of a bound resident.
 * @param execution - immutable call identity and arguments.
 * @param tool - the resolved definition.
 * @param resident - the durable owner of the nearest bound Session in the parent chain.
 * @param agent - the Agent that owns the execution.
 * @returns a denial reason, or undefined if the delegate permits invocation.
 */
export type ResidentToolGuard = (
  execution: Readonly<ToolExecution>,
  tool: Readonly<ToolDefinition>,
  resident: ResidentId,
  agent: Agent,
) => string | undefined

/** One admitted definition and what a call of it does, so the policy delegate can apply the resident's restrictions. */
export interface ResidentAdmittedDefinition {
  /** The exact registered definition; a copy or a same-named definition is not admitted. */
  readonly definition: { readonly name: string }
  /** `write` when any call of the definition can change stored state. */
  readonly effect: ToolEffect
}

/** What the policy delegate learns about an admitted definition. */
export interface ResidentAdmittedTool {
  /** Package that owns the admitted definitions. */
  readonly plugin: string
  readonly effect: ToolEffect
  /** Process-local identity of this admission of this definition. */
  readonly lease: symbol
}

/** The delegate's restrictions on admitted definitions outside the tool body check. */
export interface ResidentAdmissionRestrictions {
  /**
   * Check again while a body that already passed is about to change stored state.
   * @param agent - calling Agent.
   * @param tool - admitted definition whose body is running.
   * @param resident - owner of the Session.
   * @returns a denial reason, or undefined when the change may still be stored.
   */
  recheck(agent: Agent, tool: Readonly<ToolDefinition>, resident: ResidentId): string | undefined
  /**
   * Report whether the resident's standing limits allow calls with this effect at all, before any turn limits.
   * @param resident - resident to check.
   * @param effect - what the calls do.
   * @returns whether such a call can run in some turn.
   */
  permits(resident: ResidentId, effect: ToolEffect): boolean
}

/** Definitions one task owner adds to one resident Session while its own grant is open. */
export interface ResidentToolAdmission {
  /** The resident's own thread Session. Sessions descending from it gain nothing. */
  readonly sessionId: SessionId
  readonly residentId: ResidentId
  /** Package that owns the definitions. */
  readonly plugin: string
  readonly tools: readonly ResidentAdmittedDefinition[]
  /**
   * Check the owner's grant at the time of one call.
   * @returns whether the call may still run.
   */
  readonly open: () => boolean
}

const ADMISSION_CLOSED = 'The task run that provided this tool no longer grants it.'

/** Host registration available only when the Resident composition requires tool policy. */
export interface ResidentToolPolicy {
  /**
   * Install the policy delegate. An empty registration denies bound calls.
   * @param guard - synchronous authorization of a resolved body.
   * @param restrictions - the delegate's later checks of admitted definitions; without them those are refused.
   * @returns the disposer for this exact delegate.
   * @throws when the owner is closing or a delegate is already installed.
   */
  register(guard: ResidentToolGuard, restrictions?: ResidentAdmissionRestrictions): () => void
  /**
   * Admit exact definitions in one resident Session. An admission replaces the definition's plugin permission and
   * effect lease; freeze, archive, read isolation, and the delegate's other restrictions still apply, `open` is checked
   * at every call, and every other call is unaffected.
   * @param admission - Session, definitions, and use-time check.
   * @returns the disposer that withdraws this admission.
   * @throws when the owner is closing.
   */
  admit(admission: ResidentToolAdmission): () => void
  /**
   * Describe the admission that covers this definition for this Agent, open or not.
   * @param agent - calling Agent.
   * @param tool - resolved definition.
   * @returns the admitted facts, or undefined when no admission covers the exact Session and definition.
   */
  admitted(agent: Agent, tool: Readonly<ToolDefinition>): ResidentAdmittedTool | undefined
  /**
   * Check synchronously, while storing the effect of an admitted body, that the admission and the resident's
   * restrictions still allow it.
   * @param agent - calling Agent.
   * @param tool - admitted definition whose body is running.
   * @returns a denial reason, or undefined when the change may still be stored.
   */
  recheck(agent: Agent, tool: Readonly<ToolDefinition>): string | undefined
  /**
   * Report whether a resident could run admitted calls with this effect, before any turn limits.
   * @param resident - resident to check.
   * @param effect - what the calls do.
   * @returns false when the resident is frozen or its standing limits refuse every such call.
   */
  permits(resident: ResidentId, effect: ToolEffect): boolean
}

/** Resident's ancestor binding lookup and opt-in fallback at the tool body. */
export class ResidentToolPolicySeat implements ResidentToolPolicy {
  private delegate: { readonly guard: ResidentToolGuard; readonly restrictions: ResidentAdmissionRestrictions | undefined } | undefined
  private installed = false
  private readonly admissions = new Set<Omit<ResidentToolAdmission, 'plugin' | 'tools'> & {
    readonly tools: ReadonlyMap<{ readonly name: string }, ResidentAdmittedTool>
  }>()

  /**
   * @param bindings - exact resident Session ownership, including archived associations.
   * @param getSession - live parent lookup; absent parents refuse descendant authorization.
   * @param denied - durable admission exclusion; defaults to no additional restriction.
   * @param isolated - whether required read isolation is installed; every bound call is refused while it is not.
   */
  constructor(
    private readonly bindings: ResidentBindingService,
    private readonly getSession: (id: SessionId) => Session | undefined = () => undefined,
    private readonly denied: (resident: ResidentId) => boolean = () => false,
    private readonly isolated: () => boolean = () => true,
  ) {}

  /** Whether the body check is installed and available to the Session-use authority. */
  get active(): boolean { return this.installed }

  /**
   * Mark the body check installed and return the disposer that closes access
   * before the tool registration unwinds.
   * @returns the owner-lifetime disposer.
   */
  activate(): () => void {
    this.installed = true
    return () => {
      this.installed = false
      this.delegate = undefined
      this.admissions.clear()
    }
  }

  /** @inheritdoc */
  admit(admission: ResidentToolAdmission): () => void {
    if (!this.installed) throw new Error(POLICY_UNAVAILABLE)
    const { plugin, tools, ...grant } = admission
    const entry = { ...grant, tools: new Map(tools.map(item => [item.definition, { plugin, effect: item.effect, lease: Symbol() }])) }
    this.admissions.add(entry)
    return () => { this.admissions.delete(entry) }
  }

  /** @inheritdoc */
  admitted(agent: Agent, tool: Readonly<ToolDefinition>): ResidentAdmittedTool | undefined {
    const resident = this.residentOf(agent)
    return resident === undefined ? undefined : this.admissionsFor(agent, tool, resident)[0]?.tools.get(tool)
  }

  /** @inheritdoc */
  recheck(agent: Agent, tool: Readonly<ToolDefinition>): string | undefined {
    const resident = this.residentOf(agent)
    if (resident === undefined) return ADMISSION_CLOSED
    if (this.denied(resident)) return 'Resident admissions are frozen.'
    if (!this.isolated()) return 'Resident read isolation is unavailable.'
    if (!this.admissionsFor(agent, tool, resident).some(admission => admission.open())) return ADMISSION_CLOSED
    const restrictions = this.delegate?.restrictions
    return restrictions === undefined ? POLICY_UNAVAILABLE : restrictions.recheck(agent, tool, resident)
  }

  /** @inheritdoc */
  permits(resident: ResidentId, effect: ToolEffect): boolean {
    return !this.denied(resident) && this.delegate?.restrictions?.permits(resident, effect) === true
  }

  private residentOf(agent: Agent): ResidentId | undefined {
    return residentBindingForSession(this.bindings, agent.session, this.getSession)?.residentId
  }

  private admissionsFor(agent: Agent, tool: Readonly<ToolDefinition>, resident: ResidentId) {
    return [...this.admissions].filter(admission => admission.sessionId === agent.session.id
      && admission.residentId === resident && admission.tools.has(tool))
  }

  /** @inheritdoc */
  register(guard: ResidentToolGuard, restrictions?: ResidentAdmissionRestrictions): () => void {
    if (!this.installed || this.delegate !== undefined) throw new Error(POLICY_UNAVAILABLE)
    const entry = { guard, restrictions }
    this.delegate = entry
    return () => {
      if (this.delegate === entry) this.delegate = undefined
    }
  }

  /**
   * Check a bound call without applying resident policy to ordinary Agents.
   * @param execution - the pending execution.
   * @param tool - the actual definition at invocation.
   * @returns a denial reason, or undefined to continue.
   */
  readonly guard = (execution: Readonly<ToolExecution>, tool: Readonly<ToolDefinition>): string | undefined => {
    const agent = execution.agent
    if (agent === undefined) return undefined
    const resident = residentBindingForSession(this.bindings, agent.session, this.getSession)?.residentId
    if (resident === undefined) return undefined
    if (this.denied(resident)) return 'Resident admissions are frozen.'
    if (!this.isolated()) return 'Resident read isolation is unavailable.'
    const admissions = this.admissionsFor(agent, tool, resident)
    if (admissions.length > 0 && !admissions.some(admission => admission.open())) return ADMISSION_CLOSED
    const delegate = this.delegate
    if (delegate === undefined) return POLICY_UNAVAILABLE
    return delegate.guard(execution, tool, resident, agent)
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Opt-in registration for Resident tool authorization. */
    residentToolPolicy: ResidentToolPolicy
  }
}
