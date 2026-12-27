/** What the OpenSSH client is told to read, and what of its own words reaches the caller. */
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { RemoteHelperClient } from '@moonweaveai/orsus-remote-helper'
import { classifySshFailure, probeHost } from '../src/probe.ts'
import { SshTransport, buildSshArgs, decodeSshText } from '../src/transport.ts'

/** `ssh: connect to host sys01 port 22: ` followed by the GBK bytes of the Chinese text for a refusal. */
const GBK_REFUSAL = Buffer.concat([
  Buffer.from('ssh: connect to host sys01 port 22: '),
  Buffer.from([0xbe, 0xdc, 0xbe, 0xf8, 0xb7, 0xc3, 0xce, 0xca]),
  Buffer.from('\r\n'),
])

async function standInSsh(script: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-stand-in-ssh-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'ssh')
  await writeFile(path, `#!${process.execPath}\n${script}\n`)
  await chmod(path, 0o755)
  return path
}

describe('OpenSSH client configuration', () => {
  it('reads the given config file and ignores a host entry\'s own remote command', () => {
    const args = buildSshArgs({ host: 'sys01', sshConfigFile: '/home/a/other_config', remoteCommand: 'true' })
    expect(args.slice(0, 4)).toEqual(['-F', '/home/a/other_config', '-o', 'RemoteCommand=none'])
    expect(args.slice(-2)).toEqual(['sys01', 'true'])
    expect(args).toContain('ClearAllForwardings=yes')
    expect(args).not.toContain('-p')
    expect(buildSshArgs({ host: 'sys01', knownHostsFile: '/etc/known', sshConfigFile: '/x' })).not.toContain('/x')
  })

  it('reads system texts written in the Chinese code page', () => {
    expect(decodeSshText(GBK_REFUSAL)).toContain('拒绝访问')
    expect(decodeSshText(Buffer.from('拒绝访问'))).toBe('拒绝访问')
  })

  it('keeps a UTF-8 banner readable next to a system text in the Chinese code page', () => {
    const said = decodeSshText(Buffer.concat([Buffer.from('欢迎登录服务器\n'), GBK_REFUSAL]))
    expect(said).toContain('欢迎登录服务器')
    expect(said).toContain('拒绝访问')
  })

  it('names a host whose Node is too old for the helper', () => {
    expect(classifySshFailure('/usr/bin/node: bad option: --disable-sigusr1')).toBe('old-node')
  })
})

describe.skipIf(process.platform === 'win32')('a stand-in ssh program', () => {
  const failing = `process.stderr.write(Buffer.from(${JSON.stringify([...GBK_REFUSAL])})); process.exit(255)`

  it('has its output, long banner included, in the probe failure', async () => {
    const sshBinary = await standInSsh(`process.stderr.write('#'.repeat(20000) + '\\n'); ${failing}`)
    const result = await probeHost({ host: 'sys01', sshBinary })
    expect(result).toMatchObject({ ok: false })
    expect(result.error).toContain('port 22: 拒绝访问')
  })

  it('has its output in the failure of a helper session', async () => {
    const client = new RemoteHelperClient(new SshTransport({
      host: 'sys01', sshBinary: await standInSsh(failing), launch: { kind: 'executable' },
      helper: '/opt/helper', requestTimeoutMs: 5000,
    }), {
      launch: { kind: 'executable' }, helperHash: 'a'.repeat(64), workspace: '/tmp',
      requestTimeoutMs: 5000, maxFrameBytes: 65536, maxPending: 8, leaseMs: 30_000,
    })
    onTestFinished(() => client.dispose())
    await expect(client.ready).rejects.toThrow('port 22: 拒绝访问')
  })
})
