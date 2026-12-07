/**
 * Sandbox policy of an Agent bound to an isolated environment: the deployment policy with the workspace root
 * in the environment's path semantics.
 * @module @moonweaveai/cantilune-experimental-environment/sandbox-world
 */

import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { SandboxExecutionPolicy, SandboxMode } from '@moonweaveai/cantilune-sandbox'
import type { SandboxPolicyRequest, SandboxPolicyService } from '@moonweaveai/cantilune-sandbox-policy'
import type { Session } from '@moonweaveai/cantilune-session'

/** Settings of one environment's sandbox policy. */
export interface Config {
  /** Absolute workspace path inside the environment. */
  workspacePath: string
}

/**
 * The `ctx.sandboxPolicy` an Agent's tools see while the Agent is bound to an isolated environment. Mode and
 * session overrides come from the Host's `sandboxPolicy`; `workspaceRoot` is the environment workspace instead of the
 * Session's Host directory, and Host read denials are not sent, because their paths do not exist in the environment.
 * It mirrors the public members of `SandboxPolicyService`, which a test keeps equal.
 */
export default class EnvironmentSandboxPolicy extends Service {
  static Config: z<Config> = z.object({ workspacePath: z.string().required() })

  /** The deployment default mode of the Host policy. */
  get defaultMode(): SandboxMode { return this.host.defaultMode }
  /** The environment workspace, the fallback root of calls without a Session. */
  readonly workspaceRoot: string

  constructor(ctx: Context, config: Config) {
    super(ctx, 'sandboxPolicy')
    this.workspaceRoot = config.workspacePath
  }

  private get host(): SandboxPolicyService {
    return this.ctx.root.sandboxPolicy
  }

  /**
   * Resolve the policy for one call in the environment.
   * @param request - optional Session and approved mode override.
   * @returns the Host policy's mode with the environment workspace as `workspaceRoot` and no Host read denial.
   */
  resolve(request: SandboxPolicyRequest = {}): SandboxExecutionPolicy {
    const { readDeny: _hostPaths, hostSecretProtection: _hostSecrets, ...policy } = this.host.resolve(request)
    return { ...policy, workspaceRoot: this.workspaceRoot }
  }

  /**
   * Read the Session's logged mode override.
   * @param session - Session whose log supplies the override.
   * @returns the override, or `undefined` without one.
   */
  overrideOf(session: Session): SandboxMode | undefined {
    return this.host.overrideOf(session)
  }

  /**
   * Install a read restriction on the Host policy.
   * @param restriction - owner of per-Session read restrictions.
   * @returns the disposer.
   */
  restrictReads(restriction: Parameters<SandboxPolicyService['restrictReads']>[0]): () => void {
    return this.host.restrictReads(restriction)
  }

  /**
   * Host paths a Session must not read; the environment has none.
   * @param _session - the calling Session.
   * @returns `undefined`.
   */
  readDenyOf(_session: Session): undefined {
    return undefined
  }

  /**
   * Host-secret protection of a Session; the environment holds no Host secrets.
   * @param _session - the calling Session.
   * @returns `undefined`.
   */
  protectionOf(_session: Session): undefined {
    return undefined
  }

  /**
   * Host paths in-process readers refuse for a Session.
   * @param session - the calling Session.
   * @returns the Host policy's denial; in-process readers run on the Host.
   */
  fileReadDenyOf(session: Session): ReturnType<SandboxPolicyService['fileReadDenyOf']> {
    return this.host.fileReadDenyOf(session)
  }

  /**
   * Report the Host-secret protection of an execution policy.
   * @param _policy - a policy from {@link resolve}.
   * @returns `undefined`, because an environment policy carries no Host-secret protection.
   */
  shellProtectionOf(_policy: SandboxExecutionPolicy): undefined {
    return undefined
  }
}
