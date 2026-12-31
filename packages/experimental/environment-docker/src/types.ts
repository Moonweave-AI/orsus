/**
 * Types shared by the Docker-compatible environment provider: resolved settings, Host facts,
 * Engine API results, and the egress attachment seam.
 * @module @moonweaveai/orsus-experimental-environment-docker/types
 */

import type { WslEngineSpec } from './wsl-engine.ts'
import type { Duplex } from 'node:stream'
import type { EgressPolicyRef, EnvironmentId, EnvironmentProviderKind } from '@moonweaveai/orsus-experimental-environment'

/** Platforms the Engine can be asked to pull and run. */
export type DockerPlatform = 'linux/amd64' | 'linux/arm64'

/** Whether a rootful Engine daemon is acceptable. */
export type RootlessDaemonPolicy = 'any' | 'require'

/** Image acquisition policy. */
export type PullPolicy = 'missing' | 'never'

/** Resolved settings of the computer image and the engine Orsus starts. */
export interface ComputerSpec {
  /** Pin file of the release's computer image; `''` reads the Desktop runtime's own. */
  readonly imagePinFile: string
  /** Where downloaded image archives are kept. */
  readonly cacheDirectory: string
  /** Tries of one image download. */
  readonly downloadAttempts: number
  /** File remembering that the engine was set up, or waits for a restart. */
  readonly markerFile: string
  /** Socket of the Podman service Orsus starts on Linux. */
  readonly linuxSocket: string
  /** Time allowed for that service to answer. */
  readonly startTimeoutMs: number
}

/** How helper data streams (process, terminal, and PTC output) reach the Host. */
export type DataStreams = 'sockets' | 'admin-only'

/** Supported Docker-compatible local container runtime kinds. */
export type ContainerRuntimeKind =
  | 'docker-desktop'
  | 'colima'
  | 'orbstack'
  | 'podman-machine'
  | 'podman-rootless'
  | 'docker-engine'
  | 'docker-desktop-wsl2'
  | 'custom'

/** Where a resolved `socketPath` came from during configuration resolution. */
export type SocketPathSource = 'explicit-config' | 'docker-host-env' | 'auto'

/** Resource tier preset identifier for agent computers. */
export type ContainerSizePresetId = 'small' | 'medium' | 'large'

/** Validated resource configuration for one agent computer size preset. */
export interface ContainerSizePresetConfig {
  /** Virtual CPU count allocated to the container. */
  readonly cpus: number
  /** Memory allocation in MiB. */
  readonly memoryMiB: number
  /** Recommended disk allowance in GiB for Settings resource-cost display. */
  readonly diskGiB: number
}

/** Validated resource preset map for Small, Medium, and Large agent computers. */
export interface ContainerSizePresetsConfig {
  /** Small agent computer preset (default: 2 vCPU, 4 GiB RAM, 20 GiB disk). */
  readonly small: ContainerSizePresetConfig
  /** Medium agent computer preset (default: 4 vCPU, 8 GiB RAM, 40 GiB disk). */
  readonly medium: ContainerSizePresetConfig
  /** Large agent computer preset (default: 8 vCPU, 16 GiB RAM, 80 GiB disk). */
  readonly large: ContainerSizePresetConfig
}

/** Host facts read once at load so resolution never reads the process environment. */
export interface HostFacts {
  /** Value of `DOCKER_HOST`, or `undefined` when unset. */
  readonly dockerHost: string | undefined
  /** Home directory of the Host user; the default `socketRoot` lives under it. */
  readonly homeDir: string
  /** Operating system of the Host process; selects the default {@link DataStreams}. */
  readonly platform: NodeJS.Platform
  /** Optional `XDG_RUNTIME_DIR` value on Linux; used for rootless Podman and rootless Docker sockets. */
  readonly xdgRuntimeDir?: string | undefined
  /** Optional effective POSIX user id; used as fallback for `/run/user/<uid>/podman/podman.sock` on Linux. */
  readonly uid?: number | undefined
  /** Optional Host CPU architecture (for example `'arm64'` or `'x64'`); fallback when Engine info omits it. */
  readonly arch?: string | undefined
}

