import { FsTargetKey, type FsTarget } from '@moonweaveai/cantilune-fs'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { SubagentActivationSpec, SubagentResult } from '@moonweaveai/cantilune-subagent'
import { SubprocessExecutableNotFoundError, type SubprocessHandle, type SubprocessOutputRead, type SubprocessSpawnSpec } from '@moonweaveai/cantilune-subprocess'
import { afterEach, describe, expect, it } from 'vitest'
import { VerifyError, filePortOver, judgePortOver, lookupPorts, processPortOver, type JudgeRequest, type PortServices, type ProcessRequest } from '../src/index.ts'
import { rejectedCode } from './support/harness.ts'
import { createParentAgent, type ParentAgent } from './support/parent-agent.ts'

const LIMITS = { graceMs: 50, maxOutputBytes: 1024 }

function read(text: string, lossy = false): { readFrom: (offset: number) => SubprocessOutputRead } {
  return { readFrom: () => ({ text, nextOffset: text.length, lossy }) }
}

interface FakeRun {
  readonly specs: SubprocessSpawnSpec[]
  readonly resolved: string[]
  readonly subprocess: Parameters<typeof processPortOver>[0]
}

/** Subprocess runtime whose process settles through `settle`; the default settles at once with exit code 0. */
function fakeSubprocess(options: {
  readonly stdout?: string
  readonly stderr?: string
  readonly lossy?: boolean
  readonly exitCode?: number | null
  readonly hangUntilAbort?: boolean
  readonly noCollected?: boolean
  readonly onSpawn?: () => void
  readonly resolve?: (command: string) => Promise<string>
} = {}): FakeRun {
  const specs: SubprocessSpawnSpec[] = []
  const resolved: string[] = []
  return {
    specs,
    resolved,
    subprocess: {
      resolveExecutable: (command) => {
        resolved.push(command)
        return options.resolve === undefined ? Promise.resolve(`/resolved/${command}`) : options.resolve(command)
      },
      spawn: (spec): SubprocessHandle => {
        specs.push(spec)
        const done = options.hangUntilAbort === true
          ? new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
            spec.signal?.addEventListener('abort', () => {
              resolve({ exitCode: null, signal: 'SIGTERM' })
            })
          })
          : Promise.resolve({ exitCode: options.exitCode ?? 0, signal: null })
        options.onSpawn?.()
        return {
          stdin: undefined,
          stdout: undefined,
          stderr: undefined,
          control: undefined,
          collected: options.noCollected === true ? {} : { stdout: read(options.stdout ?? '', options.lossy), stderr: read(options.stderr ?? '') },
          done,
          terminate: () => undefined,
          waitForExit: () => Promise.resolve(true),
        }
      },
    },
  }
}

function request(overrides: Partial<ProcessRequest> = {}): ProcessRequest {
  return { argv: ['tool', '--flag'], cwd: '/work', timeoutMs: 5000, signal: new AbortController().signal, ...overrides }
}

