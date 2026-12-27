/**
 * Ordered, configurable Docker Engine API socket discovery and liveness probing.
 * Probes sockets in configured priority order over the Engine HTTP API and returns
 * structured runtime metadata or per-OS onboarding guidance without falling back to the Host.
 * @module @moonweaveai/orsus-experimental-environment-docker/runtime-detection
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { abortErrorOf } from '@moonweaveai/orsus-experimental-environment'
import { MIN_API_MINOR, normalizeDockerSocketPath } from './config.ts'
import { supportsStorageQuota } from './containers.ts'
import { EngineClient } from './engine.ts'
import { EngineError } from './errors.ts'
import { buildContainerRuntimeOnboarding, buildSizePresetsMetadata } from './onboarding.ts'
import {
  classifyRuntimeKind,
  describeEngine,
  inferKindFromSocketPath,
  normalizeContainerArch,
  runtimeDisplayName,
} from './runtime.ts'
import type {
  ContainerRuntimeDetectionResult,
  ContainerRuntimeFailureCode,
  ContainerRuntimeKind,
  DetectedContainerRuntime,
  DockerSpec,
  EngineDescription,
  HostFacts,
  ProbedRuntimeCandidate,
  RuntimeSocketCandidate,
} from './types.ts'

/** Newest Docker Engine version known to add a default route on `--internal` networks on Linux (`20.10.24`). */
const MAX_UNSUPPORTED_DOCKER_ENGINE: readonly [number, number, number] = [20, 10, 24]

/* v8 ignore next 3 -- closed-union exhaustiveness helper; every ContainerRuntimeKind member is handled. */
function assertNever(value: never): never {
  throw new Error(`Unexpected container runtime kind: ${String(value)}`)
}

