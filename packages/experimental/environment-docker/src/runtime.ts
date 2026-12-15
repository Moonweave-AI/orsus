/**
 * Engine identification from the `/version` and `/info` documents.
 * @module @moonweaveai/orsus-experimental-environment-docker/runtime
 */

import type { EngineVersion, EngineInfo } from './engine.ts'
import type { ContainerRuntimeKind, EngineDescription, EngineFlavor } from './types.ts'

/* v8 ignore next 3 -- closed-union exhaustiveness helper; every member is handled by callers. */
function assertNever(value: never): never {
  throw new Error(`Unexpected container runtime kind: ${String(value)}`)
}

function flavorOf(version: EngineVersion, info: EngineInfo): EngineFlavor {
  const product = `${version.Components.map(component => component.Name).join(' ')} ${version.Platform?.Name ?? ''}`.toLowerCase()
  const host = `${info.OperatingSystem ?? ''} ${info.Name ?? ''}`.toLowerCase()
  if (product.includes('podman')) return 'podman'
  if (host.includes('orbstack')) return 'orbstack'
  if (host.includes('colima')) return 'colima'
  if (host.includes('docker desktop')) return 'docker-desktop'
  if (product.includes('docker')) return 'docker-engine'
  return 'unknown'
}

/**
 * Normalize Engine or Host CPU architecture strings to canonical OCI architecture names.
 * @param raw - raw architecture string such as `'x86_64'`, `'x64'`, `'aarch64'`, or `'arm64'`.
 * @returns normalized architecture name, or `undefined` when `raw` is absent or blank.
 */
export function normalizeContainerArch(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim().toLowerCase()
  if (trimmed === undefined || trimmed === '') return undefined
  if (trimmed === 'x86_64' || trimmed === 'x64') return 'amd64'
  if (trimmed === 'aarch64') return 'arm64'
  return trimmed
}

/**
 * Identify the Engine behind a socket.
 * @param version - parsed `/version` document.
 * @param info - parsed `/info` document.
 * @returns flavor, versions, normalized architecture, rootless and security metadata,
 *   available OCI runtimes, and host CPU/memory capacity when reported. Podman, OrbStack,
 *   Colima, and Docker Desktop are recognized by their product names; everything else with
 *   a Docker product name is `docker-engine` and the rest `unknown`. A daemon is rootless
 *   when its security options include `name=rootless` or Podman reports `Host.Security.Rootless`.
 */
export function describeEngine(version: EngineVersion, info: EngineInfo): EngineDescription {
  const securityOptions = Object.freeze([...(info.SecurityOptions ?? [])])
  const arch = normalizeContainerArch(version.Arch ?? info.Architecture)
  const cpus = typeof info.NCPU === 'number' && Number.isFinite(info.NCPU) && info.NCPU > 0
    ? Math.trunc(info.NCPU)
    : undefined
  const memoryBytes = typeof info.MemTotal === 'number' && Number.isFinite(info.MemTotal) && info.MemTotal > 0
    ? Math.trunc(info.MemTotal)
    : undefined
  return {
    flavor: flavorOf(version, info),
    version: version.Version,
    apiVersion: version.ApiVersion,
    ...(arch === undefined ? {} : { arch }),
    ...(info.OperatingSystem === undefined ? {} : { operatingSystem: info.OperatingSystem }),
    ...(info.KernelVersion === undefined ? {} : { kernelVersion: info.KernelVersion }),
    rootless: securityOptions.includes('name=rootless') || info.Host?.Security?.Rootless === true,
    securityOptions,
    runtimes: Object.keys(info.Runtimes ?? {}),
    ...(cpus === undefined ? {} : { cpus }),
    ...(memoryBytes === undefined ? {} : { memoryBytes }),
  }
}

/**
 * Return the product display name for a {@link ContainerRuntimeKind}.
 * @param kind - local container runtime kind.
 * @returns human-readable runtime display name.
 */
