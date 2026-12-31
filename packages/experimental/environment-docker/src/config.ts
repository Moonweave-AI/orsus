/**
 * Deployment configuration of the Docker-compatible environment provider: schema and load-time
 * resolution into explicit settings.
 * @module @moonweaveai/orsus-experimental-environment-docker/config
 */

import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { volumeMountPathProblem } from '@moonweaveai/orsus-experimental-environment'
import { EXEC_STDIO_GUEST_SOCKET_DIRECTORY } from '@moonweaveai/orsus-remote-helper'
import z from '@moonweaveai/schemastery'
import { formatIpv4Block, parseIpv4Block } from './network-subnets.ts'
import { socketRootLengthProblem } from './socket-directory.ts'
import { FRAME_MAX_PAYLOAD_BYTES } from './tunnel-frames.ts'
import { WSL_ENGINE_PIPE } from './wsl-engine.ts'
import type {
  ContainerRuntimeKind,
  ContainerSizePresetConfig,
  ContainerSizePresetId,
  ContainerSizePresetsConfig,
  DataStreams,
  DockerPlatform,
  DockerSpec,
  HostFacts,
  PullPolicy,
  RootlessDaemonPolicy,
  SocketPathSource,
} from './types.ts'

/** Newest timer delay Node accepts, in milliseconds. */
const MAX_TIMER_MS = 2_147_483_647

/** Oldest Engine API minor version the provider's request bodies require (`1.41`). */
export const MIN_API_MINOR = 41

/** Canonical list of supported Docker-compatible container runtime kinds. */
export const CONTAINER_RUNTIME_KINDS: readonly ContainerRuntimeKind[] = Object.freeze([
  'docker-desktop',
  'colima',
  'orbstack',
  'podman-machine',
  'podman-rootless',
  'docker-engine',
  'docker-desktop-wsl2',
  'custom',
])

/** Default auto-discovery probe order across local Docker-compatible runtimes (open/rootless engines first; Docker Desktop last as BYO). */
export const DEFAULT_PROBE_ORDER: readonly ContainerRuntimeKind[] = Object.freeze([
  'podman-rootless',
  'podman-machine',
  'docker-engine',
  'colima',
  'orbstack',
  'docker-desktop',
  'docker-desktop-wsl2',
])

/** Default per-socket Engine API probe deadline in milliseconds. */
export const DEFAULT_PROBE_TIMEOUT_MS = 2000

/** Canonical agent computer size preset identifiers in ascending order. */
export const CONTAINER_SIZE_PRESET_IDS: readonly ContainerSizePresetId[] = Object.freeze(['small', 'medium', 'large'])

/** Default agent computer size preset identifier. */
export const DEFAULT_SIZE_PRESET_ID: ContainerSizePresetId = 'medium'

/** Default resource allocations for Small, Medium, and Large agent computers. */
export const DEFAULT_SIZE_PRESETS: ContainerSizePresetsConfig = Object.freeze({
  small: Object.freeze({ cpus: 2, memoryMiB: 4096, diskGiB: 20 }),
  medium: Object.freeze({ cpus: 4, memoryMiB: 8192, diskGiB: 40 }),
  large: Object.freeze({ cpus: 8, memoryMiB: 16384, diskGiB: 80 }),
})

/** Private IPv4 blocks a subnet range must lie in. */
const PRIVATE_RANGES: readonly string[] = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']

/** Longest subnet prefix: a `/29` holds the bridge gateway and the environment's container. */
const MAX_SUBNET_PREFIX = 29