/** Injectable dependencies for deterministic container runtime socket probing. */
export interface ContainerRuntimeDetectionOptions {
  /** Validated Docker provider settings (`socketPath`, `probeOrder`, `probeTimeoutMs`, compatibility rules, size presets). */
  readonly spec: DockerSpec
  /** Host platform, home directory, `DOCKER_HOST`, and optional Linux runtime directory / UID. */
  readonly host: HostFacts
  /** Optional override returning typed candidate sockets for auto-discovery (`spec.socketPath === ''`). */
  readonly runtimeCandidates?: (() => readonly RuntimeSocketCandidate[]) | undefined
  /** Optional legacy override returning plain candidate socket paths for auto-discovery (`spec.socketPath === ''`). */
  readonly socketCandidates?: (() => readonly string[]) | undefined
  /** Optional file-existence predicate for Unix socket paths; defaults to safe `fs.existsSync`. */
  readonly pathExists?: ((socketPath: string) => boolean) | undefined
  /** Optional Engine client factory for testing or reusing a caller-injected {@link EngineClient}. */
  readonly engineFactory?: ((socketPath: string) => EngineClient) | undefined
  /** Optional clock in epoch milliseconds; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined
}

/** Detailed internal probe result carrying compatibility and storage-quota metadata for {@link DockerEnvironmentProvider}. */
export interface DetailedContainerRuntimeProbe {
  /** Public structured detection result. */
  readonly detection: ContainerRuntimeDetectionResult
  /** Parsed Engine description of the selected healthy runtime, when `detection.status === 'available'`. */
  readonly description?: EngineDescription | undefined
  /** Whether the selected Engine's storage driver supports per-container disk quotas. */
  readonly storageQuotaSupported: boolean
  /** Host-path-free failure reason suitable for {@link ProbeResult.reason} when `detection.status === 'unavailable'`. */
  readonly failureReason?: string | undefined
}

/**
 * Check whether `socketPath` denotes a Windows named pipe.
 * @param socketPath - socket path or pipe name.
 * @returns `true` for `\\.\pipe\...` or `//./pipe/...` paths.
 */
export function isWindowsNamedPipe(socketPath: string): boolean {
  return socketPath.startsWith('\\\\.\\pipe\\') || socketPath.startsWith('\\\\?\\pipe\\') || socketPath.startsWith('//./pipe/')
}

function safeExistsSync(path: string): boolean {
  try {
    return existsSync(path)
  } catch (_fsError: unknown) {
    /* v8 ignore next -- existsSync throws only on exotic OS/fs errors; treat as missing rather than crashing detection. */
    return false
  }
}

function tryNormalizeOptionalSocket(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  try {
    return normalizeDockerSocketPath('DOCKER_HOST', raw.trim())
  } catch (_invalidSocket: unknown) {
    // Unsupported schemes (such as tcp:// or ssh://) in ambient DOCKER_HOST under `socketPath: auto` are ignored.
    return undefined
  }
}

/**
 * Expand standard Engine API socket paths for one {@link ContainerRuntimeKind} on the given Host.
 * @param kind - container runtime kind.
 * @param host - Host platform, home directory, optional `xdgRuntimeDir`, and optional `uid`.
 * @param customSockets - validated custom sockets used when `kind === 'custom'`.
 * @returns ordered, deduplicated socket paths for `kind` on `host.platform`.
 */
export function socketPathsForRuntimeKind(
  kind: ContainerRuntimeKind,
  host: HostFacts,
  customSockets: readonly string[] = [],
): readonly string[] {
  const xdg = host.xdgRuntimeDir?.trim()
  const validXdg = xdg !== undefined && xdg.startsWith('/') ? xdg : undefined
  switch (kind) {
    case 'docker-desktop':
      if (host.platform === 'darwin') {
        return [join(host.homeDir, '.docker', 'run', 'docker.sock')]
      }
      if (host.platform === 'linux') {
        return [join(host.homeDir, '.docker', 'desktop', 'docker.sock')]
      }
      if (host.platform === 'win32') {
        return ['\\\\.\\pipe\\docker_engine']
      }
      return []
    case 'colima':
      if (host.platform === 'darwin' || host.platform === 'linux') {
        return [
          join(host.homeDir, '.colima', 'default', 'docker.sock'),
          join(host.homeDir, '.config', 'colima', 'default', 'docker.sock'),
        ]
      }
      return []
    case 'orbstack':
      if (host.platform === 'darwin') {
        return [join(host.homeDir, '.orbstack', 'run', 'docker.sock')]
      }
      return []
    case 'podman-machine':
      if (host.platform === 'darwin') {
        return [
          join(host.homeDir, '.local', 'share', 'containers', 'podman', 'machine', 'podman.sock'),
          join(host.homeDir, '.local', 'share', 'containers', 'podman', 'machine', 'qemu', 'podman.sock'),
          join(host.homeDir, '.local', 'share', 'containers', 'podman', 'machine', 'applehv', 'podman.sock'),
          join(host.homeDir, '.local', 'share', 'containers', 'podman', 'machine', 'libkrun', 'podman.sock'),
        ]
      }
      if (host.platform === 'win32') {
        return ['\\\\.\\pipe\\podman-machine-default']
      }
      return []
    case 'podman-rootless':
      if (host.platform === 'linux') {
        const paths: string[] = []
        if (validXdg !== undefined) paths.push(join(validXdg, 'podman', 'podman.sock'))
        if (host.uid !== undefined) {
          const fallback = `/run/user/${host.uid}/podman/podman.sock`
          if (!paths.includes(fallback)) paths.push(fallback)
        }
        return paths
      }
      return []
    case 'docker-engine':
      if (host.platform === 'linux') {
        return [
          ...(validXdg === undefined ? [] : [join(validXdg, 'docker.sock')]),
          '/var/run/docker.sock',
          '/run/docker.sock',
        ]
      }
      if (host.platform === 'darwin') {
        return ['/var/run/docker.sock']
      }
      return []
    case 'docker-desktop-wsl2':
      if (host.platform === 'win32') {
        return ['\\\\.\\pipe\\dockerDesktopLinuxEngine']
      }
      return []
    case 'custom':
      return [...customSockets]
    /* v8 ignore next 2 -- ContainerRuntimeKind is closed and every member is handled above. */
    default:
      return assertNever(kind)
  }
}

/**
 * Resolve the ordered list of candidate Engine sockets to probe.
 * An explicit `spec.socketPath` (from plugin config or `DOCKER_HOST` when `socketPath` is `''`)
 * takes strict precedence as the sole candidate. In `'auto'` mode, a valid local `DOCKER_HOST`
 * is probed first, followed by injected test candidates or `spec.probeOrder` expanded for `host.platform`.
 * @param spec - validated {@link DockerSpec}.
 * @param host - Host platform and path facts.
 * @param overrides - optional candidate list overrides for tests.
 * @returns deduplicated candidate socket list in probe order.
 */
export function resolveRuntimeSocketCandidates(
  spec: Pick<DockerSpec, 'socketPath' | 'socketPathSource' | 'probeOrder' | 'customSockets'>,
  host: HostFacts,
  overrides?: {
    readonly runtimeCandidates?: (() => readonly RuntimeSocketCandidate[]) | undefined
    readonly socketCandidates?: (() => readonly string[]) | undefined
  },
): readonly RuntimeSocketCandidate[] {
  if (spec.socketPath !== '') {
    const source = spec.socketPathSource === 'docker-host-env' ? 'docker-host-env' : 'explicit-config'
    return Object.freeze([{
      kind: inferKindFromSocketPath(spec.socketPath, host.platform),
      socketPath: spec.socketPath,
      source,
    }])
  }

  const seen = new Set<string>()
  const ordered: RuntimeSocketCandidate[] = []
  const push = (candidate: RuntimeSocketCandidate): void => {
    if (candidate.socketPath === '' || seen.has(candidate.socketPath)) return
    seen.add(candidate.socketPath)
    ordered.push(candidate)
  }

  const envSocket = tryNormalizeOptionalSocket(host.dockerHost)
  if (envSocket !== undefined) {
    push({
      kind: inferKindFromSocketPath(envSocket, host.platform),
      socketPath: envSocket,
      source: 'docker-host-env',
    })
  }

  if (overrides?.runtimeCandidates !== undefined) {
    for (const candidate of overrides.runtimeCandidates()) push(candidate)
    return Object.freeze(ordered)
  }

  if (overrides?.socketCandidates !== undefined) {
    for (const socketPath of overrides.socketCandidates()) {
      push({
        kind: inferKindFromSocketPath(socketPath, host.platform),
        socketPath,
        source: 'probe-order',
      })
    }
    return Object.freeze(ordered)
  }

  for (const kind of spec.probeOrder) {
    const source = kind === 'custom' ? 'custom-config' : 'probe-order'
    for (const socketPath of socketPathsForRuntimeKind(kind, host, spec.customSockets)) {
      push({ kind, socketPath, source })
    }
  }
  return Object.freeze(ordered)
}

function versionAtMost(version: string, max: readonly [number, number, number]): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(version)
  if (match === null) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  const [maxMajor, maxMinor, maxPatch] = max
  if (major !== maxMajor) return major < maxMajor
  if (minor !== maxMinor) return minor < maxMinor
  return patch <= maxPatch
}

