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
    ['no fact at all', { error: new Error('closed') }, { category: 'unknown' }],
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
