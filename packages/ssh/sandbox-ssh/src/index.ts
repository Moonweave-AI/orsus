/** Remote argv wrapper that selects and applies the sandbox on the SSH host. */
import { SandboxProvider, SandboxUnavailableError, assertReadDenyAbsent } from '@moonweaveai/dsh-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@moonweaveai/dsh-sandbox'
import type {} from '@moonweaveai/dsh-ssh'
import { z } from 'zod'

const factsSchema = z.object({ argv: z.array(z.string()).min(1), enforcement: z.enum(['full', 'partial']), denialSignatures: z.array(z.string()), runnerFailureRules: z.array(z.object({ allowedExitCodes: z.array(z.number().int()).optional(), fatalSignatures: z.array(z.string()), informationalLines: z.array(z.string()).optional() }).strict()) }).strict()

/** Resolve each confinement request on the same host as its filesystem and subprocess providers. */
export class SshSandboxProvider extends SandboxProvider {
  static inject = ['ssh']

  override async confine(argv: readonly string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv> {
    signal?.throwIfAborted()
    assertReadDenyAbsent(policy, 'SSH confinement')
    if (policy.network === 'deny') {
      throw new SandboxUnavailableError(policy.mode, 'SSH confinement does not negotiate network-denial support')
    }
    try {
      // The helper's policy schema is strict, and Host paths mean nothing on the remote machine.
      const { hostSecretProtection, ...sent } = policy
      const confined = await this.ctx.ssh.request('sandbox', { argv, policy: sent }, factsSchema, signal)
      signal?.throwIfAborted()
      return {
        ...confined,
        ...(hostSecretProtection === undefined ? {} : { hostSecretProtection: 'absent' as const }),
        runnerFailureRules: confined.runnerFailureRules.map(rule => ({
          fatalSignatures: rule.fatalSignatures,
          ...(rule.allowedExitCodes === undefined ? {} : { allowedExitCodes: rule.allowedExitCodes }),
          ...(rule.informationalLines === undefined ? {} : { informationalLines: rule.informationalLines }),
        })),
      }
    } catch (error) {
      signal?.throwIfAborted()
      throw new SandboxUnavailableError(policy.mode, error instanceof Error ? error.message : String(error))
    }
  }
}

export default SshSandboxProvider
