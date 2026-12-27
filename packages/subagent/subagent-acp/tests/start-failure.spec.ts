/** ACP stand-ins: a failed start is named for every agent of this backend. */
import { describe, expect, it } from 'vitest'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import { spawnSubprocess } from '@moonweaveai/orsus-subprocess-local/src/spawn.ts'
import { startAcpRun } from '../src/run.ts'

const SIGNED_OUT = 'process.stdin.on("data", (chunk) => { const frame = JSON.parse(String(chunk).split("\\n")[0]); '
  + 'process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, error: { code: -32000, message: "Authentication required" } }) + "\\n") })'

const failed = async (command: string, args: string[], startTimeoutMs?: number): Promise<string> => {
  const error: unknown = await startAcpRun({
    prompt: [{ type: 'text', text: 'task' }],
    label: 'task',
    cwd: process.cwd(),
    parent: { id: 'p', session: Session.create(SessionId('acp-start-failure')) } as never,
    signal: new AbortController().signal,
  }, {
    command, args, cwd: process.cwd(), permission: 'reject', env: {},
    disposeEofGraceMs: 200, disposeGraceMs: 2_000, startTimeoutMs, spawn: spawnSubprocess,
  }).catch((cause: unknown) => cause)
  return (error as Error).message
}

const line = (fields: string): string => `subagent-acp: Subagent failure (provider: ACP; ${fields})`

describe('an ACP agent that does not start', () => {
  it('is too old for its protocol flag', async () => {
    const message = await failed(process.execPath, ['-e', 'process.stderr.write("error: unknown option --acp\\n"); process.exit(1)'])
    expect(message).toBe(`${line('stage: initialize; category: too-old; exit code: 1')}\nError output:\nerror: unknown option --acp`)
  })

  it('has nobody signed in', async () => {
    expect(await failed(process.execPath, ['-e', SIGNED_OUT]))
      .toBe(`${line('stage: initialize; category: sign-in')}\nError output:\nAuthentication required`)
  })

  it('never answers', async () => {
    expect(await failed(process.execPath, ['-e', 'process.stdin.resume()'], 300))
      .toBe(line('stage: initialize; category: time-limit'))
  })
})
