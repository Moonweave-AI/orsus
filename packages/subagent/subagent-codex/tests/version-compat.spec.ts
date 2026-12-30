/**
 * Codex across installed versions: flags chosen by `--help`, probes that do not block and are shared, the cause named
 * for a version without app-server, and delayed Windows exit facts.
 */
import { PassThrough } from 'node:stream'
import { chmodSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import type { SubprocessHandle, SubprocessOutcome } from '@moonweaveai/orsus-subprocess'
import { spawnSubprocess } from '@moonweaveai/orsus-subprocess-local/src/spawn.ts'
import { CliProbes } from '@moonweaveai/orsus-subagent'
import { startCodexRun, type CodexRunSpec } from '../src/run.ts'

const STAND_IN_CODEX = `#!/usr/bin/env node
const fs = require('node:fs')
const mode = process.env.STAND_IN_MODE || 'no-stdio'
const probeLog = process.env.STAND_IN_PROBE_LOG
const argv = process.argv.slice(2)
if (probeLog && (argv.includes('--version') || argv.includes('--help'))) {
  fs.appendFileSync(probeLog, argv.join(' ') + '\\n')
}
if (argv.includes('--version') || argv.includes('--help')) {
  // A slow cold start, as of a Node shim on Windows.
  if (mode === 'slow') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)
}
if (argv[0] === '--version') {
  console.log(mode === 'ancient' ? 'codex-cli 0.1.0' : 'codex-cli 0.118.0')
  process.exit(0)
}
if (argv[0] === 'app-server' && argv.includes('--help')) {
  if (mode === 'ancient') {
    process.stderr.write("error: unrecognized subcommand 'app-server'\\n")
    process.exit(2)
  }
  if (mode === 'listen-only') {
    console.log('Usage: codex app-server [--listen <URL>]\\nOptions:\\n  --listen <URL>  Transport endpoint URL (default: stdio://)')
    process.exit(0)
  }
  if (mode === 'with-stdio') {
    console.log('Usage: codex app-server [--stdio]\\nOptions:\\n  --stdio  Use stdio transport')
    process.exit(0)
  }
  console.log('Usage: codex app-server [--strict-config]\\nOptions:\\n  --strict-config  Reject unknown config keys')
  process.exit(0)
}
if (argv[0] !== 'app-server') {
  process.stderr.write("error: unrecognized subcommand '" + (argv[0] || '') + "'\\n")
  process.exit(2)
}
if ((mode === 'no-stdio' || mode === 'old-protocol' || mode === 'slow') && argv.includes('--stdio')) {
  process.stderr.write("error: unexpected argument '--stdio' found\\n\\nUsage: codex app-server --strict-config\\n")
  process.exit(2)
}
if (mode === 'listen-only' && (argv.includes('--stdio') || argv[1] !== '--listen' || argv[2] !== 'stdio://')) {
  process.stderr.write('error: expected --listen stdio://\\n')
  process.exit(2)
}

let pending = ''
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
process.stdin.on('data', (chunk) => {
  pending += String(chunk)
  const lines = pending.split('\\n')
  pending = lines.pop() || ''
  for (const line of lines) {
    if (!line.trim()) continue
    const frame = JSON.parse(line)
    if (frame.method === 'initialize') {
      send({ id: frame.id, result: { userAgent: 'codex/0.92.0' } })
      continue
    }
    if (frame.method === 'initialized') continue
    if (frame.method === 'thread/start') {
      const thread = mode === 'old-protocol' ? { id: 'thread-old-1' } : { id: 'thread-new-1', ephemeral: true }
      send({ id: frame.id, result: { thread } })
      continue
    }
    if (frame.method === 'turn/start') {
      const threadId = frame.params.threadId
      const turnId = 'turn-1'
      send({ id: frame.id, result: { turn: { id: turnId, status: 'inProgress', items: [], error: null } } })
      const msgItem = mode === 'old-protocol'
        ? { type: 'agentMessage', id: 'msg-1', text: 'Answer from ' + mode }
        : { type: 'agentMessage', id: 'msg-1', text: 'Answer from ' + mode, phase: 'final_answer' }
      send({ method: 'item/started', params: { threadId, turnId, item: msgItem } })
      send({ method: 'item/completed', params: { threadId, turnId, item: msgItem } })
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [msgItem], error: null } } })
      continue
    }
  }
})
`

let dir: string
let executable: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'orsus-codex-compat-'))
  executable = join(dir, 'codex')
  writeFileSync(executable, STAND_IN_CODEX)
  chmodSync(executable, 0o755)
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

const makeRequest = () => ({
  prompt: [{ type: 'text' as const, text: 'inspect repo' }],
  label: 'compat-check',
  cwd: dir,
  parent: { id: 'parent', session: Session.create(SessionId('codex-compat-parent')) } as never,
  signal: new AbortController().signal,
})

