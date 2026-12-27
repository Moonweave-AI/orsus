import { describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { CONFIG_KEYS, Config, resolveEgressSpec, type ConfigInput } from '../src/config.ts'
import { EgressError, toEgressErrorPayload } from '../src/errors.ts'
import { evaluateEgressDomain, isNonPublicIpAddress, isPrivateOrInternalHost, isValidServiceName, normalizeRepositoryPath, matchesAnyDomain, matchesDomainPattern, normalizeDomainList, normalizeDomainPattern, normalizeHostname, resolvePolicyRequest } from '../src/policy.ts'
import { type EgressAccess, type EgressHostFacts, type EgressSpec } from '../src/types.ts'

const HOST: EgressHostFacts = { runtimeDir: '/run/user/1000', tmpDir: '/tmp', platform: 'linux' }
const cleanAccess: EgressAccess = { tainted: false, webBrowsing: false }
const taintedAccess: EgressAccess = { tainted: true, webBrowsing: false }

function specWith(overrides: ConfigInput = {}): EgressSpec {
  return resolveEgressSpec(Config(overrides), HOST)
}

describe('Config schema and resolveEgressSpec', () => {
  it('accepts a gateway service that lists no request headers to strip', () => {
    const spec = resolveEgressSpec(Object.assign(Config({}), {
      services: { plain: { upstream: 'https://api.example.test/v1', credentialRef: 'PLAIN', inject: { kind: 'header', name: 'X-Key' }, allowedAgents: ['a'] } },
    }), HOST)
    expect([...spec.services.get('plain')!.stripRequestHeaders]).toEqual([])
  })

  it('keeps CONFIG_KEYS equal to the Schemastery Config object keys', () => {
    const schemaKeys = Object.keys(Config.dict ?? {}).sort()
    expect([...CONFIG_KEYS].sort()).toEqual(schemaKeys)
  })

  it('resolves defaults cleanly from Host facts', () => {
    const spec = specWith()
    expect(spec.posture).toBe('balanced')
    expect(spec.socketRoot).toBe('/run/user/1000/orsus-egress')
    expect(spec.containerSocketDirectory).toBe('/run/orsus-egress')
    expect(spec.gatewayHostname).toBe('gateway.orsus.internal')
    expect([spec.containerProxyPort, spec.containerDnsPort, spec.containerGatewayPort]).toEqual([3128, 5353, 8123])
    expect(spec.allowedPorts).toEqual([80, 443])
    expect(spec.strictAllowDomains).toContain('pypi.org')
    expect(spec.balancedAllowDomains).toContain('api.github.com')

    const fallbackHost = resolveEgressSpec(Config({}), { runtimeDir: undefined, tmpDir: '/tmp', platform: 'linux' })
    expect(fallbackHost.socketRoot).toBe('/tmp/orsus-egress')
    const fallbackWithUid = resolveEgressSpec(Config({}), { runtimeDir: undefined, tmpDir: '/tmp', uid: 1000, platform: 'linux' })
    expect(fallbackWithUid.socketRoot).toBe('/tmp/orsus-egress-1000')
    expect(spec.dnsMaxMessageBytes).toBe(4096)
    expect(spec.dnsMaxPendingBytes).toBe(65_536)
    expect(spec.dnsMaxInFlightPerSocket).toBe(64)
    expect(spec.dnsMaxConnections).toBe(64)
  })

  it('keeps its folder in the Windows profile and refuses a path that is not a plain folder there', () => {
    const host: EgressHostFacts = { runtimeDir: undefined, tmpDir: 'C:\\Users\\Sam Lee\\AppData\\Local\\Temp', platform: 'win32' }
    const on = (socketRoot: string) => resolveEgressSpec(Config({ socketRoot }), host).socketRoot
    expect(resolveEgressSpec(Config({}), host).socketRoot).toBe('C:\\Users\\Sam Lee\\AppData\\Local\\Temp\\orsus-egress')
    expect(on(`D:\\${'long\\'.repeat(40)}egress`)).toContain('egress')
    for (const bad of ['egress', 'C:egress', 'C:\\a\\..\\b', 'C:\\a\\', 'C:/a', '/run/egress']) {
      expect(() => on(bad)).toThrow(/normalized absolute path/)
    }
  })

  it('validates configured gateway and git services', () => {
    const spec = specWith({
      socketRoot: '/var/run/egress',
      services: {
        openai: {
          upstream: 'https://api.openai.com/v1',
          credentialRef: 'OPENAI_API_KEY',
          inject: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
          allowedAgents: ['res-1'],
          allowedMethods: ['get', 'post'],
          stripRequestHeaders: ['X-Internal-Secret'],
          allowWriteWhenTainted: true,
        },
        weather: {
          upstream: 'https://api.weather.example',
          credentialRef: 'WEATHER_KEY',
          inject: { kind: 'query', param: 'api_key' },
          allowedAgents: ['res-1'],
        },
        jira: {
          upstream: 'https://jira.example',
          credentialRef: 'JIRA_TOKEN',
          inject: { kind: 'basic', username: 'bot@example.com' },
          allowedAgents: ['res-2'],
        },
      },
      gitServices: {
        github: {
          host: 'GitHub.com.',
          pathPrefix: '/org/repo',
          credentialRef: 'GITHUB_TOKEN',
          username: 'git-bot',
          allowedAgents: ['res-1'],
        },
      },
    })

    expect(spec.socketRoot).toBe('/var/run/egress')
    const openai = spec.services.get('openai')
    expect(openai?.allowedMethods).toEqual(new Set(['GET', 'POST']))
    expect(openai?.stripRequestHeaders).toEqual(new Set(['x-internal-secret']))
    expect(openai?.allowWriteWhenTainted).toBe(true)
    expect(spec.services.get('weather')?.inject).toEqual({ kind: 'query', param: 'api_key' })
    expect(spec.services.get('jira')?.inject).toEqual({ kind: 'basic', username: 'bot@example.com' })
    expect(spec.gitServices[0]?.host).toBe('github.com')
    expect(spec.gitServices[0]?.pathPrefix).toBe('org/repo')
    expect(spec.gitServices[0]?.username).toBe('git-bot')
  })

  it('fails loud on misconfiguration at load', () => {
    expect(() => resolveEgressSpec(Object.assign({}, Config({}), { extraKey: 1 }) as Config, HOST)).toThrow(/unknown config key/)
    expect(() => specWith({ socketRoot: 'relative/path' })).toThrow(/normalized absolute path/)
    expect(() => specWith({ containerSocketDirectory: '/run/../egress' })).toThrow(/normalized absolute path/)
    expect(() => specWith({ gatewayHostname: '127.0.0.1' })).toThrow(/gatewayHostname/)
    expect(() => specWith({ containerProxyPort: 80 })).toThrow(/containerProxyPort/)
    expect(() => specWith({ containerDnsPort: 70000 })).toThrow(/containerDnsPort/)
    expect(() => specWith({ containerGatewayPort: 1.5 })).toThrow(/containerGatewayPort/)
    expect(() => specWith({ containerGatewayPort: 3128 })).toThrow(/must be distinct/)
    expect(() => specWith({ allowedPorts: [] })).toThrow(/allowedPorts/)
    expect(() => specWith({ allowedPorts: [0] })).toThrow(/allowedPorts/)
    expect(() => specWith({ upstreamTimeoutMs: 50 })).toThrow(/upstreamTimeoutMs/)
    expect(() => specWith({ maxClientHelloBytes: 100 })).toThrow(/maxClientHelloBytes/)
    expect(() => specWith({ maxGatewayBodyBytes: 100 })).toThrow(/maxGatewayBodyBytes/)
    expect(() => specWith({ deniedBodyDrainBytes: -1 })).toThrow(/deniedBodyDrainBytes/)
    expect(() => specWith({ deniedBodyDrainTimeoutMs: 50 })).toThrow(/deniedBodyDrainTimeoutMs/)
    expect(() => specWith({ maxAuditEntries: 0 })).toThrow(/maxAuditEntries/)

    // Service misconfigurations
    expect(() => specWith({
      services: {
        _reserved: {
          upstream: 'https://api.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'x-api-key' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/service "_reserved"/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'http://insecure.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'x-api-key' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/https:/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'not-a-url',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'x-api-key' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/valid HTTPS URL/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://user:pass@api.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'x-api-key' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/inline credentials/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://api.example.com?foo=bar',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'x-api-key' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/query string/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://api.example.com',
          credentialRef: '9BAD-REF',
          inject: { kind: 'header', name: 'x-api-key' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/credentialRef/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://api.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'bad header' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/inject\.name/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://api.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'Authorization', prefix: 'Bearer\r\n' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/inject\.prefix/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://api.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'query', param: 'bad=param' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/inject\.param/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://api.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'basic', username: 'user:bad' },
          allowedAgents: ['a'],
        },
      },
    })).toThrow(/inject\.username/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://api.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'x-api-key' },
          allowedAgents: [' '],
        },
      },
    })).toThrow(/allowedAgents/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://api.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'x-api-key' },
          allowedAgents: ['a'],
          allowedMethods: ['G3T'],
        },
      },
    })).toThrow(/invalid HTTP method/)

    expect(() => specWith({
      services: {
        bad: {
          upstream: 'https://api.example.com',
          credentialRef: 'API_KEY',
          inject: { kind: 'header', name: 'x-api-key' },
          allowedAgents: ['a'],
          stripRequestHeaders: ['bad header'],
        },
      },
    })).toThrow(/stripRequestHeaders/)

    // Git service misconfigurations
    expect(() => specWith({
      gitServices: {
        bad: { host: '127.0.0.1', credentialRef: 'GH_TOKEN', allowedAgents: ['a'] },
      },
    })).toThrow(/valid DNS hostname/)

    expect(() => specWith({
      gitServices: {
        bad: { host: 'github.com', credentialRef: 'BAD-REF', allowedAgents: ['a'] },
      },
    })).toThrow(/credentialRef/)

    expect(() => specWith({
      gitServices: {
        bad: { host: 'github.com', credentialRef: 'GH_TOKEN', username: 'bad\nuser', allowedAgents: ['a'] },
      },
    })).toThrow(/username/)

    expect(() => specWith({
      gitServices: {
        bad: { host: 'github.com', credentialRef: 'GH_TOKEN', pathPrefix: '../escape', allowedAgents: ['a'] },
      },
    })).toThrow(/pathPrefix/)

    expect(() => specWith({
      gitServices: {
        _bad: { host: 'github.com', credentialRef: 'GH_TOKEN', allowedAgents: ['a'] },
      },
    })).toThrow(/gitService "_bad"/)
  })
})

