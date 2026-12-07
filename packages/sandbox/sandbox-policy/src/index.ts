/**
 * The sandbox POLICY home (`ctx.sandboxPolicy`): the single owner of the
 * deployment's sandbox fallbacks plus per-session resolution: the file-effect
 * {@link SandboxMode}, the `workspace-write` root, and the override kit (the
 * `sandbox/mode` event, its fold, and its write path; the fold is the
 * `sandboxMode` session-projection unit registered here, while the event and
 * write path come from `./session-mode.ts`).
 * Before each agent request, the owner also contributes the resolved policy to
 * the cache-safe runtime-context snapshot. The agent loop logs that snapshot as
 * model history, so replay reconstructs the same mode and root the enforcing
 * consumers resolve without rewriting the stable system prompt.
 *
 * Enforcing filesystem, one-shot bash, and terminal backends read the SAME
 * resolved policy here. The context describes that policy without inventorying
 * capabilities, while each backend retains its own enforcement dialect and each
 * tool owns its operation-specific denial and escalation guidance. The service
 * reads session state once at each operation boundary; executors and providers
 * remain session-free.
 *
 * @module @moonweaveai/cantilune-sandbox-policy
 */

import { isAbsolute } from 'node:path'
import { Context, Service } from '@moonweaveai/cordis'
import { z as zod } from 'zod'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/cantilune-agent'
import { resolveReadDeny } from '@moonweaveai/cantilune-sandbox'
import type {
  HostSecretProtectionStatus, SandboxExecutionPolicy, SandboxMode, SandboxReadDeny, SandboxReadDenyRequest,
} from '@moonweaveai/cantilune-sandbox'
import type { Session } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-session-projection'
import type {} from '@moonweaveai/cantilune-system-prompt'
import { hostSecretReadDeny } from './host-secrets.ts'

export { SANDBOX_MODES, setSandboxMode } from './session-mode.ts'

/** Preserve execution-world spelling; enforcing providers resolve filesystem identity on their host. */
function resolveWorkspaceRoot(path: string): string {
  if (!isAbsolute(path)) throw new Error('sandbox-policy: workspace root must be an absolute execution-world path')
  return path
}

/** Render the policy without claiming which capabilities are mounted. */
function renderPolicyContext(policy: SandboxExecutionPolicy): string {
  switch (policy.mode) {
    case 'read-only':
      return 'Current DSH file policy: read-only. Any available operation enforced by the DSH file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.'
    case 'workspace-write':
      return `Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: ${JSON.stringify(policy.workspaceRoot)}. Some platform temporary areas may also be writable.`
    case 'danger-full-access':
      return 'Current DSH file policy: danger-full-access. The DSH file sandbox does not restrict file modifications by available operations.'
    /* v8 ignore next 4 -- SandboxMode is a typed same-process closed union; this branch is only the static exhaustiveness guard. */
    default: {
      const mode: never = policy.mode
      throw new Error(`unreachable sandbox mode: ${String(mode)}`)
    }
  }
}

/** Told to the model while the Session's shell commands run without Host-secret read protection. */
const UNPROTECTED_SHELL_CONTEXT = 'Harness secret read protection is absent for shell commands under this policy: they can read Harness secret and state files. File tools still refuse those files.'

declare module '@moonweaveai/cordis' {
  interface Context {
    sandboxPolicy: SandboxPolicyService
  }
}

/**
 * Plugin config: the deployment's sandbox default. All optional — `Config`
 * supplies the defaults (`mode: 'read-only'` is the fail-safe default; a
 * deployment that wants a workspace-writable agent opts in explicitly). The
 * runner choice is NOT here (it is the `ctx.sandbox` provider's config), nor
 * is any per-family knob: this is the one shared policy home.
 */
