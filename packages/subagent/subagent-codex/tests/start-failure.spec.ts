/** `codex` stand-ins that behave like the Windows cases: each failed start is named. */
import { PassThrough } from 'node:stream'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import type { SubprocessHandle, SubprocessOutcome } from '@moonweaveai/orsus-subprocess'
import { spawnSubprocess } from '@moonweaveai/orsus-subprocess-local/src/spawn.ts'
import { startCodexRun, type CodexRunSpec } from '../src/run.ts'

// No Codex on the machine that runs the test is found.
vi.mock('@moonweaveai/orsus-subagent', async importOriginal => ({
  ...await importOriginal<typeof import('@moonweaveai/orsus-subagent')>(),
  resolveExecutableOnPath: () => undefined,
}))

const STAND_IN = `
const mode = process.argv[2]
const say = (text) => process.stderr.write(text + '\\n')
const answer = (frame, body) => process.stdout.write(JSON.stringify({ id: frame.id, ...body }) + '\\n')
if (mode === 'old') { say("error: unexpected argument '--stdio' found"); process.exit(2) }
if (mode === 'gbk') { process.stderr.write(Buffer.from([39,99,111,100,101,120,39,32,178,187,202,199,196,218,178,191,187,242,205,226,178,191,195,252,193,238,13,10])); process.exit(1) }
if (mode === 'crash') { say('Error: config.toml: invalid value, api_key=sk-abcdefghijklmnopqrstuvwxyz'); process.exit(1) }
let pending = ''
process.stdin.on('data', (chunk) => {
  pending += chunk
  const lines = pending.split('\\n'); pending = lines.pop()
  for (const line of lines) {
    const frame = JSON.parse(line)
    if (mode === 'silent') continue
    if (mode === 'refuses') answer(frame, { error: { code: -32600, message: 'Invalid request: unknown variant \\\`untrusted\\\`' } })
    else if (frame.method === 'initialize') { process.stdout.write('WARNING: proxy settings ignored\\r\\n'); answer(frame, { result: {} }) }
    else if (frame.method === 'thread/start') answer(frame, { result: { thread: { id: 't', ephemeral: true } } })
  }
})
`

let folder: string
let script: string
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'orsus codex 中文 '))
  script = join(folder, 'codex stand-in.cjs')
  writeFileSync(script, STAND_IN)
})
afterAll(() => { rmSync(folder, { recursive: true, force: true }) })

const request = () => ({
  prompt: [{ type: 'text' as const, text: 'task' }],
  label: 'task',
  cwd: folder,
  parent: { id: 'p', session: Session.create(SessionId('codex-start-failure')) } as never,
  signal: new AbortController().signal,
})

const spec = (overrides: Partial<CodexRunSpec>): CodexRunSpec => ({
  cwd: folder,
  permissionMode: 'never',
  env: {},
  disposeGraceMs: 2_000,
  executable: '/unused/codex',
  spawn: handle => spawnSubprocess(handle),
  ...overrides,
})

const standIn = (mode: string, overrides: Partial<CodexRunSpec> = {}): CodexRunSpec => spec({
  spawn: handle => spawnSubprocess({ ...handle, argv: [process.execPath, script, mode] }),
  ...overrides,
})

const failed = async (input: CodexRunSpec): Promise<string> => {
  const error: unknown = await startCodexRun(request(), input).catch((cause: unknown) => cause)
  return (error as Error).message
}

const line = (fields: string): string => `subagent-codex: Product subagent failure (product: Codex; stage: initialize; ${fields})`

describe('a Codex that does not start', () => {
  it.each([
    ['is too old for app-server --stdio', 'old', 'category: too-old; exit code: 2', 'unexpected argument \'--stdio\''],
    ['is reported by cmd.exe in codepage 936', 'gbk', 'category: not-installed; exit code: 1', '不是内部或外部命令'],
    ['ends early, with its secrets removed', 'crash', 'category: process-exit; exit code: 1', 'api_key=[hidden]'],
    ['refuses the request', 'refuses', 'category: protocol', 'unknown variant `untrusted`'],
  ])('%s', async (_name, mode, fields, output) => {
    const message = await failed(standIn(mode))
    expect(message.split('\n')[0]).toBe(line(fields))
    expect(message).toContain('Error output:\n')
    expect(message).toContain(output)
    expect(message).not.toContain('sk-abcdefgh')
  })

  it('never answers', async () => {
    expect(await failed(standIn('silent', { startTimeoutMs: 300 }))).toBe(line('category: time-limit'))
  })

  it('closes its output before the exit status arrives, as through the Windows process runner', async () => {
    const stdout = new PassThrough()
    const exit = Promise.withResolvers<SubprocessOutcome>()
    const handle: SubprocessHandle = {
      control: undefined, stdin: new PassThrough(), stdout, stderr: new PassThrough(), collected: {},
      done: exit.promise, terminate: () => {}, waitForExit: async () => { await exit.promise.catch(() => {}); return true },
    }
    setTimeout(() => { stdout.end() }, 5)
    setTimeout(() => { exit.resolve({ exitCode: 23, signal: null }) }, 60)
    expect(await failed(spec({ spawn: () => handle }))).toBe(line('category: process-exit; exit code: 23'))
  })

  it.each([
    ['EACCES', 'process-start'],
    ['EINVAL', 'process-start'],
    ['ENOENT', 'not-installed'],
  ])('is refused by the operating system with %s', async (code, category) => {
    const refused = Object.assign(new Error(`spawn codex ${code}`), { code, syscall: 'spawn codex' })
    const exit = Promise.reject<SubprocessOutcome>(refused)
    exit.catch(() => {})
    const stdout = new PassThrough()
    const handle: SubprocessHandle = {
      control: undefined, stdin: new PassThrough(), stdout, stderr: new PassThrough(), collected: {},
      done: exit, terminate: () => {}, waitForExit: async () => true,
    }
    expect(await failed(spec({ spawn: () => handle }))).toBe(line(`category: ${category}; code: ${code}`))
    expect(await failed(spec({ spawn: () => { throw refused } }))).toBe(line(`category: ${category}; code: ${code}`))
  })

  it('is not installed when the application ships no Codex program of its own', async () => {
    const { executable: _none, ...unresolved } = spec({ bundledAvailable: () => false })
    expect(await failed(unresolved)).toBe(line('category: not-installed'))
  })

  it('starts when a warning precedes the first protocol line', async () => {
    const run = await startCodexRun(request(), standIn('ok'))
    await run.dispose()
  })
})
