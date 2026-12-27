/** Desktop-only wake-up of installed macOS container runtimes after a member chooses one. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { Context } from '@moonweaveai/cordis'
import type { Config } from './config.ts'
import { EnvironmentViewError } from './errors.ts'
import type { ContainerRuntimeReadiness } from './types.ts'

/** The engine Orsus sets up itself on Windows. */
export const WINDOWS_MANAGED_RUNTIME = 'win32-orsus'

/** The rootless engine Orsus sets up itself on Linux. */
export const LINUX_MANAGED_RUNTIME = 'linux-orsus'

interface InstalledRuntime {
  readonly id: string
  readonly label: string
  readonly file: string
  readonly args: readonly string[]
}

/**
 * Restrict launch to known installations on the local Desktop Host. No path or argument comes from the renderer.
 * @param ctx - profile owner.
 * @returns launch choices for the local user.
 */
export function installedRuntimes(ctx: Context): readonly InstalledRuntime[] {
  const profile: unknown = ctx.get('profileContext' as string)
  if (!['darwin', 'win32', 'linux'].includes(process.platform) || typeof process.send !== 'function' || typeof profile !== 'object'
    || profile === null || !('name' in profile) || profile.name !== 'desktop') return []
  // Windows: Orsus sets up its own WSL2 base, so nothing has to be installed beforehand.
  if (process.platform === 'win32') return [{ id: WINDOWS_MANAGED_RUNTIME, label: 'WSL2', file: 'wsl.exe', args: [] }]
  if (process.platform === 'linux') return [{ id: LINUX_MANAGED_RUNTIME, label: 'Podman', file: 'podman', args: [] }]
  const result: InstalledRuntime[] = []
  for (const [id, label, app] of [
    ['darwin-docker-desktop', 'Docker Desktop', '/Applications/Docker.app'],
    ['darwin-orbstack', 'OrbStack', '/Applications/OrbStack.app'],
  ] as const) {
    if (existsSync(app)) result.push({ id, label, file: '/usr/bin/open', args: ['-g', app] })
  }
  const colima = ['/opt/homebrew/bin/colima', '/usr/local/bin/colima'].find(path => existsSync(path))
  if (colima !== undefined && existsSync(join(homedir(), '.colima/default/colima.yaml'))
    && existsSync(join(homedir(), '.colima/_lima/colima'))) {
    result.push({ id: 'darwin-colima', label: 'Colima', file: colima, args: ['start'] })
  }
  return result
}

/**
 * Start the selected installed runtime and wait for a live Engine response. An already running daemon wins.
 * @param ctx - Desktop profile owner.
 * @param id - selected installation.
 * @param config - startup deadline and polling interval.
 * @param probe - fresh engine detection.
 * @param signal - request and coordinator lifetime.
 */
export async function startRuntime(
  ctx: Context,
  id: string,
  config: Config,
  probe: (signal: AbortSignal) => Promise<ContainerRuntimeReadiness>,
  signal: AbortSignal,
): Promise<void> {
  const launch = installedRuntimes(ctx).find(item => item.id === id)
  if (launch === undefined) throw new EnvironmentViewError('Choose an installed local runtime.', 'VIEW_INVALID_INPUT')
  if (id === WINDOWS_MANAGED_RUNTIME || id === LINUX_MANAGED_RUNTIME) {
    const service = ctx.get('containerRuntime' as string) as { bootstrap?(signal: AbortSignal): Promise<void> } | undefined
    if (service?.bootstrap === undefined) throw new EnvironmentViewError('Check the container runtime installation and try again.', 'VIEW_UNSUPPORTED')
    // The provider bounds the setup itself: a first download takes far longer than starting an installed runtime.
    try {
      await service.bootstrap(signal)
    } catch (cause) {
      signal.throwIfAborted()
      throw new EnvironmentViewError(cause instanceof Error ? cause.message : 'Setup failed.', 'ENVIRONMENT_PROVIDER_UNAVAILABLE', { cause })
    }
    return
  }
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(config.runtimeStartTimeoutMs)])
  try {
    const status = await probe(lifetime)
    if (status.canProvisionLocalContainer) return
    if (!status.installOptions.some(item => item.id === id && item.canStart)) {
      throw new EnvironmentViewError('Check the container runtime installation and try again.', 'VIEW_UNSUPPORTED')
    }
    lifetime.throwIfAborted()
    await promisify(execFile)(launch.file, launch.args, {
      signal: lifetime,
      cwd: homedir(),
      env: { HOME: homedir(), PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' },
    })
    while (!(await probe(lifetime)).canProvisionLocalContainer) {
      await delay(config.runtimePollMs, undefined, { signal: lifetime })
    }
  } catch (cause) {
    signal.throwIfAborted()
    throw new EnvironmentViewError(
      `Open ${launch.label}, finish its setup and check again.`,
      'ENVIRONMENT_PROVIDER_UNAVAILABLE', { cause },
    )
  }
}