/** Deployment configuration of `@moonweaveai/orsus-experimental-environment-docker`. */
export interface Config {
  /**
   * Engine Unix socket or Windows named pipe; empty or `'auto'` reads `DOCKER_HOST` when set,
   * otherwise initializes cleanly and dynamically probes candidate socket paths in `probeOrder` on `probe()`.
   */
  socketPath: string
  /** Ordered local container runtime kinds probed during auto-discovery (`socketPath: ''` or `'auto'`). */
  probeOrder: ContainerRuntimeKind[]
  /** Deadline in milliseconds for probing each candidate Engine socket during runtime detection. */
  probeTimeoutMs: number
  /** Additional Unix sockets or Windows named pipes probed when `'custom'` is listed in `probeOrder`. */
  customSockets: string[]
  /** Resource presets (`small`, `medium`, `large`) surfaced to Settings and mapped to environment resource quotas. */
  sizePresets: ContainerSizePresetsConfig
  /** Default agent computer size preset identifier (`'small' | 'medium' | 'large'`). */
  defaultSizePreset: ContainerSizePresetId
  /**
   * Optional Docker bridge network (for example `'bridge'`) used as an explicit fallback when
   * `ctx.egress` is not mounted and network posture is `'balanced'`. Empty (default) refuses
   * non-disabled postures without `ctx.egress`. `'strict'` posture always requires `ctx.egress`.
   */
  fallbackBridgeNetwork: string
  /** Engine API version prefix, `1.41` or newer; empty negotiates the Engine's own newest version from `/version`. */
  apiVersion: string
  /** Prefix of container, network, and volume names. */
  namePrefix: string
  /**
   * Private IPv4 range in CIDR notation that the subnets of the per-environment internal networks are taken from. The
   * default lies outside the Docker default address pools.
   */
  networkSubnetRange: string
  /** Prefix length of each internal network's subnet, from the range's own to 29; the default range holds 4096 `/28` subnets. */
  networkSubnetPrefix: number
  /** Subnets requested for one network before an Engine that keeps refusing them as overlapping ends the creation. */
  networkSubnetAttempts: number
  /**
   * How helper data streams reach the Host. `sockets` bind-mounts an owner-only Host directory and dials Unix
   * sockets in it, which needs an Engine on the Host's own kernel (Linux). `admin-only` mounts no Host directory:
   * each stream runs through an Engine exec of the in-image helper's `stream-bridge` mode, so it works where
   * bind-mounted Unix sockets do not reach the Host (Colima, Docker Desktop, OrbStack, rootless Engines, Windows).
   * Empty selects `sockets` on Linux and `admin-only` elsewhere.
   */
  dataStreams: DataStreams | ''
  /**
   * Host directory for per-environment helper socket directories in `sockets` mode; empty uses
   * `<home>/.orsus/environment-sockets`, which load creates with its missing parents as `0700`. An explicit path
   * must be absolute, owner-only (`0700`) when it exists, have an existing parent, and be short enough that the
   * longest helper socket path stays under the Unix limit (107 bytes on Linux, 103 on macOS); a VM Engine must share it.
   */
  socketRoot: string
  /**
   * Command that starts the in-image egress relay; the relay routes are appended as arguments. With `dataStreams: sockets` it
   * is the container's first process and reaches the Host's egress sockets through a bind mount. With `admin-only` it runs
   * in an Engine exec with `--tunnel --max-streams=<n> --window=<bytes>` before the routes and reaches the Host through
   * the exec's stdio.
   */
  relayCommand: string[]
  /** Maximum concurrent connections of one environment's egress tunnel (`admin-only` only); further connections are reset. */
  egressTunnelMaxStreams: number
  /** Bytes of data each side may have outstanding per tunnel connection (`admin-only` only); at least 16384. */
  egressTunnelWindowBytes: number
  /**
   * Quick restarts of an egress relay whose exec ended, one per `egressTunnelRestartDelayMs`; also the retries of its
   * first start. When all fail, the environment stops until its next use starts it again.
   */
  egressTunnelRestarts: number
  /** Pause in milliseconds before each egress relay restart. */
  egressTunnelRestartDelayMs: number
  /** Non-root user (and optional group) the helper and tools run as. */
  user: string
  /** In-container workspace path. */
  workspacePath: string
  /**
   * Mount a named volume of the environment at `workspaceVolumePath` so the workspace is writable over the read-only
   * root; a request volume for that path replaces it. The volume lives with the environment: kept on suspend,
   * removed when the environment is destroyed without keeping its volumes.
   */
  workspaceVolume: boolean
  /** In-container mount path of the default workspace volume. */
  workspaceVolumePath: string
  /**
   * Mount named volumes of the environment at the computer images' `/home/agent` and `/cache`, so programs keep their
   * settings and downloads over the read-only root. A specification volume for one of these paths replaces it.
   * @default true
   */
  agentVolumes: boolean
  /** In-image helper path. */
  helperPath: string
  /** In-image helper SHA-256 file path. */
  helperIntegrityPath: string
  /**
   * `admin-only` only: in-image Node executable that runs the built-in stream bridge; empty runs the helper's own
   * `stream-bridge` mode, whose startup is far slower.
   */
  bridgeRuntime: string
  /**
   * `admin-only` only: milliseconds a stream bridge waits for the helper to close its socket after the Host ends an
   * input or control stream. After a stream closes, the Host waits up to twice this for the bridge exec to stop.
   */
  streamLingerMs: number
  /** `require` refuses rootful daemons at probe time. */
  rootlessDaemon: RootlessDaemonPolicy
  /** OCI runtime such as `runsc` or `kata`; empty selects the Engine default. */
  runtimeClass: string
  /** Pull and run platform; empty selects the Engine's own. */
  platform: DockerPlatform | ''
  /** `missing` pulls absent images; `never` fails instead. */
  pull: PullPolicy
  /** Device driver for GPU requests. */
  gpuDriver: string
  /** Device capabilities requested next to `gpu` (`compute`, `utility`, `video`, and so on); empty keeps the driver's defaults. */
  gpuCapabilities: string[]
  /** Maximum processes per container. Defaults to 768. */
  pidsLimit: number
  /**
   * Optional container writable-layer disk quota in bytes (`0` disables quotas); applied only when
   * the Engine storage driver supports it.
   */
  storageLimitBytes: number
  /** Writable tmpfs paths over the read-only root. */
  tmpfs: string[]
  /** Size of each tmpfs in MiB. */
  tmpfsSizeMiB: number
  /** Deadline of one Engine API request in milliseconds. */
  requestTimeoutMs: number
  /** Milliseconds an unused Engine connection stays open for the next request. */
  connectionIdleMs: number
  /** Deadline of one image pull in milliseconds. */
  pullTimeoutMs: number
  /** Pin file of the release's computer image; empty reads the Desktop runtime's own `computer-image.json`. */
  computerImagePin: string
  /** Directory of downloaded computer images and of the engine's state; empty is `<home>/.orsus/computer`. */
  computerDirectory: string
  /** Tries of one computer image download, each resuming where the last stopped. */
  imageDownloadAttempts: number
  /** Time the container engine Orsus starts gets to answer: the rootless Podman service on Linux, Docker in WSL2 on Windows. */
  engineStartTimeoutMs: number
  /** Windows: name of the WSL2 distribution Orsus creates for agent computers. */
  wslDistribution: string
  /** Windows: distribution downloaded under that name. */
  wslSource: string
  /** Windows: longest time a setup step may make no progress; a download that keeps printing has no limit. */
  wslSetupTimeoutMs: number
  /** Seconds a container gets to stop before it is killed. */
  stopTimeoutSeconds: number
  /** Maximum JSON payload bytes per helper frame. */
  maxFrameBytes: number
  /** Maximum concurrent ordinary helper requests. */
  maxPending: number
  /** Helper lease in milliseconds. */
  leaseMs: number
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const runtimeKindSchema: z<ContainerRuntimeKind> = z.union([
  z.const('docker-desktop'),
  z.const('colima'),
  z.const('orbstack'),
  z.const('podman-machine'),
  z.const('podman-rootless'),
  z.const('docker-engine'),
  z.const('docker-desktop-wsl2'),
  z.const('custom'),
])

const sizePresetIdSchema: z<ContainerSizePresetId> = z.union([
  z.const('small'),
  z.const('medium'),
  z.const('large'),
])

function sizePresetSchema(defaults: ContainerSizePresetConfig): z<ContainerSizePresetConfig> {
  return z.object({
    cpus: z.number().default(defaults.cpus),
    memoryMiB: z.number().step(1).default(defaults.memoryMiB),
    diskGiB: z.number().step(1).default(defaults.diskGiB),
  }).default({ ...defaults })
}

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  socketPath: z.string().default(''),
  probeOrder: z.array(runtimeKindSchema).default([...DEFAULT_PROBE_ORDER]),
  probeTimeoutMs: z.number().step(1).default(DEFAULT_PROBE_TIMEOUT_MS),
  customSockets: z.array(z.string()).default([]),
  sizePresets: z.object({
    small: sizePresetSchema(DEFAULT_SIZE_PRESETS.small),
    medium: sizePresetSchema(DEFAULT_SIZE_PRESETS.medium),
    large: sizePresetSchema(DEFAULT_SIZE_PRESETS.large),
  }).default({
    small: { ...DEFAULT_SIZE_PRESETS.small },
    medium: { ...DEFAULT_SIZE_PRESETS.medium },
    large: { ...DEFAULT_SIZE_PRESETS.large },
  }),
  defaultSizePreset: sizePresetIdSchema.default(DEFAULT_SIZE_PRESET_ID),
  fallbackBridgeNetwork: z.string().default(''),
  apiVersion: z.string().default(''),
  namePrefix: z.string().default('orsus'),
  networkSubnetRange: z.string().default('10.213.0.0/16'),
  networkSubnetPrefix: z.number().step(1).default(28),
  networkSubnetAttempts: z.number().step(1).default(16),
  dataStreams: z.union([z.const(''), z.const('sockets'), z.const('admin-only')]).default(''),
  socketRoot: z.string().default(''),
  relayCommand: z.array(z.string()).default(['node', '/opt/orsus/egress-relay.mjs']),
  egressTunnelMaxStreams: z.number().step(1).default(64),
  egressTunnelWindowBytes: z.number().step(1).default(64 * 1024),
  egressTunnelRestarts: z.number().step(1).default(3),
  egressTunnelRestartDelayMs: z.number().step(1).default(1000),
  user: z.string().default('1000:1000'),
  workspacePath: z.string().default('/workspace'),
  workspaceVolume: z.boolean().default(true),
  workspaceVolumePath: z.string().default('/workspace'),
  agentVolumes: z.boolean().default(true),
  helperPath: z.string().default('/opt/orsus/helper'),
  helperIntegrityPath: z.string().default('/opt/orsus/helper.sha256'),
  bridgeRuntime: z.string().default('node'),
  streamLingerMs: z.number().step(1).default(3000),
  rootlessDaemon: z.union([z.const('any'), z.const('require')]).default('any'),
  runtimeClass: z.string().default(''),
  platform: z.union([z.const(''), z.const('linux/amd64'), z.const('linux/arm64')]).default(''),
  pull: z.union([z.const('missing'), z.const('never')]).default('missing'),
  gpuDriver: z.string().default('nvidia'),
  gpuCapabilities: z.array(z.string()).default([]),
  pidsLimit: z.number().step(1).default(768),
  storageLimitBytes: z.number().step(1).min(0).default(0),
  tmpfs: z.array(z.string()).default(['/tmp', '/var/tmp']),
  tmpfsSizeMiB: z.number().step(1).default(256),
  requestTimeoutMs: z.number().step(1).default(30_000),
  connectionIdleMs: z.number().step(1).default(60_000),
  pullTimeoutMs: z.number().step(1).default(600_000),
  computerImagePin: z.string().default(''),
  computerDirectory: z.string().default(''),
  imageDownloadAttempts: z.number().step(1).default(5),
  engineStartTimeoutMs: z.number().step(1).default(60_000),
  wslDistribution: z.string().default('orsus-computer'),
  wslSource: z.string().default('Ubuntu-24.04'),
  wslSetupTimeoutMs: z.number().step(1).default(1_800_000),
  stopTimeoutSeconds: z.number().step(1).default(10),
  maxFrameBytes: z.number().step(1).default(4 * 1024 * 1024),
  maxPending: z.number().step(1).default(32),
  leaseMs: z.number().step(1).default(60_000),
})

