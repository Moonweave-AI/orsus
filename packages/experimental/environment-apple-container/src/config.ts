/**
 * Validated configuration schema and explicit resolution step for
 * `@moonweaveai/dsh-experimental-environment-apple-container`.
 * Every binary path, timeout, port, resource default, and directory is a validated Config field.
 * @module @moonweaveai/dsh-experimental-environment-apple-container/config
 */

import { arch, homedir, platform, release } from 'node:os'
import { isAbsolute, join, posix, resolve } from 'node:path'
import type { HelperLaunch } from '@moonweaveai/dsh-remote-helper'
import { z as zod } from 'zod'
import { assertHostPathNotHome } from './isolation.ts'
import type { Config } from './index.ts'
import type {
  AppleContainerHostInfo,
  AppleContainerSpec,
} from './types.ts'

/** Maximum timer delay Node accepts, in milliseconds. */
export const MAX_TIMER_MS = 2_147_483_647

/** Highest 32-bit vsock port number. */
export const MAX_VSOCK_PORT = 0xffff_ffff

/** Maximum length of `socketDirectory` so `<dir>/<16-hex>/<socketName>` stays within macOS's 104-byte Unix sun_path limit. */
const MAX_SOCKET_DIRECTORY_BYTES = 64

const HEX_64 = /^[0-9a-f]{64}$/
const NETWORK_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

const absoluteGuestPath = zod.string()
  .startsWith('/', 'must be an absolute POSIX path')
  .refine(value => !hasControlChar(value), 'must not contain control characters')
  .refine(value => value !== '/', 'must not be "/"')

const sha256 = zod.string().regex(HEX_64, 'must be a lowercase 64-character SHA-256 hex digest')

const strictConfigSchema = zod.object({
  binaryPath: zod.string()
    .min(1, 'must be a non-empty executable name or path')
    .refine(value => !/\s/u.test(value) && !hasControlChar(value), 'must not contain whitespace or control characters'),
  minDarwinMajor: zod.number().int().min(1).max(999),
  transport: zod.enum(['auto', 'vsock', 'exec-stdio']),
  vsockAdminPort: zod.number().int().min(1).max(MAX_VSOCK_PORT),
  vsockHandshakeTimeoutMs: zod.number().int().min(1).max(MAX_TIMER_MS),
  helperPath: absoluteGuestPath,
  helperIntegrityPath: absoluteGuestPath,
  helperHash: sha256.optional(),
  helperLaunch: zod.discriminatedUnion('kind', [
    zod.object({ kind: zod.literal('executable') }).strict(),
    zod.object({
      kind: zod.literal('node-script'),
      node: absoluteGuestPath,
      bootstrapPath: absoluteGuestPath.optional(),
      bootstrapHash: sha256.optional(),
    }).strict(),
  ]),
  workspace: absoluteGuestPath,
  readOnlyRootfs: zod.boolean(),
  networkName: zod.string().regex(NETWORK_NAME, 'must start with a letter or digit and contain only letters, digits, "_", ".", and "-"').optional(),
  volumesDirectory: zod.string().min(1).refine(value => !hasControlChar(value), 'must not contain control characters').optional(),
  socketDirectory: zod.string().min(1).refine(value => !hasControlChar(value), 'must not contain control characters').optional(),
  defaultCpus: zod.number().min(0.1),
  defaultMemoryMiB: zod.number().int().min(64),
  commandTimeoutMs: zod.number().int().min(1).max(MAX_TIMER_MS),
  stopTimeoutSeconds: zod.number().int().min(1).max(3_600),
  killGraceMs: zod.number().int().min(1).max(60_000),
  maxOutputBytes: zod.number().int().min(1024).max(64 * 1024 * 1024),
  requestTimeoutMs: zod.number().int().min(1).max(MAX_TIMER_MS),
  maxFrameBytes: zod.number().int().min(1024).max(64 * 1024 * 1024),
  maxPending: zod.number().int().min(1).max(128),
  leaseMs: zod.number().int().min(3_000).max(600_000),
}).strict()

/**
 * Read live Host operating-system facts for `probe()` and mount safety checks.
 * @returns current platform, architecture, kernel release, home directory, and POSIX uid when present.
 */
export function readHostInfo(): AppleContainerHostInfo {
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  return {
    platform: platform(),
    arch: arch(),
    release: release(),
    homeDir: homedir(),
    ...(uid === undefined ? {} : { uid }),
  }
}

function normalizeGuestPath(path: string, field: string): string {
  const normalized = posix.normalize(path).replace(/\/+$/u, '')
  if (!normalized.startsWith('/')) {
    throw new Error(`environment-apple-container: \`${field}\` must be an absolute POSIX path other than "/"`)
  }
  return normalized
}

type ParsedHelperLaunch = zod.infer<typeof strictConfigSchema>['helperLaunch']

