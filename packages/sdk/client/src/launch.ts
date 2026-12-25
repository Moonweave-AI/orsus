/**
 * Resolve the public SDK launch configuration to one orsus subprocess.
 * @module @moonweaveai/orsus-sdk-client/launch
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { HarnessClientOptions } from './types.ts'

/** Default bound for a profile to answer the SDK initialize handshake. */
export const DEFAULT_INITIALIZE_TIMEOUT_MS = 10_000

/** Internal generic process launch used by the transport and fake-runtime tests. */
export interface RuntimeProcessOptions {
  command: string
  args: string[]
  cwd?: string
  /** Materialize the complete child environment when the client starts its subprocess. */
  environment: () => NodeJS.ProcessEnv
  description: string
  initializeTimeoutMs: number
  requestTimeoutMs?: number
  shutdownTimeoutMs?: number
  disposeEofGraceMs?: number
  disposeGraceMs?: number
}

/** Node argv plus internal profile patches required by one resolved orsus entry. */
export interface OrsusNodeLaunch {
  /** Arguments before the profile selector. */
  nodeArgs: string[]
  /** Internal patches applied below caller-supplied patches. */
  patches: string[]
  /** Environment values required by the resolved entry mode. */
  environment: NodeJS.ProcessEnv
}

interface PackageManifest {
  version?: unknown
  bin?: unknown
}

/** Read a package manifest from one resolved package.json URL. */
function manifest(url: string): PackageManifest {
  return JSON.parse(readFileSync(fileURLToPath(url), 'utf8')) as PackageManifest
}

/**
 * Resolve and version-check an orsus executable from package manifests.
 * @param orsusManifestUrl - resolved URL of the orsus package manifest.
 * @param clientManifestUrl - resolved URL of the SDK client manifest.
 * @returns the absolute orsus executable path.
 */
export function resolveOrsusBinFromManifests(orsusManifestUrl: string, clientManifestUrl: string): string {
  const orsusManifest = manifest(orsusManifestUrl)
  const clientManifest = manifest(clientManifestUrl)
  if (typeof orsusManifest.version !== 'string' || orsusManifest.version !== clientManifest.version) {
    throw new Error(`orsus SDK client ${String(clientManifest.version)} requires the same orsus version, got ${String(orsusManifest.version)}`)
  }
  const bin = typeof orsusManifest.bin === 'object' && orsusManifest.bin !== null
    ? (orsusManifest.bin as Record<string, unknown>).orsus
    : orsusManifest.bin
  if (typeof bin !== 'string' || bin === '') throw new Error('@moonweaveai/orsus declares no orsus executable')
  return resolve(dirname(fileURLToPath(orsusManifestUrl)), bin)
}

/**
 * Resolve and version-check the built orsus executable installed with this SDK.
 * @returns the absolute built executable path, whether or not it exists in a source checkout.
 */
export function installedOrsusBin(): string {
  return resolveOrsusBinFromManifests(
    import.meta.resolve('@moonweaveai/orsus/package.json'),
    new URL('../package.json', import.meta.url).href,
  )
}

/**
 * Resolve the Node launch for one same-version orsus package.
 * @param orsusManifestUrl - resolved URL of the orsus package manifest.
 * @param clientManifestUrl - resolved URL of the SDK client manifest.
 * @param sourceLoaderUrl - optional absolute tsx loader URL for deterministic tests.
 * @returns built output, or the source entry plus its compatibility patch and tsx environment.
 */
export function resolveOrsusNodeLaunchFromManifests(
  orsusManifestUrl: string,
  clientManifestUrl: string,
  sourceLoaderUrl?: string,
): OrsusNodeLaunch {
  const bin = resolveOrsusBinFromManifests(orsusManifestUrl, clientManifestUrl)
  if (existsSync(bin)) return { nodeArgs: [bin], patches: [], environment: {} }

  const packageDir = dirname(fileURLToPath(orsusManifestUrl))
  const sourceBin = resolve(packageDir, 'src/bin.ts')
  const sourcePatch = resolve(packageDir, 'src/sdk-source.cordis.patch.yml')
  const sourceTsconfig = resolve(packageDir, 'tsconfig.json')
  if (!existsSync(sourceBin) || !existsSync(sourcePatch) || !existsSync(sourceTsconfig)) {
    throw new Error(
      `@moonweaveai/orsus is missing its built executable ${bin} and complete source launch files ${sourceBin}, ${sourcePatch}, ${sourceTsconfig}`,
    )
  }
  const loader = sourceLoaderUrl ?? import.meta.resolve('tsx/esm')
  return {
    nodeArgs: ['--import', loader, sourceBin],
    patches: [sourcePatch],
    environment: { TSX_TSCONFIG_PATH: sourceTsconfig },
  }
}

/**
 * Resolve the installed orsus package to a built or source Node launch.
 * @returns the launch descriptor for the current checkout or installed package.
 */
function installedOrsusNodeLaunch(): OrsusNodeLaunch {
  return resolveOrsusNodeLaunchFromManifests(
    import.meta.resolve('@moonweaveai/orsus/package.json'),
    new URL('../package.json', import.meta.url).href,
  )
}

/**
 * Resolve caller-relative filesystem inputs and construct canonical orsus argv.
 * @param options - public SDK launch options.
 * @param callerCwd - parent-process directory used for lexical resolution.
 * @returns one generic subprocess spec for the JSON-RPC transport.
 */
export function resolveOrsusLaunch(
  options: HarnessClientOptions = {},
  callerCwd: string = process.cwd(),
): RuntimeProcessOptions {
  const profile = options.profile ?? 'sdk'
  const orsusLaunch = options.orsusBin === undefined
    ? installedOrsusNodeLaunch()
    : { nodeArgs: [resolve(callerCwd, options.orsusBin)], patches: [], environment: {} }
  const patches = [
    ...orsusLaunch.patches,
    ...(options.patches ?? []).map(path => resolve(callerCwd, path)),
  ]
  const orsusHome = options.orsusHome === undefined ? undefined : resolve(callerCwd, options.orsusHome)
  return {
    command: process.execPath,
    args: [...orsusLaunch.nodeArgs, '--profile', profile, ...patches.flatMap(path => ['--patch', path])],
    ...options.processCwd === undefined ? {} : { cwd: resolve(callerCwd, options.processCwd) },
    environment: () => ({
      ...(options.env ?? process.env),
      ...orsusLaunch.environment,
      ...orsusHome === undefined ? {} : { ORSUS_HOME: orsusHome, DSH_HOME: orsusHome },
    }),
    description: `orsus profile ${JSON.stringify(profile)}`,
    initializeTimeoutMs: options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS,
    ...options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs },
    ...options.shutdownTimeoutMs === undefined ? {} : { shutdownTimeoutMs: options.shutdownTimeoutMs },
    ...options.disposeEofGraceMs === undefined ? {} : { disposeEofGraceMs: options.disposeEofGraceMs },
    ...options.disposeGraceMs === undefined ? {} : { disposeGraceMs: options.disposeGraceMs },
  }
}
