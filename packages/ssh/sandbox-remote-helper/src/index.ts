/** Remote argv wrapper that selects and applies the sandbox on the remote helper host. */
import { Context, Service } from '@moonweaveai/cordis'
import schema from '@moonweaveai/schemastery'
import { SandboxProvider, SandboxUnavailableError, assertReadDenyAbsent } from '@moonweaveai/cantilune-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@moonweaveai/cantilune-sandbox'
import {
  RemoteHelperProviderBinding,
  remoteHelperProviderConfigSchema,
  type RemoteHelperConnection,
  type RemoteHelperProviderConfig,
} from '@moonweaveai/cantilune-remote-helper'
import { z } from 'zod'

/** Configuration selecting the remote-helper connection backing this sandbox provider. */
export interface Config extends RemoteHelperProviderConfig {
  /** Logical connection name registered in `ctx.remoteHelper` or provided as a Cordis service (defaults to `'ssh'`). */
  connection?: string
}

const factsSchema = z.object({ argv: z.array(z.string()).min(1), enforcement: z.enum(['full', 'partial']), denialSignatures: z.array(z.string()), runnerFailureRules: z.array(z.object({ allowedExitCodes: z.array(z.number().int()).optional(), fatalSignatures: z.array(z.string()), informationalLines: z.array(z.string()).optional() }).strict()) }).strict()

/** Resolve each confinement request on the same host as its filesystem and subprocess providers. */
export class RemoteHelperSandboxProvider extends SandboxProvider {
  /* jscpd:ignore-start -- each Cordis provider class declares its own Config, constructor, and Service.init. */
  static Config: schema<Config> = remoteHelperProviderConfigSchema

  private readonly binding: RemoteHelperProviderBinding

  constructor(ctx: Context, config?: Config) {
    super(ctx)
    this.binding = new RemoteHelperProviderBinding(config)
  }

  /** Wait for the configured remote-helper connection to become ready before publishing `ctx.sandbox`. */
  async [Service.init](): Promise<void> {
    await this.binding.bind(this.ctx)
  }
  /* jscpd:ignore-end */

  override async confine(argv: readonly string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv> {
    signal?.throwIfAborted()
    assertReadDenyAbsent(policy, 'SSH confinement')
    if (policy.network === 'deny') {
      throw new SandboxUnavailableError(policy.mode, 'SSH confinement does not negotiate network-denial support')
    }
    try {
      // The helper's policy schema is strict, and Host paths mean nothing on the remote machine.
      const { hostSecretProtection, ...sent } = policy
      const confined = await this.connection().request('sandbox', { argv, policy: sent }, factsSchema, signal)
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

  private connection(): RemoteHelperConnection {
    return this.binding.connection(this.ctx)
  }
}

export default RemoteHelperSandboxProvider
