/** A real internal container reaches a local test endpoint through its egress relay and the Host proxy. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { connect, isIPv4, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Config, createEnvironmentEgressPlugin } from '@moonweaveai/orsus-experimental-environment-egress'
import { FixedCredentials, startCountingServer } from './support/egress-host.ts'
import { discoverTargets, openStack, type Stack } from './support/runtime.ts'

for (const target of await discoverTargets()) {
  it.skipIf(!target.ready)('routes isolation, DNS and proxy traffic through the Host on ' + target.kind, async () => {
    const origin = await startCountingServer('host-route-ok')
    const proxy = createServer()
    const destinations: string[] = []
    const authenticated: boolean[] = []
    proxy.on('connect', (req, client) => {
      destinations.push(req.url ?? '')
      authenticated.push(req.headers['proxy-authorization'] === 'Basic ' + Buffer.from('test:fixture-proxy-secret').toString('base64'))
      const peer = connect(origin.port, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        client.pipe(peer).pipe(client)
      })
      client.on('close', () => { peer.destroy() })
      peer.on('error', () => { client.destroy() })
    })
    await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
    let stack: Stack | undefined
    try {
      for (const key of ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
        vi.stubEnv(key, undefined)
      }
      vi.stubEnv('HTTP_PROXY', 'http://test:fixture-proxy-secret@127.0.0.1:' + String((proxy.address() as AddressInfo).port))
      stack = await openStack(target, async (ctx, root) => {
        await ctx.plugin(FixedCredentials)
        await ctx.plugin(createEnvironmentEgressPlugin({
          dnsResolver: async host => host === 'route.example' ? ['198.51.100.42'] : [],
        }), Config({ socketRoot: join(root, 'egress'), strictAllowDomains: ['route.example'] }))
      })
      const record = await stack.provision('strict')
      await stack.ctx.environments.lease(record.id, { id: 'route-test', kind: 'system', priority: 'work' })
      const name = stack.prefix + '-' + record.id
      const lookup = await stack.engine.exec(name, ['timeout', '15', 'node', '--input-type=module', '-e', [
        'import { Resolver } from "node:dns/promises"',
        'const resolver = new Resolver()',
        'resolver.setServers([process.env.ORSUS_DNS_SERVER])',
        'console.log((await resolver.resolve4("route.example")).join(","))',
      ].join('\n')])
      expect(lookup.exitCode, lookup.stderr).toBe(0)
      expect(lookup.stdout.trim()).toBe('198.51.100.42')
      const result = await stack.engine.exec(name, ['timeout', '15', 'bash', '-ec', [
        'test "$HTTP_PROXY" = "http://127.0.0.1:3128"',
        'test "$HTTPS_PROXY" = "$HTTP_PROXY"',
        '! env | grep -q fixture-proxy-secret',
        'curl --silent --show-error --fail http://route.example/test',
      ].join('\n')])
      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.stdout).toBe('host-route-ok')
      expect(destinations).toEqual(['198.51.100.42:80'])
      expect(authenticated).toEqual([true])
      expect(origin.requests()).toBe(1)
      const blocked = await stack.engine.exec(name, ['timeout', '15', 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', 'http://denied.example'])
      expect(blocked.stdout).toBe('403')
      expect(destinations).toHaveLength(1)
    } finally {
      vi.unstubAllEnvs()
      proxy.close()
      await origin.close()
      await stack?.close()
    }
  }, 120_000)
}

const localPort = process.env.ORSUS_ENV_ROUTE_COMPARE_PORT
for (const target of await discoverTargets()) {
  it.skipIf(!target.ready || localPort === undefined)('matches the Host HTTPS example page through the system proxy on ' + target.kind, async () => {
    if (localPort === undefined || !/^\d{1,5}$/u.test(localPort)) throw new Error('Expected a loopback proxy port')
    const compareExit = process.env.ORSUS_ENV_COMPARE_EXIT === '1'
    const page = 'https://example.com/'
    const args = ['-q', '--silent', '--fail', '--max-time', '20', '--write-out', '%{http_code}', page]
    const host = await promisify(execFile)('curl', [args[0]!, '--proxy', 'http://127.0.0.1:' + localPort, ...args.slice(1)], {
      env: { PATH: process.env.PATH },
    })
    expect(host.stdout.endsWith('200') && host.stdout.includes('Example Domain')).toBe(true)
    const stack = await openStack(target, async (ctx, root) => {
      await ctx.plugin(FixedCredentials)
      await ctx.plugin(createEnvironmentEgressPlugin({}), Config({ socketRoot: join(root, 'egress'), strictAllowDomains: compareExit ? ['example.com', 'api.ipify.org'] : ['example.com'] }))
    })
    try {
      const record = await stack.provision('strict')
      await stack.ctx.environments.lease(record.id, { id: 'route-live', kind: 'system', priority: 'work' })
      expect(await stack.ctx.egress.networkStatus()).toMatchObject({ route: 'proxy' })
      const inside = await stack.engine.exec(stack.prefix + '-' + record.id, ['curl', ...args])
      expect(inside.exitCode).toBe(0)
      expect(inside.stdout.endsWith('200') && inside.stdout.includes('Example Domain')).toBe(true)
      expect(inside.stdout === host.stdout).toBe(true)
      if (compareExit) {
        const probe = ['--silent', '--fail', '--max-time', '20', 'https://api.ipify.org/']
        const outside = await promisify(execFile)('curl', ['-q', '--proxy', 'http://127.0.0.1:' + localPort, ...probe], {
          env: { PATH: process.env.PATH },
        })
        const isolated = await stack.engine.exec(stack.prefix + '-' + record.id, ['curl', '-q', ...probe])
        expect(isolated.exitCode).toBe(0)
        expect(isIPv4(outside.stdout.trim())).toBe(true)
        expect(isolated.stdout.trim() === outside.stdout.trim()).toBe(true)
      }
    } finally {
      await stack.close()
    }
  }, 120_000)
}