const makeSpec = (mode: string, extraEnv: Record<string, string> = {}, overrides: Partial<CodexRunSpec> = {}): CodexRunSpec => ({
  cwd: dir,
  permissionMode: 'never',
  // The settings of the developer's own Codex must not change the start arguments.
  env: { STAND_IN_MODE: mode, CODEX_HOME: dir, ...extraEnv },
  disposeGraceMs: 2_000,
  executable,
  probes: new CliProbes(),
  spawn: handle => spawnSubprocess(handle),
  ...overrides,
})

describe('Codex CLI compatibility across versions and Windows timing', () => {
  const probesIn = (log: string): string[] => readFileSync(log, 'utf8').split('\n').filter(Boolean)

  it('omits --stdio when not offered, and asks each program file once while it is unchanged', async () => {
    const log = join(dir, 'probe-cache.log')
    const probes = new CliProbes()
    writeFileSync(log, '')
    const start = () => startCodexRun(makeRequest(), makeSpec('no-stdio', { STAND_IN_PROBE_LOG: log }, { probes }))
    for (const run of await Promise.all([start(), start(), start()])) {
      await expect(run.result).resolves.toMatchObject({ output: [{ type: 'text', text: 'Answer from no-stdio' }] })
    }
    expect(probesIn(log)).toHaveLength(2)

    const future = new Date(Date.now() + 5_000)
    utimesSync(executable, future, future)
    await (await start()).result
    expect(probesIn(log)).toHaveLength(4)
  })

  it('leaves the Host free while codex answers, and stops waiting when the request is aborted', async () => {
    let ticks = 0
    const timer = setInterval(() => { ticks += 1 }, 20)
    const run = await startCodexRun(makeRequest(), makeSpec('slow'))
    clearInterval(timer)
    await run.result
    // Two probes of 400 ms each run at the same time beside the Host's timers.
    expect(ticks).toBeGreaterThan(5)

    const stop = new AbortController()
    const started = startCodexRun({ ...makeRequest(), signal: stop.signal }, makeSpec('slow'))
    setTimeout(() => { stop.abort() }, 30)
    await expect(started).rejects.toThrow('aborted before app-server startup')
  })

  it('passes --listen stdio:// when codex app-server --help advertises --listen instead of --stdio', async () => {
    const copy = join(dir, 'codex-listen')
    writeFileSync(copy, STAND_IN_CODEX)
    chmodSync(copy, 0o755)
    const run = await startCodexRun(makeRequest(), makeSpec('listen-only', {}, { executable: copy }))
    const res = await run.result
    expect(res.output).toEqual([{ type: 'text', text: 'Answer from listen-only' }])
  })

  it('accepts an older app-server that leaves out thread.ephemeral and item.phase', async () => {
    const copy = join(dir, 'codex-old-proto')
    writeFileSync(copy, STAND_IN_CODEX)
    chmodSync(copy, 0o755)
    const run = await startCodexRun(makeRequest(), makeSpec('old-protocol', {}, { executable: copy }))
    await expect(run.result).resolves.toMatchObject({
      stopReason: 'completed', output: [{ type: 'text', text: 'Answer from old-protocol' }],
    })
  })

  it('names the installed version and the update command when codex has no app-server', async () => {
    const copy = join(dir, 'codex-ancient')
    writeFileSync(copy, STAND_IN_CODEX)
    chmodSync(copy, 0o755)
    const error: unknown = await startCodexRun(makeRequest(), makeSpec('ancient', {}, { executable: copy })).catch((e: unknown) => e)
    const message = (error as Error).message
    expect(message).toContain('category: too-old')
    expect(message).toContain('Codex 0.1.0 has no "app-server" mode')
    expect(message).toContain('npm install -g @openai/codex@latest')
  })

  it('waits for Windows delayed exit status and stderr when pipes error with ECONNRESET, never emitting category: unknown', async () => {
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
      terminate: () => {},
      waitForExit: async () => { await exit.promise.catch(() => {}); return true },
    }
    setTimeout(() => {
      stdout.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))
    }, 5)
    setTimeout(() => {
      stderr.write('Error: connect ECONNREFUSED 127.0.0.1:7890 (HTTPS_PROXY)\r\n')
      stderr.end()
      exit.resolve({ exitCode: 1, signal: null })
    }, 45)
    const error: unknown = await startCodexRun(makeRequest(), {
      cwd: dir,
      permissionMode: 'never',
      env: {},
      disposeGraceMs: 2_000,
      executable: '/unused/codex',
      spawn: () => handle,
    }).catch((e: unknown) => e)
    const message = (error as Error).message
    expect(message).not.toContain('category: unknown')
    expect(message).toContain('category: proxy; exit code: 1')
    expect(message).toContain('127.0.0.1:7890')
  })
})
