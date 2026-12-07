/**
 * Test-owned environment: an in-memory filesystem and a scripted process runtime that stand in for an environment's seams.
 * The process fake records every spawn spec, so tests assert the exact argv and environment a renderer receives.
 */

import { posix } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type {} from '@moonweaveai/cantilune-experimental-browser-use-env'
import { FileSystem, FsError, FsTargetKey, FsVersion } from '@moonweaveai/cantilune-fs'
import type { FsDirEntry, FsEditOutcome, FsInfo, FsPathInfo, FsTarget, FsWriteOutcome } from '@moonweaveai/cantilune-fs'
import { SubprocessExecutableNotFoundError, SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import type {
  SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec,
  SubprocessTerminalEnvironment, SubprocessTerminalHandle, SubprocessTerminalSpawnSpec,
} from '@moonweaveai/cantilune-subprocess'

/** A real 1x1 PNG. */
export const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

/** Workspace directory of the fake environment. */
export const WORKSPACE = '/work'

/**
 * Publish the binding facts that the render plugin consumes in a test fixture.
 * @param ctx - test Host context.
 * @param agent - the only Agent this provider binds.
 * @param workspacePath - environment workspace path.
 */
export function mountEnvironmentBinding(ctx: Context, agent: Agent, workspacePath: string): void {
  ctx.provide('environmentBindings', {
    current(candidate: Agent) {
      return candidate === agent ? { mounted: true, data: { workspacePath, isolation: 'container' } } : undefined
    },
  })
}

/** In-memory filesystem with monotonically increasing file versions. */
export class MemoryFileSystem extends FileSystem {
  readonly files = new Map<string, { data: Uint8Array; version: number }>()
  private clock = 0

  put(path: string, data: Uint8Array | string): void {
    this.clock += 1
    this.files.set(path, { data: typeof data === 'string' ? new TextEncoder().encode(data) : data, version: this.clock })
  }

  text(path: string): string {
    const file = this.files.get(path)
    if (file === undefined) throw new Error(`missing fixture file ${path}`)
    return new TextDecoder().decode(file.data)
  }

  override resolve(path: string, opts?: { cwd?: string }): Promise<FsTarget> {
    const absolute = posix.isAbsolute(path) ? posix.normalize(path) : posix.join(opts?.cwd ?? WORKSPACE, path)
    return Promise.resolve({ targetKey: FsTargetKey(absolute), displayPath: absolute })
  }

  override processPath(target: FsTarget): string {
    return target.targetKey
  }

  override fileUrl(target: FsTarget): string {
    return `file://${target.targetKey}`
  }

  override contains(parent: FsTarget, child: FsTarget): boolean {
    return child.targetKey.startsWith(`${parent.targetKey}/`)
  }

  override stat(target: FsTarget): Promise<FsInfo | undefined> {
    const file = this.files.get(target.targetKey)
    return Promise.resolve(file === undefined ? undefined : { version: FsVersion(String(file.version)), type: 'file', size: file.data.byteLength })
  }

  override lstat(path: string): Promise<FsPathInfo | undefined> {
    const file = this.files.get(path)
    return Promise.resolve(file === undefined ? undefined : { version: FsVersion(String(file.version)), type: 'file', size: file.data.byteLength })
  }

  override readText(target: FsTarget): Promise<string> {
    return Promise.resolve(this.text(target.targetKey))
  }

  override streamText(target: FsTarget): Promise<AsyncIterable<string>> {
    const text = this.text(target.targetKey)
    return Promise.resolve((async function* () { yield text })())
  }

  override readBytes(target: FsTarget, _signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array> {
    const file = this.files.get(target.targetKey)
    if (file === undefined) return Promise.reject(new FsError('missing', 'FS_NOT_FOUND'))
    if (file.data.byteLength > maxBytes) return Promise.reject(new FsError('too large', 'FS_TOO_LARGE'))
    return Promise.resolve(file.data)
  }

  override readByteRange(target: FsTarget, range: { offset: number; length: number }): Promise<Uint8Array> {
    const file = this.files.get(target.targetKey)
    return file === undefined ? Promise.reject(new FsError('missing', 'FS_NOT_FOUND')) : Promise.resolve(file.data.slice(range.offset, range.offset + range.length))
  }

  override listDir(): Promise<FsDirEntry[]> {
    return Promise.resolve([])
  }

  override writeText(target: FsTarget, content: string): Promise<FsWriteOutcome> {
    const before = this.files.has(target.targetKey) ? this.text(target.targetKey) : null
    this.put(target.targetKey, content)
    return Promise.resolve({ operation: before === null ? 'create' : 'update', version: FsVersion(String(this.files.get(target.targetKey)?.version)), before, after: content })
  }

  override editText(): Promise<FsEditOutcome> {
    return Promise.reject(new Error('editText is not used by render'))
  }
}

/** What a scripted renderer does when spawned. */
export interface ScriptedRun {
  readonly exitCode?: number | null
  readonly signal?: NodeJS.Signals | null
  readonly stdout?: string
  readonly stderr?: string
  /** Never exits until the spec's abort signal fires. */
  readonly hang?: boolean
  /** Rejects `done` as a spawn failure. */
  readonly spawnError?: Error
}

/** Behavior of the scripted renderer for one spawn; `F` is the filesystem handle the script writes outputs through. */
export type ScriptFor<F> = (spec: SubprocessSpawnSpec, fs: F) => ScriptedRun | Promise<ScriptedRun>

/** Script over the in-memory filesystem. */
export type RendererScript = ScriptFor<MemoryFileSystem>

/** Process runtime that runs a test-owned script instead of a real renderer. */
export class ScriptedProcesses<F = MemoryFileSystem> extends SubprocessRuntime {
  readonly spawns: SubprocessSpawnSpec[] = []
  readonly terminated: SubprocessSpawnSpec[] = []
  readonly missing = new Set<string>()
  survivors = 0
  /** When set, waiting for the process range to end blocks until the caller's signal aborts, then reports a survivor. */
  stall = false

  constructor(ctx: Context, private readonly fs: F, private script: ScriptFor<F>) {
    super(ctx)
  }

  override resolveExecutable(command: string): Promise<string> {
    if (this.missing.has(command)) return Promise.reject(new SubprocessExecutableNotFoundError(`${command}: not found`))
    return Promise.resolve(`/usr/bin/${command}`)
  }

  override terminalEnvironment(): Promise<SubprocessTerminalEnvironment> {
    return Promise.resolve({ platform: 'posix' })
  }

  override spawnTerminal(_spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    return Promise.reject(new Error('terminals are not used by render'))
  }

  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    this.spawns.push(spec)
    let stdout = ''
    let stderr = ''
    const abort = new AbortController()
    spec.signal?.addEventListener('abort', () => { abort.abort() }, { once: true })
    const done = (async (): Promise<SubprocessOutcome> => {
      const run = await this.script(spec, this.fs)
      if (run.spawnError !== undefined) throw run.spawnError
      if (run.hang === true && !abort.signal.aborted) await new Promise<void>((resolve) => { abort.signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      if (abort.signal.aborted) return { exitCode: null, signal: 'SIGTERM' }
      stdout = run.stdout ?? ''
      stderr = run.stderr ?? ''
      return { exitCode: run.exitCode === undefined ? 0 : run.exitCode, signal: run.signal ?? null }
    })()
    const reader = (read: () => string) => ({ readFrom: () => ({ text: read(), nextOffset: read().length, lossy: false }) })
    return {
      stdin: undefined,
      stdout: undefined,
      stderr: undefined,
      control: undefined,
      collected: { stdout: reader(() => stdout), stderr: reader(() => stderr) },
      done,
      terminate: () => { this.terminated.push(spec); abort.abort() },
      waitForExit: (signal?: AbortSignal) => this.stall && signal !== undefined
        ? new Promise<boolean>((resolve) => { signal.addEventListener('abort', () => { resolve(false) }, { once: true }) })
        : Promise.resolve(this.survivors-- <= 0),
    }
  }
}

/** A fake environment: one context carrying the in-memory filesystem and scripted processes. */
export function createEnvironment(script: RendererScript): { ctx: Context; fs: MemoryFileSystem; processes: ScriptedProcesses } {
  const ctx = new Context()
  const fs = new MemoryFileSystem(ctx)
  const processes = new ScriptedProcesses(ctx, fs, script)
  return { ctx, fs, processes }
}
