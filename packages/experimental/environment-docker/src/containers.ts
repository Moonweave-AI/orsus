/**
 * Names, labels, and the Engine create-container document of one environment. The document encodes
 * the isolation defaults: unprivileged, no host network, capabilities dropped, `no-new-privileges`,
 * the Engine's default seccomp and AppArmor profiles, and a read-only root with explicit writable mounts.
 * @module @moonweaveai/cantilune-experimental-environment-docker/containers
 */

import { EXEC_STDIO_GUEST_SOCKET_DIRECTORY } from '@moonweaveai/cantilune-remote-helper'
import type { EnvironmentId, EnvironmentSpec, EnvironmentVolumeSpec } from '@moonweaveai/cantilune-experimental-environment'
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
 * @param volume - volume of the spec; an `owner` volume already carries the owner suffix in its name.
 * @returns `<prefix>-vol-<id>-<name>` for an environment volume, so it belongs to one environment, or
 *   `<prefix>-ovol-<name>` for an owner volume, so every environment of that owner mounts the same Engine volume.
 */
export function volumeNameOf(prefix: string, id: EnvironmentId, volume: Pick<EnvironmentVolumeSpec, 'name' | 'scope'>): string {
  return volume.scope === 'owner' ? `${prefix}-ovol-${volume.name}` : `${prefix}-vol-${id}-${volume.name}`
}

/** Logical name of the default workspace volume. */
export const WORKSPACE_VOLUME_NAME = 'workspace-default'

/**
 * Volumes an environment mounts: the specification's own, plus the default workspace volume when it is enabled and
 * no specification volume claims its mount path or logical name.
 * @param docker - provider settings.
 * @param spec - resolved specification.
 * @returns the volumes to create and mount.
 */
export function effectiveVolumes(docker: Pick<DockerSpec, 'workspaceVolume' | 'workspaceVolumePath'>, spec: Pick<EnvironmentSpec, 'volumes'>): readonly EnvironmentVolumeSpec[] {
  const claimed = spec.volumes.some(volume => volume.mountPath === docker.workspaceVolumePath || volume.name === WORKSPACE_VOLUME_NAME)
  if (!docker.workspaceVolume || claimed) return spec.volumes
  return [{ name: WORKSPACE_VOLUME_NAME, mountPath: docker.workspaceVolumePath, readOnly: false }, ...spec.volumes]
}

/**
 * Labels of the Engine volume backing a logical volume.
 * @param prefix - configured name prefix.
 * @param id - environment id.
 * @param volume - volume of the spec.
 * @returns the prefix label only for an owner volume, so removing one environment never matches it by environment label;
 *   {@link labelsOf} otherwise.
 */
export function volumeLabelsOf(prefix: string, id: EnvironmentId, volume: Pick<EnvironmentVolumeSpec, 'scope'>): Record<string, string> {
  return volume.scope === 'owner' ? { [PREFIX_LABEL]: prefix } : labelsOf(prefix, id)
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
  /** Host directory of this environment's helper sockets; `undefined` in `admin-only` mode, which mounts a tmpfs instead. */
  readonly socketDirectory: string | undefined
  /** Egress attachment, or `undefined` when no gateway is configured. */
  readonly egress: EgressAttachment | undefined
}

/** Route argument of the in-image relay: `<tcp|dns>:<port>=<socket path>`. */
function relayArgument(relay: EgressRelay): string {
  return `${relay.kind}:${relay.port}=${relay.socket}`
}

/**
 * Command of the relay exec that carries an `admin-only` environment's egress through the tunnel.
 * @param docker - provider settings.
 * @param relays - relays of the egress attachment, in route-index order.
 * @returns the relay command, the tunnel limits, and the routes.
 */
export function tunnelRelayCommand(docker: DockerSpec, relays: readonly EgressRelay[]): string[] {
  return [
    ...docker.relayCommand,
    '--tunnel',
    `--max-streams=${docker.egressTunnelMaxStreams}`,
    `--window=${docker.egressTunnelWindowBytes}`,
    ...relays.map(relayArgument),
  ]
}

/** One Engine device request: a driver, a device count, and capability sets of which one must be satisfied. */
export interface DeviceRequest {
  /** Device driver, for example `nvidia`. */
  readonly Driver: string
  /** Number of devices requested. */
  readonly Count: number
  /** Capability sets; the Engine needs one whole set. */
  readonly Capabilities: readonly (readonly string[])[]
}

/**
 * Build the Engine device request that passes `gpus` GPUs through to a container.
 * @param docker - provider settings naming the driver and extra capabilities.
 * @param gpus - GPU count of the environment's resources, at least 1.
 * @returns the request for `HostConfig.DeviceRequests`.
 */
export function gpuDeviceRequest(docker: DockerSpec, gpus: number): DeviceRequest {
  return { Driver: docker.gpuDriver, Count: gpus, Capabilities: [['gpu', ...docker.gpuCapabilities]] }
}

/**
 * Build the Engine create-container document.
 * @param plan - provider settings, specification, and host paths.
 * @returns the JSON document for `POST /containers/create`.
 */
export function containerBody(plan: ContainerPlan): Record<string, unknown> {
  const { docker, spec, id, egress } = plan
  const names = namesOf(docker.namePrefix, id)
  const tunnelled = docker.dataStreams === 'admin-only'
  const memory = spec.resources.memoryMiB * MIB
  const tmpfs = Object.fromEntries(docker.tmpfs.map(path => [path, `rw,nosuid,nodev,size=${docker.tmpfsSizeMiB}m`]))
  // The helper needs a writable socket directory at hello even when no stream is ever dialed from the Host.
  if (plan.socketDirectory === undefined) tmpfs[EXEC_STDIO_GUEST_SOCKET_DIRECTORY] = 'rw,nosuid,nodev,noexec,mode=1777,size=1m'
  const socketMounts = plan.socketDirectory === undefined
    ? []
    : [{ Type: 'bind', Source: plan.socketDirectory, Target: EXEC_STDIO_GUEST_SOCKET_DIRECTORY, ReadOnly: false }]
  return {
    Image: spec.image,
    User: docker.user,
    WorkingDir: docker.workspacePath,
    Env: Object.entries(egress?.env ?? {}).map(([name, value]) => `${name}=${value}`),
    // With `sockets` the relay is the container's first process, so it stops with the container and its exit stops the
    // environment. With `admin-only` the Host runs it in an exec (see `tunnelRelayCommand`) and the image's own command stays.
    ...(egress === undefined || egress.relays.length === 0 || tunnelled
      ? {}
      : { Cmd: [...docker.relayCommand, ...egress.relays.map(relayArgument)] }),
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
        : { DeviceRequests: [gpuDeviceRequest(docker, spec.resources.gpus)] }),
      Mounts: [
        ...effectiveVolumes(docker, spec).map(volume => ({
          Type: 'volume',
          Source: volumeNameOf(docker.namePrefix, id, volume),
          Target: volume.mountPath,
          ReadOnly: volume.readOnly,
          VolumeOptions: { Labels: volumeLabelsOf(docker.namePrefix, id, volume) },
        })),
        ...socketMounts,
        // The tunnel reaches the Host through the Engine API, so no Host path enters the container.
        ...(tunnelled ? [] : egress?.mounts ?? []).map(mount => ({ Type: 'bind', Source: mount.source, Target: mount.target, ReadOnly: mount.readOnly })),
      ],
    },
  }
}
