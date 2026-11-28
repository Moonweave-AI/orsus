/** Invocation policy registration owned by the opt-in Resident service. */

import type { Session, SessionId } from '@moonweaveai/dsh-session'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { ToolDefinition, ToolExecution } from '@moonweaveai/dsh-tools'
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

/** Definitions one task owner adds to one resident Session while its own grant is open. */
export interface ResidentToolAdmission {
  /** The resident's own thread Session. Sessions descending from it gain nothing. */
  readonly sessionId: SessionId
  readonly residentId: ResidentId
  /** Exact registered definitions; a copy or a same-named definition is not admitted. */
  readonly tools: readonly { readonly name: string }[]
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
   * @returns the disposer for this exact delegate.
   * @throws when the owner is closing or a delegate is already installed.
   */
  register(guard: ResidentToolGuard): () => void
  /**
   * Admit exact definitions in one resident Session without consulting the policy delegate. Freeze, archive, and
   * read isolation still refuse them, `open` is checked at every call, and every other call is unaffected.
   * @param admission - Session, definitions, and use-time check.
   * @returns the disposer that withdraws this admission.
   * @throws when the owner is closing.
   */
  admit(admission: ResidentToolAdmission): () => void
  /**
   * Report whether an admission decides this definition for this Agent, open or not, so a policy gate that runs
   * before the body leaves the decision to the body check.
   * @param agent - calling Agent.
   * @param tool - resolved definition.
   * @returns whether an admission covers the exact Session and definition.
   */
  admitted(agent: Agent, tool: Readonly<ToolDefinition>): boolean
}

/** Resident's ancestor binding lookup and opt-in fallback at the tool body. */
export class ResidentToolPolicySeat implements ResidentToolPolicy {
  private delegate: { readonly guard: ResidentToolGuard } | undefined
  private installed = false
  private readonly admissions = new Set<ResidentToolAdmission>()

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
    const entry = { ...admission, tools: [...admission.tools] }
    this.admissions.add(entry)
    return () => { this.admissions.delete(entry) }
  }

  /** @inheritdoc */
  admitted(agent: Agent, tool: Readonly<ToolDefinition>): boolean {
    const resident = residentBindingForSession(this.bindings, agent.session, this.getSession)?.residentId
    return resident !== undefined && this.admissionsFor(agent, tool, resident).length > 0
  }

  private admissionsFor(agent: Agent, tool: Readonly<ToolDefinition>, resident: ResidentId): ResidentToolAdmission[] {
    return [...this.admissions].filter(admission => admission.sessionId === agent.session.id
      && admission.residentId === resident && admission.tools.includes(tool))
  }

  /** @inheritdoc */
  register(guard: ResidentToolGuard): () => void {
    if (!this.installed || this.delegate !== undefined) throw new Error(POLICY_UNAVAILABLE)
    const entry = { guard }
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
    if (admissions.length > 0) return admissions.some(admission => admission.open()) ? undefined : ADMISSION_CLOSED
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