describe('processPortOver', () => {
  it('resolves the program, spawns it without a shell, and returns the collected output', async () => {
    const fake = fakeSubprocess({ stdout: 'out', stderr: 'err', exitCode: 3 })
    const result = await processPortOver(fake.subprocess, LIMITS).run(request({ stdin: 'in' }))

    expect(result).toEqual({ exitCode: 3, stdout: 'out', stderr: 'err', timedOut: false, truncated: false })
    expect(fake.resolved).toEqual(['tool'])
    expect(fake.specs[0]).toMatchObject({
      argv: ['/resolved/tool', '--flag'],
      cwd: '/work',
      graceMs: 50,
      stdio: { stdin: { data: 'in' }, stdout: { maxBytes: 1024 }, stderr: { maxBytes: 1024 } },
    })
  })

  it('leaves standard input empty when none is given and reports truncated output', async () => {
    const fake = fakeSubprocess({ lossy: true })
    const result = await processPortOver(fake.subprocess, LIMITS).run(request())
    expect(fake.specs[0]?.stdio.stdin).toBe('ignore')
    expect(result.truncated).toBe(true)
  })

  it('returns empty output when no stream was collected', async () => {
    const result = await processPortOver(fakeSubprocess({ noCollected: true }).subprocess, LIMITS).run(request())
    expect(result).toMatchObject({ stdout: '', stderr: '', truncated: false })
  })

  it('terminates a process that outlives its timeout', async () => {
    const fake = fakeSubprocess({ hangUntilAbort: true })
    const result = await processPortOver(fake.subprocess, LIMITS).run(request({ timeoutMs: 10 }))
    expect(result).toMatchObject({ timedOut: true, exitCode: null })
  })

  it('does not start a process when the caller aborted during the program lookup', async () => {
    const fake = fakeSubprocess()
    const controller = new AbortController()
    const running = rejectedCode(processPortOver(fake.subprocess, LIMITS).run(request({ signal: controller.signal })))
    controller.abort()
    expect(await running).toBe('VERIFY_ABORTED')
    expect(fake.specs).toEqual([])
  })

  it('stops a running process and reports an abort when the caller aborts', async () => {
    const controller = new AbortController()
    const fake = fakeSubprocess({ hangUntilAbort: true, onSpawn: () => { controller.abort() } })
    expect(await rejectedCode(processPortOver(fake.subprocess, LIMITS).run(request({ signal: controller.signal })))).toBe('VERIFY_ABORTED')
    expect(fake.specs).toHaveLength(1)
  })

  it('names a missing program without its directory', async () => {
    const missing = (command: string): Promise<string> => Promise.reject(new SubprocessExecutableNotFoundError(`not found: ${command}`))
    for (const [program, name] of [['z3', 'z3'], ['/opt/private/bin/z3', 'z3'], ['C:\\tools\\z3.exe', 'z3.exe']] as const) {
      const port = processPortOver(fakeSubprocess({ resolve: missing }).subprocess, LIMITS)
      const failure = await port.run(request({ argv: [program] })).then(() => undefined, (error: unknown) => error)
      expect(failure).toMatchObject({ code: 'VERIFY_TOOL_UNAVAILABLE', message: `program "${name}" is not available in the environment` })
    }
  })

  it('reports an abort during the program lookup and rethrows other lookup failures', async () => {
    const controller = new AbortController()
    controller.abort()
    const lookupFailure = new Error('lookup exploded')
    const aborted = fakeSubprocess({ resolve: () => Promise.reject(lookupFailure) })
    expect(await rejectedCode(processPortOver(aborted.subprocess, LIMITS).run(request({ signal: controller.signal })))).toBe('VERIFY_ABORTED')
    await expect(processPortOver(aborted.subprocess, LIMITS).run(request())).rejects.toBe(lookupFailure)
  })
})

const TARGET: FsTarget = { targetKey: FsTargetKey('target-1'), displayPath: 'paper/main.tex' }

describe('filePortOver', () => {
  it('resolves against the call directory and decodes UTF-8 within the byte bound', async () => {
    const calls: unknown[] = []
    const port = filePortOver({
      resolve: (path, options) => {
        calls.push([path, options?.cwd])
        return Promise.resolve(TARGET)
      },
      readBytes: (_target, _signal, maxBytes) => {
        calls.push(maxBytes)
        return Promise.resolve(new TextEncoder().encode('héllo'))
      },
    }, 4096)

    expect(await port.readText('paper/main.tex', '/work', new AbortController().signal)).toBe('héllo')
    expect(calls).toEqual([['paper/main.tex', '/work'], 4096])
  })

  it('names the relative path, not the cause, when a file cannot be read', async () => {
    const port = filePortOver({ resolve: () => Promise.reject(new Error('ENOENT /home/me/secret/paper/main.tex')), readBytes: () => Promise.resolve(new Uint8Array()) }, 10)
    const failure = await port.readText('paper/main.tex', '/work', new AbortController().signal).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(VerifyError)
    expect(failure).toMatchObject({ code: 'VERIFY_FILE_UNREADABLE', message: 'file "paper/main.tex" could not be read from the environment' })
  })

  it('reports an abort as an abort', async () => {
    const controller = new AbortController()
    controller.abort()
    const port = filePortOver({ resolve: () => Promise.reject(new Error('aborted')), readBytes: () => Promise.resolve(new Uint8Array()) }, 10)
    expect(await rejectedCode(port.readText('a', '/work', controller.signal))).toBe('VERIFY_ABORTED')
  })
})