describe('domain normalization, matching, and policy evaluation', () => {
  it('normalizes hostnames and domain patterns strictly', () => {
    expect(normalizeHostname('API.GitHub.COM.')).toBe('api.github.com')
    expect(normalizeHostname('[::1]')).toBe('::1')
    expect(normalizeHostname('')).toBeUndefined()
    expect(normalizeHostname('bad host')).toBeUndefined()
    expect(normalizeHostname('-leading.example.com')).toBeUndefined()

    expect(normalizeDomainPattern('*.Example.COM.')).toBe('*.example.com')
    expect(normalizeDomainPattern('Example.COM')).toBe('example.com')
    expect(() => normalizeDomainPattern('*')).toThrow(EgressError)
    expect(() => normalizeDomainPattern('*.com')).toThrow(EgressError)
    expect(() => normalizeDomainPattern('127.0.0.1')).toThrow(EgressError)
    expect(() => normalizeDomainPattern('*.127.0.0.1')).toThrow(EgressError)

    expect(normalizeDomainList(['Example.com', 'example.com.', '*.Sub.Test'])).toEqual(['example.com', '*.sub.test'])
    expect(isValidServiceName('openai-v1')).toBe(true)
    expect(isValidServiceName('_git')).toBe(false)
    expect(isValidServiceName('Upper')).toBe(false)
  })

  it('matches exact and wildcard domain patterns without suffix confusion', () => {
    expect(matchesDomainPattern('api.github.com', '*.github.com')).toBe(true)
    expect(matchesDomainPattern('a.b.github.com', '*.github.com')).toBe(true)
    expect(matchesDomainPattern('github.com', '*.github.com')).toBe(false)
    expect(matchesDomainPattern('evilgithub.com', '*.github.com')).toBe(false)
    expect(matchesAnyDomain('pypi.org', ['github.com', 'pypi.org'])).toBe(true)
  })

  it('classifies private, loopback, link-local, metadata, and internal hosts', () => {
    for (const host of [
      'localhost',
      'sub.localhost',
      'printer.local',
      'gateway.orsus.internal',
      '127.0.0.1',
      '10.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.1',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      '::ffff:127.0.0.1',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'ff02::1',
    ]) {
      expect(isPrivateOrInternalHost(host), host).toBe(true)
    }
    expect(isPrivateOrInternalHost('pypi.org')).toBe(false)
    expect(isPrivateOrInternalHost('8.8.8.8')).toBe(false)
    expect(isPrivateOrInternalHost('2001:4860:4860::8888')).toBe(false)
  })

  it('evaluates disabled, strict, balanced, write, deny-override, and tainted rules', () => {
    const spec = specWith({
      strictAllowDomains: ['registry.strict.test'],
      balancedAllowDomains: ['docs.balanced.test'],
      balancedWriteDomains: ['writes.balanced.test'],
      denyDomains: ['blocked.global.test'],
      balancedAllowGeneralHttpRead: true,
      allowedPorts: [80, 443],
    })
    const basePolicy = {
      posture: 'balanced' as const,
      allow: ['env.allowed.test'],
      deny: ['blocked.env.test'],
      allowedWriteDomains: ['env.write.test'],
    }

    // Invalid host & port & private address
    expect(evaluateEgressDomain('not a host', spec, basePolicy, cleanAccess).reasonCode).toBe('denied-invalid-host')
    expect(evaluateEgressDomain('registry.strict.test', spec, basePolicy, cleanAccess, { port: 22 }).reasonCode).toBe('denied-port')
    expect(evaluateEgressDomain('169.254.169.254', spec, basePolicy, cleanAccess).reasonCode).toBe('denied-private-address')

    // Disabled posture denies everything
    expect(evaluateEgressDomain('registry.strict.test', spec, { ...basePolicy, posture: 'disabled' }, cleanAccess).reasonCode)
      .toBe('denied-disabled')

    // Explicit deny always overrides allow (even strict)
    expect(evaluateEgressDomain('blocked.global.test', spec, { ...basePolicy, allow: ['blocked.global.test'] }, cleanAccess).reasonCode)
      .toBe('denied-explicit-deny')
    expect(evaluateEgressDomain('blocked.env.test', spec, { ...basePolicy, allow: ['blocked.env.test'] }, cleanAccess).reasonCode)
      .toBe('denied-explicit-deny')

    // Balanced untainted allows strict, balanced, env-allow, and general HTTP GET/HEAD read
    expect(evaluateEgressDomain('registry.strict.test', spec, basePolicy, cleanAccess).reasonCode).toBe('allowed-strict')
    expect(evaluateEgressDomain('docs.balanced.test', spec, basePolicy, cleanAccess).reasonCode).toBe('allowed-balanced')
    expect(evaluateEgressDomain('env.allowed.test', spec, basePolicy, cleanAccess).reasonCode).toBe('allowed-env-allow')
    expect(evaluateEgressDomain('random.public.test', spec, basePolicy, cleanAccess, { protocol: 'http', port: 80, method: 'GET' }).reasonCode)
      .toBe('allowed-general-http-read')
    expect(evaluateEgressDomain('random.public.test', spec, basePolicy, cleanAccess, { protocol: 'http', port: 80, method: 'POST' }).reasonCode)
      .toBe('denied-not-allowed')
    expect(evaluateEgressDomain('docs.balanced.test', spec, basePolicy, cleanAccess, { protocol: 'http', port: 80, method: 'POST' }).reasonCode)
      .toBe('denied-write-not-allowed')
    expect(evaluateEgressDomain('env.write.test', spec, { ...basePolicy, allow: ['env.write.test'] }, cleanAccess, { protocol: 'http', port: 80, method: 'POST' }).allowed)
      .toBe(true)

    // Strict untainted permits strict + env-allow, refuses balanced & general HTTP read
    const strictPolicy = { ...basePolicy, posture: 'strict' as const }
    expect(evaluateEgressDomain('registry.strict.test', spec, strictPolicy, cleanAccess).allowed).toBe(true)
    expect(evaluateEgressDomain('env.allowed.test', spec, strictPolicy, cleanAccess).allowed).toBe(true)
    expect(evaluateEgressDomain('docs.balanced.test', spec, strictPolicy, cleanAccess).reasonCode).toBe('denied-not-allowed')
    expect(evaluateEgressDomain('registry.strict.test', spec, strictPolicy, cleanAccess, { protocol: 'http', port: 80, method: 'POST' }).reasonCode)
      .toBe('denied-write-not-allowed')

    // Tainted forces strict allow list only (balanced & env-allow & general HTTP read denied)
    const taintedDecision = evaluateEgressDomain('docs.balanced.test', spec, basePolicy, taintedAccess)
    expect(taintedDecision.allowed).toBe(false)
    expect(taintedDecision.effectivePosture).toBe('strict')
    expect(taintedDecision.tainted).toBe(true)
    expect(taintedDecision.reasonCode).toBe('denied-tainted-strict')
    expect(evaluateEgressDomain('env.allowed.test', spec, basePolicy, taintedAccess).reasonCode).toBe('denied-tainted-strict')
    expect(evaluateEgressDomain('registry.strict.test', spec, basePolicy, taintedAccess).allowed).toBe(true)

    // Approved web browsing admits any public domain, tainted or not, but never past deny, private, port, or disabled rules.
    for (const tainted of [false, true]) {
      const browsing: EgressAccess = { tainted, webBrowsing: true }
      const decision = evaluateEgressDomain('random.public.test', spec, basePolicy, browsing)
      expect(decision).toMatchObject({ allowed: true, reasonCode: 'allowed-web-browsing', tainted })
      expect(evaluateEgressDomain('random.public.test', spec, basePolicy, browsing, { protocol: 'http', port: 80, method: 'POST' }).allowed).toBe(true)
      expect(evaluateEgressDomain('blocked.env.test', spec, basePolicy, browsing).reasonCode).toBe('denied-explicit-deny')
      expect(evaluateEgressDomain('blocked.global.test', spec, basePolicy, browsing).reasonCode).toBe('denied-explicit-deny')
      expect(evaluateEgressDomain('169.254.169.254', spec, basePolicy, browsing).reasonCode).toBe('denied-private-address')
      expect(evaluateEgressDomain('random.public.test', spec, basePolicy, browsing, { port: 22 }).reasonCode).toBe('denied-port')
      expect(evaluateEgressDomain('random.public.test', spec, { ...basePolicy, posture: 'disabled' }, browsing).reasonCode).toBe('denied-disabled')
    }
  })

  it('resolves policy requests and formats model-safe error payloads', () => {
    const spec = specWith({ posture: 'strict' })
    const resolved = resolvePolicyRequest({ allow: ['API.Example.Test'], grantedServices: ['openai', 'openai'] }, spec)
    expect(resolved).toEqual({
      posture: 'strict',
      allow: ['api.example.test'],
      deny: [],
      allowedWriteDomains: [],
      grantedServices: ['openai'],
    })
    expect(() => resolvePolicyRequest({ grantedServices: ['_bad'] }, spec)).toThrow(EgressError)

    const payload = toEgressErrorPayload(new EgressError('Denied.', 'EGRESS_DENIED', {
      environmentId: EnvironmentId('env-1'),
      domain: 'evil.test',
      posture: 'strict',
      tainted: true,
    }))
    expect(payload).toEqual({
      error: {
        code: 'EGRESS_DENIED',
        message: 'Denied.',
        domain: 'evil.test',
        posture: 'strict',
        tainted: true,
      },
    })
  })
})

