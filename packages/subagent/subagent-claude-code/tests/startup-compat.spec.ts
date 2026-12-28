/**
 * Claude Code CLI table matrix: old version, new version with stderr/warning banner,
 * not signed in, wrong proxy with Windows delayed exit/stderr, crash, silence timeout,
 * and the `platform: 'win32'` shim launch of `claudeSpawnSpec`.
 */
import { PassThrough } from 'node:stream'
import type { Options, Query, SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk'
import type { HarnessPlatform } from '@moonweaveai/orsus-subagent'
import { describe, expect, it, vi } from 'vitest'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import type { SubprocessHandle, SubprocessOutcome } from '@moonweaveai/orsus-subprocess'
import { claudeSpawnSpec, ManagedClaudeCodeProcess } from '../src/process.ts'
import { startClaudeCodeRun } from '../src/run.ts'

const queryMock = vi.hoisted(() => vi.fn<(params: { prompt: string; options: Options }) => Query>())
vi.mock('@anthropic-ai/claude-agent-sdk', async importOriginal => ({
  ...await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>(),
  query: queryMock,
}))

const makeRequest = () => ({
  prompt: [{ type: 'text' as const, text: 'check files' }],
  label: 'claude-compat',
  cwd: process.cwd(),
  parent: { id: 'p', session: Session.create(SessionId('claude-compat-parent')) } as never,
  signal: new AbortController().signal,
})

describe('Claude Code startup classification, silence deadline, and Windows shim launch', () => {
  it.each([
    ['wrong proxy (Windows delayed exit + stderr)', 'Error: proxy connect ECONNREFUSED 127.0.0.1:7890\r\n', 1, 'category: proxy'],
    ['not signed in', 'Error: Not logged in. Please run claude auth login\r\n', 1, 'category: sign-in'],
    ['old CLI version', 'error: unknown option --output-format\r\n', 2, 'category: too-old'],
    ['crash with stderr tail', 'Fatal error: segmentation fault in worker\r\n', 139, 'category: process'],
  ])('classifies %s without category: unknown', async (_label, stderrText, exitCode, expectedCategory) => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const exit = Promise.withResolvers<SubprocessOutcome>()
    const handle: SubprocessHandle = {
      control: undefined,
      stdin,
      stdout,
      stderr,
      collected: {},
      done: exit.promise,
      terminate: () => { exit.resolve({ exitCode, signal: null }) },
      waitForExit: async () => { await exit.promise.catch(() => {}); return true },
    }
    queryMock.mockImplementation(({ options }) => {
      options.spawnClaudeCodeProcess?.({
        command: 'claude',
        args: [],
        cwd: process.cwd(),
        env: {},
        signal: new AbortController().signal,
      })
      const iterator = (async function* (): AsyncGenerator<SDKMessage, void> {
        await new Promise(resolve => setTimeout(resolve, 10))
        throw new Error('ProcessTransport is not ready for writing')
      })()
      return Object.assign(iterator, { close: () => {} }) as never
    })
    setTimeout(() => {
      stderr.write(stderrText)
      stderr.end()
      exit.resolve({ exitCode, signal: null })
    }, 45)

    const run = await startClaudeCodeRun(makeRequest(), {
      cwd: process.cwd(),
      permissionMode: 'dontAsk',
      env: {},
      disposeGraceMs: 1_000,
      spawn: () => handle,
    })
    const res = await run.result
    expect(res.stopReason).toBe('error')
    expect(res.diagnostic).not.toContain('category: unknown')
    expect(res.diagnostic).toContain(expectedCategory)
    expect(res.diagnostic).toContain(`exit code: ${String(exitCode)}`)
    expect(ManagedClaudeCodeProcess).toBeDefined()
  })

  it('completes when warning text precedes the first SDK message', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const exit = Promise.withResolvers<SubprocessOutcome>()
    const handle: SubprocessHandle = {
      control: undefined,
      stdin,
      stdout,
      stderr,
      collected: {},
      done: exit.promise,
      terminate: () => { exit.resolve({ exitCode: 0, signal: null }) },
      waitForExit: async () => { await exit.promise.catch(() => {}); return true },
    }
    queryMock.mockImplementation(({ options }) => {
      options.spawnClaudeCodeProcess?.({
        command: 'claude',
        args: [],
        cwd: process.cwd(),
        env: {},
        signal: new AbortController().signal,
      })
      stderr.write('Warning: using proxy http://127.0.0.1:7890\n')
      const iterator = (async function* (): AsyncGenerator<SDKMessage, void> {
        yield {
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'Claude completed cleanly.',
        } as SDKResultMessage
      })()
      return Object.assign(iterator, { close: () => { exit.resolve({ exitCode: 0, signal: null }) } }) as never
    })
    const run = await startClaudeCodeRun(makeRequest(), {
      cwd: process.cwd(),
      permissionMode: 'dontAsk',
      env: {},
      disposeGraceMs: 500,
      spawn: () => handle,
    })
    const res = await run.result
    expect(res.stopReason).toBe('completed')
    expect(res.output).toEqual([{ type: 'text', text: 'Claude completed cleanly.' }])
    await run.dispose()
  })

  it('enforces startTimeoutMs when a silent Claude Code binary produces no initial message', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const exit = Promise.withResolvers<SubprocessOutcome>()
    const handle: SubprocessHandle = {
      control: undefined,
      stdin,
      stdout,
      stderr,
      collected: {},
      done: exit.promise,
      terminate: () => { exit.resolve({ exitCode: null, signal: 'SIGTERM' }) },
      waitForExit: async () => { await exit.promise.catch(() => {}); return true },
    }
    queryMock.mockImplementation(({ options }) => {
      options.spawnClaudeCodeProcess?.({
        command: 'claude',
        args: [],
        cwd: process.cwd(),
        env: {},
        signal: new AbortController().signal,
      })
      const iterator = (async function* (): AsyncGenerator<SDKMessage, void> {
        await new Promise<void>(() => {})
      })()
      return Object.assign(iterator, { close: () => {} }) as never
    })
    const run = await startClaudeCodeRun(makeRequest(), {
      cwd: process.cwd(),
      permissionMode: 'dontAsk',
      env: {},
      disposeGraceMs: 1_000,
      startTimeoutMs: 180,
      spawn: () => handle,
    })
    const res = await run.result
    expect(res.stopReason).toBe('error')
    expect(res.diagnostic).toContain('category: time-limit')
    expect(res.diagnostic).not.toContain('category: unknown')
    await run.dispose()
  })

  it('starts a .ps1 shim of npm through the program it names on platform: win32', () => {
    const winHome = 'C:\\Users\\张伟'
    const npmDir = `${winHome}\\AppData\\Roaming\\npm`
    const ps1 = `${npmDir}\\claude.ps1`
    const win: HarnessPlatform = {
      platform: 'win32',
      home: winHome,
      env: { PATH: npmDir, SystemRoot: 'C:\\Windows' },
      isExecutable: path => path === ps1,
      readText: path => path === ps1
        ? '#!/usr/bin/env pwsh\n& "$basedir/node$exe" "$basedir/node_modules/@anthropic-ai/claude-code/cli.js" $args\n'
        : undefined,
      listDir: () => [],
    }
    const specPs1 = claudeSpawnSpec({
      command: 'claude',
      args: ['--output-format', 'stream-json'],
      cwd: `${winHome}\\项目`,
      env: {},
      signal: new AbortController().signal,
    }, 1_000, win)
    expect(specPs1.argv).toEqual([
      process.execPath,
      `${npmDir}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`,
      '--output-format',
      'stream-json',
    ])

  })
})
