/**
 * Dynamic runtime availability probing for container engines (Docker Desktop, Colima, OrbStack,
 * Podman, Rancher Desktop, Windows named pipes), Apple `container`, SSH targets, and the Host world.
 * Probes live state on every call rather than freezing availability at boot.
 * @module @moonweaveai/orsus-experimental-environment/runtime-probe
 */

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { abortErrorOf } from './capacity.ts'
import type { EnvironmentProvider } from './host-types.ts'
import type { ImageRef } from './ids.ts'
import type {
  EnvironmentProviderKind,
  EnvironmentRuntimeStatus,
  RuntimeAvailabilityReport,
  RuntimeProbeCandidate,
} from './types.ts'

const WINDOWS_PIPE_PATTERN = /^\\\\[.?]\\pipe\\[^\\/\0]+$/u

/** Injectable host inspection hooks for deterministic dynamic runtime probing tests. */
export interface HostRuntimeProbeDeps {
  /** Environment variables map; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** User home directory; defaults to `os.homedir()`. */
  readonly homeDir?: string | undefined
  /** Host platform; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform | undefined
  /** Host CPU architecture; defaults to `process.arch`. */
  readonly arch?: string | undefined
  /** Socket/path existence predicate; defaults to `fs.existsSync`. */
  readonly pathExists?: ((path: string) => boolean) | undefined
}

/** Inputs consumed by {@link probeDynamicRuntimeAvailability}. */
export interface DynamicRuntimeProbeInputs {
  /** Preference-ordered isolated provider kinds configured on `ctx.environments`. */
  readonly isolatedProviders: readonly EnvironmentProviderKind[]
  /** Live provider map registered on `ctx.environments`. */
  readonly providers: ReadonlyMap<EnvironmentProviderKind, EnvironmentProvider>
  /** Default digest-pinned image resolved from config or registered image sources, if any. */
  readonly defaultImage: ImageRef | undefined
  /** Current timestamp in epoch milliseconds. */
  readonly now: number
  /** Optional host inspection overrides. */
  readonly hostDeps?: HostRuntimeProbeDeps | undefined
}

/**
 * Normalize a configured or `DOCKER_HOST` socket specifier to a local socket path or Windows pipe.
 * @param raw - raw `DOCKER_HOST` or socket path value.
 * @returns normalized Unix socket path or Windows named pipe, or `undefined` when unsupported or empty.
 */
export function normalizeDockerSocketSpecifier(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  if (trimmed.startsWith('npipe://')) {
    const pipe = trimmed.slice('npipe://'.length).replaceAll('/', '\\')
    return WINDOWS_PIPE_PATTERN.test(pipe) ? pipe : undefined
  }
  if (WINDOWS_PIPE_PATTERN.test(trimmed)) return trimmed
  if (trimmed.startsWith('unix://')) {
    const path = trimmed.slice('unix://'.length)
    return path.startsWith('/') && !path.includes('\0') ? path : undefined
  }
  if (trimmed.includes('://')) return undefined
  return trimmed.startsWith('/') && !trimmed.includes('\0') ? trimmed : undefined
}