/** Validated settings of the provider; every field is explicit. */
export interface DockerSpec {
  /** Where the computer image and the engine Orsus starts itself keep their files. */
  readonly computer: ComputerSpec
  /** `dataStreams` was left empty, so an engine that cannot deliver Unix sockets switches it to `admin-only`. */
  readonly dataStreamsAuto: boolean
  /** The WSL2 base Orsus manages on Windows. */
  readonly wsl: WslEngineSpec
  /** Absolute path of the Engine Unix socket or Windows pipe, or `''` for dynamic socket auto-discovery on `probe()`. */
  readonly socketPath: string
  /** Origin of `socketPath`: explicit plugin config, `DOCKER_HOST` environment variable, or `'auto'` discovery. */
  readonly socketPathSource: SocketPathSource
  /** Ordered local container runtime kinds probed during auto-discovery. */
  readonly probeOrder: readonly ContainerRuntimeKind[]
  /** Deadline in milliseconds for probing one candidate Engine socket. */
  readonly probeTimeoutMs: number
  /** Additional validated Unix sockets or Windows named pipes probed when `'custom'` appears in `probeOrder`. */
  readonly customSockets: readonly string[]
  /** Validated Small, Medium, and Large agent computer resource presets. */
  readonly sizePresets: ContainerSizePresetsConfig
  /** Default agent computer size preset identifier. */
  readonly defaultSizePreset: ContainerSizePresetId
  /**
   * Optional fallback Docker bridge network used when `ctx.egress` is absent and network posture is `'balanced'`;
   * empty refuses missing egress.
   */
  readonly fallbackBridgeNetwork: string
  /** Engine API version prefix, for example `1.44`; empty negotiates the Engine's own newest version. */
  readonly apiVersion: string
  /** Prefix of container, network, and volume names and the `orsus.prefix` label. */
  readonly namePrefix: string
  /** Private IPv4 range in CIDR notation that the subnets of the internal networks are taken from. */
  readonly networkSubnetRange: string
  /** Prefix length of each internal network's subnet, from the range's own to 29. */
  readonly networkSubnetPrefix: number
  /** Subnets requested for one network before an Engine that keeps refusing them as overlapping ends the creation. */
  readonly networkSubnetAttempts: number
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
  /** Restarts of an egress relay whose exec ended before the environment stops until its next use. */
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
  /** Whether every environment gets writable named volumes for the agent's home and tool downloads. */
  readonly agentVolumes: boolean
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
  /** Milliseconds an unused Engine connection stays open for the next request. */
  readonly connectionIdleMs: number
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
  /** Target container architecture normalized to OCI form (for example `'arm64'` or `'amd64'`), or `undefined` when unreported. */
  readonly arch?: string | undefined
  /** Operating system banner reported by `/info`, when present. */
  readonly operatingSystem?: string | undefined
  /** Kernel version banner reported by `/info`, when present. */
  readonly kernelVersion?: string | undefined
  /** Whether the daemon runs without root. */
  readonly rootless: boolean
  /** Security options reported by `/info`. */
  readonly securityOptions: readonly string[]
  /** OCI runtime names the daemon can start containers with. */
  readonly runtimes: readonly string[]
  /** Host or VM CPU count reported by `/info` (`NCPU`), when positive. */
  readonly cpus?: number | undefined
  /** Host or VM total memory in bytes reported by `/info` (`MemTotal`), when positive. */
  readonly memoryBytes?: number | undefined
}

/** Where a candidate socket entry originated during container runtime probing. */
export type RuntimeCandidateSource = 'explicit-config' | 'docker-host-env' | 'probe-order' | 'custom-config'

/** One candidate Engine socket scheduled for probing. */
export interface RuntimeSocketCandidate {
  /** Expected runtime kind for this candidate slot. */
  readonly kind: ContainerRuntimeKind
  /** Absolute Unix socket path or Windows named pipe. */
  readonly socketPath: string
  /** Source that contributed this candidate. */
  readonly source: RuntimeCandidateSource
}

/** Probe outcome status for a single candidate container runtime socket. */
export type ProbedCandidateStatus = 'available' | 'missing' | 'unreachable' | 'timeout' | 'incompatible' | 'error'