/** Every key of {@link Config}; a test keeps it equal to the schema. */
export const CONFIG_KEYS: readonly string[] = [
  'socketPath',
  'probeOrder',
  'probeTimeoutMs',
  'customSockets',
  'sizePresets',
  'defaultSizePreset',
  'fallbackBridgeNetwork',
  'apiVersion',
  'namePrefix',
  'networkSubnetRange',
  'networkSubnetPrefix',
  'networkSubnetAttempts',
  'dataStreams',
  'socketRoot',
  'relayCommand',
  'egressTunnelMaxStreams',
  'egressTunnelWindowBytes',
  'egressTunnelRestarts',
  'egressTunnelRestartDelayMs',
  'user',
  'workspacePath',
  'workspaceVolume',
  'workspaceVolumePath',
  'agentVolumes',
  'helperPath',
  'helperIntegrityPath',
  'bridgeRuntime',
  'streamLingerMs',
  'rootlessDaemon',
  'runtimeClass',
  'platform',
  'pull',
  'gpuDriver',
  'gpuCapabilities',
  'pidsLimit',
  'storageLimitBytes',
  'tmpfs',
  'tmpfsSizeMiB',
  'requestTimeoutMs',
  'connectionIdleMs',
  'pullTimeoutMs',
  'computerImagePin',
  'computerDirectory',
  'imageDownloadAttempts',
  'engineStartTimeoutMs',
  'wslDistribution',
  'wslSource',
  'wslSetupTimeoutMs',
  'stopTimeoutSeconds',
  'maxFrameBytes',
  'maxPending',
  'leaseMs',
]