function normalizeLaunch(launch: ParsedHelperLaunch): HelperLaunch {
  if (launch.kind === 'executable') return { kind: 'executable' }
  const { bootstrapPath, bootstrapHash } = launch
  if ((bootstrapPath === undefined) !== (bootstrapHash === undefined)) {
    throw new Error('environment-apple-container: `helperLaunch.bootstrapPath` and `helperLaunch.bootstrapHash` must be set together')
  }
  if (bootstrapPath !== undefined && bootstrapHash !== undefined) {
    return {
      kind: 'node-script',
      node: normalizeGuestPath(launch.node, 'helperLaunch.node'),
      bootstrapPath: normalizeGuestPath(bootstrapPath, 'helperLaunch.bootstrapPath'),
      bootstrapHash,
    }
  }
  return {
    kind: 'node-script',
    node: normalizeGuestPath(launch.node, 'helperLaunch.node'),
  }
}

function resolveHostDir(
  configured: string | undefined,
  fallback: string,
  field: string,
  hostHome: string,
): string {
  const candidate = configured ?? fallback
  if (!isAbsolute(candidate)) {
    throw new Error(`environment-apple-container: \`${field}\` must be an absolute host path`)
  }
  const resolved = resolve(candidate)
  assertHostPathNotHome(resolved, hostHome, field)
  return resolved
}

/**
 * Validate plugin configuration at load and resolve omitted host directories into an explicit
 * {@link AppleContainerSpec}. Rejects unknown keys, invalid ranges, unpaired bootstrap fields,
 * non-absolute paths, and directories that equal or enclose the Host home directory.
 * @param config - loader configuration object produced by {@link Config}.
 * @param host - host OS facts used to resolve default directories and verify home-directory exclusion.
 * @returns frozen, fully specified provider settings.
 * @throws Error when any configuration field is invalid or misconfigured.
 */
export function resolveAppleContainerConfig(
  config: Config,
  host: AppleContainerHostInfo = readHostInfo(),
): AppleContainerSpec {
  const parsed = strictConfigSchema.safeParse(config)
  if (!parsed.success) {
    const issue = parsed.error.issues[0] as (typeof parsed.error.issues)[number]
    const field = issue.path.join('.')
    if (issue.code === 'unrecognized_keys') {
      const keys = issue.keys.map(key => `"${field === '' ? key : `${field}.${key}`}"`).join(', ')
      throw new Error(`environment-apple-container: unknown config key ${keys}`)
    }
    throw new Error(`environment-apple-container: \`${field}\` ${issue.message}`)
  }

  const data = parsed.data
  const helperLaunch = normalizeLaunch(data.helperLaunch)
  const defaultVolumesDir = join(host.homeDir, '.dsh', 'environments', 'apple-container', 'volumes')
  const uidSegment = host.uid === undefined ? 'u' : String(host.uid)
  const defaultSocketDir = `/tmp/dsh-ac-${uidSegment}`

  const volumesDirectory = resolveHostDir(data.volumesDirectory, defaultVolumesDir, 'volumesDirectory', host.homeDir)
  const socketDirectory = resolveHostDir(data.socketDirectory, defaultSocketDir, 'socketDirectory', host.homeDir)

  if (Buffer.byteLength(socketDirectory, 'utf8') > MAX_SOCKET_DIRECTORY_BYTES) {
    throw new Error(
      `environment-apple-container: \`socketDirectory\` (${socketDirectory}) exceeds ${MAX_SOCKET_DIRECTORY_BYTES} bytes and risks exceeding the macOS Unix socket path limit`,
    )
  }

  return Object.freeze({
    binaryPath: data.binaryPath,
    minDarwinMajor: data.minDarwinMajor,
    transport: data.transport,
    vsockAdminPort: data.vsockAdminPort,
    vsockHandshakeTimeoutMs: data.vsockHandshakeTimeoutMs,
    helperPath: normalizeGuestPath(data.helperPath, 'helperPath'),
    helperIntegrityPath: normalizeGuestPath(data.helperIntegrityPath, 'helperIntegrityPath'),
    ...(data.helperHash === undefined ? {} : { helperHash: data.helperHash }),
    helperLaunch,
    workspace: normalizeGuestPath(data.workspace, 'workspace'),
    readOnlyRootfs: data.readOnlyRootfs,
    ...(data.networkName === undefined ? {} : { networkName: data.networkName }),
    volumesDirectory,
    socketDirectory,
    defaultCpus: data.defaultCpus,
    defaultMemoryMiB: data.defaultMemoryMiB,
    commandTimeoutMs: data.commandTimeoutMs,
    stopTimeoutSeconds: data.stopTimeoutSeconds,
    killGraceMs: data.killGraceMs,
    maxOutputBytes: data.maxOutputBytes,
    requestTimeoutMs: data.requestTimeoutMs,
    maxFrameBytes: data.maxFrameBytes,
    maxPending: data.maxPending,
    leaseMs: data.leaseMs,
  })
}
