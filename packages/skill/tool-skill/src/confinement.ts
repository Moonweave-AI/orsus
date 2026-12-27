/**
 * Sandbox policy for `skill_script` runs on the Host: the same per-Session policy resolution, escalation approval,
 * confinement, and denial classification the `bash` tool applies, through the shared `ctx.sandbox`,
 * `ctx.sandboxPolicy`, and `ctx.approval` services.
 *
 * @module @moonweaveai/orsus-tool-skill/confinement
 */

import type { Context } from '@moonweaveai/cordis'
import {
  SandboxReadDenyUnenforceableError, SandboxUnavailableError, approveEscalation, classifyRunnerFailure,
  matchesSignature, validateEscalationArgs,
} from '@moonweaveai/orsus-sandbox'
import type { ConfinedArgv, SandboxExecutionPolicy, SandboxMode } from '@moonweaveai/orsus-sandbox'
import { observeSandboxModes, type SandboxModeObserver } from '@moonweaveai/orsus-sandbox-policy'
import type {} from '@moonweaveai/orsus-user-approval'
import type { ToolRunContext } from '@moonweaveai/orsus-tools'

/** The argv to spawn and the classifier for its result. */
export interface HostConfinement {
  /** The argv to spawn: the interpreter wrapped by the sandbox provider, or unchanged when no confinement applies. */
  readonly argv: string[]
  /** Whether the run lacks the Harness secret read protection, which the model is told. */
  readonly unprotected: boolean
  /**
   * Classify a settled run.
   * @param exitCode - the process exit code, or `null` after a signal.
   * @param stderr - collected standard error.
   * @returns the sandbox facts to report, or `undefined` for an unconfined run.
   * @throws SandboxUnavailableError when the runner failed before running the script.
   */
  classify(exitCode: number | null, stderr: string): { mode: SandboxMode; denied: boolean; enforcement?: string } | undefined
}

/** The escalation fields of one `skill_script` call. */
export interface EscalationArgs {
  readonly sandbox_permissions?: string | undefined
  readonly justification?: string | undefined
}

const modeObservers = new WeakMap<Context, SandboxModeObserver>()

/**
 * Observe persisted and live `sandbox/mode` state on a plugin context so unconfined `skill_script` runs can refuse
 * confined Sessions even when neither `ctx.sandbox` nor `ctx.sandboxPolicy` is mounted.
 * @param ctx - plugin context owning the optional projection and event subscriptions.
 */
export function observeHostSandboxModes(ctx: Context): void {
  if (modeObservers.has(ctx)) return
  const observer = observeSandboxModes(ctx, { label: 'tool-skill.sandboxMode', registerProjection: true })
  modeObservers.set(ctx, observer)
  ctx.effect(() => () => {
    observer.dispose()
    modeObservers.delete(ctx)
  }, 'tool-skill.sandboxModeLookup')
}

/**
 * Apply the Session's sandbox policy to a Host-world script run.
 *
 * A standing mode that requires confinement needs `ctx.sandbox`. Without it, an unconfined route also refuses
 * a Session with a read denial. With a sandbox provider, `sandbox_permissions` and a justification ask the user
 * through `ctx.approval` before anything runs. Only a strictly wider mode can be granted.
 * @param ctx - plugin context supplying the sandbox, sandbox policy, and approval services.
 * @param args - the call's escalation fields.
 * @param exec - the tool execution: calling agent, call id, and cancellation.
 * @param argv - the interpreter argv about to be spawned.
 * @returns the argv to spawn and the result classifier.
 * @throws when the escalation fields are malformed or not approved, the sandbox is mounted without a policy
 *   service, the Session's read denial cannot be enforced, or the provider cannot confine the run.
 */
export async function confineHostRun(
  ctx: Context, args: EscalationArgs, exec: ToolRunContext, argv: string[],
): Promise<HostConfinement> {
  const agent = exec.agent
  /* v8 ignore next -- the tool refuses an agent-less call before it reaches this point */
  if (agent === undefined) throw new Error('skill_script needs a calling agent')
  const sandbox = ctx.get('sandbox')
  const policies = ctx.get('sandboxPolicy')
  const standing = policies?.resolve({ session: agent.session, callId: exec.callId })
  if (sandbox === undefined) {
    if (standing?.readDeny !== undefined) throw new SandboxReadDenyUnenforceableError('the unconfined skill_script route')
    const justification = args.sandbox_permissions === undefined && args.justification?.trim() === ''
      ? undefined
      : args.justification
    validateEscalationArgs(args.sandbox_permissions, justification)
    if (args.sandbox_permissions !== undefined) {
      throw new Error('sandbox_permissions is not available in this composition (no sandboxing executor to escalate)')
    }
    const requiredMode = standing?.mode ?? await modeObservers.get(ctx)?.read(agent.session, exec.signal)
    if (requiredMode !== undefined && requiredMode !== 'danger-full-access') {
      throw new SandboxUnavailableError(requiredMode)
    }
    return { argv, unprotected: policies?.protectionOf(agent.session) !== undefined, classify: () => undefined }
  }
  if (policies === undefined || standing === undefined) throw new Error('tool-skill: ctx.sandbox is mounted but ctx.sandboxPolicy is missing')
  const repeatsStanding = args.sandbox_permissions !== undefined && args.sandbox_permissions === standing.mode
  if (!repeatsStanding) validateEscalationArgs(args.sandbox_permissions, args.justification)
  const approvedMode = args.sandbox_permissions !== undefined && args.justification !== undefined
    ? await approveEscalation(
      { requestedMode: args.sandbox_permissions, justification: args.justification, effectiveMode: standing.mode, subject: 'script' },
      { approver: ctx.get('approval'), agent, callId: exec.callId, toolName: 'skill_script', signal: exec.signal },
    )
    : undefined
  const policy: SandboxExecutionPolicy = approvedMode === undefined ? standing : { ...standing, mode: approvedMode }
  const mode = policy.mode
  if (mode === 'danger-full-access') {
    if (policy.readDeny !== undefined) ctx.logger.warn('tool-skill: bypassing readDeny under explicit danger-full-access mode')
    return { argv, unprotected: policies.shellProtectionOf(policy) === 'absent', classify: () => ({ mode, denied: false }) }
  }
  const confined: ConfinedArgv = await sandbox.confine(argv, { ...policy, mode }, exec.signal)
  return {
    argv: confined.argv,
    unprotected: policies.shellProtectionOf(policy) === 'absent',
    classify(exitCode, stderr) {
      const runnerFailure = classifyRunnerFailure(exitCode, stderr, confined.runnerFailureRules)
      if (runnerFailure !== undefined) throw new SandboxUnavailableError(mode, runnerFailure.detail)
      return { mode, denied: matchesSignature(exitCode, stderr, confined.denialSignatures), enforcement: confined.enforcement }
    },
  }
}