function dockerEngineVersionProblem(engine: EngineDescription): string | undefined {
  if (engine.flavor === 'podman' || engine.flavor === 'unknown') return undefined
  if (!versionAtMost(engine.version, MAX_UNSUPPORTED_DOCKER_ENGINE)) return undefined
  return `Docker Engine ${engine.version} is not supported; Docker Engine newer than 20.10.24 is required because 20.10.24 and earlier add a default route on \`--internal\` networks`
}

/**
 * Why an engine cannot deliver helper Unix sockets to the Host, if it cannot.
 * @param engine - probed engine.
 * @returns the problem, or `undefined` when `dataStreams: sockets` works.
 */
export function socketsProblem(engine: EngineDescription): string | undefined {
  if (engine.flavor === 'colima' || engine.flavor === 'docker-desktop' || engine.flavor === 'orbstack') {
    return `\`dataStreams: sockets\` needs an Engine on the Host kernel, but ${engine.flavor} runs containers in a VM that cannot deliver Unix sockets to the Host; set \`dataStreams: admin-only\``
  }
  if (engine.rootless) {
    return '`dataStreams: sockets` needs the container user to write a Host-owned owner-only directory, which a rootless Engine\'s user remapping prevents; set `dataStreams: admin-only`'
  }
  return undefined
}