const NAME_PREFIX = /^[a-z0-9][a-z0-9_.-]{0,31}$/
const API_VERSION = /^1\.(\d{2,3})$/
const USER_PART = '(?:[0-9]+|[a-z_][a-z0-9_-]*)'
const USER = new RegExp(`^${USER_PART}(?::${USER_PART})?$`)
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

function fail(message: string): never {
  throw new Error(`environment-docker: ${message}`)
}

function integer(field: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) fail(`\`${field}\` must be an integer from ${min} to ${max}`)
  return value
}

function absolutePath(field: string, value: string): string {
  if (!value.startsWith('/') || value.includes('\0')) fail(`\`${field}\` must be an absolute path`)
  return value
}

function inImagePath(field: string, value: string): string {
  const problem = volumeMountPathProblem(value)
  if (problem !== undefined) fail(`\`${field}\` ${problem}`)
  return value
}

/** Validates an in-image file path; the helper lives in the reserved directory that volume mounts may not use. */
function imageFilePath(field: string, value: string): string {
  const normalized = value.startsWith('/') && !value.includes('\0') && !value.includes('//') && !value.endsWith('/')
    && !value.split('/').some(part => part === '.' || part === '..')
  if (!normalized) fail(`\`${field}\` must be a normalized absolute path`)
  if (value.startsWith(`${EXEC_STDIO_GUEST_SOCKET_DIRECTORY}/`)) fail(`\`${field}\` must not be inside ${EXEC_STDIO_GUEST_SOCKET_DIRECTORY}`)
  return value
}