describe('load-time validation of new settings and hostile address forms', () => {
  const header = { kind: 'header', name: 'x-api-key' } as const
  const service = { upstream: 'https://api.example.com/v1', credentialRef: 'API_KEY', inject: header, allowedAgents: ['a'] }

  it('rejects unknown keys at every nesting level and malformed upstream URLs', () => {
    for (const inject of [
      { kind: 'header', name: 'x-api-key' },
      { kind: 'query', param: 'key' },
      { kind: 'basic', username: 'bot' },
    ] as const) {
      const config = Config({ services: { svc: { ...service, inject } } })
      Object.assign(config.services.svc!.inject, { extra: 1 })
      expect(() => resolveEgressSpec(config, HOST)).toThrow(/unknown inject key "extra"/)
    }

    const unknownService = Config({ services: { svc: service } })
    Object.assign(unknownService.services.svc!, { extra: 1 })
    expect(() => resolveEgressSpec(unknownService, HOST)).toThrow(/unknown key "extra"/)

    const unknownGit = Config({ gitServices: { repo: { host: 'github.com', credentialRef: 'GH_TOKEN', allowedAgents: ['a'] } } })
    Object.assign(unknownGit.gitServices.repo!, { extra: 1 })
    expect(() => resolveEgressSpec(unknownGit, HOST)).toThrow(/unknown key "extra"/)

    expect(() => specWith({ services: { svc: { ...service, upstream: 'not a url' } } })).toThrow(/valid HTTPS URL/)
    expect(specWith({ services: { svc: { ...service, stripRequestHeaders: ['X-Trace'] } } }).services.get('svc')?.stripRequestHeaders.has('x-trace')).toBe(true)
  })

  it('bounds socket paths, TTL, git routes, and CA bundles', async () => {
    const { createLoopbackTlsCertificate } = await import('./support/tls.ts')
    const { certPem } = createLoopbackTlsCertificate(['ca.test'])

    expect(() => specWith({ socketRoot: `/tmp/${'a'.repeat(90)}` })).toThrow(/socketRoot.*too long/)
    expect(specWith({ socketRoot: '/tmp/orsus-egress' }).socketRoot).toBe('/tmp/orsus-egress')
    expect(() => specWith({ dnsTtlSeconds: 99_999 })).toThrow(/dnsTtlSeconds/)
    expect(() => specWith({ dnsMaxMessageBytes: 10 })).toThrow(/dnsMaxMessageBytes/)
    expect(() => specWith({ dnsMaxPendingBytes: 10 })).toThrow(/dnsMaxPendingBytes/)
    expect(() => specWith({ dnsMaxMessageBytes: 512, dnsMaxPendingBytes: 513 })).toThrow(/dnsMaxPendingBytes/)
    expect(() => specWith({ dnsMaxInFlightPerSocket: 0 })).toThrow(/dnsMaxInFlightPerSocket/)
    expect(() => specWith({ dnsMaxConnections: 0 })).toThrow(/dnsMaxConnections/)
    for (const colliding of ['/workspace', '/workspace/egress', '/opt/orsus', '/opt/orsus/sub', '/opt', '/run/orsus-helper', '/run/orsus-helper/sub', '/run']) {
      expect(() => specWith({ containerSocketDirectory: colliding }), colliding).toThrow(/containerSocketDirectory.*collide/)
    }
    expect(specWith({ containerSocketDirectory: '/custom/egress' }).containerSocketDirectory).toBe('/custom/egress')
    expect(() => specWith({ upstreamCaPems: ['not a certificate'] })).toThrow(/upstreamCaPems.*\[0\]/)
    expect(specWith({ upstreamCaPems: [certPem] }).upstreamCaPems).toHaveLength(1)

    const repo = { host: 'github.com', credentialRef: 'GH_TOKEN', pathPrefix: 'org/repo', allowedAgents: ['a'] }
    expect(() => specWith({ gitServices: { one: repo, two: { ...repo, pathPrefix: '/org/repo/' } } })).toThrow(/repeats the host and path prefix/)
    const spec = specWith({ gitServices: { one: repo, two: { ...repo, pathPrefix: 'org/other' }, three: { host: repo.host, credentialRef: repo.credentialRef, allowedAgents: repo.allowedAgents } } })
    expect(spec.gitServices.map(entry => entry.pathPrefix)).toEqual(['org/repo', 'org/other', undefined])
    expect(spec.gitServices[0]?.upstream.href).toBe('https://github.com/')
    expect(() => specWith({ services: { one: { upstream: 'https://api.example.com', credentialRef: 'K', inject: { kind: 'header', name: 'x-key' }, allowedAgents: ['a'] } }, gitServices: { one: repo } }))
      .toThrow(/gitService "one" repeats the route name/)
    for (const unsafe of ['org/../x', 'org//x', 'org/./x', 'org\\x', 'org/%2e%2e/x', 'org/x?y', '///']) {
      expect(() => specWith({ gitServices: { bad: { ...repo, pathPrefix: unsafe } } }), unsafe).toThrow(/pathPrefix/)
    }
  })

  it('rejects numeric host spellings that getaddrinfo reads as IPv4 addresses', () => {
    for (const host of ['2130706433', '0177.0.0.1', '0x7f.1', '127.1', '1.2.3.4.5', 'example.0x']) {
      expect(normalizeHostname(host), host).toBeUndefined()
    }
    expect(normalizeHostname('v4.example.com')).toBe('v4.example.com')
    expect(normalizeHostname('127.0.0.1')).toBe('127.0.0.1')
    expect(() => normalizeDomainPattern('*.-bad.example.com')).toThrow(/Invalid wildcard/)
  })

  it('classifies every spelling of a non-public IPv6 or IPv4 address by its binary value', () => {
    for (const ip of [
      '0:0:0:0:0:0:0:1', '::ffff:7f00:1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '::7f00:1', '64:ff9b::7f00:1',
      '100::1', '2001:db8::1', '2002:7f00:1::1', 'fc00::1', 'fe80::1', 'ff02::1', '198.19.0.1', '100.64.0.1', '224.0.0.1',
    ]) {
      expect(isNonPublicIpAddress(ip), ip).toBe(true)
    }
    for (const ip of ['8.8.8.8', '2001:4860:4860::8888', '93.184.216.34', 'not-an-ip']) {
      expect(isNonPublicIpAddress(ip), ip).toBe(false)
    }
  })

  it('defaults the evaluated port by protocol and rejects unsafe repository paths', () => {
    const spec = specWith({ allowedPorts: [80, 443] })
    const policy = { posture: 'balanced', allow: [], deny: [], allowedWriteDomains: [] } as const
    expect(evaluateEgressDomain('docs.python.org', spec, policy, cleanAccess, { protocol: 'http' }).allowed).toBe(true)
    expect(normalizeRepositoryPath('/org/repo/')).toBe('org/repo')
    for (const unsafe of ['', '..', 'a/../b', 'a//b', 'a%2fb', 'a\\b', 'a?b', 'a#b', 'org/team=alpha']) {
      expect(normalizeRepositoryPath(unsafe), unsafe).toBeUndefined()
    }
  })
})