function checkEngineCompatibility(
  spec: Pick<DockerSpec, 'apiVersion' | 'rootlessDaemon' | 'runtimeClass' | 'dataStreams' | 'dataStreamsAuto'>,
  description: EngineDescription,
): { readonly reasonCode: ContainerRuntimeFailureCode; readonly reason: string } | undefined {
  const minor = (api: string): number => Number(api.split('.')[1])
  const required = spec.apiVersion === '' ? `1.${MIN_API_MINOR}` : spec.apiVersion
  if (minor(description.apiVersion) < minor(required)) {
    return {
      reasonCode: 'engine_api_too_old',
      reason: `the Engine API ${description.apiVersion} is older than the ${spec.apiVersion === '' ? 'required' : 'configured'} ${required}`,
    }
  }
  // Docker Desktop in "Windows containers" mode answers, but cannot run a Linux computer.
  if (/^(?:microsoft )?windows\b/iu.test(description.operatingSystem ?? '')) {
    return { reasonCode: 'windows_containers', reason: 'the Engine runs Windows containers; switch it to Linux containers' }
  }
  const unsupportedEngine = dockerEngineVersionProblem(description)
  if (unsupportedEngine !== undefined) {
    return { reasonCode: 'docker_engine_too_old', reason: unsupportedEngine }
  }
  if (spec.rootlessDaemon === 'require' && !description.rootless) {
    return {
      reasonCode: 'rootless_required',
      reason: 'the Engine daemon runs as root and `rootlessDaemon` is `require`',
    }
  }
  if (spec.runtimeClass !== '' && !description.runtimes.includes(spec.runtimeClass)) {
    return {
      reasonCode: 'runtime_class_missing',
      reason: `the Engine has no OCI runtime named '${spec.runtimeClass}'`,
    }
  }
  if (spec.dataStreams === 'sockets' && !spec.dataStreamsAuto) {
    const problem = socketsProblem(description)
    if (problem !== undefined) {
      return { reasonCode: 'data_streams_unsupported', reason: problem }
    }
  }
  return undefined
}

function isMissingSocketError(error: EngineError): boolean {
  const cause = error.cause
  return typeof cause === 'object' && cause !== null && 'code' in cause && (cause as { readonly code?: unknown }).code === 'ENOENT'
}

function classifyEngineError(error: EngineError): {
  readonly status: 'missing' | 'unreachable' | 'timeout' | 'error'
  readonly reasonCode: ContainerRuntimeFailureCode
} {
  switch (error.kind) {
    case 'timeout':
      return { status: 'timeout', reasonCode: 'probe_timeout' }
    case 'unreachable':
      return isMissingSocketError(error)
        ? { status: 'missing', reasonCode: 'socket_missing' }
        : { status: 'unreachable', reasonCode: 'socket_unreachable' }
    case 'protocol':
      return { status: 'error', reasonCode: 'protocol_error' }
    case 'api':
      return { status: 'error', reasonCode: 'api_error' }
  }
}

/**
 * Probe configured Docker Engine API sockets in order and return both the public detection result
 * and internal Engine metadata consumed by {@link DockerEnvironmentProvider}.
 * @param options - validated spec, Host facts, and optional test hooks.
 * @param signal - cancels probing immediately.
 * @returns detailed probe outcome with full `checked` trace.
 */