/** Validates the bridge runtime: a bare program name resolved on the image's PATH, or an absolute normalized path. */
function bridgeRuntimeOf(value: string): string {
  return TOKEN.test(value) ? value : imageFilePath('bridgeRuntime', value)
}

const WINDOWS_PIPE = /^\\\\[.?]\\pipe\\[^\\/\0]+$/u

/**
 * Normalize and validate a Unix socket path or Windows named pipe specifier.
 * @param field - configuration field name used in error messages.
 * @param raw - raw socket path or URI (`unix://...`, `npipe://...`, absolute POSIX path, or `\\.\pipe\...`).
 * @returns normalized Unix socket path or Windows named pipe.
 * @throws Error naming `field` when `raw` is empty, relative, or uses an unsupported scheme.
 */
export function normalizeDockerSocketPath(field: string, raw: string): string {
  if (raw === '') fail(`\`${field}\` must not be empty`)
  if (raw.startsWith('npipe://')) return normalizeDockerSocketPath(field, raw.slice('npipe://'.length).replaceAll('/', '\\'))
  if (WINDOWS_PIPE.test(raw)) return raw
  if (raw.startsWith('unix://')) return absolutePath(field, raw.slice('unix://'.length))
  if (raw.includes('://')) fail('only Unix sockets and Windows named pipes are supported; `socketPath` and `DOCKER_HOST` must be `unix://<absolute path>`, `npipe:////./pipe/<name>`, or an absolute path')
  return absolutePath(field, raw)
}

function resolveSocketPath(configured: string, host: HostFacts): { readonly socketPath: string; readonly source: SocketPathSource } {
  if (configured === 'auto') return { socketPath: '', source: 'auto' }
  if (configured !== '') return { socketPath: normalizeDockerSocketPath('socketPath', configured), source: 'explicit-config' }
  if (host.dockerHost !== undefined && host.dockerHost !== '') {
    return { socketPath: normalizeDockerSocketPath('socketPath', host.dockerHost), source: 'docker-host-env' }
  }
  return { socketPath: '', source: 'auto' }
}

function resolveProbeOrder(value: readonly ContainerRuntimeKind[]): readonly ContainerRuntimeKind[] {
  if (value.length === 0) fail('`probeOrder` must list at least one container runtime kind')
  const seen = new Set<ContainerRuntimeKind>()
  for (const kind of value) {
    if (!CONTAINER_RUNTIME_KINDS.includes(kind)) {
      fail(`\`probeOrder\` contains unsupported runtime kind "${kind}"`)
    }
    if (seen.has(kind)) fail(`\`probeOrder\` repeats runtime kind "${kind}"`)
    seen.add(kind)
  }
  return Object.freeze([...value])
}

