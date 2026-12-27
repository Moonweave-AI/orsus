/**
 * Search in a session whose programs run in a container or on another computer: no path of this computer exists there.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import {
  SubprocessExecutableNotFoundError, SubprocessRuntime, type SubprocessHandle, type SubprocessSpawnSpec,
} from '@moonweaveai/orsus-subprocess'
import type { ToolExecution } from '@moonweaveai/orsus-tools'
import { runRipgrep, sampleAcrossTopLevel, toWorkdirRelative } from '@moonweaveai/orsus-tool-fs-search'

/** A Linux container with `rg` on its PATH, or without one. */
class ContainerRuntime extends SubprocessRuntime {
  readonly started: string[][] = []

  constructor(ctx: Context, private readonly installed: boolean) {
    super(ctx)
  }

  override get onThisComputer(): boolean {
    return false
  }

  override resolveExecutable(command: string): Promise<string> {
    return this.installed
      ? Promise.resolve(`/usr/bin/${command}`)
      : Promise.reject(new SubprocessExecutableNotFoundError(`no ${command}`))
  }

  override terminalEnvironment(): Promise<{ platform: 'posix' }> {
    return Promise.resolve({ platform: 'posix' })
  }

  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    this.started.push([...spec.argv])
    const reader = (text: string) => ({ readFrom: () => ({ text, lossy: false, nextByte: text.length }) })
    return {
      collected: { stdout: reader('src/a.ts\n'), stderr: reader('') },
      done: Promise.resolve({ exitCode: 0, signal: null }),
    } as never
  }

  override spawnTerminal(): Promise<never> {
    return Promise.reject(new Error('unused'))
  }
}

const execution = (): ToolExecution =>
  ({ signal: new AbortController().signal, name: 'glob', callId: ToolCallId('remote') }) as never

const search = (ctx: Context) => runRipgrep(ctx, execution(), 'glob', ['--files'], 1_000_000, 3_000, 64 * 1024)

describe('search on another computer', () => {
  it('runs the ripgrep installed there', async () => {
    const ctx = new Context()
    const runtime = new ContainerRuntime(ctx, true)
    expect((await search(ctx)).stdout).toBe('src/a.ts\n')
    expect(runtime.started).toEqual([['/usr/bin/rg', '--no-config', '--files']])
  })

  it('names the shell as the way out when ripgrep is missing there', async () => {
    const ctx = new Context()
    const runtime = new ContainerRuntime(ctx, false)
    await expect(search(ctx)).rejects.toThrow('Search with its shell instead, for example with find or grep -rn.')
    expect(runtime.started).toEqual([])
  })

  it('reads the paths of that computer by its own rules', async () => {
    const ctx = new Context()
    new ContainerRuntime(ctx, true)
    const { paths } = await search(ctx)
    expect(toWorkdirRelative('/workspace/src/a.ts', '/workspace', paths)).toBe('src/a.ts')
    expect(sampleAcrossTopLevel(['a/1', 'a/2', 'b/1'], 2)).toMatchObject({ items: ['a/1', 'b/1'], total: 2 })
  })
})