export interface Config {
  /** File-sandbox mode a session starts from (default: `read-only`). */
  mode?: SandboxMode
  /**
   * Absolute fallback root for agentless calls and sessions without a cwd (default:
   * `process.cwd()`). Normal agent calls use their session cwd instead.
   */
  workspaceRoot?: string
}

/** Inputs that select the sandbox policy for one capability call. */
export interface SandboxPolicyRequest {
  /** Calling session; its immutable cwd becomes the workspace boundary. */
  session?: Session
  /** Explicit approved mode override, which outranks session policy. */
  mode?: SandboxMode
}

/** Names the Host paths one Session must not read. */
export type SandboxReadRestriction = (session: Session) => SandboxReadDenyRequest | undefined

/** The sandbox-mode projection's state schema (state equals the public shape). */
const sandboxModeStateSchema = zod.union([
  zod.literal('read-only'),
  zod.literal('workspace-write'),
  zod.literal('danger-full-access'),
]).nullable()

type SandboxModeState = zod.infer<typeof sandboxModeStateSchema>
declare module '@moonweaveai/cantilune-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Last logged sandbox-mode override, or null before one (deployment default applies at resolve time). */
    sandboxMode: SandboxModeState
  }
}

/**
 * The sandbox-policy service (`ctx.sandboxPolicy`). Owns the deployment
 * default mode, fallback workspace root, and current request-time policy
 * section. Tool layers call {@link resolve} for each execution so a session's
 * mode log and immutable cwd travel together to every enforcing capability.
 */
export class SandboxPolicyService extends Service {
  // Inline schema call: the config catalog walks `static Config` statically.
  static Config: z<Config> = z.object({
    mode: z.union(['read-only', 'workspace-write', 'danger-full-access'] as const).default('read-only'),
    // No schema default: process.cwd() is resolved in the constructor so the
    // stored root is always absolute regardless of how it was supplied.
    workspaceRoot: z.string(),
  })

  static inject = ['sessionProjections']

