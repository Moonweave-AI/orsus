/** `ctx.egress` policy, attach, DNS, audit, and disposal behavior through the real Cordis plugin. */

import { access } from 'node:fs/promises'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { afterEach, describe, expect, it } from 'vitest'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  EnvironmentId,
  ImageRef,
  openEnvironmentDomain,
  type EnvironmentOwner,
  type EnvironmentRecord,
} from '@moonweaveai/orsus-experimental-environment'
import { createEnvironmentEgressPlugin } from '../src/index.ts'
import { Config } from '../src/config.ts'
import { openEgressPolicyDomain } from '../src/schema.ts'
import { defaultDnsResolver, EgressServiceImpl } from '../src/service.ts'
import { bootEgressHarness, MemoryCredentials, type BootEgressOptions, type BootedEgressHarness } from './support/harness.ts'

const ENV = EnvironmentId('env-svc')

/** Signal whose `aborted` flag turns true on the `read`-th inspection, running `onRead` on that inspection. */
function signalAbortingAtRead(read: number, onRead?: () => void): AbortSignal {
  const signal = new AbortController().signal
  let reads = 0
  Object.defineProperty(signal, 'aborted', {
    get: () => {
      reads++
      if (reads === read) onRead?.()
      return reads >= read
    },
  })
  return signal
}

/** Signal that never aborts but disposes `service` on its `read`-th inspection. */
function signalDisposingAtRead(read: number, service: EgressServiceImpl): AbortSignal {
  const signal = new AbortController().signal
  let reads = 0
  Object.defineProperty(signal, 'aborted', {
    get: () => {
      reads++
      if (reads === read) void service.dispose()
      return false
    },
  })
  return signal
}

function environmentRecord(id: EnvironmentId, owner: EnvironmentOwner): EnvironmentRecord {
  return {
    id,
    owner,
    provider: 'host',
    isolation: 'same-world',
    image: ImageRef(`registry.test/base@sha256:${'a'.repeat(64)}`),
    volumes: [],
    network: { posture: 'balanced' },
    resources: { cpus: 1, memoryMiB: 512, gpus: 0 },
    state: 'stopped',
    revision: 1,
    createdAt: 1,
    idleSuspendMinutes: 30,
    destroyAfterDays: 30,
    guiIdleStopMinutes: 10,
    createdBy: { kind: 'human', id: 'tester' },
  }
}

