/** Choosing an address and naming what stands in the way when a computer runs several VPN tools. */
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { diagnoseSshRoute, preferredAddressArgs, reachSshServer, type SshNetwork } from '../src/index.ts'
import { sshEnvironment } from '../src/transport.ts'

/** Addresses greet after the given milliseconds, refuse, or never answer. */
function network(addresses: Readonly<Record<string, number | 'refused' | 'silent'>>): SshNetwork {
  return {
    lookup: async () => Object.keys(addresses),
    greet: (address) => {
      const answer = addresses[address]
      if (typeof answer === 'number') return new Promise((resolve) => { setTimeout(() => { resolve(answer) }, answer) })
      return Promise.reject(Object.assign(new Error(answer), { code: answer === 'refused' ? 'ECONNREFUSED' : 'ETIMEDOUT' }))
    },
  }
}

async function configured(lines: string): Promise<string> {
  const directory = await mkdtemp('/tmp/orsus-route-')
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const binary = join(directory, 'ssh')
  await writeFile(binary, `#!/bin/sh\nprintf '${lines}'\n`)
  await chmod(binary, 0o755)
  return binary
}

describe('reaching a server', () => {
  it('takes the address that answers although an earlier one hangs', async () => {
    const hanging: SshNetwork = {
      lookup: async () => ['100.70.1.2', '192.0.2.7'],
      greet: (address, _port, signal) => address === '192.0.2.7' ? Promise.resolve(12)
        : new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(new Error('cancelled')) }) }),
    }
    await expect(reachSshServer('box', 22, hanging)).resolves.toEqual({ ok: true, address: '192.0.2.7', addresses: 2, roundTripMs: 12 })
  })

  it.each([
    [{ '100.101.1.1': 'silent' }, 'vpn-down'],
    [{ '198.18.0.9': 'silent' }, 'fake-dns'],
    [{ '192.0.2.1': 'refused' }, 'refused'],
    [{ '192.0.2.1': 'silent' }, 'timeout'],
    [{}, 'unknown-host'],
  ] as const)('names what stands in the way of %j as %s', async (addresses, problem) => {
    await expect(reachSshServer('box', 22, network(addresses))).resolves.toMatchObject({ ok: false, problem })
  })
})

describe.skipIf(process.platform === 'win32')('the client configuration decides the path', () => {
  it('dials the answering address of a name with several and keeps the host key under the name', async () => {
    const sshBinary = await configured('hostname box.example\\nport 2222\\n')
    await expect(preferredAddressArgs({ host: 'box', sshBinary }, network({ '100.101.1.1': 'silent', '192.0.2.7': 1 })))
      .resolves.toEqual(['-o', 'HostName=192.0.2.7', '-o', 'HostKeyAlias=[box.example]:2222'])
  })

  it('leaves the path to a jump host or proxy program', async () => {
    const sshBinary = await configured('hostname box.example\\nport 22\\nproxycommand nc %%h %%p\\n')
    const net = network({ '192.0.2.7': 1, '192.0.2.8': 1 })
    await expect(preferredAddressArgs({ host: 'box', sshBinary }, net)).resolves.toEqual([])
    await expect(diagnoseSshRoute({ host: 'box', sshBinary }, 'timeout', net)).resolves.toBe('timeout')
  })

  it('tells a slow server from a missing VPN, and keeps a refused sign-in as it is', async () => {
    const sshBinary = await configured('hostname box.example\\nport 22\\n')
    await expect(diagnoseSshRoute({ host: 'box', sshBinary }, 'timeout', network({ '192.0.2.7': 1 }))).resolves.toBe('slow')
    await expect(diagnoseSshRoute({ host: 'box', sshBinary }, 'timeout', network({ '100.64.0.5': 'silent' }))).resolves.toBe('vpn-down')
    await expect(diagnoseSshRoute({ host: 'box', sshBinary }, 'auth', network({}))).resolves.toBe('auth')
  })
})

it('hands no web proxy variable to SSH', () => {
  expect(sshEnvironment({ PATH: '/bin', HTTP_PROXY: 'http://127.0.0.1:7890', https_proxy: 'x', ALL_PROXY: 'y', NO_PROXY: 'z' }))
    .toEqual({ PATH: '/bin' })
})
