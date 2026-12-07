/**
 * Explicit mount isolation policy, private per-instance directory lifecycle, and guest-side
 * isolation probes (`/proc`, other environments' volumes, Host home, and host runtime sockets).
 * @module @moonweaveai/cantilune-experimental-environment-apple-container/isolation
 */

import { createHash } from 'node:crypto'
import { lstat, mkdir, realpath, rm, unlink } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import {
  EnvironmentError,
  isValidVolumeName,
  volumeMountPathProblem,
  type EnvironmentId,
  type EnvironmentVolumeSpec,
} from '@moonweaveai/cantilune-experimental-environment'
import {
  RemoteOperationError,
  targetSchema,
  type RemoteHelperConnection,
} from '@moonweaveai/cantilune-remote-helper'
import { z } from 'zod'
import type {
  IsolationProbeCheck,
  IsolationProbeClient,
  IsolationProbeInput,
  IsolationProbeReport,
  PreparedInstanceMounts,
  PreparedVolumeMount,
} from './types.ts'

/** Default Host container control socket paths that must never be present inside an isolated VM. */
export const DEFAULT_FORBIDDEN_HOST_SOCKETS: readonly string[] = [
  '/var/run/docker.sock',
  '/run/docker.sock',
]

/**
 * Verify that a host directory used for volumes or helper sockets is neither the Host home
 * directory itself nor an ancestor of it (such as `/` or `/Users`).
 * @param candidate - resolved absolute host path.
 * @param hostHome - Host user home directory.
 * @param label - field or path label used in error messages.
 * @throws Error when `candidate` equals or encloses `hostHome`.
 */
export function assertHostPathNotHome(candidate: string, hostHome: string, label: string): void {
  const normalizedCandidate = resolve(candidate)
  const normalizedHome = resolve(hostHome)
  if (normalizedCandidate === normalizedHome) {
    throw new Error(`environment-apple-container: \`${label}\` must not be the Host home directory (${normalizedHome})`)
  }
  const prefix = normalizedCandidate.endsWith(sep) ? normalizedCandidate : `${normalizedCandidate}${sep}`
  if (normalizedHome.startsWith(prefix)) {
    throw new Error(`environment-apple-container: \`${label}\` (${normalizedCandidate}) must not enclose the Host home directory`)
  }
}

/**
 * Derive a deterministic, valid container instance name from an {@link EnvironmentId}.
 * @param id - durable environment identifier.
 * @returns lowercase alphanumeric-and-hyphen container name bounded to 58 characters.
 */
export function containerNameOf(id: EnvironmentId): string {
  const cleaned = id.toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '')
  const suffix = createHash('sha256').update(id).digest('hex').slice(0, 12)
  const prefix = cleaned.length === 0 ? 'env' : cleaned.slice(0, 32).replace(/-+$/u, '')
  return `cantilune-${prefix}-${suffix}`
}

/**
 * Derive a short (16-hex) per-instance subdirectory name for Unix helper sockets so socket paths
 * stay well under macOS's 104-byte `sun_path` limit.
 * @param instanceId - container instance name.
 * @returns 16 lowercase hexadecimal characters.
 */
export function socketDirKeyOf(instanceId: string): string {
  return createHash('sha256').update(instanceId).digest('hex').slice(0, 16)
}

async function ensurePrivateDirectory(path: string): Promise<string> {
  try {
    await mkdir(path, { recursive: true, mode: 0o700 })
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST' || code === 'ENOTDIR') {
      throw new EnvironmentError(
        `Apple container host directory '${path}' must be a real directory, not a symbolic link or file.`,
        'ENVIRONMENT_INPUT_INVALID',
        { provider: 'apple-container', cause: error },
      )
    }
    throw error
  }
  const info = await lstat(path)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new EnvironmentError(
      `Apple container host directory '${path}' must be a real directory, not a symbolic link or file.`,
      'ENVIRONMENT_INPUT_INVALID',
      { provider: 'apple-container' },
    )
  }
  return realpath(path)
}