export function runtimeDisplayName(kind: ContainerRuntimeKind): string {
  switch (kind) {
    case 'docker-desktop':
      return 'Docker Desktop'
    case 'colima':
      return 'Colima'
    case 'orbstack':
      return 'OrbStack'
    case 'podman-machine':
      return 'Podman Machine'
    case 'podman-rootless':
      return 'Podman (rootless)'
    case 'docker-engine':
      return 'Docker Engine'
    case 'docker-desktop-wsl2':
      return 'Docker Desktop (WSL2)'
    case 'custom':
      return 'Custom Container Engine'
    /* v8 ignore next 2 -- ContainerRuntimeKind is closed and every member is handled above. */
    default:
      return assertNever(kind)
  }
}

/**
 * Infer a best-effort {@link ContainerRuntimeKind} from a socket path and Host platform before probing.
 * @param socketPath - normalized Unix socket path or Windows named pipe.
 * @param platform - Host platform.
 * @returns expected runtime kind for this socket path.
 */
export function inferKindFromSocketPath(socketPath: string, platform: NodeJS.Platform): ContainerRuntimeKind {
  const lower = socketPath.toLowerCase()
  if (lower.includes('dockerdesktoplinuxengine')) return 'docker-desktop-wsl2'
  if (lower.includes('\\.\\pipe\\docker_engine') || lower.includes('.docker/run/docker.sock') || lower.includes('.docker/desktop/docker.sock')) {
    return 'docker-desktop'
  }
  if (lower.includes('orbstack')) return 'orbstack'
  if (lower.includes('colima')) return 'colima'
  if (lower.includes('podman/machine') || lower.includes('podman-machine')) return 'podman-machine'
  if (lower.includes('podman')) return platform === 'linux' ? 'podman-rootless' : 'podman-machine'
  if (lower === '/var/run/docker.sock' || lower === '/run/docker.sock' || lower.endsWith('/docker.sock')) {
    return platform === 'linux' ? 'docker-engine' : 'custom'
  }
  return 'custom'
}

/**
 * Classify the final {@link ContainerRuntimeKind} from live Engine `/version` and `/info` metadata,
 * the probed candidate slot, the socket path, and the Host platform.
 * @param description - parsed Engine description from {@link describeEngine}.
 * @param candidateKind - candidate slot kind probed.
 * @param socketPath - socket path that answered.
 * @param platform - Host platform.
 * @returns classified {@link ContainerRuntimeKind}.
 */
export function classifyRuntimeKind(
  description: EngineDescription,
  candidateKind: ContainerRuntimeKind,
  socketPath: string,
  platform: NodeJS.Platform,
): ContainerRuntimeKind {
  const lowerSocket = socketPath.toLowerCase()
  const wslSignal = `${description.operatingSystem ?? ''} ${description.kernelVersion ?? ''}`.toLowerCase()
  const isWsl2 = candidateKind === 'docker-desktop-wsl2'
    || lowerSocket.includes('dockerdesktoplinuxengine')
    || (platform === 'win32' && (wslSignal.includes('wsl') || wslSignal.includes('microsoft')))

  switch (description.flavor) {
    case 'podman': {
      if (candidateKind === 'podman-machine' || platform === 'darwin' || platform === 'win32'
        || lowerSocket.includes('podman/machine') || lowerSocket.includes('podman-machine')) {
        return 'podman-machine'
      }
      if (description.rootless || candidateKind === 'podman-rootless') return 'podman-rootless'
      return candidateKind === 'custom' ? 'custom' : 'podman-rootless'
    }
    case 'orbstack':
      return 'orbstack'
    case 'colima':
      return 'colima'
    case 'docker-desktop':
      return isWsl2 ? 'docker-desktop-wsl2' : 'docker-desktop'
    case 'docker-engine': {
      if (isWsl2) return 'docker-desktop-wsl2'
      if (candidateKind === 'docker-desktop' || candidateKind === 'colima' || candidateKind === 'orbstack') {
        return candidateKind
      }
      return 'docker-engine'
    }
    case 'unknown':
      return candidateKind
    /* v8 ignore next 2 -- EngineFlavor is closed and every member is handled above. */
    default:
      return assertNever(description.flavor)
  }
}

/**
 * Render an engine description for {@link ProbeResult.runtime}.
 * @param description - result of {@link describeEngine}.
 * @returns for example `podman 5.2.0 (rootless)`.
 */
export function engineLabel(description: EngineDescription): string {
  return `${description.flavor} ${description.version}${description.rootless ? ' (rootless)' : ''}`
}
