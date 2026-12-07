/**
 * Gateway header handling and git configuration: credential spellings echoed by an upstream are redacted, hop-by-hop
 * headers never cross the gateway in either direction, and git rewrites reach the gateway only for granted remotes
 * and only at path-segment boundaries.
 */

import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { sendGateway } from './support/gateway-client.ts'
import { bootEgressHarness, startLoopbackHttpsUpstream, type BootedEgressHarness } from './support/harness.ts'

const SECRET = 'sec ret+/=value'
const ENV = EnvironmentId('env-headers')

describe('gateway headers and git configuration', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function boot(upstreamHandler?: Parameters<typeof startLoopbackHttpsUpstream>[1]): Promise<{
    readonly harness: BootedEgressHarness
    readonly attach: (agentId: string) => Promise<{ readonly env: Readonly<Record<string, string>>; readonly socketPath: string }>
    readonly requests: Awaited<ReturnType<typeof startLoopbackHttpsUpstream>>['requests']
  }> {
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test'], upstreamHandler)
    cleanups.push(() => upstream.close())
    const harness = await bootEgressHarness({
      secrets: { API_SECRET: SECRET, GH: 'gh-token' },
      upstreamCaPems: [upstream.cert.certPem],
      routes: new Map([['api.upstream.test:443', upstream.port]]),
      config: {
        dnsForwarderEnabled: false,
        upstreamTimeoutMs: 1_000,
        services: {
          hsvc: { upstream: 'https://api.upstream.test/h', credentialRef: 'API_SECRET', inject: { kind: 'header', name: 'X-Api-Key' }, allowedAgents: ['agent-1'] },
          qsvc: { upstream: 'https://api.upstream.test/q', credentialRef: 'API_SECRET', inject: { kind: 'query', param: 'Api_Key' }, allowedAgents: ['agent-1'] },
          bsvc: { upstream: 'https://api.upstream.test/b', credentialRef: 'API_SECRET', inject: { kind: 'basic', username: 'u' }, allowedAgents: ['agent-1'] },
        },
        gitServices: {
          gh: { host: 'github.com', pathPrefix: 'org', credentialRef: 'GH', allowedAgents: ['agent-1'] },
          open: { host: 'git.example.test', credentialRef: 'GH', allowedAgents: ['agent-1'] },
        },
      },
    })
    cleanups.push(() => harness.dispose())
    return {
      harness,
      requests: upstream.requests,
      attach: async (agentId) => {
        const attachment = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'net', policy: { posture: 'balanced' }, agentId })
        cleanups.push(() => attachment.release())
        return { env: attachment.env, socketPath: harness.ctx.egress.getGatewayAddress(ENV)!.socketPath }
      },
    }
  }

  it('redacts form-encoded query credentials and Basic header credentials echoed by the upstream', async () => {
    const { attach } = await boot((req, res) => {
      res.writeHead(200, {
        'content-type': 'text/plain',
        location: req.url ?? '',
        'x-echo-auth': req.headers.authorization ?? '',
      })
      res.end('ok')
    })
    const { socketPath } = await attach('agent-1')

    const query = await sendGateway(socketPath, '/qsvc/page')
    expect(query.headers.location).toBe('/q/page?Api_Key=[redacted]')
    const basic = await sendGateway(socketPath, '/bsvc/page')
    expect(basic.headers['x-echo-auth']).toBe('Basic [redacted]')
    const encoded = Buffer.from(`u:${SECRET}`).toString('base64')
    expect(JSON.stringify([query.headers, basic.headers])).not.toMatch(new RegExp(`${encoded}|sec\\+ret|sec%20ret`, 'u'))
  })

  it('strips hop-by-hop and Connection-named headers in both directions', async () => {
    const { attach, requests } = await boot((_req, res) => {
      res.writeHead(200, { connection: 'x-resp-hop', 'x-resp-hop': 'private', 'x-resp-keep': 'public' })
      res.end('ok')
    })
    const { socketPath } = await attach('agent-1')

    const reply = await sendGateway(socketPath, '/hsvc/page', {
      headers: { connection: 'x-req-hop', 'x-req-hop': 'private', 'x-req-keep': 'public', te: 'trailers' },
    })
    expect(reply.statusCode).toBe(200)
    expect(reply.headers['x-resp-hop']).toBeUndefined()
    expect(reply.headers['x-resp-keep']).toBe('public')
    const seen = requests[0]!.headers
    expect(seen['x-req-hop']).toBeUndefined()
    expect(seen['x-req-keep']).toBe('public')
    expect(seen.te).toBeUndefined()
  })

  it('gives an environment git rewrites only for the remotes granted to it', async () => {
    const { attach } = await boot()
    const stranger = await attach('stranger')
    expect(Object.keys(stranger.env).filter(key => key.startsWith('GIT_CONFIG'))).toEqual([])
    expect(JSON.stringify(stranger.env)).not.toMatch(/github\.com|git\.example\.test|org/u)

    const granted = await attach('agent-1')
    expect(granted.env.GIT_CONFIG_PARAMETERS).toContain("insteadOf=https://github.com/org/'")
    expect(granted.env.GIT_CONFIG_PARAMETERS).toContain("insteadOf=https://github.com/org.git'")
    expect(granted.env.GIT_CONFIG_PARAMETERS).toContain("insteadOf=https://git.example.test/'")
    expect(Object.keys(granted.env).filter(key => key.startsWith('GIT_CONFIG_KEY_'))).toEqual([])
  })

  describe.skipIf(spawnSync('git', ['--version']).status !== 0)('with a real git client', () => {
    function rewritten(env: Readonly<Record<string, string>>, url: string): string {
      const run = spawnSync('git', ['ls-remote', '--get-url', url], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...env },
      })
      return run.stdout.trim()
    }

    it('rewrites a repository below the prefix and nothing that merely starts with it', async () => {
      const { attach } = await boot()
      const { env } = await attach('agent-1')
      const gateway = env.CANTILUNE_GATEWAY_URL!

      expect(rewritten(env, 'https://github.com/org/repo.git')).toBe(`${gateway}/gh/org/repo.git`)
      expect(rewritten(env, 'https://github.com/org.git')).toBe(`${gateway}/gh/org.git`)
      expect(rewritten(env, 'https://git.example.test/any/repo.git')).toBe(`${gateway}/open/any/repo.git`)
      for (const sibling of [
        'https://github.com/organization/public.git',
        'https://github.com/org-docs/readme.git',
        'https://github.com/orgs/other.git',
        'https://github.com/torvalds/linux.git',
      ]) {
        expect(rewritten(env, sibling), sibling).toBe(sibling)
      }
    })

    it('leaves every URL alone for an environment that holds no git remote', async () => {
      const { attach } = await boot()
      const { env } = await attach('stranger')
      expect(rewritten(env, 'https://github.com/org/repo.git')).toBe('https://github.com/org/repo.git')
    })
  })
})