export async function probeContainerRuntimeDetailed(
  options: ContainerRuntimeDetectionOptions,
  signal?: AbortSignal,
): Promise<DetailedContainerRuntimeProbe> {
  if (signal?.aborted) throw abortErrorOf(signal)
  const clock = options.now ?? Date.now
  const pathExists = options.pathExists ?? safeExistsSync
  const candidates = resolveRuntimeSocketCandidates(options.spec, options.host, {
    runtimeCandidates: options.runtimeCandidates,
    socketCandidates: options.socketCandidates,
  })
  const checked: ProbedRuntimeCandidate[] = []
  let firstPolicyFailure: string | undefined
  let lastEngineFailure: string | undefined

  for (const candidate of candidates) {
    if (signal?.aborted) throw abortErrorOf(signal)
    const started = clock()
    const isExplicit = candidate.source === 'explicit-config'
    const shouldCheckDisk = !isExplicit && !isWindowsNamedPipe(candidate.socketPath)
    if (shouldCheckDisk && !pathExists(candidate.socketPath)) {
      checked.push({
        kind: candidate.kind,
        displayName: runtimeDisplayName(candidate.kind),
        source: candidate.source,
        socketPath: candidate.socketPath,
        status: 'missing',
        durationMs: Math.max(0, clock() - started),
        reasonCode: 'socket_missing',
        reason: 'Container engine socket was not found.',
      })
      continue
    }

    const client = options.engineFactory !== undefined
      ? options.engineFactory(candidate.socketPath)
      : new EngineClient({
        socketPath: candidate.socketPath,
        apiVersion: options.spec.apiVersion,
        requestTimeoutMs: options.spec.probeTimeoutMs,
      })

    try {
      const version = await client.version(signal, options.spec.probeTimeoutMs)
      const info = await client.info(signal, options.spec.probeTimeoutMs)
      const description = describeEngine(version, info)
      const classifiedKind = classifyRuntimeKind(description, candidate.kind, candidate.socketPath, options.host.platform)
      const displayName = runtimeDisplayName(classifiedKind)
      const durationMs = Math.max(0, clock() - started)
      const incompatibility = checkEngineCompatibility(options.spec, description)
      if (incompatibility !== undefined) {
        firstPolicyFailure ??= incompatibility.reason
        checked.push({
          kind: classifiedKind,
          displayName,
          source: candidate.source,
          socketPath: candidate.socketPath,
          status: 'incompatible',
          durationMs,
          reasonCode: incompatibility.reasonCode,
          reason: incompatibility.reason,
        })
        continue
      }

      checked.push({
        kind: classifiedKind,
        displayName,
        source: candidate.source,
        socketPath: candidate.socketPath,
        status: 'available',
        durationMs,
      })
      const runtime: DetectedContainerRuntime = {
        kind: classifiedKind,
        displayName,
        socketPath: candidate.socketPath,
        engineVersion: description.version,
        apiVersion: description.apiVersion,
        arch: description.arch ?? normalizeContainerArch(options.host.arch) ?? 'unknown',
        rootless: description.rootless,
        securityOptions: description.securityOptions,
        runtimes: description.runtimes,
        ...(description.operatingSystem === undefined ? {} : { operatingSystem: description.operatingSystem }),
        ...(description.cpus === undefined ? {} : { cpus: description.cpus }),
        ...(description.memoryBytes === undefined ? {} : { memoryBytes: description.memoryBytes }),
      }
      const probedAt = clock()
      return {
        detection: {
          status: 'available',
          runtime,
          checked: Object.freeze(checked),
          sizePresets: buildSizePresetsMetadata(options.spec, runtime),
          defaultSizePreset: options.spec.defaultSizePreset,
          probedAt,
        },
        description,
        storageQuotaSupported: supportsStorageQuota(info.Driver, info.DriverStatus),
      }
    } catch (error: unknown) {
      if (signal?.aborted) throw abortErrorOf(signal)
      if (!(error instanceof EngineError)) throw error
      const classified = classifyEngineError(error)
      const durationMs = Math.max(0, clock() - started)
      if (classified.status === 'error') {
        firstPolicyFailure ??= error.message
      } else {
        lastEngineFailure = error.message
      }
      checked.push({
        kind: candidate.kind,
        displayName: runtimeDisplayName(candidate.kind),
        source: candidate.source,
        socketPath: candidate.socketPath,
        status: classified.status,
        durationMs,
        reasonCode: classified.reasonCode,
        reason: error.message,
      })
    }
  }

  const frozenChecked = Object.freeze(checked)
  const probedAt = clock()
  const checkedLabels = options.spec.probeOrder.map(runtimeDisplayName).join(', ')
  const failureReason = firstPolicyFailure
    ?? lastEngineFailure
    ?? `no running Docker-compatible container runtime answered (checked ${checkedLabels})`
  return {
    detection: {
      status: 'unavailable',
      errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      checked: frozenChecked,
      onboarding: buildContainerRuntimeOnboarding(options.host.platform, options.spec, frozenChecked),
      probedAt,
    },
    storageQuotaSupported: false,
    failureReason,
  }
}

/**
 * Probe configured Docker Engine API sockets in order and return a structured
 * {@link ContainerRuntimeDetectionResult}. Never falls back to the Host.
 * @param options - validated spec, Host facts, and optional test hooks.
 * @param signal - cancels probing.
 * @returns `'available'` with live runtime metadata, or `'unavailable'` with
 *   `ENVIRONMENT_PROVIDER_UNAVAILABLE` and per-OS onboarding guidance.
 */
export async function detectContainerRuntime(
  options: ContainerRuntimeDetectionOptions,
  signal?: AbortSignal,
): Promise<ContainerRuntimeDetectionResult> {
  return (await probeContainerRuntimeDetailed(options, signal)).detection
}