describe('ctx.egress service', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function boot(options: BootEgressOptions = {}): Promise<BootedEgressHarness> {
    const harness = await bootEgressHarness({ ...options, config: { dnsForwarderEnabled: false, ...options.config } })
    cleanups.push(() => harness.dispose())
    return harness
  }

  const balanced = { posture: 'balanced' } as const

  it('derives the agent principal from the environment owner, qualified by kind, and validates explicit ids', async () => {
    const harness = await boot()
    const domain = await openEnvironmentDomain(harness.ctx.storageDomain)
    const owned = EnvironmentId('env-owned')
    await domain.transaction((tx) => { tx.table('environments').put(owned, environmentRecord(owned, { kind: 'resident', id: 'r-1' })) })
    await domain.close()
    await harness.ctx.plugin(createEnvironmentPlugin({ clock: harness.clock }), EnvironmentConfig({}))

    const ownedAttachment = await harness.ctx.egress.attach({ environmentId: owned, networkName: 'n1', policy: balanced })
    cleanups.push(() => ownedAttachment.release())
    expect(harness.ctx.egress.getPolicy(owned)?.agentId).toBe('resident:r-1')
    const anonymous = EnvironmentId('env-anon')
    const anonymousAttachment = await harness.ctx.egress.attach({ environmentId: anonymous, networkName: 'n2', policy: balanced })
    cleanups.push(() => anonymousAttachment.release())
    expect(harness.ctx.egress.getPolicy(anonymous)?.agentId).toBe('environment:env-anon')

    for (const agentId of ['', ' padded ']) {
      await expect(harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId })).rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })
    }
    await expect(harness.ctx.egress.attach({ environmentId: ENV, networkName: '  ', policy: balanced })).rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })
  })

  it('lets re-attach only narrow the stored policy and resets grants when the principal changes', async () => {
    const harness = await boot()
    const first = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: { posture: 'balanced', deny: ['bad.example.test'] }, agentId: 'agent-a' })
    cleanups.push(() => first.release())
    const granted = await harness.ctx.egress.widenPolicy(ENV, 1, { allowDomains: ['extra.example.test'], grantServices: ['svc', 'svc'], allowWriteDomains: ['extra.example.test'], approvedBy: { kind: 'human', id: 'h' } })
    expect(granted.grantedServices).toEqual(['svc'])

    // Same principal asking for a looser posture or no new deny rule changes nothing.
    await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'agent-a' })
    expect(harness.ctx.egress.getPolicy(ENV)?.revision).toBe(2)

    // A stricter posture and extra deny rules narrow it while keeping earlier grants.
    await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: { posture: 'strict', deny: ['bad.example.test', 'worse.example.test'] }, agentId: 'agent-a' })
    const narrowed = harness.ctx.egress.getPolicy(ENV)!
    expect(narrowed).toMatchObject({ posture: 'strict', grantedServices: ['svc'], allow: ['extra.example.test'] })
    expect(narrowed.deny).toEqual(['bad.example.test', 'worse.example.test'])
    await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: { posture: 'disabled' }, agentId: 'agent-a' })
    expect(harness.ctx.egress.getPolicy(ENV)?.posture).toBe('disabled')

    await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'agent-b' })
    expect(harness.ctx.egress.getPolicy(ENV)).toMatchObject({ agentId: 'agent-b', posture: 'balanced', grantedServices: [], allow: [] })
  })

  it('opens Host connections for relay sockets that the proxy and the gateway answer like Unix-socket connections', async () => {
    const harness = await boot({ config: { dnsForwarderEnabled: true, balancedAllowGeneralHttps: false } })
    const attachment = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'a' })
    const [proxy, gateway, dns] = ['p.sock', 'g.sock', 'd.sock'].map(file => attachment.relays.find(relay => relay.socket.endsWith(file))!.socket)
    const exchange = async (socketPath: string, request: string): Promise<string> => {
      const connection = attachment.connect(socketPath)
      const chunks: Buffer[] = []
      connection.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      connection.write(request)
      await new Promise<void>((resolve) => { connection.once('end', () => { connection.end(); resolve() }) })
      return Buffer.concat(chunks).toString()
    }
    const denied = await exchange(proxy!, 'CONNECT denied.example.test:443 HTTP/1.1\r\nHost: denied.example.test:443\r\nConnection: close\r\n\r\n')
    expect(denied).toContain('403')
    expect(harness.ctx.egress.listAudit({ environmentId: ENV, decision: 'deny' }).length).toBeGreaterThan(0)
    expect(await exchange(gateway!, 'GET /nowhere/items HTTP/1.1\r\nHost: gateway.orsus.internal\r\nConnection: close\r\n\r\n')).toContain('403')
    attachment.connect(dns!).destroy()
    expect(() => attachment.connect('/run/orsus-egress/other.sock')).toThrow(expect.objectContaining({ code: 'EGRESS_INPUT_INVALID' }))
    expect(() => attachment.connect(proxy!.replace('/p.sock', '/../p.sock'))).toThrow(expect.objectContaining({ code: 'EGRESS_INPUT_INVALID' }))

    await attachment.release()
    expect(() => attachment.connect(proxy!)).toThrow(expect.objectContaining({ code: 'EGRESS_CLOSED' }))
  })

  it('offers no DNS relay socket when the DNS forwarder is off', async () => {
    const harness = await boot({ config: { dnsForwarderEnabled: false } })
    const attachment = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'a' })
    cleanups.push(() => attachment.release())
    expect(attachment.relays).toHaveLength(2)
    expect(() => attachment.connect('/run/orsus-egress/d.sock')).toThrow(expect.objectContaining({ code: 'EGRESS_INPUT_INVALID' }))
  })

  it('serializes concurrent attaches and policy writes per environment', async () => {
    const harness = await boot()
    const attachments = await Promise.all([1, 2, 3].map(async () => await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'a' })))
    cleanups.push(() => attachments[2]!.release())
    expect(harness.ctx.egress.getGatewayAddress(ENV)?.socketPath).toBeDefined()
    const writes = await Promise.all([
      harness.ctx.egress.setPolicy(ENV, { agentId: 'a', posture: 'strict' }),
      harness.ctx.egress.setPolicy(ENV, { agentId: 'a', posture: 'balanced' }),
    ])
    expect(new Set(writes.map(record => record.revision)).size).toBe(2)
    for (const attachment of attachments) await attachment.release()
    expect(harness.ctx.egress.getGatewayAddress(ENV)).toBeUndefined()
  })

  it('stops and releases everything when the caller aborts at any stage of attach', async () => {
    const harness = await boot({ config: { dnsForwarderEnabled: true } })
    for (const read of [1, 2, 3, 4, 5, 6]) {
      await expect(harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'a' }, signalAbortingAtRead(read)), `read ${read}`)
        .rejects.toMatchObject({ name: 'AbortError' })
      expect(harness.ctx.egress.getGatewayAddress(ENV), `read ${read}`).toBeUndefined()
      expect(harness.ctx.egress.getDnsForwarderAddress(ENV)).toBeUndefined()
    }
    const reason = new AbortController()
    reason.abort(new Error('caller gave up'))
    await expect(harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced }, reason.signal)).rejects.toThrow('caller gave up')

    const working = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'a' })
    cleanups.push(() => working.release())
    expect(harness.ctx.egress.getDnsForwarderAddress(ENV)).toBeDefined()
    expect(working.env.ORSUS_DNS_SERVER).toMatch(/^127\.0\.0\.1:\d+$/)
  })

  it('releases an attachment that finished starting after the service was disposed', async () => {
    const harness = await boot({ config: { dnsForwarderEnabled: true } })
    const service = harness.ctx.egress
    if (!(service instanceof EgressServiceImpl)) throw new Error('expected the real egress service')
    const late = service.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'a' }, signalDisposingAtRead(6, service))
    await expect(late).rejects.toMatchObject({ code: 'EGRESS_CLOSED' })
    expect(service.getGatewayAddress(ENV)).toBeUndefined()
    await expect(service.setPolicy(ENV, { agentId: 'a', posture: 'strict' })).rejects.toMatchObject({ code: 'EGRESS_CLOSED' })
    await expect(service.attach({ environmentId: ENV, networkName: 'n', policy: balanced })).rejects.toMatchObject({ code: 'EGRESS_CLOSED' })
    expect(() => { service.setTainted(ENV, true) }).toThrow(/disposed/)
    await service.dispose()
  })

  it('refuses names that resolve to internal addresses and honors abort while resolving', async () => {
    const answers: Record<string, string[]> = { 'good.test': ['93.184.216.34'], 'rebind.test': ['10.0.0.8'] }
    const harness = await boot({
      config: { balancedAllowDomains: ['good.test', 'rebind.test'], balancedAllowGeneralHttps: false },
      dnsResolver: async host => answers[host] ?? [],
    })
    await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'a' }).then((attachment) => { cleanups.push(() => attachment.release()) })

    expect(await harness.ctx.egress.resolveDns(ENV, 'good.test')).toEqual(['93.184.216.34'])
    await expect(harness.ctx.egress.resolveDns(ENV, 'rebind.test')).rejects.toThrow(/private or internal/)
    answers['rebind.test'] = ['198.18.0.2', '93.184.216.34']
    await expect(harness.ctx.egress.resolveDns(ENV, 'rebind.test')).rejects.toThrow(/private or internal/)
    await expect(harness.ctx.egress.resolveDns(ENV, 'blocked.test')).rejects.toMatchObject({ code: 'EGRESS_DENIED' })
    await expect(harness.ctx.egress.resolveDns(ENV, 'under_score')).rejects.toMatchObject({ code: 'EGRESS_DENIED' })
    const denials = harness.ctx.egress.listAudit({ component: 'dns', decision: 'deny' })
    expect(denials.map(event => event.target)).toContain('rebind.test')

    const aborted = new AbortController()
    aborted.abort('plain reason')
    await expect(harness.ctx.egress.resolveDns(ENV, 'good.test', aborted.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('resolves through the operating system and stops waiting when aborted', async () => {
    expect((await defaultDnsResolver('localhost')).length).toBeGreaterThan(0)
    const controller = new AbortController()
    const pending = defaultDnsResolver('localhost', controller.signal)
    controller.abort(new Error('stop'))
    await expect(pending).rejects.toThrow('stop')
    const done = await defaultDnsResolver('localhost', new AbortController().signal)
    expect(done.length).toBeGreaterThan(0)
    const already = new AbortController()
    already.abort()
    await expect(defaultDnsResolver('localhost', already.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('validates widenings, reports unknown environments, defaults reasons, and filters the audit log', async () => {
    const harness = await boot({
      config: { gitServices: { gh: { host: 'github.com', credentialRef: 'GH', allowedAgents: ['a'] } }, services: { s: { upstream: 'https://api.test/v1', credentialRef: 'S', inject: { kind: 'header', name: 'X-Key' }, allowedAgents: ['a'] } } },
      secrets: { GH: 'g', S: 's' },
    })
    const { egress } = harness.ctx

    await expect(egress.widenPolicy(ENV, 1, { allowDomains: ['x.test'], approvedBy: { kind: 'human', id: 'h' } })).rejects.toMatchObject({ code: 'EGRESS_POLICY_NOT_FOUND' })
    await expect(egress.widenPolicy(ENV, 0, { approvedBy: { kind: 'human', id: 'h' } })).rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })
    await expect(egress.widenPolicy(ENV, 1, { approvedBy: { kind: 'human', id: ' ' } })).rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })
    await expect(egress.widenPolicy(ENV, 1, { grantServices: ['Bad Name'], approvedBy: { kind: 'human', id: 'h' } })).rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })

    // Unknown environments evaluate against the deployment default.
    expect(egress.evaluateDomain(ENV, 'registry.npmjs.org').allowed).toBe(true)
    egress.setTainted(ENV, true)
    egress.setTainted(ENV, false)
    egress.setTainted(ENV, true, '   ')
    expect(egress.isTainted(ENV)).toBe(true)
    egress.setTainted(ENV, false, 'verified by test')
    const taintEvents = egress.listAudit({ component: 'policy' }).map(event => event.reason)
    for (const reason of ['Turn marked tainted; enforcing strict egress allow list.', 'Turn cleared taint on verified input.', 'verified by test']) {
      expect(taintEvents).toContain(reason)
    }

    const set = await egress.setPolicy(ENV, { agentId: 'a', posture: 'balanced', allow: ['dup.test'] })
    const widened = await egress.widenPolicy(ENV, set.revision, { allowDomains: ['dup.test', 'new.test'], approvedBy: { kind: 'human', id: 'h' } })
    expect(widened.allow).toEqual(['dup.test', 'new.test'])
    const reasoned = await egress.widenPolicy(ENV, widened.revision, { posture: 'strict', approvedBy: { kind: 'system', id: 'r' }, reason: '  needed  ' })
    expect(reasoned.posture).toBe('strict')
    const policyReasons = egress.listAudit({ environmentId: ENV, component: 'policy', decision: 'allow' }).map(event => event.reason)
    expect(policyReasons).toContain('Approved widening by system:r (needed).')
    expect(policyReasons).toContain(`Approved widening by human:h (revision ${widened.revision}).`)
    expect(egress.listAudit({ environmentId: EnvironmentId('other') })).toEqual([])
    expect(egress.listAudit({ component: 'gateway' })).toEqual([])
    expect(egress.listAudit({ decision: 'deny' })).toEqual([])
    expect(egress.listAudit().length).toBeGreaterThan(5)

    const usage = await harness.ctx.credentials.listUsage()
    const consumers = usage.map(entry => `${entry.credential}:${entry.consumer.kind}`)
    expect(consumers).toContain('S:environment-egress-service')
    expect(consumers).toContain('GH:environment-egress-git')
  })

  it('contains failures and rejections of audit listeners', async () => {
    const harness = await boot()
    const seen: string[] = []
    harness.ctx.on('egress/audit', () => { throw new Error('sync listener failure') })
    // The Cordis event type returns void; these listeners return promises to cover the contained-rejection path.
    // oxlint-disable-next-line typescript/no-misused-promises -- async listener whose rejection the service must contain.
    harness.ctx.on('egress/audit', async () => { throw new Error('async listener failure') })
    // oxlint-disable-next-line typescript/no-misused-promises -- async listener whose resolution the service must tolerate.
    harness.ctx.on('egress/audit', async (event) => { seen.push(event.action) })
    harness.ctx.egress.onAudit(() => { throw new Error('subscriber failure') })
    await harness.ctx.egress.setPolicy(ENV, { agentId: 'a', posture: 'strict' })
    await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
    expect(seen).toEqual(['policy-update'])
  })

  it('fails loudly and releases its storage domain when mounting the service fails', async () => {
    const harness = await boot()
    const second = createEnvironmentEgressPlugin({ clock: harness.clock, host: { runtimeDir: undefined, tmpDir: harness.tempRoot } })
    await expect(harness.ctx.plugin(second, Config({ socketRoot: `${harness.tempRoot}/other` }))).rejects.toThrow('already open')

    const ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(MemoryCredentials, {})
    const failing = Object.create(ctx, { effect: { value: () => { throw new Error('effect failed') } } }) as Context
    await expect(second.apply(failing, Config({ socketRoot: `${harness.tempRoot}/failing` }))).rejects.toThrow('effect failed')
    const reopened = await openEgressPolicyDomain(ctx.storageDomain)
    await reopened.close()
    await ctx.fiber.dispose()
  })

  it('withdraws ctx.egress, its credential usage reports, and its listeners when the plugin fiber is disposed', async () => {
    const harness = await boot({
      config: { services: { s: { upstream: 'https://api.test/v1', credentialRef: 'S', inject: { kind: 'header', name: 'X-Key' }, allowedAgents: ['a'] } } },
      secrets: { S: 's' },
    })
    const attachment = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: balanced, agentId: 'a' })
    const socketPath = harness.ctx.egress.getGatewayAddress(ENV)!.socketPath
    expect((await harness.ctx.credentials.listUsage()).map(entry => entry.credential)).toContain('S')

    await harness.ctx.fiber.dispose()
    expect(harness.ctx.get('egress')).toBeUndefined()
    await expect(access(socketPath)).rejects.toThrow()
    await attachment.release()
  })
})