function dedupe(values: readonly (string | undefined)[]): readonly string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (value === undefined || value === '' || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

/**
 * List standard Docker-compatible Engine socket paths for the current Host in priority order:
 * `DOCKER_HOST`, OrbStack, Colima, Docker Desktop, Rancher Desktop, `/var/run/docker.sock`,
 * rootless Linux `$XDG_RUNTIME_DIR`, or Windows named pipes.
 * @param deps - optional host facts overrides.
 * @returns ordered, deduplicated socket candidate paths.
 */
export function standardDockerSocketCandidates(deps: HostRuntimeProbeDeps = {}): readonly string[] {
  const env = deps.env ?? process.env
  const home = deps.homeDir ?? homedir()
  const platform = deps.platform ?? process.platform
  const fromEnv = normalizeDockerSocketSpecifier(env.DOCKER_HOST)
  if (platform === 'win32') {
    return dedupe([
      fromEnv,
      '\\\\.\\pipe\\docker_engine',
      '\\\\.\\pipe\\dockerDesktopLinuxEngine',
    ])
  }
  const xdg = env.XDG_RUNTIME_DIR?.trim()
  const xdgSockets = platform === 'linux' && xdg !== undefined && xdg.startsWith('/')
    ? [join(xdg, 'docker.sock'), join(xdg, 'podman', 'podman.sock')]
    : []
  return dedupe([
    fromEnv,
    join(home, '.orbstack', 'run', 'docker.sock'),
    join(home, '.colima', 'default', 'docker.sock'),
    join(home, '.docker', 'run', 'docker.sock'),
    join(home, '.rd', 'docker.sock'),
    '/var/run/docker.sock',
    '/run/docker.sock',
    ...xdgSockets,
  ])
}

/**
 * Check which standard Docker-compatible Engine socket endpoints currently exist on disk.
 * @param deps - optional host facts overrides.
 * @returns existing socket paths in priority order.
 */
export function discoverExistingDockerSockets(deps: HostRuntimeProbeDeps = {}): readonly string[] {
  const check = deps.pathExists ?? safeExistsSync
  return standardDockerSocketCandidates(deps).filter((candidate) => {
    try {
      return check(candidate)
    } catch (_fsError: unknown) {
      // Unreadable or disappearing socket path is simply treated as absent.
      return false
    }
  })
}

function safeExistsSync(path: string): boolean {
  try {
    return existsSync(path)
  } catch (_fsError: unknown) {
    // Permission errors or invalid pipe checks return false without crashing the probe.
    return false
  }
}

function summarizeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function buildDiagnostic(
  status: EnvironmentRuntimeStatus,
  preferredIsolated: RuntimeProbeCandidate | undefined,
  discoveredSockets: readonly string[],
  candidates: readonly RuntimeProbeCandidate[],
): string {
  switch (status) {
    case 'ready':
      return `Isolated container runtime ready via '${preferredIsolated?.kind ?? 'unknown'}'`
        + (preferredIsolated?.runtime === undefined ? '.' : ` (${preferredIsolated.runtime}).`)
    case 'image-missing':
      return `Isolated runtime '${preferredIsolated?.kind ?? 'unknown'}' is running, `
        + 'but no digest-pinned desktop image is configured or cataloged; mount environment-images or set defaultImage.'
    case 'degraded-host': {
      const socketHint = discoveredSockets.length > 0
        ? ` Found Docker socket(s) [${discoveredSockets.join(', ')}] that did not pass probe.`
        : ' Start Docker Desktop, Colima, OrbStack, or Apple container to enable isolated virtual desktops.'
      const detail = candidates
        .filter(candidate => candidate.kind !== 'host' && !candidate.available && candidate.reason !== undefined)
        .map(candidate => `${candidate.kind}: ${candidate.reason}`)
        .join('; ')
      return `No isolated container runtime is running; degrading cleanly to Host execution.${socketHint}`
        + (detail === '' ? '' : ` (${detail})`)
    }
    case 'runtime-unavailable':
      return 'No container runtime or Host execution provider is available; start Docker Desktop, Colima, or OrbStack.'
  }
}

/**
 * Dynamically probe all configured and registered environment providers plus Host Docker socket paths.
 * @param inputs - configured providers, registered provider instances, default image, and clock time.
 * @param signal - cancels provider probes.
 * @returns structured {@link RuntimeAvailabilityReport} with actionable diagnostics.
 */
export async function probeDynamicRuntimeAvailability(
  inputs: DynamicRuntimeProbeInputs,
  signal?: AbortSignal,
): Promise<RuntimeAvailabilityReport> {
  if (signal?.aborted) throw abortErrorOf(signal)
  const discoveredDockerSockets = discoverExistingDockerSockets(inputs.hostDeps)
  const order: EnvironmentProviderKind[] = []
  const seen = new Set<EnvironmentProviderKind>()
  const pushKind = (kind: EnvironmentProviderKind): void => {
    if (!seen.has(kind)) {
      seen.add(kind)
      order.push(kind)
    }
  }
  for (const kind of inputs.isolatedProviders) pushKind(kind)
  for (const kind of inputs.providers.keys()) pushKind(kind)

  const candidates: RuntimeProbeCandidate[] = []
  for (const kind of order) {
    if (signal?.aborted) throw abortErrorOf(signal)
    const provider = inputs.providers.get(kind)
    if (provider === undefined) {
      const endpoint = kind === 'docker' ? discoveredDockerSockets[0] : undefined
      candidates.push({
        kind,
        registered: false,
        available: false,
        ...(endpoint === undefined ? {} : { endpoint }),
        reason: kind === 'docker' && endpoint !== undefined
          ? `Docker socket detected at '${endpoint}', but the environment-docker plugin is not registered`
          : 'provider not registered',
      })
      continue
    }
    try {
      const result = await provider.probe(signal)
      const endpoint = kind === 'docker' ? discoveredDockerSockets[0] : undefined
      candidates.push({
        kind,
        registered: true,
        available: result.available,
        isolation: result.isolation,
        ...(result.runtime === undefined ? {} : { runtime: result.runtime }),
        ...(endpoint === undefined ? {} : { endpoint }),
        ...(result.reason === undefined ? {} : { reason: result.reason }),
      })
    } catch (error: unknown) {
      if (signal?.aborted) throw abortErrorOf(signal)
      candidates.push({
        kind,
        registered: true,
        available: false,
        isolation: provider.isolation,
        reason: summarizeError(error),
      })
    }
  }

  const preferredIsolated = inputs.isolatedProviders
    .map(kind => candidates.find(candidate => candidate.kind === kind && candidate.available
      && (candidate.isolation === 'container' || candidate.isolation === 'vm')))
    .find((candidate): candidate is RuntimeProbeCandidate => candidate !== undefined)
  const hostCandidate = candidates.find(candidate => candidate.kind === 'host')
  const hostAvailable = hostCandidate?.available === true
  const isolatedAvailable = preferredIsolated !== undefined

  let imageReady = inputs.defaultImage !== undefined
  if (isolatedAvailable && imageReady && inputs.defaultImage !== undefined) {
    const provider = inputs.providers.get(preferredIsolated.kind)
    if (provider !== undefined && typeof provider.hasImage === 'function') {
      try {
        imageReady = await provider.hasImage(inputs.defaultImage, signal)
      } catch (_error: unknown) {
        if (signal?.aborted) throw abortErrorOf(signal)
        imageReady = false
      }
    }
  }

  const runtimeStatus: EnvironmentRuntimeStatus = isolatedAvailable
    ? (imageReady ? 'ready' : 'image-missing')
    : hostAvailable
      ? 'degraded-host'
      : 'runtime-unavailable'

  return {
    runtimeStatus,
    isolatedAvailable,
    ...(preferredIsolated === undefined ? {} : { preferredIsolatedProvider: preferredIsolated.kind }),
    ...(inputs.defaultImage === undefined ? {} : { defaultImage: inputs.defaultImage }),
    hostAvailable,
    providers: candidates,
    discoveredDockerSockets,
    diagnostic: buildDiagnostic(runtimeStatus, preferredIsolated, discoveredDockerSockets, candidates),
    probedAt: inputs.now,
  }
}