/**
 * Compute and create the private (`0o700`) per-instance socket directory and explicit persistent
 * volume directories for one container. Every volume host path stays strictly beneath
 * `<volumesDirectory>/<instanceId>` and never exposes the Host home directory.
 * @param instanceId - deterministic container name.
 * @param volumes - explicit volume mounts declared in `EnvironmentSpec.volumes`.
 * @param volumesDirectory - provider's validated host volume root directory.
 * @param socketDirectory - provider's validated short host socket root directory.
 * @param hostHome - Host user home directory that must never be mounted.
 * @returns validated socket directory, per-instance volume root, and explicit bind mounts.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` on invalid volume names, paths, or symlink escapes.
 */
export async function prepareInstanceMounts(
  instanceId: string,
  volumes: readonly EnvironmentVolumeSpec[],
  volumesDirectory: string,
  socketDirectory: string,
  hostHome: string,
): Promise<PreparedInstanceMounts> {
  const socketRoot = await ensurePrivateDirectory(socketDirectory)
  const instanceSocketDir = await ensurePrivateDirectory(join(socketRoot, socketDirKeyOf(instanceId)))
  const volumesBase = await ensurePrivateDirectory(volumesDirectory)
  const instanceVolumesRoot = await ensurePrivateDirectory(join(volumesBase, instanceId))

  const seenMounts = new Set<string>()
  const mounts: PreparedVolumeMount[] = []

  for (const volume of volumes) {
    if (!isValidVolumeName(volume.name)) {
      throw new EnvironmentError(
        `Volume name ${JSON.stringify(volume.name)} is invalid for Apple container mounts.`,
        'ENVIRONMENT_INPUT_INVALID',
        { provider: 'apple-container' },
      )
    }
    const mountProblem = volumeMountPathProblem(volume.mountPath)
    if (mountProblem !== undefined) {
      throw new EnvironmentError(
        `Volume '${volume.name}' mountPath ${JSON.stringify(volume.mountPath)} ${mountProblem}.`,
        'ENVIRONMENT_INPUT_INVALID',
        { provider: 'apple-container' },
      )
    }
    if (seenMounts.has(volume.mountPath)) {
      throw new EnvironmentError(
        `Duplicate volume mountPath '${volume.mountPath}'.`,
        'ENVIRONMENT_INPUT_INVALID',
        { provider: 'apple-container' },
      )
    }
    seenMounts.add(volume.mountPath)

    const hostDir = await ensurePrivateDirectory(join(instanceVolumesRoot, volume.name))
    const requiredPrefix = `${instanceVolumesRoot}${sep}`
    /* v8 ignore next 7 -- defense-in-depth guard after symlink rejection and volume-name validation. */
    if (!hostDir.startsWith(requiredPrefix)) {
      throw new EnvironmentError(
        `Volume '${volume.name}' resolved outside the instance volume root.`,
        'ENVIRONMENT_INPUT_INVALID',
        { provider: 'apple-container' },
      )
    }
    assertHostPathNotHome(hostDir, hostHome, `volume "${volume.name}"`)
    mounts.push({
      name: volume.name,
      hostPath: hostDir,
      mountPath: volume.mountPath,
      readOnly: volume.readOnly,
    })
  }

  return {
    socketDirectory: instanceSocketDir,
    volumesRoot: instanceVolumesRoot,
    mounts,
  }
}

/**
 * Remove a provider-owned directory without ever following a symbolic link into its target.
 * Missing paths are ignored cleanly.
 * @param path - absolute host path owned by the provider.
 * @returns resolution once the directory or link is removed.
 */
