import { describe, expect, it } from 'vitest'
import { classifyStartFailure, createOutputTail, errorOutputTail, startDeadline } from '../src/start-failure.ts'

/** `'codex' 不是内部或外部命令` as `cmd.exe` writes it on a codepage 936 system. */
const GBK_NOT_FOUND = Uint8Array.from([
  39, 99, 111, 100, 101, 120, 39, 32, 178, 187, 202, 199, 196, 218, 178, 191, 187, 242, 205, 226, 178, 191, 195, 252, 193, 238,
])

describe('a program\'s error output', () => {
  it('is read in the Chinese Windows codepage when it is not UTF-8', () => {
    expect(errorOutputTail(GBK_NOT_FOUND)).toBe('\'codex\' 不是内部或外部命令')
  })

  it('keeps the last lines only, without colours or secrets', () => {
    const tail = createOutputTail()
    for (let line = 0; line < 2_000; line += 1) tail.push(`line ${line} 中文\r\n`)
    tail.push('\u001B[31merror\u001B[0m: api_key=sk-abcdefghijklmnopqrstuvwxyz\n')
    const lines = tail.text().split('\n')
    expect(lines).toHaveLength(8)
    expect(lines[0]).toBe('line 1993 中文')
    expect(lines.at(-1)).toBe('error: api_key=[hidden]')
  })
})

describe('the name of a failure', () => {
  const launch = (code: string): Error => Object.assign(new Error(`spawn codex ${code}`), { code, syscall: 'spawn codex' })

  it.each([
    ['a missing program', { error: launch('ENOENT') }, { category: 'not-installed', code: 'ENOENT' }],
    ['a refused launch, wrapped', { error: new Error('x', { cause: launch('EPERM') }) }, { category: 'process-start', code: 'EPERM' }],
    ['a batch file started without a shell', { error: launch('EINVAL') }, { category: 'process-start', code: 'EINVAL' }],
    ['an old program', { outcome: { exitCode: 2 }, output: 'error: unexpected argument \'--stdio\' found' }, { category: 'too-old' }],
    ['a program cmd.exe cannot find', { outcome: { exitCode: 9009 } }, { category: 'not-installed' }],
    ['a missing platform program', { outcome: { exitCode: 1 }, output: 'Error: Missing optional dependency @openai/codex-win32-x64.' }, { category: 'not-installed' }],
    ['nobody signed in', { outcome: { exitCode: 1 }, output: 'Not logged in' }, { category: 'sign-in' }],
    ['an unknown method', { error: Object.assign(new Error('method not found'), { code: -32_601 }) }, { category: 'protocol' }],
    ['another exit', { outcome: { exitCode: 3 }, output: 'thread main panicked' }, { category: 'process-exit' }],
    ['the time limit', { timedOut: true, outcome: { exitCode: 1 } }, { category: 'time-limit' }],
    ['a wrong local proxy', { outcome: { exitCode: 1 }, output: 'Error: connect ECONNREFUSED 127.0.0.1:7890' }, { category: 'proxy' }],
    ['a missing SDK native binary', { error: new Error('Native CLI binary for win32-x64 not found') }, { category: 'not-installed' }],
    ['a closed transport stream', { error: new Error('codex app-server closed stdout') }, { category: 'transport' }],
    ['no fact at all', { error: new Error('the window was closed') }, { category: 'other' }],
    ['an answered error of no known kind', { error: Object.assign(new Error('boom'), { code: -32_603 }) }, { category: 'other' }],
    ['a refused PowerShell script', { outcome: { exitCode: 1 }, output: '无法加载文件 C:\\npm\\codex.ps1，因为在此系统上禁止运行脚本。' }, { category: 'script-blocked' }],
    ['a task that wrote of a closed port', { outcome: { exitCode: 1 }, output: 'ECONNREFUSED 198.18.0.3; parse error; unknown option', phase: 'run' as const }, { category: 'process-exit' }],
    ['a task stream that wrote of a parse error', { error: new Error('failed'), output: 'invalid json, closed', phase: 'run' as const }, { category: 'other' }],
  ])('%s', (_name, input, expected) => {
    expect(classifyStartFailure(input)).toEqual(expected)
  })
})

describe('the start time limit', () => {
  it('aborts the start and stops once cleared', async () => {
    const deadline = startDeadline(new AbortController().signal, 5)
    await new Promise<void>((resolve) => { deadline.signal.addEventListener('abort', () => { resolve() }) })
    expect(deadline.expired()).toBe(true)
    const cleared = startDeadline(new AbortController().signal, 5)
    cleared.clear()
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(cleared.signal.aborted).toBe(false)
  })
})