/** Machine-readable failure codes explaining why a probed candidate did not become active. */
export type ContainerRuntimeFailureCode =
  | 'socket_missing'
  | 'socket_unreachable'
  | 'probe_timeout'
  | 'engine_api_too_old'
  | 'docker_engine_too_old'
  | 'rootless_required'
  | 'windows_containers'
  | 'runtime_class_missing'
  | 'data_streams_unsupported'
  | 'protocol_error'
  | 'api_error'

/** Trace entry for one candidate socket evaluated during container runtime detection. */
export interface ProbedRuntimeCandidate {
  /** Runtime kind associated with this candidate (refined from Engine metadata when reachable). */
  readonly kind: ContainerRuntimeKind
  /** Human-readable display name of the runtime kind. */
  readonly displayName: string
  /** Source that contributed this candidate socket. */
  readonly source: RuntimeCandidateSource
  /** Absolute Unix socket path or Windows named pipe checked. */
  readonly socketPath: string
  /** Outcome of probing this candidate. */
  readonly status: ProbedCandidateStatus
  /** Elapsed probe duration in milliseconds. */
  readonly durationMs: number
  /** Machine-readable failure reason when `status !== 'available'`. */
  readonly reasonCode?: ContainerRuntimeFailureCode | undefined
  /** Diagnostic message (free of Host paths) when `status !== 'available'`. */
  readonly reason?: string | undefined
}

/** Live metadata of the healthy local container runtime selected by detection. */
export interface DetectedContainerRuntime {
  /** Classified local container runtime kind. */
  readonly kind: ContainerRuntimeKind
  /** Human-readable runtime display name. */
  readonly displayName: string
  /** Active Engine Unix socket path or Windows named pipe. */
  readonly socketPath: string
  /** Engine product version reported by `/version`. */
  readonly engineVersion: string
  /** Engine API version reported by `/version`. */
  readonly apiVersion: string
  /** Target container architecture (for example `'arm64'`, `'amd64'`, or `'unknown'`). */
  readonly arch: string
  /** Whether the Engine daemon runs rootless. */
  readonly rootless: boolean
  /** Security options reported by `/info`. */
  readonly securityOptions: readonly string[]
  /** OCI runtimes registered on the Engine. */
  readonly runtimes: readonly string[]
  /** Operating system banner reported by `/info`, when present. */
  readonly operatingSystem?: string | undefined
  /** Host or VM CPU count reported by `/info`, when available. */
  readonly cpus?: number | undefined
  /** Host or VM total memory in bytes reported by `/info`, when available. */
  readonly memoryBytes?: number | undefined
}

/** Resource allocation and UI localization metadata for one agent computer size preset. */
export interface ContainerSizePresetMetadata {
  /** Preset identifier (`'small' | 'medium' | 'large'`). */
  readonly id: ContainerSizePresetId
  /** Localization key for the preset title. */
  readonly labelKey: string
  /** Localization key for the preset description. */
  readonly descriptionKey: string
  /** Whether this preset is the configured default. */
  readonly isDefault: boolean
  /** Virtual CPU count. */
  readonly cpus: number
  /** Memory allocation in MiB. */
  readonly memoryMiB: number
  /** Memory allocation in bytes. */
  readonly memoryBytes: number
  /** Recommended disk allowance in GiB. */
  readonly diskGiB: number
  /** Whether the currently detected runtime has sufficient CPU and memory for this preset, when capacity is known. */
  readonly fitsDetectedRuntime?: boolean | undefined
}

/** Supported Host OS family for container runtime install guidance. */
export type OnboardingPlatform = 'darwin' | 'win32' | 'linux' | 'other'

/** One structured per-OS container runtime installation option. */
export interface ContainerRuntimeInstallOption {
  /** Stable option identifier (for example `'darwin-docker-desktop'`, `'darwin-colima'`). */
  readonly id: string
  /** Container runtime kind installed by this option. */
  readonly kind: ContainerRuntimeKind
  /** Product display name (for example `'Docker Desktop'`, `'Colima'`). */
  readonly displayName: string
  /** Whether this option is the primary recommendation for the platform. */
  readonly recommended: boolean
  /** Localization key for the option's summary copy. */
  readonly summaryKey: string
  /** Official download or installation documentation URL. */
  readonly installUrl: string
  /** Optional terminal installation commands. */
  readonly installCommands: readonly string[]
  /** Optional terminal start commands after installation. */
  readonly startCommands: readonly string[]
  /** Ordered localization keys for step-by-step setup guidance. */
  readonly stepKeys: readonly string[]
}

