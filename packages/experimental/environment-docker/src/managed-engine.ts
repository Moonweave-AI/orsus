/** Locate the Desktop runtime beside the standalone Node, and the private macOS engine that ships in it. */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'

interface EngineModule {
  engineSocketPath(): string
  ensureManagedEngine(signal?: AbortSignal): Promise<string>
  stopManagedEngine(): Promise<void>
}

/**
 * The `runtime` resource directory of a packaged Desktop, the same layout on macOS, Windows and Linux.
 * @param execPath - executable of this process.
 * @param platform - Host platform, which names the Node executable.
 * @returns the directory, absent when this process is not the Desktop's own Node.
 */
export function desktopRuntimeRoot(
  execPath: string = process.execPath, platform: NodeJS.Platform = process.platform,
): string | undefined {
  const ops = platform === 'win32' && (process.platform === 'win32' || execPath.includes('\\') || /^[a-z]:/iu.test(execPath))
    ? win32
    : posix
  const runtime = ops.join(ops.dirname(execPath), '../../../..')
  const node = ops.join(runtime, 'primary-runtime/dependencies/node/bin', platform === 'win32' ? 'node.exe' : 'node')
  const normalized = ops.join(execPath)
  const matches = platform === 'win32' ? normalized.toLowerCase() === node.toLowerCase() : normalized === node
  return matches ? runtime : undefined
}

/**
 * Return the installed macOS engine assets, independent of the working directory and plugin lookup paths.
 * @returns The absolute resource directory, absent outside a macOS Desktop distribution that carries it.
 */
export function managedEngineRoot(): string | undefined {
  if (process.platform !== 'darwin') return undefined
  const runtime = desktopRuntimeRoot()
  if (runtime === undefined) return undefined
  const root = join(runtime, 'managed-engine')
  return existsSync(join(root, 'engine.mjs')) ? root : undefined
}

/**
 * Locate the private socket without starting the engine.
 * @returns Private Engine API socket path when Desktop installed the engine.
 */
export function engineSocketPath(): string | undefined {
  if (managedEngineRoot() === undefined) return undefined
  return join(homedir(), '.orsus-vm/lima/agent/sock/docker.sock')
}

async function loadEngine(): Promise<EngineModule> {
  const root = managedEngineRoot()
  if (root === undefined) throw new Error('The Orsus managed engine is not installed.')
  return await import(pathToFileURL(join(root, 'engine.mjs')).href) as EngineModule
}

/**
 * Acquire this Host's share of the private engine, waiting for its API to answer.
 * @param signal - cancels the wait.
 * @returns Absolute path of the private Engine API socket.
 */
export async function ensureManagedEngine(signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  return await (await loadEngine()).ensureManagedEngine(signal)
}

/** Release this Host's share and stop the VM after the last Host leaves. */
export async function stopManagedEngine(): Promise<void> {
  await (await loadEngine()).stopManagedEngine()
}
