/**
 * D03 SSH hardening tests: unconditional PermitLocalCommand=no, default strict host-key
 * checking, option-injection rejection, askpass secret isolation, and non-replaying
 * reconnect semantics across transport drops.
 */

import { describe, expect, it, vi } from 'vitest'
import type { HelperHello, RemoteHelperPtcLaunch } from '@moonweaveai/orsus-remote-helper'
import { z } from 'zod'
import {
  ReconnectingRemoteHelperConnection,
  buildSshArgs,
  createAskpassSession,
  probeHost,
  validateSshConnectionOptions,
  type ManagedRemoteHelperSession,
  type SshCommandExecutor,
} from '../src/index.ts'

function makeHello(attempt: number): HelperHello {
  return {
    protocol: 2,
    hash: 'a'.repeat(64),
    kind: 'node-script',
    platform: 'linux',
    nodeVersion: 'v24.19.0',
    executable: `/opt/helper-${attempt}`,
    root: `/tmp/remote-${attempt}`,
    workspace: '/workspace',
  }
}

describe('D03 OpenSSH security invariants', () => {
  it('always emits PermitLocalCommand=no and defaults to StrictHostKeyChecking=yes and ForwardAgent=no', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const args = buildSshArgs({ host: 'safe.example.internal', platform })
      expect(args).toContain('PermitLocalCommand=no')
      expect(args).toContain('StrictHostKeyChecking=yes')
      expect(args).toContain('ForwardAgent=no')
      expect(args).toContain('ClearAllForwardings=yes')
      expect(args).toContain('BatchMode=yes')
    }
  })

  it('isolates an explicitly pinned host file from OpenSSH configuration and writes', () => {
    const args = buildSshArgs({ host: 'example.test', knownHostsFile: '/test/key dir/known_hosts', platform: 'linux' })
    expect(args).toEqual(expect.arrayContaining([
      '-F', 'none', 'UserKnownHostsFile="/test/key dir/known_hosts"', 'GlobalKnownHostsFile=none',
      'UpdateHostKeys=no', 'StrictHostKeyChecking=yes',
    ]))
    expect(buildSshArgs({ host: 'example.test', knownHostsFile: 'C:\\Test Keys\\hosts', platform: 'win32' }))
      .toContain('UserKnownHostsFile="C:/Test Keys/hosts"')
  })

  it('rejects nonliteral or ambiguous host files, jump configuration and accepting unpinned keys', () => {
    const config = { host: 'example.test', knownHostsFile: '/test/hosts', platform: 'linux' } as const
    for (const knownHostsFile of ['relative', '/x" other', '/x\npath', '/x%h', '/${HOME}', '/x\\']) {
      expect(() => buildSshArgs({ ...config, knownHostsFile })).toThrow('knownHostsFile')
    }
    expect(() => buildSshArgs({ ...config, proxyJump: 'jump' })).toThrow('direct connection')
    expect(() => buildSshArgs({ ...config, strictHostKeyChecking: 'accept-new' })).toThrow('strict host verification')
  })

  it('rejects option-injection hosts, usernames, CRLF paths, and unsafe ProxyJump strings before spawn', () => {
    expect(() => { validateSshConnectionOptions({ host: '-oPermitLocalCommand=yes' }) }).toThrow('Invalid SSH host')
    expect(() => { validateSshConnectionOptions({ host: 'host\nProxyCommand evil' }) }).toThrow('Invalid SSH host')
    expect(() => { validateSshConnectionOptions({ host: 'good', username: '-root' }) }).toThrow('username')
    expect(() => { validateSshConnectionOptions({ host: 'good', proxyJump: '-Jevil' }) }).toThrow('ProxyJump')
    expect(() => { validateSshConnectionOptions({ host: 'good', identityFile: '/tmp/key\nevil' }) }).toThrow('identityFile')
  })

  it('never leaks askpass secrets into spawned argv, env vars, or probe error messages', async () => {
    const sentinel = 'S3cr3t-D03-Askpass-Value-987654'
    let capturedArgs: readonly string[] = []
    let capturedEnv: NodeJS.ProcessEnv | undefined
    const executor: SshCommandExecutor = async (_binary, args, options) => {
      capturedArgs = args
      capturedEnv = options.env
      return { stdout: '', stderr: 'Permission denied (publickey).', exitCode: 255 }
    }
    const result = await probeHost({
      host: 'prod.example.internal',
      resolveSecret: async () => sentinel,
      platform: 'darwin',
    }, undefined, executor)

    expect(result.ok).toBe(false)
    expect(capturedArgs.join(' ')).not.toContain(sentinel)
    expect(JSON.stringify(capturedEnv ?? {})).not.toContain(sentinel)
    expect(JSON.stringify(result)).not.toContain(sentinel)

    const session = await createAskpassSession(async () => sentinel, { platform: 'darwin' })
    try {
      expect(JSON.stringify(session.env)).not.toContain(sentinel)
    } finally {
      await session.close()
    }
  })

  it('does not replay an in-flight RPC that fails during transport drop when reconnecting control link', async () => {
    const enteredSession1 = Promise.withResolvers<undefined>()
    const inFlight = Promise.withResolvers<string>()
    const closeListeners = new Set<(error: Error) => void>()
    let session1Requests = 0
    let session2Requests = 0
    let opens = 0

    const reconnecting = new ReconnectingRemoteHelperConnection({
      policy: { enabled: true, maxRetries: 2, baseDelayMs: 10, maxDelayMs: 20 },
      sleep: async () => {},
      openSession: async (): Promise<ManagedRemoteHelperSession> => {
        opens += 1
        const current = opens
        return {
          ready: Promise.resolve(makeHello(current)),
          get ptcLaunch(): RemoteHelperPtcLaunch { return { kind: 'embedded', executable: `/opt/helper-${current}` } },
          request: async <T>(_method: string, _params: unknown, result: z.ZodType<T>): Promise<T> => {
            if (current === 1) {
              session1Requests += 1
              enteredSession1.resolve(undefined)
              const value = await inFlight.promise
              return result.parse(value)
            }
            session2Requests += 1
            return result.parse('reconnected-ok')
          },
          connectStream: vi.fn(),
          dispose: vi.fn(async () => {}),
          onClose: (listener) => {
            if (current === 1) closeListeners.add(listener)
            return () => { closeListeners.delete(listener) }
          },
        }
      },
    })

    try {
      await reconnecting.ready
      const pendingWrite = reconnecting.request('exec.irreversible', { op: 'write' }, z.string())
      await enteredSession1.promise
      for (const listener of [...closeListeners]) listener(new Error('SSH connection reset mid-RPC'))
      inFlight.reject(new Error('SSH helper disconnected; remote outcomes and cleanup are unknown'))

      await expect(pendingWrite).rejects.toThrow('unknown')
      await vi.waitFor(() => { expect(reconnecting.state).toBe('connected') })
      expect(session1Requests).toBe(1)
      expect(session2Requests).toBe(0)

      // Subsequent fresh requests succeed on the reconnected control channel.
      expect(await reconnecting.request('ping', {}, z.string())).toBe('reconnected-ok')
      expect(session2Requests).toBe(1)
    } finally {
      await reconnecting.dispose()
    }
  })
})
