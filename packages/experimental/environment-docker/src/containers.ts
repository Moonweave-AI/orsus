/**
 * Names, labels, and the Engine create-container document of one environment. The document encodes
 * the isolation defaults: unprivileged, no host network, capabilities dropped, `no-new-privileges`,
 * the Engine's default seccomp and AppArmor profiles, and a read-only root with explicit writable mounts.
 * @module @moonweaveai/dsh-experimental-environment-docker/containers
 */

import { EXEC_STDIO_GUEST_SOCKET_DIRECTORY } from '@moonweaveai/dsh-remote-helper'
import type { EnvironmentId, EnvironmentSpec } from '@moonweaveai/dsh-experimental-environment'
import type { DockerSpec, EgressAttachment, EgressRelay } from './types.ts'

const MIB = 1024 * 1024

/** Label carrying the owning name prefix, used to list and sweep this provider's objects. */
export const PREFIX_LABEL = 'cantilune.prefix'
/** Label carrying the environment id. */
export const ENVIRONMENT_LABEL = 'cantilune.environment'

/** Engine object names of one environment. */
export interface EnvironmentNames {
  /** Container name, also the provider instance id. */
  readonly container: string
  /** Internal network name. */
  readonly network: string
}

/**
 * Derive the container and network names of an environment.
 * @param prefix - configured name prefix.
 * @param id - environment id.
 * @returns deterministic names, so cleanup works without any stored state.
 */
export function namesOf(prefix: string, id: EnvironmentId): EnvironmentNames {
  return { container: `${prefix}-${id}`, network: `${prefix}-net-${id}` }
}

/**
 * Recover the environment id from a container name made by {@link namesOf}.
 * @param prefix - configured name prefix.
 * @param instanceId - provider instance id.
 * @returns the id, or `undefined` when the name was not made under `prefix`.
 */
export function environmentIdOf(prefix: string, instanceId: string): string | undefined {
  const head = `${prefix}-`
  return instanceId.startsWith(head) && instanceId.length > head.length ? instanceId.slice(head.length) : undefined
}

/**
 * Name the Engine volume backing a logical volume of an environment.
 * @param prefix - configured name prefix.
 * @param id - environment id.
 * @param volume - logical volume name from the spec.
 * @returns the Engine volume name; volumes are scoped to one environment.
 */
export function volumeNameOf(prefix: string, id: EnvironmentId, volume: string): string {
  return `${prefix}-vol-${id}-${volume}`
}

/**
 * Labels set on every container, network, and volume of an environment.
 * @param prefix - configured name prefix.
 * @param id - environment id.
 * @returns the label map.
 */
export function labelsOf(prefix: string, id: EnvironmentId): Record<string, string> {
  return { [PREFIX_LABEL]: prefix, [ENVIRONMENT_LABEL]: id }
}

/** Inputs of {@link containerBody}. */
export interface ContainerPlan {
  /** Settings of the provider. */
  readonly docker: DockerSpec
  /** Specification the container realizes. */
  readonly spec: EnvironmentSpec
  /** Environment id. */
  readonly id: EnvironmentId
  /** Host directory of this environment's helper sockets. */
  readonly socketDirectory: string
  /** Egress attachment, or `undefined` when no gateway is configured. */
  readonly egress: EgressAttachment | undefined
}

/** Route argument of the in-image relay: `<tcp|dns>:<port>=<socket path>`. */
function relayArgument(relay: EgressRelay): string {
  return `${relay.kind}:${relay.port}=${relay.socket}`
}

/**
 * Build the Engine create-container document.
 * @param plan - provider settings, specification, and host paths.
 * @returns the JSON document for `POST /containers/create`.
 */
export function containerBody(plan: ContainerPlan): Record<string, unknown> {
  const { docker, spec, id, egress } = plan
  const names = namesOf(docker.namePrefix, id)
  const memory = spec.resources.memoryMiB * MIB
  const tmpfs = Object.fromEntries(docker.tmpfs.map(path => [path, `rw,nosuid,nodev,size=${docker.tmpfsSizeMiB}m`]))
  return {
    Image: spec.image,
    User: docker.user,
    WorkingDir: docker.workspacePath,
    Env: Object.entries(egress?.env ?? {}).map(([name, value]) => `${name}=${value}`),
    // The relay is the container's first process, so it stops with the container and its exit stops the environment.
    ...(egress === undefined || egress.relays.length === 0 ? {} : { Cmd: [...docker.relayCommand, ...egress.relays.map(relayArgument)] }),
    Labels: labelsOf(docker.namePrefix, id),
    OpenStdin: false,
    Tty: false,
    HostConfig: {
      Privileged: false,
      NetworkMode: names.network,
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      Init: true,
      IpcMode: 'private',
      PidMode: '',
      RestartPolicy: { Name: 'no' },
      PidsLimit: docker.pidsLimit,
      Memory: memory,
      MemorySwap: memory,
      NanoCpus: Math.round(spec.resources.cpus * 1e9),
      ExtraHosts: [...(egress?.extraHosts ?? [])],
      Tmpfs: tmpfs,
      ...(docker.runtimeClass === '' ? {} : { Runtime: docker.runtimeClass }),
      ...(spec.resources.gpus === 0
        ? {}
        : { DeviceRequests: [{ Driver: docker.gpuDriver, Count: spec.resources.gpus, Capabilities: [['gpu']] }] }),
      Mounts: [
        ...spec.volumes.map(volume => ({
          Type: 'volume',
          Source: volumeNameOf(docker.namePrefix, id, volume.name),
          Target: volume.mountPath,
          ReadOnly: volume.readOnly,
          VolumeOptions: { Labels: labelsOf(docker.namePrefix, id) },
        })),
        { Type: 'bind', Source: plan.socketDirectory, Target: EXEC_STDIO_GUEST_SOCKET_DIRECTORY, ReadOnly: false },
        ...(egress?.mounts ?? []).map(mount => ({ Type: 'bind', Source: mount.source, Target: mount.target, ReadOnly: mount.readOnly })),
      ],
    },
  }
}
