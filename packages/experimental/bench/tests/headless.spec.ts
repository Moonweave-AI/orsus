import { describe, expect, it, vi } from 'vitest'
import type { EnvironmentLease, EnvironmentRecord } from '@moonweaveai/orsus-experimental-environment'
import {
  BenchError,
  headlessRunner,
  type ExecRequest,
  type ExecResult,
  type HeadlessRunnerOptions,
  type TaskContext,
  type TaskRunRequest,
} from '../src/index.ts'
import { BenchRunId } from '../src/index.ts'

const STREAM = [
  'orsus: loading profile',
  JSON.stringify({ type: 'session', sessionId: 'session-9', cwd: '/workspace' }),
  JSON.stringify({ type: 'text', text: 'partial' }),
  '{"type":"final","tex',
  JSON.stringify({ type: 'final', text: 'alpha' }),
  'null',
  '',
].join('\n')

function ok(stdout = ''): ExecResult {
  return { exitCode: 0, stdout, stderr: '', timedOut: false, truncated: false }
}

function requestWith(exec: (request: ExecRequest) => Promise<ExecResult>, setup = 'echo prepared', patches: readonly string[] = ['overlay.yml']): TaskRunRequest {
  const context: TaskContext = {
    runId: BenchRunId('run'),
    task: { id: 'task-a', prompt: 'Print alpha.' },
    preset: { id: 'p', model: 'm', packVersion: 'v', patches },
    environment: {} as Partial<EnvironmentRecord> as EnvironmentRecord,
    lease: {} as Partial<EnvironmentLease> as EnvironmentLease,
    workspacePath: '/workspace',
    signal: new AbortController().signal,
    exec,
  }
  return { context, suite: { id: 'two-task', version: '1' }, setup, artifacts: [] }
}

function options(overrides: Partial<HeadlessRunnerOptions> = {}): HeadlessRunnerOptions {
  return {
    command: ['orsus'],
    stepTimeoutMs: 5_000,
    readUsage: () => Promise.resolve({ inputTokens: 10, outputTokens: 2, costUsd: 0.25 }),
    keepSession: handle => Promise.resolve([{ label: 'session', locator: `sessions/${handle.sessionId}.jsonl` }]),
    ...overrides,
  }
}

async function failureCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
  } catch (error: unknown) {
    return error instanceof BenchError ? error.code : `unexpected: ${String(error)}`
  }
  return undefined
}

describe('headless runner', () => {
  it('runs the setup script, then orsus --profile headless --json, and keeps the Session', async () => {
    const calls: ExecRequest[] = []
    const exec = vi.fn((request: ExecRequest) => { calls.push(request); return Promise.resolve(request.argv[0] === 'orsus' ? ok(STREAM) : ok()) })
    const transcript = await headlessRunner(options({ command: ['orsus', '--home', '/tmp/h'] })).run(requestWith(exec))
    expect(calls).toEqual([
      { argv: ['sh', '-c', 'echo prepared'], cwd: '/workspace', timeoutMs: 5_000 },
      { argv: ['orsus', '--home', '/tmp/h', '--profile', 'headless', '--json', '--patch', 'overlay.yml', 'Print alpha.'], cwd: '/workspace', timeoutMs: 5_000 },
    ])
    expect(transcript).toEqual({
      sessionId: 'session-9',
      answer: 'alpha',
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.25 },
      artifacts: [{ label: 'session', locator: 'sessions/session-9.jsonl' }],
    })
  })

  it('skips an empty setup script and adds no patch arguments for a preset without patches', async () => {
    const calls: ExecRequest[] = []
    await headlessRunner(options()).run(requestWith((request) => { calls.push(request); return Promise.resolve(ok(STREAM)) }, '', []))
    expect(calls.map(call => call.argv)).toEqual([['orsus', '--profile', 'headless', '--json', 'Print alpha.']])
  })

  it.each([
    ['a setup script that exits non-zero', (request: ExecRequest) => Promise.resolve(request.argv[0] === 'sh' ? { ...ok(), exitCode: 2 } : ok(STREAM)), 'BENCH_SETUP_FAILED'],
    ['a setup script killed by a signal', (request: ExecRequest) => Promise.resolve(request.argv[0] === 'sh' ? { ...ok(), exitCode: null } : ok(STREAM)), 'BENCH_SETUP_FAILED'],
    ['a setup script that times out', (request: ExecRequest) => Promise.resolve(request.argv[0] === 'sh' ? { ...ok(), timedOut: true } : ok(STREAM)), 'BENCH_SETUP_FAILED'],
    ['a headless run killed by a signal', (request: ExecRequest) => Promise.resolve(request.argv[0] === 'orsus' ? { ...ok(STREAM), exitCode: null } : ok()), 'BENCH_AGENT_FAILED'],
    ['a headless run that times out', (request: ExecRequest) => Promise.resolve(request.argv[0] === 'orsus' ? { ...ok(STREAM), timedOut: true } : ok()), 'BENCH_AGENT_FAILED'],
    ['a stream without a final event', (request: ExecRequest) => Promise.resolve(ok(request.argv[0] === 'orsus' ? '{"type":"session","sessionId":"s"}\n' : '')), 'BENCH_AGENT_OUTPUT_INVALID'],
    ['a stream without a session event', (request: ExecRequest) => Promise.resolve(ok(request.argv[0] === 'orsus' ? '{"type":"final","text":"x"}\n' : '')), 'BENCH_AGENT_OUTPUT_INVALID'],
  ])('fails with a coded error for %s', async (_case, exec, code) => {
    expect(await failureCode(headlessRunner(options()).run(requestWith(exec)))).toBe(code)
  })

  it('does not put process output into the error message', async () => {
    const exec = (request: ExecRequest): Promise<ExecResult> => Promise.resolve(request.argv[0] === 'sh' ? { exitCode: 1, stdout: 'SECRET-OUT', stderr: '/Users/me/SECRET', timedOut: false, truncated: false } : ok(STREAM))
    const failure = await headlessRunner(options()).run(requestWith(exec)).catch((error: unknown) => error)
    expect((failure as Error).message).not.toMatch(/SECRET/)
  })
})
