/** A first connection signs in once: the check, the preparation and the helper use that client. */
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { RemoteHelperClient } from '@moonweaveai/orsus-remote-helper'
import { describe, expect, it, onTestFinished } from 'vitest'
import { SshSession, SshSessionPool, SshTransport, bootstrapRemoteHelper, probeHost } from '../src/index.ts'

/** A stand-in OpenSSH client that runs the remote command line here and counts its starts, that is, sign-ins. */
async function standInServer(signInSeconds = '0') {
  const home = await realpath(await mkdtemp('/tmp/orsus-one-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const binary = join(home, 'ssh')
  await writeFile(binary, `#!/bin/sh
case " $* " in *" -G "*) exit 1;; esac
for last; do :; done
echo x >> '${home}/sign-ins'
sleep ${signInSeconds}
export HOME='${home}'
echo 'a banner of the account'
exec /bin/sh -c "$last"
`)
  await chmod(binary, 0o755)
  const signIns = async () => (await readFile(join(home, 'sign-ins'), 'utf8').catch(() => '')).split('\n').length - 1
  return { home, binary, signIns }
}

describe.skipIf(process.platform === 'win32')('one sign-in for a connection', () => {
  it.each(['win32', 'linux'] as const)('checks, prepares and serves a %s client over one SSH client', async (platform) => {
    const server = await standInServer()
    const pool = new SshSessionPool()
    onTestFinished(() => { pool.close() })
    const session = { pool, key: 'box' }
    const target = { host: 'box', sshBinary: server.binary, platform, session, remoteWorkdir: server.home }
    const stages: string[] = []

    const connect = async () => {
      const prepared = await bootstrapRemoteHelper({ ...target, onProgress: ({ stage }) => { stages.push(stage) } })
      if (prepared.mode !== 'bootstrapped-node') throw new Error(`prepared as ${prepared.mode}`)
      const held = await pool.take('box')
      if (prepared.install !== undefined) held?.before(prepared.install)
      const config = { launch: prepared.launch, requestTimeoutMs: 20_000 }
      const client = new RemoteHelperClient(
        new SshTransport({ ...target, ...config, helper: prepared.helper, takeSession: () => Promise.resolve(held) }),
        {
          ...config, helperHash: prepared.helperHash, workspace: server.home,
          maxFrameBytes: 4 * 1024 * 1024, maxPending: 8, leaseMs: 30_000,
        },
      )
      onTestFinished(() => client.dispose())
      // The helper answers with the digest of the file the server runs.
      await client.ready
      await client.dispose()
      return prepared
    }

    expect((await connect()).install).toContain('ORSUS_STDIN')
    expect(stages).toContain('examine')
    expect(await server.signIns()).toBe(1)
    // The server has the helper now, so nothing is sent again.
    const again = await connect()
    expect(again.install).toBeUndefined()
    // A damaged copy differs in its digest and is sent again.
    await writeFile(again.helper, 'broken')
    expect((await connect()).install).toContain('ORSUS_STDIN')
    expect(await server.signIns()).toBe(3)
  }, 30_000)

  it('shows the time of a round trip, not of the sign-in', async () => {
    const server = await standInServer('1')
    const pool = new SshSessionPool()
    onTestFinished(() => { pool.close() })
    const result = await probeHost({ host: 'box', sshBinary: server.binary, session: { pool, key: 'box' } })
    expect(result.ok, result.error).toBe(true)
    expect(result.latencyMs).toBeLessThan(500)
  })

  it('does not count a slow sign-in against the time limit of a command', async () => {
    const server = await standInServer('1')
    const pool = new SshSessionPool()
    onTestFinished(() => { pool.close() })
    const result = await probeHost({ host: 'box', sshBinary: server.binary, timeoutMs: 700, session: { pool, key: 'box' } })
    expect(result.ok, result.error).toBe(true)
  })

  it('keeps output and exit codes of each command apart and ends a client that goes silent', async () => {
    const server = await standInServer()
    const session = await SshSession.open({ binary: server.binary, args: ['box'] })
    onTestFinished(() => { session.close() })
    const [first, second] = await Promise.all([session.run('printf one'), session.run('echo two >&2; exit 3')])
    expect(first).toMatchObject({ stdout: 'one', stderr: '', exitCode: 0 })
    expect(second).toMatchObject({ stdout: 'two\n', stderr: 'two\n', exitCode: 3 })
    await expect(session.run('sleep 5', { stallMs: 200 })).rejects.toThrow('timed out after 200ms')
    expect(session.alive).toBe(false)
  })

  it('reports why the client ended when the sign-in fails', async () => {
    const server = await standInServer()
    await writeFile(server.binary, '#!/bin/sh\necho "Permission denied (publickey)." >&2\nexit 255\n')
    await expect(SshSession.open({ binary: server.binary, args: ['box'] })).rejects.toThrow('Permission denied')
  })
})
