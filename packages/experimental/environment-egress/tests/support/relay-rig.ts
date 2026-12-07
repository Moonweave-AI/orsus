/**
 * An attached environment whose three egress listeners are reachable only through loopback TCP relays, as inside a
 * container, plus a stand-in for the filesystem and process environment an in-environment process can see.
 */

import { spawn } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import type { ConfigInput, EgressAttachment } from '../../src/index.ts'
import { bootEgressHarness, type BootedEgressHarness } from './harness.ts'
import { startLoopbackRelay, type LoopbackRelay } from './loopback-relay.ts'

/** Inputs of {@link bootRelayRig}. */
export interface RelayRigOptions {
  readonly environmentId: string
  readonly agentId: string
  readonly secrets?: Record<string, string>
  readonly upstreamCaPems?: readonly string[]
  readonly routes: ReadonlyMap<string, number>
  readonly config: ConfigInput
}

/** A booted harness with one attached environment behind relays. */
export interface RelayRig {
  readonly harness: BootedEgressHarness
  readonly attachment: EgressAttachment
  readonly environmentId: ReturnType<typeof EnvironmentId>
  readonly proxyPort: number
  readonly gatewayPort: number
  readonly dnsPort: number
  /** Release the attachment, close the relays, and dispose the harness. */
  dispose(): Promise<void>
}

/**
 * Boot egress and attach one environment with relay ports bound atomically before configuration.
 * @param options - environment, principal, secrets, loopback routes, and extra egress configuration.
 * @returns the rig; callers must `dispose()` it.
 */
export async function bootRelayRig(options: RelayRigOptions): Promise<RelayRig> {
  const paths = { proxy: '', gateway: '', dns: '' }
  const relays: LoopbackRelay[] = [
    await startLoopbackRelay(() => paths.proxy),
    await startLoopbackRelay(() => paths.gateway),
    await startLoopbackRelay(() => paths.dns),
  ]
  const [proxyRelay, gatewayRelay, dnsRelay] = relays as [LoopbackRelay, LoopbackRelay, LoopbackRelay]
  const harness = await bootEgressHarness({
    secrets: options.secrets,
    upstreamCaPems: options.upstreamCaPems,
    routes: options.routes,
    config: {
      ...options.config,
      containerProxyPort: proxyRelay.port,
      containerGatewayPort: gatewayRelay.port,
      containerDnsPort: dnsRelay.port,
      dnsForwarderEnabled: true,
    },
  })
  const environmentId = EnvironmentId(options.environmentId)
  const attachment = await harness.ctx.egress.attach({
    environmentId,
    networkName: `net-${options.environmentId}`,
    policy: { posture: 'balanced' },
    agentId: options.agentId,
  })
  paths.proxy = harness.ctx.egress.getForwardProxyAddress(environmentId)!.socketPath
  paths.gateway = harness.ctx.egress.getGatewayAddress(environmentId)!.socketPath
  paths.dns = harness.ctx.egress.getDnsForwarderAddress(environmentId)!.socketPath
  return {
    harness,
    attachment,
    environmentId,
    proxyPort: proxyRelay.port,
    gatewayPort: gatewayRelay.port,
    dnsPort: dnsRelay.port,
    async dispose() {
      await attachment.release()
      for (const relay of relays) await relay.close()
      await harness.dispose()
    },
  }
}

/**
 * Dump what a process started with the attachment's variables sees: its own environment and argument vector,
 * as `env` or `printenv` would print them in the environment.
 * @param attachment - the egress attachment whose `env` the process receives; nothing else is inherited.
 * @returns the dump as JSON text.
 */
export async function printEnvironment(attachment: EgressAttachment): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['-e', 'console.log(JSON.stringify({ env: process.env, argv: process.argv }))'],
      { env: { ...attachment.env }, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { out += chunk })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0) resolve(out)
      else reject(new Error(`env dump exited ${String(code)}`))
    })
  })
}

/**
 * Read a path as the process in the environment would: only the attachment's mounts exist, so a Host path or a
 * well-known credential location resolves to nothing, and a socket is not a readable file.
 * @param attachment - the egress attachment whose mounts form the visible filesystem.
 * @param containerPath - absolute in-environment path.
 * @returns the file text, or `undefined` when the path does not exist or cannot be read as a file.
 */
export async function readInEnvironment(attachment: EgressAttachment, containerPath: string): Promise<string | undefined> {
  for (const mount of attachment.mounts) {
    if (containerPath !== mount.target && !containerPath.startsWith(`${mount.target}/`)) continue
    const hostPath = join(mount.source, containerPath.slice(mount.target.length))
    return await readFile(hostPath, 'utf8').then(text => text, () => undefined)
  }
  return undefined
}

/**
 * List the entries of a mounted in-environment directory.
 * @param attachment - the egress attachment whose mounts form the visible filesystem.
 * @param containerPath - absolute in-environment directory.
 * @returns sorted entry names, or an empty list when the directory is not mounted.
 */
export async function listInEnvironment(attachment: EgressAttachment, containerPath: string): Promise<string[]> {
  for (const mount of attachment.mounts) {
    if (containerPath !== mount.target) continue
    return (await readdir(mount.source)).sort()
  }
  return []
}
