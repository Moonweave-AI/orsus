/** Restricted transient initialization of provider-managed named volume roots. */
import type { EnvironmentId, EnvironmentSpec } from '@moonweaveai/orsus-experimental-environment'
import { labelsOf } from './containers.ts'
import type { DockerSpec } from './types.ts'

const MIB = 1024 * 1024

/**
 * Build a networkless helper that assigns only managed volume roots to the environment user.
 * @param options - image, provider settings, environment resources/id, numeric user/group, and verified managed volume names.
 * @returns a read-only-root helper with only CHOWN, fixed mount paths, and no Host bind mounts.
 */
export function volumeOwnershipContainerBody(options: {
  readonly image: string
  readonly docker: DockerSpec
  readonly id: EnvironmentId
  readonly resources: EnvironmentSpec['resources']
  readonly user: string
  readonly volumes: readonly string[]
}): Record<string, unknown> {
  const targets = options.volumes.map((_, index) => `/mnt/v${index}`)
  return {
    Image: options.image,
    User: '0:0',
    Entrypoint: ['chown'],
    Cmd: ['-h', '--', options.user, ...targets],
    Labels: labelsOf(options.docker.namePrefix, options.id),
    OpenStdin: false,
    Tty: false,
    HostConfig: {
      Privileged: false,
      NetworkMode: 'none',
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      CapAdd: ['CHOWN'],
      SecurityOpt: ['no-new-privileges:true'],
      PidsLimit: options.docker.pidsLimit,
      Memory: options.resources.memoryMiB * MIB,
      MemorySwap: options.resources.memoryMiB * MIB,
      NanoCpus: Math.round(options.resources.cpus * 1e9),
      Mounts: options.volumes.map((volume, index) => ({
        Type: 'volume', Source: volume, Target: targets[index], ReadOnly: false, VolumeOptions: { NoCopy: true },
      })),
    },
  }
}
