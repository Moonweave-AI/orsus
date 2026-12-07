/**
 * Engine identification from the `/version` and `/info` documents.
 * @module @moonweaveai/cantilune-experimental-environment-docker/runtime
 */

import type { EngineVersion, EngineInfo } from './engine.ts'
import type { EngineDescription, EngineFlavor } from './types.ts'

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
 * Identify the Engine behind a socket.
 * @param version - parsed `/version` document.
 * @param info - parsed `/info` document.
 * @returns flavor, versions, rootless status, and available OCI runtimes. Podman, OrbStack, Colima,
 *   and Docker Desktop are recognized by their product names; everything else with a Docker product
 *   name is `docker-engine` and the rest `unknown`. A daemon is rootless when its security options
 *   include `name=rootless` or Podman reports `Host.Security.Rootless`.
 */
export function describeEngine(version: EngineVersion, info: EngineInfo): EngineDescription {
  return {
    flavor: flavorOf(version, info),
    version: version.Version,
    apiVersion: version.ApiVersion,
    rootless: (info.SecurityOptions ?? []).includes('name=rootless') || info.Host?.Security?.Rootless === true,
    runtimes: Object.keys(info.Runtimes ?? {}),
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
