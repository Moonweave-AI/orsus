/**
 * Types shared by the Docker-compatible environment provider: resolved settings, Host facts,
 * Engine API results, and the egress attachment seam.
 * @module @moonweaveai/orsus-experimental-environment-docker/types
 */

import type { Duplex } from 'node:stream'
import type { EgressPolicyRef, EnvironmentId } from '@moonweaveai/orsus-experimental-environment'

/** Platforms the Engine can be asked to pull and run. */
export type DockerPlatform = 'linux/amd64' | 'linux/arm64'

/** Whether a rootful Engine daemon is acceptable. */
export type RootlessDaemonPolicy = 'any' | 'require'

/** Image acquisition policy. */
export type PullPolicy = 'missing' | 'never'

/** How helper data streams (process, terminal, and PTC output) reach the Host. */
export type DataStreams = 'sockets' | 'admin-only'

/** Host facts read once at load so resolution never reads the process environment. */
export interface HostFacts {
  /** Value of `DOCKER_HOST`, or `undefined` when unset. */
  readonly dockerHost: string | undefined
  /** Home directory of the Host user; the default `socketRoot` lives under it. */
  readonly homeDir: string
  /** Operating system of the Host process; selects the default {@link DataStreams}. */
  readonly platform: NodeJS.Platform
}

/** Validated settings of the provider; every field is explicit. */
export interface DockerSpec {
  /** Absolute path of the Engine Unix socket or Windows pipe, or `''` for dynamic socket auto-discovery on `probe()`. */
  readonly socketPath: string
  /**
   * Optional fallback Docker bridge network used when `ctx.egress` is absent and network posture is `'balanced'`;
   * empty refuses missing egress.
   */
  readonly fallbackBridgeNetwork: string
  /** Engine API version prefix, for example `1.44`; empty negotiates the Engine's own newest version. */
  readonly apiVersion: string
  /** Prefix of container, network, and volume names and the `orsus.prefix` label. */
  readonly namePrefix: string
  /** How helper data streams reach the Host: Unix sockets in a bind-mounted directory, or not at all. */
  readonly dataStreams: DataStreams
  /** Absolute Host directory holding one owner-only helper socket directory per environment; unused when `dataStreams` is `admin-only`. */
  readonly socketRoot: string
  /** Whether `socketRoot` is the default under the Host home directory, which load creates when absent. */
  readonly socketRootIsDefault: boolean
  /**
   * Command that starts the egress relay; the relay routes are appended as arguments. The container's first process with
   * `sockets`, an exec in tunnel mode with `admin-only`.
   */
  readonly relayCommand: readonly string[]
  /** Maximum concurrent connections of one environment's egress tunnel. */
  readonly egressTunnelMaxStreams: number
  /** Bytes of data each side may have outstanding per tunnel connection. */
  readonly egressTunnelWindowBytes: number
  /** Restarts of an egress relay whose exec ended before the environment stops with a typed failure. */
  readonly egressTunnelRestarts: number
  /** Pause in milliseconds before each egress relay restart. */
  readonly egressTunnelRestartDelayMs: number
  /** User and optional group the helper and tools run as; never root. */
  readonly user: string
  /** Absolute in-container working directory reported as the environment workspace. */
  readonly workspacePath: string
  /** Whether every environment gets a default named volume at `workspaceVolumePath`. */
  readonly workspaceVolume: boolean
  /** Absolute in-container mount path of the default workspace volume. */
  readonly workspaceVolumePath: string
  /** Absolute in-image path of the helper executable. */
  readonly helperPath: string
  /** Absolute in-image path of the helper's SHA-256 file. */
  readonly helperIntegrityPath: string
  /** Node program of the built-in stream bridge (`admin-only`); empty selects the helper's `stream-bridge` mode. */
  readonly bridgeRuntime: string
  /**
   * Milliseconds a stream bridge waits for the helper to close after the Host ends an input or control stream
   * (`admin-only`). After a stream closes, the Host waits up to twice this for the bridge exec to stop.
   */
  readonly streamLingerMs: number
  /** Whether a rootful daemon is refused by the probe. */
  readonly rootlessDaemon: RootlessDaemonPolicy
  /** OCI runtime name such as `runsc` or `kata`; empty selects the Engine default. */
  readonly runtimeClass: string
  /** Platform passed to pulls and container creation; empty selects the Engine's own. */
  readonly platform: DockerPlatform | ''
  /** Whether a missing image is pulled. */
  readonly pull: PullPolicy
  /** Engine device driver used when an environment requests GPUs. */
  readonly gpuDriver: string
  /** Device capabilities requested next to `gpu`, for example `compute` or `utility`; empty keeps the driver's own defaults. */
  readonly gpuCapabilities: readonly string[]
  /** Maximum processes per container. */
  readonly pidsLimit: number
  /**
   * Optional writable-layer disk quota in bytes (`0` or omitted leaves storage unlimited).
   * Applied only when the Engine storage driver supports per-container quotas.
   */
  readonly storageLimitBytes?: number | undefined
  /** In-container paths mounted as writable tmpfs over the read-only root. */
  readonly tmpfs: readonly string[]
  /** Size of each tmpfs mount in MiB. */
  readonly tmpfsSizeMiB: number
  /** Deadline of one Engine API request in milliseconds. */
  readonly requestTimeoutMs: number
  /** Deadline of one image pull in milliseconds. */
  readonly pullTimeoutMs: number
  /** Seconds a container gets to stop before it is killed. */
  readonly stopTimeoutSeconds: number
  /** Maximum JSON payload bytes per helper frame. */
  readonly maxFrameBytes: number
  /** Maximum concurrent ordinary helper requests. */
  readonly maxPending: number
  /** Helper lease in milliseconds. */
  readonly leaseMs: number
}

