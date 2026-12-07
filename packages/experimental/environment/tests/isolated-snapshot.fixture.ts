/** Mounts an isolated environment over an in-memory helper in a headless replay Agent, so replay needs no container runtime. */

import type { Context } from '@moonweaveai/cordis'
import { RemoteHelperService, SSH_PROTOCOL_VERSION, type RemoteHelperConnection } from '@moonweaveai/cantilune-remote-helper'
import AgentPresets from '@moonweaveai/cantilune-agent-preset-registry'
import * as environment from '../src/index.ts'
import type { EnvironmentProvider } from '../src/index.ts'
import { EnvironmentBindings, describeEnvironment } from '../src/binding.ts'
import type { EnvironmentFacts } from '../src/binding-types.ts'
import type { EnvironmentLease } from '../src/host-types.ts'

export const name = 'environment-isolated-fixture'

/** Reports a fixed operating system, so recorded Sessions replay unchanged on every platform. */
class FixtureEnvironmentBindings extends EnvironmentBindings {
  protected override async describe(lease: EnvironmentLease, cwd: string): Promise<EnvironmentFacts> {
    return { ...await describeEnvironment(lease, cwd), os: 'linux' }
  }
}

const IMAGE = `cantilune/env-core@sha256:${'c'.repeat(64)}`

/** Helper whose `hello` names the `/workspace` of the environment; it serves no request. */
function idleHelper(): RemoteHelperConnection {
  return {
    ready: Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION, hash: 'a'.repeat(64), kind: 'executable', platform: 'linux', nodeVersion: 'v22.0.0',
      executable: '/opt/cantilune/helper', root: '/run/cantilune-helper', workspace: '/workspace',
    }),
    ptcLaunch: { kind: 'embedded', executable: '/opt/cantilune/helper' },
    request: () => Promise.reject(new Error('the idle helper serves no request')),
    connectStream: () => Promise.reject(new Error('the idle helper opens no streams')),
    dispose: () => Promise.resolve(),
  }
}

/** Container provider whose environments run over {@link idleHelper}. */
const provider: EnvironmentProvider = {
  kind: 'docker',
  isolation: 'container',
  probe: () => Promise.resolve({ available: true, isolation: 'container', runtime: 'fixture 1.0' }),
  create: (_spec, id) => Promise.resolve({ instanceId: `fixture:${id}`, workspacePath: '/workspace' }),
  start: () => Promise.resolve(),
  stop: () => Promise.resolve(),
  remove: () => Promise.resolve(),
  connect: () => Promise.resolve({
    kind: 'remote-helper', transport: 'exec-stdio', connection: idleHelper(), close: () => Promise.resolve(),
  }),
  stats: () => Promise.resolve({ memoryMiB: 0, cpuSeconds: 0, diskMiB: 0, gpuSeconds: 0, running: true }),
}

/**
 * Mount an empty Agent preset, install the environment service with one container provider over an idle
 * in-memory helper, and bind each Agent to its own isolated environment.
 * @param ctx - Host Cordis context.
 */
export function apply(ctx: Context): void {
  ctx.plugin(AgentPresets, { default: 'isolated-fixture' })
  ctx.inject(['agentPresets'], (child) => {
    void child.agentPresets.register({ id: 'isolated-fixture', plugins: [] })
    child.on('agent/created', async ({ agent }) => {
      await child.agentPresets.mount(agent.ctx)
      return undefined
    }, { prepend: true })
  })
  ctx.plugin(RemoteHelperService)
  ctx.plugin(environment, { defaultImage: IMAGE, providers: ['docker'], defaultEgressPosture: 'disabled' })
  ctx.inject(['environments'], (child) => {
    child.effect(() => child.environments.registerProvider(provider), 'environment-isolated-fixture.provider')
  })
  ctx.plugin(FixtureEnvironmentBindings, { mode: 'own' })
}