function resolveCustomSockets(
  sockets: readonly string[],
  probeOrder: readonly ContainerRuntimeKind[],
): readonly string[] {
  if (sockets.length === 0) return Object.freeze([])
  if (!probeOrder.includes('custom')) {
    fail('`customSockets` requires `"custom"` in `probeOrder`')
  }
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const raw of sockets) {
    const path = normalizeDockerSocketPath('customSockets', raw)
    if (seen.has(path)) fail(`\`customSockets\` repeats socket "${path}"`)
    seen.add(path)
    normalized.push(path)
  }
  return Object.freeze(normalized)
}

const SIZE_PRESET_FIELD_KEYS: readonly string[] = ['cpus', 'memoryMiB', 'diskGiB']

function resolveSizePreset(id: ContainerSizePresetId, value: ContainerSizePresetConfig): ContainerSizePresetConfig {
  const unknownField = Object.keys(value).find(key => !SIZE_PRESET_FIELD_KEYS.includes(key))
  if (unknownField !== undefined) fail(`unknown config key "sizePresets.${id}.${unknownField}"`)
  if (!Number.isFinite(value.cpus) || value.cpus < 0.5 || value.cpus > 256) {
    fail(`\`sizePresets.${id}.cpus\` must be a finite number from 0.5 to 256`)
  }
  return Object.freeze({
    cpus: value.cpus,
    memoryMiB: integer(`sizePresets.${id}.memoryMiB`, value.memoryMiB, 256, 1_048_576),
    diskGiB: integer(`sizePresets.${id}.diskGiB`, value.diskGiB, 1, 16_384),
  })
}

function resolveSizePresets(value: ContainerSizePresetsConfig): ContainerSizePresetsConfig {
  const unknownPreset = Object.keys(value).find(key => !CONTAINER_SIZE_PRESET_IDS.includes(key as ContainerSizePresetId))
  if (unknownPreset !== undefined) fail(`unknown config key "sizePresets.${unknownPreset}"`)
  return Object.freeze({
    small: resolveSizePreset('small', value.small),
    medium: resolveSizePreset('medium', value.medium),
    large: resolveSizePreset('large', value.large),
  })
}

function resolveDefaultSizePreset(value: ContainerSizePresetId): ContainerSizePresetId {
  if (!CONTAINER_SIZE_PRESET_IDS.includes(value)) {
    fail(`\`defaultSizePreset\` must be one of ${CONTAINER_SIZE_PRESET_IDS.join(', ')}`)
  }
  return value
}

/** Root of a Host path: `socketRoot` must be absolute for the Host's own path syntax and never a filesystem root. */
function hostAbsolutePath(hostPath: typeof posix, field: string, value: string): string {
  if (!hostPath.isAbsolute(value) || value.includes('\0')) fail(`\`${field}\` must be an absolute path`)
  const normalized = hostPath.resolve(value)
  if (normalized === hostPath.parse(normalized).root) fail(`\`${field}\` must not be a filesystem root`)
  return normalized
}

function resolveRelayCommand(value: readonly string[]): readonly string[] {
  if (value.length === 0 || value.some(part => part === '' || part.includes('\0'))) fail('`relayCommand` must list a program and its arguments, each non-empty')
  return Object.freeze([...value])
}

function resolveGpuCapabilities(value: readonly string[]): readonly string[] {
  if (value.some(capability => !TOKEN.test(capability))) fail('`gpuCapabilities` entries must be plain capability names')
  if (value.includes('gpu')) fail('`gpuCapabilities` must not list `gpu`; every GPU request already carries it')
  if (new Set(value).size !== value.length) fail('`gpuCapabilities` repeats a capability')
  return Object.freeze([...value])
}

function resolveSubnetRange(value: string): { readonly range: string; readonly prefix: number } {
  const block = parseIpv4Block(value)
  if (block === undefined || formatIpv4Block(block) !== value) {
    fail('`networkSubnetRange` must be an IPv4 CIDR block starting at its own network address, such as 10.213.0.0/16')
  }
  const isPrivate = PRIVATE_RANGES.some((text) => {
    const outer = parseIpv4Block(text)
    return outer !== undefined && block.first >= outer.first && block.last <= outer.last
  })
  if (!isPrivate) fail(`\`networkSubnetRange\` must lie inside ${PRIVATE_RANGES.join(', ')}`)
  if (block.prefix > MAX_SUBNET_PREFIX) fail(`\`networkSubnetRange\` must be /${MAX_SUBNET_PREFIX} or wider`)
  return { range: value, prefix: block.prefix }
}

