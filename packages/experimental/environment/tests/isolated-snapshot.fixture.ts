/** Mounts an isolated environment over an in-memory helper in a headless replay Agent, so replay needs no container runtime. */

import type { Context } from '@moonweaveai/cordis'
import type { RemoteHelperConnection } from '@moonweaveai/orsus-remote-helper'
import type { EnvironmentProvider } from '../src/index.ts'
import type { EnvironmentFacts } from '../src/binding-types.ts'
import type { EnvironmentLease } from '../src/host-types.ts'

const isLib = process.env.ORSUS_EXAMPLE_MODE === 'lib'
const { RemoteHelperService, SSH_PROTOCOL_VERSION } = await import(
  isLib ? '../../../ssh/remote-helper/lib/index.js' : '../../../ssh/remote-helper/src/index.ts',
) as typeof import('@moonweaveai/orsus-remote-helper')
const { default: AgentPresets } = await import(
  isLib ? '../../../preset/agent-preset-registry/lib/index.js' : '../../../preset/agent-preset-registry/src/index.ts',
) as typeof import('@moonweaveai/orsus-agent-preset-registry')
const environment = await import(isLib ? '../lib/index.js' : '../src/index.ts') as typeof import('../src/index.ts')
const { EnvironmentBindings, describeEnvironment } = await import(
  isLib ? '../lib/types/binding.js' : '../src/binding.ts',
) as typeof import('../src/binding.ts')

export const name = 'environment-isolated-fixture'

/** Reports a fixed operating system, so recorded Sessions replay unchanged on every platform. */
class FixtureEnvironmentBindings extends EnvironmentBindings {
  protected override async describe(lease: EnvironmentLease, cwd: string): Promise<EnvironmentFacts> {
    return { ...await describeEnvironment(lease, cwd), os: 'linux' }
  }
}

const IMAGE = `orsus/env-core@sha256:${'c'.repeat(64)}`

/** Helper whose `hello` names the `/workspace` of the environment; it serves no request. */
function idleHelper(): RemoteHelperConnection {
  return {
    ready: Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION, hash: 'a'.repeat(64), kind: 'executable', platform: 'linux', nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper', root: '/run/orsus-helper', workspace: '/workspace',
    }),
    ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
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