/** Engine flavors told apart by `/version` and `/info`. */
export type EngineFlavor = 'docker-engine' | 'podman' | 'orbstack' | 'colima' | 'docker-desktop' | 'unknown'

/** What the probe learned about the Engine behind the socket. */
export interface EngineDescription {
  /** Engine flavor. */
  readonly flavor: EngineFlavor
  /** Engine product version. */
  readonly version: string
  /** Newest Engine API version the daemon speaks. */
  readonly apiVersion: string
  /** Whether the daemon runs without root. */
  readonly rootless: boolean
  /** OCI runtime names the daemon can start containers with. */
  readonly runtimes: readonly string[]
}

/** Output of a command run inside a container. */
export interface ExecResult {
  /** Exit status of the command. */
  readonly exitCode: number
  /** Captured standard output, decoded as UTF-8. */
  readonly stdout: string
  /** Captured standard error, decoded as UTF-8. */
  readonly stderr: string
}

/** Options of one command run inside a container. */
export interface ExecOptions {
  /** User to run as; defaults to the container's user. */
  readonly user?: string | undefined
  /** Working directory; defaults to the container's. */
  readonly workingDir?: string | undefined
  /** Environment entries of the form `NAME=value`. */
  readonly env?: readonly string[] | undefined
  /** Cancels the command's request; the process keeps running if it already started. */
  readonly signal?: AbortSignal | undefined
}

/** Facts about a container read back from the Engine. */
export interface ContainerState {
  /** Engine container id. */
  readonly id: string
  /** Whether the container is running. */
  readonly running: boolean
  /** Labels set at creation. */
  readonly labels: Readonly<Record<string, string>>
  /** Epoch milliseconds of the latest start, or `undefined` when the container never started. */
  readonly startedAt: number | undefined
}

/** Names of the Engine objects labeled as owned by this provider's name prefix. */
export interface OwnedObjects {
  /** Container names. */
  readonly containers: readonly string[]
  /** Network names. */
  readonly networks: readonly string[]
  /** Volume names. */
  readonly volumes: readonly string[]
}

/** Bind mount an egress attachment adds to the container; the provider omits it with `dataStreams: admin-only`. */
export interface EgressMount {
  /** Absolute Host path. */
  readonly source: string
  /** Absolute in-container path. */
  readonly target: string
  /** Whether the mount is read-only inside the container. */
  readonly readOnly: boolean
}

/**
 * Loopback forward the container runs for an egress attachment. `'tcp'` copies a TCP stream on `127.0.0.1:<port>`
 * to a Unix stream socket; `'dns'` takes UDP datagrams on `127.0.0.1:<port>` and exchanges each with the Unix socket
 * as one two-byte-length-prefixed message (RFC 1035 section 4.2.2).
 */
