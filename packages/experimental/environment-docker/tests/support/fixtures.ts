/** Shared fixtures for the unit specs: resolved settings over a fake engine, specs, and a temporary socket root. */
import { mkdtemp, rm } from 'node:fs/promises'
import { EnvironmentError, EnvironmentId, ImageRef, type EnvironmentSpec } from '@moonweaveai/orsus-experimental-environment'
import { expect } from 'vitest'
import { Config, resolveDockerSpec, type ConfigInput, type DockerSpec, type HostFacts } from '../../src/index.ts'

export const DIGEST = `sha256:${'b'.repeat(64)}`
export const IMAGE = ImageRef(`orsus/env-core@${DIGEST}`)
export const ENV_ID = EnvironmentId('env_1')

export const HOST: HostFacts = { dockerHost: undefined, homeDir: '/home/orsus', platform: 'linux' }

/** Private directory standing in for `socketRoot`; the caller removes it. */
export async function privateRoot(): Promise<string> {
  return mkdtemp('/tmp/orsus-sock-')
}

export async function removeRoot(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true })
}

export function dockerSpec(socketPath: string, socketRoot: string, overrides: ConfigInput = {}): DockerSpec {
  // One default volume keeps the volume lists of the lifecycle tests short; `containers.spec.ts` covers `agentVolumes`.
  return resolveDockerSpec(Config({ socketPath, socketRoot, dataStreams: 'sockets', requestTimeoutMs: 2000, agentVolumes: false, ...overrides }), HOST)
}

export function specFor(overrides: Partial<EnvironmentSpec> = {}): EnvironmentSpec {
  return {
    provider: 'docker',
    isolation: 'container',
    image: IMAGE,
    volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
    network: { posture: 'disabled' },
    resources: { cpus: 2, memoryMiB: 1024, gpus: 0 },
    idleSuspendMinutes: 5,
    destroyAfterDays: 30,
    guiIdleStopMinutes: 10,
    ...overrides,
  }
}

export async function expectCode(promise: PromiseLike<unknown>, code: string): Promise<EnvironmentError> {
  try {
    await promise
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    expect((error as EnvironmentError).code).toBe(code)
    return error as EnvironmentError
  }
  throw new Error(`expected ${code}, but the promise resolved`)
}
