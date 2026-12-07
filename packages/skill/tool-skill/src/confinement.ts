/**
 * Sandbox policy for `skill_script` runs on the Host: the same per-Session policy resolution, escalation approval,
 * confinement, and denial classification the `bash` tool applies, through the shared `ctx.sandbox`,
 * `ctx.sandboxPolicy`, and `ctx.approval` services.
 *
 * @module @moonweaveai/cantilune-tool-skill/confinement
 */

import type { Context } from '@moonweaveai/cordis'
import {
  SandboxReadDenyUnenforceableError, SandboxUnavailableError, approveEscalation, classifyRunnerFailure,
  matchesSignature, validateEscalationArgs,
} from '@moonweaveai/cantilune-sandbox'
import type { ConfinedArgv, SandboxExecutionPolicy, SandboxMode } from '@moonweaveai/cantilune-sandbox'
import type {} from '@moonweaveai/cantilune-sandbox-policy'
import type {} from '@moonweaveai/cantilune-user-approval'
import type { ToolRunContext } from '@moonweaveai/cantilune-tools'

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

type SessionRef = NonNullable<ToolRunContext['agent']>['session']

interface SandboxModeProjectionHost {
  register(definition: {
    key: 'sandboxMode'
    stateVersion: number
    stateSchema: { parse(value: unknown): SandboxMode | null }
    init(): SandboxMode | null
    apply(state: SandboxMode | null, event: { readonly type: string; readonly data?: unknown }): SandboxMode | null
  }): () => void
  stateOf(session: SessionRef, key: 'sandboxMode'): SandboxMode | null | undefined
}

interface PersistedSessionEvent {
  readonly type: string
  readonly data?: unknown
}

interface SandboxPersistenceHandle {
  read(
    offset?: number,
    length?: number,
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly events: readonly PersistedSessionEvent[] }>
  close(): Promise<void>
}

interface SandboxPersistenceHost {
  open(id: SessionRef['id'], access: 'read', options?: { readonly signal?: AbortSignal }): Promise<SandboxPersistenceHandle>
}

interface SandboxModeLookup {
  read(session: SessionRef, signal?: AbortSignal): Promise<SandboxMode | undefined>
}

const VALID_MODES: ReadonlySet<string> = new Set(['read-only', 'workspace-write', 'danger-full-access'])

function extractSandboxMode(event: { readonly type: string; readonly data?: unknown }): SandboxMode | undefined {
  if (event.type !== 'sandbox/mode' || typeof event.data !== 'object' || event.data === null || !('mode' in event.data)) return undefined
  const value = event.data.mode
  return typeof value === 'string' && VALID_MODES.has(value) ? value as SandboxMode : undefined
}

const modeLookups = new WeakMap<Context, SandboxModeLookup>()

/**
 * Observe persisted and live `sandbox/mode` state on a plugin context so unconfined `skill_script` runs can refuse
 * confined Sessions even when neither `ctx.sandbox` nor `ctx.sandboxPolicy` is mounted.
 * @param ctx - plugin context owning the optional projection and event subscriptions.
 */
export function observeHostSandboxModes(ctx: Context): void {
  if (modeLookups.has(ctx)) return
  const live = new WeakMap<SessionRef, SandboxMode>()
  const stopEvents = ctx.on('session/event', (session, event) => {
    const mode = extractSandboxMode(event)
    if (mode !== undefined) live.set(session, mode)
  })
  const projectionHost = (scope: Context): SandboxModeProjectionHost | undefined =>
    (scope as Context & { get(key: 'sessionProjections'): SandboxModeProjectionHost | undefined }).get('sessionProjections')
  const persistenceHost = (): SandboxPersistenceHost | undefined =>
    (ctx as Context & { get(key: 'sessionPersistence'): SandboxPersistenceHost | undefined }).get('sessionPersistence')
  const projectionHandle = (ctx as Context & {
    inject(deps: ['sessionProjections'], callback: (scope: Context) => void): { dispose(): unknown }
  }).inject(['sessionProjections'], (scope) => {
    const host = projectionHost(scope)
    if (host === undefined) return
    scope.effect(() => host.register({
      key: 'sandboxMode',
      stateVersion: 1,
      stateSchema: {
        parse(value: unknown): SandboxMode | null {
          if (value === null) return null
          if (typeof value === 'string' && VALID_MODES.has(value)) return value as SandboxMode
          throw new TypeError('invalid sandboxMode projection state')
        },
      },
      init: () => null,
      apply: (state, event) => extractSandboxMode(event) ?? state,
    }), 'tool-skill.sandboxMode')
  })
  const lookup: SandboxModeLookup = {
    async read(session, signal) {
      const projected = projectionHost(ctx)?.stateOf(session, 'sandboxMode')
      if (projected !== undefined && projected !== null) return projected
      const seen = live.get(session)
      if (seen !== undefined) return seen
      const persistence = persistenceHost()
      if (persistence === undefined || !session.id) return undefined
      let handle: SandboxPersistenceHandle
      try {
        handle = await persistence.open(session.id, 'read', signal === undefined ? undefined : { signal })
      } catch (error: unknown) {
        if (error instanceof Error && error.name === 'SessionNotFoundError') return undefined
        throw error
      }
      try {
        const { events } = await handle.read(undefined, undefined, signal === undefined ? undefined : { signal })
        for (let index = events.length - 1; index >= 0; index -= 1) {
          const event = events[index]
          if (event === undefined) continue
          const mode = extractSandboxMode(event)
          if (mode !== undefined) return mode
        }
        return undefined
      } finally {
        await handle.close()
      }
    },
  }
  modeLookups.set(ctx, lookup)
  ctx.effect(() => () => {
    stopEvents()
    void projectionHandle.dispose()
    if (modeLookups.get(ctx) === lookup) modeLookups.delete(ctx)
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
  const standing = policies?.resolve({ session: agent.session })
  if (sandbox === undefined) {
    if (standing?.readDeny !== undefined) throw new SandboxReadDenyUnenforceableError('the unconfined skill_script route')
    const justification = args.sandbox_permissions === undefined && args.justification?.trim() === ''
      ? undefined
      : args.justification
    validateEscalationArgs(args.sandbox_permissions, justification)
    if (args.sandbox_permissions !== undefined) {
      throw new Error('sandbox_permissions is not available in this composition (no sandboxing executor to escalate)')
    }
    const requiredMode = standing?.mode ?? await modeLookups.get(ctx)?.read(agent.session, exec.signal)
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