  /** The deployment default mode — the fallback beneath a session override. */
  readonly defaultMode: SandboxMode
  /** The absolute `workspace-write` fallback root for calls without a session cwd. */
  readonly workspaceRoot: string
  private readRestriction: SandboxReadRestriction | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, 'sandboxPolicy')
    // schemastery (static Config) already filled `mode`; the cast records that
    // runtime fact. `workspaceRoot` has NO schema default, so its fallback to
    // the process cwd is real branching, resolved absolute either way.
    this.defaultMode = config.mode as SandboxMode
    this.workspaceRoot = resolveWorkspaceRoot(config.workspaceRoot ?? process.cwd())

    ctx.sessionProjections.register({
      key: 'sandboxMode',
      stateVersion: 1,
      stateSchema: sandboxModeStateSchema,
      init: () => null,
      apply: (state, event) => (event.type === 'sandbox/mode' ? event.data.mode : state),
    })

    ctx.inject(['systemPrompt'], (scope: Context) => {
      scope.systemPrompt.context({
        name: 'sandbox:policy',
        order: scope.systemPrompt.getContextOrder('SANDBOX_POLICY'),
        text: (context) => {
          const session = context.agent?.session
          if (session === undefined) return ''
          const policy = this.resolve({ session })
          return this.shellProtectionOf(policy) === 'absent'
            ? `${renderPolicyContext(policy)}\n${UNPROTECTED_SHELL_CONTEXT}`
            : renderPolicyContext(policy)
        },
      })
    })
  }

  /**
   * Resolve the complete policy for one capability call. An approved explicit
   * mode outranks the session's last `sandbox/mode` event, which outranks the
   * deployment default. A session cwd is its workspace-write boundary; the
   * configured root is the fallback for agentless calls and sessions without a
   * cwd.
   * @param request - optional session and approved mode override.
   * @returns the fully resolved per-call mode and absolute workspace root.
   */
  resolve(request: SandboxPolicyRequest = {}): SandboxExecutionPolicy {
    const { session } = request
    const readDeny = session === undefined ? undefined : this.readDenyOf(session)
    // One evaluation of the restriction decides which of the two fields the policy carries.
    const hostSecretProtection = session === undefined || readDeny !== undefined
      ? undefined
      : resolveReadDeny(hostSecretReadDeny(this.ctx, session))
    return {
      ...readDeny === undefined ? {} : { readDeny },
      ...hostSecretProtection === undefined ? {} : { hostSecretProtection },
      mode: request.mode ?? (session === undefined ? undefined : this.overrideOf(session)) ?? this.defaultMode,
      workspaceRoot: resolveWorkspaceRoot(session?.header.cwd ?? this.workspaceRoot),
      ...session === undefined ? {} : { sessionId: session.id },
    }
  }

  /**
   * Install the owner of per-Session read restrictions. Every later
   * {@link resolve} for a Session it restricts carries the denial in every
   * mode, including an approved escalation.
   * @param restriction - names the denied paths of one Session, or undefined when it is unrestricted.
   * @returns the disposer; registration is also disposed with the calling plugin fiber.
   * @throws when a restriction is already installed.
   */
  restrictReads(restriction: SandboxReadRestriction): () => void {
    const dispose = this.ctx.effect(function* (this: SandboxPolicyService) {
      if (this.readRestriction !== undefined) throw new Error('sandbox-policy: a read restriction is already registered')
      this.readRestriction = restriction
      yield () => { this.readRestriction = undefined }
    }.bind(this), 'sandboxPolicy.restrictReads()')
    return () => void dispose()
  }

  /**
   * Resolve the Host paths one Session must not read. In-process file readers
   * check the result with `isReadDenied`.
   * @param session - the calling Session.
   * @returns the canonical denial, or undefined when the Session is unrestricted.
   */
  readDenyOf(session: Session): SandboxReadDeny | undefined {
    const request = this.readRestriction?.(session)
    return request === undefined ? undefined : resolveReadDeny(request)
  }

  /**
   * Resolve the Host-secret read protection of a Session that no read
   * restriction covers. A restricted Session never receives it, so it cannot
   * reach a route that runs without the protection.
   * @param session - the calling Session.
   * @returns the canonical protection, or undefined when the Session is restricted.
   */
  protectionOf(session: Session): SandboxReadDeny | undefined {
    if (this.readRestriction?.(session) !== undefined) return undefined
    return resolveReadDeny(hostSecretReadDeny(this.ctx, session))
  }

  /**
   * Resolve the Host paths in-process file readers must refuse for one Session:
   * its read restriction, otherwise its Host-secret protection.
   * @param session - the calling Session.
   * @returns the canonical denial to check with `isReadDenied`.
   */
  fileReadDenyOf(session: Session): SandboxReadDeny {
    return this.readDenyOf(session) ?? resolveReadDeny(hostSecretReadDeny(this.ctx, session))
  }

  /**
   * Report whether a shell command under this policy gets the Host-secret read
   * protection from the mounted sandbox provider. An executor that never calls
   * the provider is outside this report.
   * @param policy - a policy from {@link resolve}.
   * @returns the status, or undefined when the policy carries no protection.
   */
  shellProtectionOf(policy: SandboxExecutionPolicy): HostSecretProtectionStatus | undefined {
    if (policy.hostSecretProtection === undefined) return undefined
    const { mode } = policy
    if (mode === 'danger-full-access') return 'absent'
    return this.ctx.get('sandbox')?.hostSecretProtectionStatus({ ...policy, mode }) ?? 'absent'
  }

  /**
   * Read the session override without applying the deployment default.
   * @param session - session whose log supplies the override.
   * @returns the last logged mode, or `undefined` without one.
   */
  overrideOf(session: Session): SandboxMode | undefined {
    return this.ctx.sessionProjections.stateOf(session, 'sandboxMode') ?? undefined
  }
}

export default SandboxPolicyService
