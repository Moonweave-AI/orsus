import { describe, expect, it } from 'vitest'
import { classifySshFailure, probeHost, type SshProblem } from '../src/probe.ts'
import { SSH_SIGN_IN_MS } from '../src/session.ts'

describe('classifySshFailure', () => {
  it.each<readonly [string, SshProblem]>([
    ['No ED25519 host key is known for box and you have requested strict checking.\r\nHost key verification failed.', 'unknown-host-key'],
    ['@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.', 'changed-host-key'],
    ['dev@box: Permission denied (publickey,password).', 'auth'],
    ['Load key "C:\\\\Users\\\\a\\\\id": invalid format', 'key-file'],
    ['ssh: Could not resolve hostname box: nodename nor servname provided', 'unknown-host'],
    ['ssh: connect to host box port 22: Connection refused', 'refused'],
    ['SSH command timed out after 10000ms', 'timeout'],
    ['ssh: connect to host box port 22: No route to host', 'no-route'],
    ['spawn ssh.exe ENOENT', 'no-client'],
    ['something else', 'other'],
  ])('names the cause of %j', (detail, problem) => {
    expect(classifySshFailure(detail)).toBe(problem)
  })

  it('reports the cause on a failed probe and a missing client', async () => {
    const refused = await probeHost({ host: 'box' }, undefined,
      async () => ({ stdout: '', stderr: 'ssh: connect to host box port 22: Connection refused', exitCode: 255 }))
    expect(refused).toMatchObject({ ok: false, problem: 'refused' })
    const missing = await probeHost({ host: 'box' }, undefined,
      () => Promise.reject(Object.assign(new Error('spawn ssh.exe ENOENT'), { code: 'ENOENT' })))
    expect(missing).toMatchObject({ ok: false, problem: 'no-client' })
  })
})

describe('the limit of a check that signs in on its own', () => {
  it('gives the sign-in as long as a shared session before the step limit starts', async () => {
    let seen: { args: readonly string[]; timeoutMs: number | undefined } | undefined
    await probeHost({ host: 'box' }, undefined, async (_binary, args, options) => {
      seen = { args, timeoutMs: options.timeoutMs }
      return { stdout: '', stderr: '', exitCode: 1 }
    })
    expect(seen?.timeoutMs).toBe(SSH_SIGN_IN_MS + 10_000)
    expect(seen?.args).toContain('ConnectTimeout=15')
  })
})