/** Structured per-OS installation and remediation guidance when no local container runtime answers. */
export interface ContainerRuntimeOnboarding {
  /** Host platform family. */
  readonly platform: OnboardingPlatform
  /** Localization key explaining why the dock `+` button or Settings toggle is disabled. */
  readonly disabledReasonKey: string
  /** Localization key for the onboarding panel title. */
  readonly titleKey: string
  /** Localization key for the onboarding panel summary. */
  readonly summaryKey: string
  /** Localization key for the re-probe button. */
  readonly retryActionKey: string
  /** Ordered localization keys for troubleshooting and remediation guidance. */
  readonly remediationKeys: readonly string[]
  /** Per-OS container runtime installation options. */
  readonly options: readonly ContainerRuntimeInstallOption[]
  /** Configured size presets metadata showing real CPU, memory, and disk allocations. */
  readonly sizePresets: readonly ContainerSizePresetMetadata[]
  /** Configured default size preset identifier. */
  readonly defaultSizePreset: ContainerSizePresetId
}

/** Structured result of probing local Docker-compatible container runtime sockets. */
export type ContainerRuntimeDetectionResult =
  | {
    readonly status: 'available'
    readonly runtime: DetectedContainerRuntime
    readonly checked: readonly ProbedRuntimeCandidate[]
    readonly sizePresets: readonly ContainerSizePresetMetadata[]
    readonly defaultSizePreset: ContainerSizePresetId
    readonly probedAt: number
  }
  | {
    readonly status: 'unavailable'
    readonly errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE'
    readonly checked: readonly ProbedRuntimeCandidate[]
    readonly onboarding: ContainerRuntimeOnboarding
    readonly probedAt: number
  }

/** Delivery category for non-Docker environment providers registered on `ctx.environments`. */
export type AlternativeProviderCategory = 'remote-ssh' | 'local-vm' | 'cloud' | 'host' | 'other'

/** Summary of another provider registered with `ctx.environments` alongside local containers. */
export interface RegisteredProviderSummary {
  /** Provider kind registered with `ctx.environments`. */
  readonly kind: EnvironmentProviderKind
  /** High-level delivery category. */
  readonly category: AlternativeProviderCategory
  /** `true` when this entry is the same-world `host` provider, which is never a silent container fallback. */
  readonly isHost: boolean
}

/**
 * Combined read-only status snapshot exposed to Settings › Agents' computers and the dock `+` control.
 * Clearly separates local container runtime availability from other registered environment providers.
 */
export interface ContainerRuntimeStatusSnapshot {
  /** A local managed engine can start on explicit request. */
  readonly canBootstrapLocalContainer?: boolean
  /** Local Docker-compatible container runtime detection result. */
  readonly localContainer: ContainerRuntimeDetectionResult
  /** Convenience flag equal to `localContainer.status === 'available'`. */
  readonly canProvisionLocalContainer: boolean
  /** Other environment providers registered on `ctx.environments` (excluding `'docker'`). */
  readonly otherProviders: readonly RegisteredProviderSummary[]
  /** Whether at least one non-host alternative provider (for example SSH, Apple container, or cloud) is registered. */
  readonly hasAlternativeIsolatedProvider: boolean
  /** Configured size presets metadata with capacity fit against `localContainer.runtime` when available. */
  readonly sizePresets: readonly ContainerSizePresetMetadata[]
  /** Configured default size preset identifier. */
  readonly defaultSizePreset: ContainerSizePresetId
  /** Configured auto-discovery probe order. */
  readonly probeOrder: readonly ContainerRuntimeKind[]
  /** Configured per-socket probe timeout in milliseconds. */
  readonly probeTimeoutMs: number
  /** Whether an explicit `socketPath` or `DOCKER_HOST` override is active instead of auto-discovery. */
  readonly hasExplicitSocketOverride: boolean
  /** Progress or failure of setting up the managed engine. */
  readonly setup?: ContainerRuntimeSetup
}

