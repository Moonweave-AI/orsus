/** Mounts a container-class environment with in-memory providers so the `environment` tool replays without Docker. */

import type { Context } from '@moonweaveai/cordis'
import type { RemoteHelperConnection } from '@moonweaveai/orsus-remote-helper'
import { loadFixtureModule } from '../load-fixture-module.mjs'
import type { EnvironmentProvider } from '../../../packages/experimental/environment/src/index.ts'
import type { EgressService } from '@moonweaveai/orsus-experimental-environment-egress'

const { setApprovalPolicy } = await loadFixtureModule('packages/interaction/user-approval/src/index.ts') as typeof import('@moonweaveai/orsus-user-approval')
const toolEnvironment = await loadFixtureModule('packages/experimental/tool-environment/src/index.ts') as typeof import('../../../packages/experimental/tool-environment/src/index.ts')
const environment = await loadFixtureModule('packages/experimental/environment/src/index.ts') as typeof import('../../../packages/experimental/environment/src/index.ts')
const { EnvironmentBindings } = await loadFixtureModule('packages/experimental/environment/src/binding.ts') as typeof import('../../../packages/experimental/environment/src/binding.ts')
const { SSH_PROTOCOL_VERSION } = await loadFixtureModule('packages/ssh/remote-helper/src/index.ts') as typeof import('@moonweaveai/orsus-remote-helper')
export const name = 'environment-tool-fixture'

const IMAGE = `orsus/env-core@sha256:${'a'.repeat(64)}`

/** Helper connection that answers the handshake and refuses every request. */
function helperConnection(): RemoteHelperConnection {
  return {
    ready: Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION,
      hash: 'a'.repeat(64),
      kind: 'executable',
      platform: 'linux',
      nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper',
      root: '/run/orsus-helper',
      workspace: '/workspace',
    }),
    ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
    request: () => Promise.reject(new Error('The fixture helper answers no requests.')),
    connectStream: () => Promise.reject(new Error('The fixture helper opens no streams.')),
    dispose: () => Promise.resolve(),
  }
}

/** Container provider that keeps no state beyond snapshot counters. */
function provider(): EnvironmentProvider {
  let snapshots = 0
  return {
    kind: 'docker',
    isolation: 'container',
    probe: () => Promise.resolve({ available: true, isolation: 'container', runtime: 'docker fixture' }),
    create: (_spec, id) => Promise.resolve({ instanceId: `docker:${id}`, workspacePath: '/workspace' }),
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    remove: () => Promise.resolve(),
    connect: () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: helperConnection(),
      close: () => Promise.resolve(),
    }),
    snapshot: () => Promise.resolve(`docker-snap-${++snapshots}`),
    restore: () => Promise.resolve(),
    stats: () => Promise.resolve({ memoryMiB: 0, cpuSeconds: 0, diskMiB: 0, gpuSeconds: 0, running: false }),
  }
}

/** Egress policy store with the same revision rules as the real service, without listeners. */
function egress(): EgressService {
  let policy = { posture: 'balanced' as const, allow: ['pypi.org'], deny: [] as string[], revision: 1 }
  const service: Partial<EgressService> = {
    getPolicy: () => policy,
    widenPolicy: (_id, revision, widening) => {
      policy = { ...policy, allow: [...policy.allow, ...widening.allowDomains ?? []], revision: revision + 1 }
      return Promise.resolve(policy)
    },
  }
  return service as EgressService
}

/**
 * Install the environment service, an own-mode binding, and an approver that grants each ask once.
 * @param ctx - Host Cordis context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.plugin(environment, environment.Config({ defaultImage: IMAGE, providers: ['docker'] }))
  ctx.plugin({
    name: 'environment-tool-fixture-provider',
    inject: ['environments'],
    apply: (inner: Context) => { inner.environments.registerProvider(provider()) },
  })
  ctx.provide('egress', egress())
  // The headless replay Agent has no preset composition to overlay. These stand-ins accept the overlay, report no preset-scoped service, and accept the
  // helper connection so the `environment` tool replays; the replayed model never calls a file or process tool.
  const presets: Partial<Context['agentPresets']> = { composedPreset: () => undefined, overlay: () => Promise.resolve(), serviceFor: () => undefined }
  const helper: Partial<Context['remoteHelper']> = { registerConnection: () => () => Promise.resolve() }
  ctx.provide('agentPresets', presets as Context['agentPresets'])
  ctx.provide('remoteHelper', helper as Context['remoteHelper'])
  await ctx.plugin(EnvironmentBindings, { mode: 'own' })
  await ctx.plugin(toolEnvironment, toolEnvironment.Config({}))
  let asked = false
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (!asked) {
      asked = true
      setApprovalPolicy(agent.session, 'ask')
    }
    return next()
  })
  ctx.on('approval/request', () => Promise.resolve('allowed-once'))
}