export async function removeOwnedDirectory(path: string): Promise<void> {
  let info: Awaited<ReturnType<typeof lstat>>
  try {
    info = await lstat(path)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  if (info.isSymbolicLink()) {
    await unlink(path)
    return
  }
  await rm(path, { recursive: true, force: true })
}

const lstatResponseSchema = z.object({ type: z.string() }).nullable()

/**
 * Build an {@link IsolationProbeClient} backed by a live {@link RemoteHelperConnection}
 * (`fs.lstat`, `fs.resolve`, and `fs.readText`).
 * @param connection - verified helper connection for a running container environment.
 * @returns probe client inspecting paths inside the guest VM.
 */
export function createHelperIsolationProbeClient(connection: RemoteHelperConnection): IsolationProbeClient {
  return {
    async pathExists(path: string, signal?: AbortSignal): Promise<boolean> {
      const stat = await connection.request('fs.lstat', { path }, lstatResponseSchema, signal)
      return stat !== null
    },
    async readText(path: string, signal?: AbortSignal): Promise<string | undefined> {
      const exists = await connection.request('fs.lstat', { path }, lstatResponseSchema, signal)
      if (exists === null) return undefined
      const target = await connection.request('fs.resolve', { path }, targetSchema, signal)
      try {
        return await connection.request('fs.readText', { target }, z.string(), signal)
      } catch (error: unknown) {
        if (error instanceof RemoteOperationError && error.code === 'FS_NOT_FOUND') return undefined
        throw error
      }
    },
  }
}

/**
 * Run the four required isolation probes inside a running container environment:
 * 1. `/proc`: guest has its own Linux `/proc` namespace and does not expose the Host process.
 * 2. `other-volumes`: another environment's volume path is absent inside this VM.
 * 3. `host-home`: the Host home directory is absent inside this VM.
 * 4. `host-sockets`: Host container control sockets (Docker and any configured sockets) are absent.
 * @param client - guest-side path and file inspection client.
 * @param input - Host facts and sibling-environment volume path to verify absent.
 * @param signal - cancels the probes.
 * @returns structured report naming every check outcome.
 */
export async function runIsolationProbes(
  client: IsolationProbeClient,
  input: IsolationProbeInput,
  signal?: AbortSignal,
): Promise<IsolationProbeReport> {
  const checks: IsolationProbeCheck[] = []

  // 1. /proc isolation: Linux guest /proc/1/cmdline exists and does not expose the Host process.
  const initCmdline = await client.readText('/proc/1/cmdline', signal)
  const hostPidCmdline = await client.readText(`/proc/${input.hostPid}/cmdline`, signal)
  if (initCmdline === undefined) {
    checks.push({
      name: 'proc',
      passed: false,
      detail: '/proc/1/cmdline is missing; expected an isolated Linux guest /proc filesystem.',
    })
  } else if (initCmdline.includes('launchd') || initCmdline.includes(input.hostCmdlineMarker)) {
    checks.push({
      name: 'proc',
      passed: false,
      detail: `/proc/1/cmdline exposed a Host process signature (${JSON.stringify(initCmdline)}).`,
    })
  } else if (hostPidCmdline !== undefined && hostPidCmdline.includes(input.hostCmdlineMarker)) {
    checks.push({
      name: 'proc',
      passed: false,
      detail: `/proc/${input.hostPid}/cmdline exposed the Host process inside the guest.`,
    })
  } else {
    checks.push({
      name: 'proc',
      passed: true,
      detail: `guest /proc is isolated; Host PID ${input.hostPid} is not visible.`,
    })
  }

  // 2. Other environments' volumes must not be present.
  const otherVolumeVisible = await client.pathExists(input.otherEnvironmentVolumePath, signal)
  checks.push({
    name: 'other-volumes',
    passed: !otherVolumeVisible,
    detail: otherVolumeVisible
      ? `sibling environment volume path '${input.otherEnvironmentVolumePath}' is visible inside the guest.`
      : `sibling environment volume path '${input.otherEnvironmentVolumePath}' is absent.`,
  })

  // 3. Host home directory must not be mounted.
  const hostHomeVisible = await client.pathExists(input.hostHome, signal)
  checks.push({
    name: 'host-home',
    passed: !hostHomeVisible,
    detail: hostHomeVisible
      ? `Host home directory '${input.hostHome}' is visible inside the guest.`
      : `Host home directory '${input.hostHome}' is absent.`,
  })

  // 4. Host runtime sockets (Docker socket and any configured sockets) must be absent.
  const socketsToCheck = input.forbiddenSockets ?? DEFAULT_FORBIDDEN_HOST_SOCKETS
  const exposedSockets: string[] = []
  for (const socketPath of socketsToCheck) {
    if (await client.pathExists(socketPath, signal)) exposedSockets.push(socketPath)
  }
  checks.push({
    name: 'host-sockets',
    passed: exposedSockets.length === 0,
    detail: exposedSockets.length === 0
      ? `checked ${socketsToCheck.length} host socket path(s); none are visible.`
      : `host runtime socket(s) visible inside the guest: ${exposedSockets.join(', ')}.`,
  })

  return {
    passed: checks.every(check => check.passed),
    checks,
  }
}