describe('judgePortOver', () => {
  let parent: ParentAgent | undefined

  afterEach(async () => {
    await parent?.dispose()
    parent = undefined
  })

  async function judgeRequest(): Promise<JudgeRequest> {
    parent = await createParentAgent()
    return { label: 'rubric', prompt: 'Judge this.', schema: { type: 'object', properties: {} }, route: { provider: 'judge-provider', model: 'judge-model' }, parent: parent.agent, signal: new AbortController().signal }
  }

  function starter(result: Partial<SubagentResult> & Pick<SubagentResult, 'stopReason'>, disposed: string[]): { specs: SubagentActivationSpec[]; start: Parameters<typeof judgePortOver>[0] } {
    const specs: SubagentActivationSpec[] = []
    return {
      specs,
      start: {
        startActivation: (spec) => {
          specs.push(spec)
          return Promise.resolve({
            childId: SessionId('judge-child'),
            result: Promise.resolve({ output: [], ...result }),
            dispose: () => {
              disposed.push('disposed')
              return Promise.resolve()
            },
          })
        },
      },
    }
  }

  it('runs the question as a child of the parent on the configured model and returns the structured answer', async () => {
    const disposed: string[] = []
    const fake = starter({ stopReason: 'completed', structured: { verdict: 'agree' } }, disposed)
    const answer = await judgePortOver(fake.start, 'spawn').judge(await judgeRequest())

    expect(answer).toEqual({ verdict: 'agree' })
    expect(disposed).toEqual(['disposed'])
    expect(fake.specs[0]).toMatchObject({
      provider: 'spawn',
      label: 'rubric',
      delivery: 'caller',
      request: { prompt: [{ type: 'text', text: 'Judge this.' }], agentOptions: { provider: 'judge-provider', model: 'judge-model' }, outputSchema: { type: 'object' } },
    })
    expect(fake.specs[0]?.request.parent).toBe(parent?.agent)
  })

  it.each([
    ['a judge that did not complete', { stopReason: 'error' as const, structured: { a: 1 } }],
    ['a judge that returned no structured answer', { stopReason: 'completed' as const }],
  ])('refuses %s and still disposes the activation', async (_name, result) => {
    const disposed: string[] = []
    const fake = starter(result, disposed)
    expect(await rejectedCode(judgePortOver(fake.start, 'spawn').judge(await judgeRequest()))).toBe('VERIFY_JUDGE_FAILED')
    expect(disposed).toEqual(['disposed'])
  })
})

describe('lookupPorts', () => {
  const SETTINGS = { processGraceMs: 50, maxOutputBytes: 1024, maxFileBytes: 4096, subagentProvider: 'spawn' }
  const NONE: PortServices = { subprocess: () => undefined, fs: () => undefined, subagents: () => undefined }

  it('fails only the port whose service is not mounted', async () => {
    const ports = lookupPorts(NONE, SETTINGS)
    expect(await rejectedCode(ports.process.run(request()))).toBe('VERIFY_SERVICE_UNAVAILABLE')
    expect(await rejectedCode(ports.files.readText('a', '/work', new AbortController().signal))).toBe('VERIFY_SERVICE_UNAVAILABLE')
    const parentRequest = await (async () => {
      const parent = await createParentAgent()
      try {
        return await rejectedCode(ports.judge.judge({ label: 'x', prompt: 'p', schema: { type: 'object' }, route: { provider: 'a', model: 'b' }, parent: parent.agent, signal: new AbortController().signal }))
      } finally {
        await parent.dispose()
      }
    })()
    expect(parentRequest).toBe('VERIFY_SERVICE_UNAVAILABLE')
  })

  it('builds each port over its service with the configured limits', async () => {
    const fake = fakeSubprocess({ stdout: 'ok' })
    const read: unknown[] = []
    const ports = lookupPorts({
      subprocess: () => fake.subprocess,
      fs: () => ({
        resolve: () => Promise.resolve(TARGET),
        readBytes: (_target, _signal, maxBytes) => {
          read.push(maxBytes)
          return Promise.resolve(new TextEncoder().encode('text'))
        },
      }),
      subagents: () => undefined,
    }, SETTINGS)

    expect((await ports.process.run(request())).stdout).toBe('ok')
    expect(fake.specs[0]).toMatchObject({ graceMs: 50, stdio: { stdout: { maxBytes: 1024 } } })
    expect(await ports.files.readText('a', '/work', new AbortController().signal)).toBe('text')
    expect(read).toEqual([4096])
  })

  it('starts judges on the configured subagent provider', async () => {
    const parent = await createParentAgent()
    const providers: string[] = []
    const ports = lookupPorts({
      ...NONE,
      subagents: () => ({
        startActivation: (spec) => {
          providers.push(spec.provider)
          return Promise.resolve({ childId: SessionId('c'), result: Promise.resolve({ output: [], stopReason: 'completed', structured: { ok: true } }), dispose: () => Promise.resolve() })
        },
      }),
    }, { ...SETTINGS, subagentProvider: 'fork' })
    await ports.judge.judge({ label: 'x', prompt: 'p', schema: { type: 'object' }, route: { provider: 'a', model: 'b' }, parent: parent.agent, signal: new AbortController().signal })
    await parent.dispose()
    expect(providers).toEqual(['fork'])
  })
})