export interface EgressRelay {
  /** Forward kind. */
  readonly kind: 'tcp' | 'dns'
  /** Loopback port inside the container. */
  readonly port: number
  /** Absolute in-container path of the Unix socket. */
  readonly socket: string
}

/** Inputs for attaching one environment's internal network to an egress gateway. */
export interface EgressRequest {
  /** Environment the network belongs to. */
  readonly environmentId: EnvironmentId
  /** Name of the environment's internal network. */
  readonly networkName: string
  /** Policy recorded in the environment's spec. */
  readonly policy: EgressPolicyRef
}

/** Container settings and teardown handle returned by an egress attachment. */
export interface EgressAttachment {
  /** Variables added to the container environment, for example proxy settings. */
  readonly env: Readonly<Record<string, string>>
  /** `host:ip` entries added to the container hosts file, for example `gateway.orsus.internal`. */
  readonly extraHosts: readonly string[]
  /** Bind mounts added to the container, for example the directory of the egress Unix sockets. */
  readonly mounts: readonly EgressMount[]
  /** Loopback forwards the container runs; the provider passes them to the relay, as its first process or as a tunnel exec. */
  readonly relays: readonly EgressRelay[]
  /**
   * Open the Host side of one relay connection, exactly as a connection to the route's Unix socket would arrive.
   * @param socket - in-container socket path of a relay; any other path is refused.
   * @returns a half-open-capable connection to the egress listener serving that route.
   * @throws EgressError `EGRESS_INPUT_INVALID` for an unknown path, `EGRESS_CLOSED` once the attachment was released.
   */
  connect(socket: string): Duplex
  /**
   * Detach the network from the gateway.
   * @returns resolution once the gateway no longer routes for the network.
   */
  release(): Promise<void>
}

/**
 * Egress gateway the provider attaches each environment network to. An environment whose network
 * posture is not `disabled` cannot be created or reconfigured without one.
 */
export interface EgressSeam {
  /**
   * Serve an environment's egress proxy, DNS forwarder, and credential gateway on Unix sockets in a directory the container mounts.
   * Called while the environment is created, its container is recreated or started, or the Host restarts, before the container runs.
   * @param request - environment, network, and policy.
   * @param signal - cancels the attachment.
   * @returns container settings, the relays to run inside the container, and a teardown handle the provider releases
   * on removal or disposal.
   * @throws EgressError `EGRESS_INPUT_INVALID` for an invalid request, `EGRESS_UPSTREAM_ERROR` when a socket cannot be
   * served, or `EGRESS_CLOSED`.
   */
  attach(request: EgressRequest, signal?: AbortSignal): Promise<EgressAttachment>
}

/** Persisted metadata encoded in `providerSnapshotRef` by {@link DockerEnvironmentProvider.snapshot}. */
export interface DockerSnapshotMetadata {
  /** Schema version of the serialized snapshot reference. */
  readonly version: 1
  /** Short snapshot identifier used in the committed tag and archive volume name. */
  readonly snapId: string
  /** Environment id this snapshot belongs to. */
  readonly environmentId: EnvironmentId
  /** Human-readable snapshot label. */
  readonly label: string
  /** Committed Docker image `repo:tag` reference. */
  readonly imageRef: string
  /** Committed Docker image digest/id returned by `POST /commit`. */
  readonly imageId: string
  /** Named Engine volume holding tar archives of the environment's persistent volumes (`<prefix>-snap-<envId>-<snapId>`). */
  readonly archiveVolume: string
  /** Persistent volumes archived into `archiveVolume` (including `/workspace` and `/workspace/.chromium-profile`). */
  readonly volumes: readonly {
    /** Logical volume name in the environment spec. */
    readonly name: string
    /** Engine volume name on the Docker daemon. */
    readonly engineVolume: string
    /** Mount path inside the container. */
    readonly mountPath: string
    /** Archive filename inside `archiveVolume`. */
    readonly archiveFile: string
  }[]
  /** Epoch milliseconds when the snapshot completed. */
  readonly createdAt: number
}

/**
 * Where the provider finds its {@link EgressSeam}: the seam itself, or a function read at every
 * attachment so a later mount, unmount, or reload of the `egress` service takes effect.
 */
export type EgressSource = EgressSeam | (() => EgressSeam | undefined)