function resolveUser(value: string): string {
  if (!USER.test(value)) fail('`user` must be a numeric id or name with an optional `:group`')
  const first = value.split(':')[0]
  if (first === '0' || first === 'root') fail('`user` must not be root; containers run without root privileges')
  return value
}

function wslName(key: string, value: string): string {
  if (!/^[\w.-]{1,64}$/u.test(value)) fail(`\`${key}\` must be a WSL distribution name`)
  return value
}

/**
 * Validate a loaded configuration and resolve every omitted path from Host facts.
 * @param config - loader-validated configuration.
 * @param host - environment facts read once at load.
 * @returns explicit settings with absolute paths and validated ranges.
 * @throws Error naming the offending field when the configuration is invalid.
 */
export function resolveDockerSpec(config: Config, host: HostFacts): DockerSpec {
  const unknownKey = Object.keys(config).find(key => !CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) fail(`unknown config key "${unknownKey}"`)
  const apiMinor = API_VERSION.exec(config.apiVersion)?.[1]
  if (config.apiVersion !== '' && (apiMinor === undefined || Number(apiMinor) < MIN_API_MINOR)) fail(`\`apiVersion\` must be 1.${MIN_API_MINOR} or newer`)
  if (!NAME_PREFIX.test(config.namePrefix)) fail('`namePrefix` must be 1 to 32 lowercase letters, digits, `_`, `.`, or `-`, starting with a letter or digit')
  if (config.runtimeClass !== '' && !TOKEN.test(config.runtimeClass)) fail('`runtimeClass` must be a plain runtime name')
  if (config.fallbackBridgeNetwork !== '' && !TOKEN.test(config.fallbackBridgeNetwork)) {
    fail('`fallbackBridgeNetwork` must be a plain Docker network name')
  }
  if (!TOKEN.test(config.gpuDriver)) fail('`gpuDriver` must be a plain driver name')
  const gpuCapabilities = resolveGpuCapabilities(config.gpuCapabilities)
  const tmpfs = config.tmpfs.map(path => inImagePath('tmpfs', path))
  if (new Set(tmpfs).size !== tmpfs.length) fail('`tmpfs` repeats a path')
  const hostPath = host.platform === 'win32' ? win32 : posix
  const socketRoot = hostAbsolutePath(
    hostPath,
    'socketRoot',
    config.socketRoot !== '' ? config.socketRoot : hostPath.join(host.homeDir, '.orsus', 'environment-sockets'),
  )
  const dataStreams = config.dataStreams !== '' ? config.dataStreams : host.platform === 'linux' ? 'sockets' : 'admin-only'
  if (dataStreams === 'sockets' && host.platform === 'win32') fail('`dataStreams: sockets` needs a POSIX Host; use `admin-only` on Windows')
  const lengthProblem = dataStreams === 'sockets' ? socketRootLengthProblem(socketRoot, host.platform) : undefined
  if (lengthProblem !== undefined) fail(`\`socketRoot\`: ${lengthProblem}`)
  const computerDirectory = hostAbsolutePath(
    hostPath,
    'computerDirectory',
    config.computerDirectory !== '' ? config.computerDirectory : hostPath.join(host.homeDir, '.orsus', 'computer'),
  )
  const resolvedSocket = resolveSocketPath(config.socketPath, host)
  const probeOrder = resolveProbeOrder(config.probeOrder)
  const customSockets = resolveCustomSockets(config.customSockets, probeOrder)
  const sizePresets = resolveSizePresets(config.sizePresets)
  const defaultSizePreset = resolveDefaultSizePreset(config.defaultSizePreset)
  const subnetRange = resolveSubnetRange(config.networkSubnetRange)
  return {
    socketPath: resolvedSocket.socketPath,
    socketPathSource: resolvedSocket.source,
    probeOrder,
    probeTimeoutMs: integer('probeTimeoutMs', config.probeTimeoutMs, 1, MAX_TIMER_MS),
    customSockets,
    sizePresets,
    defaultSizePreset,
    fallbackBridgeNetwork: config.fallbackBridgeNetwork,
    apiVersion: config.apiVersion,
    namePrefix: config.namePrefix,
    networkSubnetRange: subnetRange.range,
    networkSubnetPrefix: integer('networkSubnetPrefix', config.networkSubnetPrefix, subnetRange.prefix, MAX_SUBNET_PREFIX),
    networkSubnetAttempts: integer('networkSubnetAttempts', config.networkSubnetAttempts, 1, 1000),
    dataStreams,
    dataStreamsAuto: config.dataStreams === '',
    computer: {
      imagePinFile: config.computerImagePin === '' ? '' : hostAbsolutePath(hostPath, 'computerImagePin', config.computerImagePin),
      cacheDirectory: hostPath.join(computerDirectory, 'images'),
      downloadAttempts: integer('imageDownloadAttempts', config.imageDownloadAttempts, 1, 100),
      markerFile: hostPath.join(computerDirectory, 'engine-state'),
      linuxSocket: hostPath.join(computerDirectory, 'engine.sock'),
      startTimeoutMs: integer('engineStartTimeoutMs', config.engineStartTimeoutMs, 1, MAX_TIMER_MS),
    },
    socketRoot,
    socketRootIsDefault: config.socketRoot === '',
    relayCommand: resolveRelayCommand(config.relayCommand),
    egressTunnelMaxStreams: integer('egressTunnelMaxStreams', config.egressTunnelMaxStreams, 1, 4096),
    egressTunnelWindowBytes: integer('egressTunnelWindowBytes', config.egressTunnelWindowBytes, FRAME_MAX_PAYLOAD_BYTES, 16 * 1024 * 1024),
    egressTunnelRestarts: integer('egressTunnelRestarts', config.egressTunnelRestarts, 0, 100),
    egressTunnelRestartDelayMs: integer('egressTunnelRestartDelayMs', config.egressTunnelRestartDelayMs, 1, MAX_TIMER_MS),
    user: resolveUser(config.user),
    workspacePath: inImagePath('workspacePath', config.workspacePath),
    workspaceVolume: config.workspaceVolume,
    workspaceVolumePath: inImagePath('workspaceVolumePath', config.workspaceVolumePath),
    agentVolumes: config.agentVolumes,
    helperPath: imageFilePath('helperPath', config.helperPath),
    helperIntegrityPath: imageFilePath('helperIntegrityPath', config.helperIntegrityPath),
    bridgeRuntime: config.bridgeRuntime === '' ? '' : bridgeRuntimeOf(config.bridgeRuntime),
    streamLingerMs: integer('streamLingerMs', config.streamLingerMs, 1, MAX_TIMER_MS),
    rootlessDaemon: config.rootlessDaemon,
    runtimeClass: config.runtimeClass,
    platform: config.platform,
    pull: config.pull,
    gpuDriver: config.gpuDriver,
    gpuCapabilities,
    pidsLimit: integer('pidsLimit', config.pidsLimit, 16, 1_000_000),
    ...(config.storageLimitBytes > 0 ? { storageLimitBytes: integer('storageLimitBytes', config.storageLimitBytes, 1024 * 1024, Number.MAX_SAFE_INTEGER) } : {}),
    tmpfs,
    tmpfsSizeMiB: integer('tmpfsSizeMiB', config.tmpfsSizeMiB, 1, 65_536),
    requestTimeoutMs: integer('requestTimeoutMs', config.requestTimeoutMs, 1, MAX_TIMER_MS),
    connectionIdleMs: integer('connectionIdleMs', config.connectionIdleMs, 1, MAX_TIMER_MS),
    pullTimeoutMs: integer('pullTimeoutMs', config.pullTimeoutMs, 1, MAX_TIMER_MS),
    wsl: {
      distribution: wslName('wslDistribution', config.wslDistribution),
      source: wslName('wslSource', config.wslSource),
      setupTimeoutMs: integer('wslSetupTimeoutMs', config.wslSetupTimeoutMs, 1, MAX_TIMER_MS),
      startTimeoutMs: integer('engineStartTimeoutMs', config.engineStartTimeoutMs, 1, MAX_TIMER_MS),
      // Named pipes are shared by all users of the PC; WSL distributions belong to one.
      pipePath: `${WSL_ENGINE_PIPE}-${createHash('sha256').update(host.homeDir).digest('hex').slice(0, 8)}`,
    },
    stopTimeoutSeconds: integer('stopTimeoutSeconds', config.stopTimeoutSeconds, 0, 3600),
    maxFrameBytes: integer('maxFrameBytes', config.maxFrameBytes, 1, 64 * 1024 * 1024),
    maxPending: integer('maxPending', config.maxPending, 1, 128),
    leaseMs: integer('leaseMs', config.leaseMs, 3000, 600_000),
  }
}