/** Narrow read-only remote facade suitable for Settings and dock controllers without touching sockets in renderers. */
export interface ContainerRuntimeRemote {
  /**
   * Read the current container runtime status snapshot (running an initial live probe if none has completed yet).
   * @param signal - cancels an initial cold probe.
   * @returns structured {@link ContainerRuntimeStatusSnapshot}.
   */
  status(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot>
  /**
   * Trigger a live re-probe of all candidate container runtime sockets and return the updated snapshot.
   * @param signal - cancels the live re-probe.
   * @returns freshly probed {@link ContainerRuntimeStatusSnapshot}.
   */
  reprobe(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot>
  /**
   * Return structured per-OS onboarding guidance and size presets without socket I/O.
   * @param platform - optional target OS platform override; defaults to the Host platform.
   * @returns structured {@link ContainerRuntimeOnboarding}.
   */
  onboarding(platform?: NodeJS.Platform): ContainerRuntimeOnboarding
}

/** Host Cordis service (`ctx.containerRuntime`) owning container runtime detection, onboarding data, and size presets. */
export interface ContainerRuntimeService {
  /**
   * Probe container runtime sockets in configured order and update the service's cached detection result.
   * @param signal - cancels the live probe.
   * @returns structured {@link ContainerRuntimeDetectionResult}.
   */
  detect(signal?: AbortSignal): Promise<ContainerRuntimeDetectionResult>
  /**
   * Return the latest status snapshot, performing a single-flight initial probe if none has completed yet.
   * @param signal - cancels an initial cold probe.
   * @returns structured {@link ContainerRuntimeStatusSnapshot}.
   */
  getStatus(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot>
  /**
   * Force a live re-probe of container runtime sockets and return the refreshed status snapshot.
   * @param signal - cancels the live re-probe.
   * @returns freshly probed {@link ContainerRuntimeStatusSnapshot}.
   */
  reprobe(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot>
  /**
   * Synchronously read the latest cached detection result without performing I/O.
   * @returns cached {@link ContainerRuntimeDetectionResult}, or `undefined` before the first probe completes.
   */
  peekLastDetection(): ContainerRuntimeDetectionResult | undefined
  /**
   * Return structured per-OS onboarding guidance and configured size presets without probing sockets.
   * @param platform - optional target OS platform override; defaults to the Host platform.
   * @returns structured {@link ContainerRuntimeOnboarding}.
   */
  getOnboarding(platform?: NodeJS.Platform): ContainerRuntimeOnboarding
  /**
   * Return configured agent computer size presets with capacity fit against the last detected runtime when known.
   * @returns ordered {@link ContainerSizePresetMetadata} list.
   */
  getSizePresets(): readonly ContainerSizePresetMetadata[]
  /**
   * Choose the registry that missing images are pulled from. Images stay pinned by digest, so a mirror cannot change their content.
   * @param mirror - registry host with optional port and path, written with or without `https://`; blank pulls from each image's own registry.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the value is not a registry address.
   */
  useRegistryMirror(mirror: string): void
  /**
   * Set up the engine Orsus manages itself and start it, at the person's explicit request. Absent where no
   * managed engine exists. May start an installer that asks for consent.
   * @param signal - cancels the setup.
   * @throws EnvironmentError when a step fails.
   */
  bootstrap?(signal: AbortSignal): Promise<void>
}

/** A step of setting up the managed engine. */
export type ContainerRuntimeSetupStage =
  'check' | 'install-wsl' | 'restart-required' | 'enable-virtualization' | 'create-distribution' | 'install-engine'
  | 'install-linux-engine' | 'start-engine' | 'download-image' | 'import-image' | 'no-image'

/** A failure of the managed engine's setup that has its own explanation. */
export type ContainerRuntimeSetupProblem =
  'wsl-missing' | 'wsl-declined' | 'wsl-install' | 'virtualization' | 'distribution-create' | 'distribution-broken'
  | 'proxy-unreachable' | 'engine-install' | 'engine-start' | 'image-download' | 'setup-stalled'

/** The setup step in progress, or the one that failed. */
export interface ContainerRuntimeSetup {
  /** Step. */
  readonly stage: ContainerRuntimeSetupStage
  /** The step failed; setting up again continues from it. */
  readonly failed?: boolean
  /** Share of a download done, 0 to 100. */
  readonly percent?: number
  /** Why the step failed, for the settings page to explain. */
  readonly problem?: ContainerRuntimeSetupProblem
  /** What the failed program or check reported. */
  readonly detail?: string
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
