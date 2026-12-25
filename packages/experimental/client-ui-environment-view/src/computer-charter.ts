/** The charter section that gives an Agent its own computer, built the same way by the Client and read by the Host. */

import type { ContainerRuntimeReadiness, DeskListSnapshot, DeskProviderSource, DeskSizePreset } from './types.ts'

/** Resources of each computer size a member can pick. */
export const DESK_SIZE_RESOURCES: Readonly<Record<DeskSizePreset, {
  readonly cpus: number
  readonly memoryMiB: number
  readonly summary: string
}>> = {
  small: { cpus: 2, memoryMiB: 4096, summary: '2 vCPU · 4 GiB' },
  medium: { cpus: 4, memoryMiB: 8192, summary: '4 vCPU · 8 GiB' },
  large: { cpus: 8, memoryMiB: 16384, summary: '8 vCPU · 16 GiB' },
}

/**
 * Name the environment provider that serves a chosen source.
 * @param source - where the member wants the computer to run.
 * @param readiness - local container runtime and other configured providers.
 * @returns the provider name.
 */
export function providerForSource(source: DeskProviderSource, readiness: ContainerRuntimeReadiness): string {
  switch (source) {
    case 'local-docker':
      return readiness.runtime?.toLowerCase().includes('apple') === true ? 'apple-container' : 'docker'
    case 'remote-ssh':
      return 'ssh'
    case 'cloud':
      return readiness.otherProviders.find(provider => provider.includes('cloud')) ?? 'cloud'
  }
}

/**
 * The place offered first for a new computer: the saved choice, or a remote host while the chosen local runtime is missing.
 * @param desks - saved choices and the state of the local runtime.
 * @returns the source to start from.
 */
export function newComputerSource(desks: Pick<DeskListSnapshot, 'newComputer' | 'containerRuntime'>): DeskProviderSource {
  const { source } = desks.newComputer
  return source === 'local-docker' && !desks.containerRuntime.canProvisionLocalContainer ? 'remote-ssh' : source
}

/** Charter `environment` section of an Agent with its own computer. */
export type OwnComputerEnvironment = {
  readonly mode: 'own'
  readonly profile: 'gui'
  readonly persistentVolumes: boolean
  readonly autoFallbackToHost: boolean
  readonly request: {
    readonly provider: string
    readonly resources: { readonly cpus: number; readonly memoryMiB: number }
    readonly image?: string
  }
}

/**
 * Build the charter `environment` section of an Agent with its own computer.
 * @param provider - environment provider name.
 * @param sizePreset - computer size.
 * @param image - digest-pinned image reference; absent leaves the choice to the provider.
 * @returns the section a member writes to the Agent's charter.
 */
export function ownComputerEnvironment(provider: string, sizePreset: DeskSizePreset, image?: string): OwnComputerEnvironment {
  const { cpus, memoryMiB } = DESK_SIZE_RESOURCES[sizePreset]
  return {
    mode: 'own',
    profile: 'gui',
    persistentVolumes: true,
    autoFallbackToHost: false,
    request: { provider, resources: { cpus, memoryMiB }, ...(image === undefined ? {} : { image }) },
  }
}
