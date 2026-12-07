/**
 * The credential gateway re-checks resident authorization, taint, and policy while a request is served: revoked
 * grants, frozen, archived, missing, and offboarding residents, and a tainted or narrowed environment stop open
 * streams and later requests, and every refusal is audited without the credential.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { credentialGrantDomainSpec, ResidentCredentialGrantLedger } from '@moonweaveai/cantilune-experimental-workforce'
import {
  Config as ResidentConfig,
  createResidentPlugin,
  DutyId,
  ResidentId,
  type ApprovalRef,
  type CharterDraft,
} from '@moonweaveai/cantilune-experimental-resident'
import {
  bootEgressHarness,
  MemoryCredentials,
  parseErrorPayload,
  startLoopbackHttpsUpstream,
  type BootedEgressHarness,
  type LoopbackHttpsUpstream,
} from './support/harness.ts'
import { openGatewayRequest, sendGateway } from './support/gateway-client.ts'
import { grantCredential, mountResidentWorld, type ResidentWorld } from './support/resident-world.ts'
import { startScriptedSmartHttpUpstream, type SmartHttpUpstream } from './support/smart-http.ts'

const API_SECRET = 'api-secret-sentinel-71c3'
const GIT_SECRET = 'git-secret-sentinel-92ab'
const RESIDENT = ResidentId('r-1')
const ENV = EnvironmentId('env-res')
const PUSH = '/github/org/repo.git/git-receive-pack'
const ADVERTISE = '/github/org/repo.git/info/refs?service=git-upload-pack'
const CHUNKED = { 'transfer-encoding': 'chunked', 'content-type': 'application/x-git-receive-pack-request' }

function wait(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(resolve, ms) })
}

describe('gateway authorization while requests are served', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  interface Stack {
    readonly harness: BootedEgressHarness
    readonly api: LoopbackHttpsUpstream
    readonly git: SmartHttpUpstream
    readonly socketPath: string
    readonly credentials: MemoryCredentials
  }

  /** Gateway with one header service and one git remote, attached for `agentId` (or the environment owner). */
  async function boot(agentId: string | undefined, prepare?: (harness: BootedEgressHarness) => Promise<void>): Promise<Stack> {
    const api = await startLoopbackHttpsUpstream(['api.upstream.test'], (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.write('first;')
      setTimeout(() => { res.end('second;') }, 250)
    })
    const git = await startScriptedSmartHttpUpstream(['github.com'])
    cleanups.push(() => api.close(), () => git.close())
    const harness = await bootEgressHarness({
      secrets: { API_SECRET, GH: GIT_SECRET },
      upstreamCaPems: [api.cert.certPem, git.cert.certPem],
      routes: new Map([['api.upstream.test:443', api.port], ['github.com:443', git.port]]),
      config: {
        dnsForwarderEnabled: false,
        upstreamTimeoutMs: 5_000,
        services: {
          svc: {
            upstream: 'https://api.upstream.test/v1',
            credentialRef: 'API_SECRET',
            inject: { kind: 'header', name: 'X-Api-Key' },
            allowedAgents: ['resident:r-1', 'resident:r-9', 'agent-1'],
          },
        },
        gitServices: {
          github: { host: 'github.com', pathPrefix: 'org', credentialRef: 'GH', allowedAgents: ['resident:r-1', 'resident:r-9', 'agent-1'] },
        },
      },
    })
    cleanups.push(() => harness.dispose())
    await prepare?.(harness)
    const attachment = await harness.ctx.egress.attach({
      environmentId: ENV,
      networkName: 'net',
      policy: { posture: 'balanced' },
      ...(agentId === undefined ? {} : { agentId }),
    })
    cleanups.push(() => attachment.release())
    const credentials = harness.ctx.credentials
    if (!(credentials instanceof MemoryCredentials)) throw new Error('expected the in-memory credential provider')
    return { harness, api, git, socketPath: harness.ctx.egress.getGatewayAddress(ENV)!.socketPath, credentials }
  }

  async function bootResident(): Promise<Stack & { readonly world: ResidentWorld }> {
    let world: ResidentWorld | undefined
    const stack = await boot(undefined, async (harness) => { world = await mountResidentWorld(harness, ENV, RESIDENT) })
    return { ...stack, world: world! }
  }

  function revocations(stack: Stack): readonly string[] {
    return stack.harness.ctx.egress.listAudit({ environmentId: ENV })
      .filter(event => event.action === 'tunnel-revoke')
      .map(event => `${event.component}:${event.decision}:${event.target}`)
  }

  function expectNoSecrets(stack: Stack, ...replies: readonly string[]): void {
    const seen = JSON.stringify(stack.harness.ctx.egress.listAudit()) + replies.join('\n')
    expect(seen).not.toContain(API_SECRET)
    expect(seen).not.toContain(GIT_SECRET)
  }

  it('refuses the next request once the resident grant is revoked, for gateway services and git remotes', async () => {
    const stack = await bootResident()
    await grantCredential(stack.world, 'API_SECRET')
    await grantCredential(stack.world, 'GH')
    expect((await sendGateway(stack.socketPath, '/svc/ping')).statusCode).toBe(200)
    expect((await sendGateway(stack.socketPath, ADVERTISE)).statusCode).toBe(200)

    await stack.world.ledger.revokeResident(RESIDENT)
    const service = await sendGateway(stack.socketPath, '/svc/ping')
    const git = await sendGateway(stack.socketPath, ADVERTISE)
    expect([service.statusCode, git.statusCode]).toEqual([403, 403])
    expect(parseErrorPayload(service.body).error.code).toBe('CREDENTIAL_NOT_GRANTED')
    expect(service.body).toContain('holds no active grant')
    expect(stack.api.requests).toHaveLength(1)
    expect(stack.git.requests).toHaveLength(1)
    const denials = stack.harness.ctx.egress.listAudit({ environmentId: ENV, decision: 'deny' })
    expect(denials.map(event => event.errorCode)).toEqual(['CREDENTIAL_NOT_GRANTED', 'CREDENTIAL_NOT_GRANTED'])
    expectNoSecrets(stack, service.body, git.body)
  })

  it('refuses a frozen, archived, missing, or offboarding resident and every resident during reconciliation', async () => {
    const stack = await bootResident()
    await grantCredential(stack.world, 'API_SECRET')
    const { world } = stack
    interface Case {
      readonly name: string
      readonly apply: () => void
      readonly restore: () => void
      readonly reason: string
    }
    const cases: readonly Case[] = [
      { name: 'frozen', apply: () => { world.frozen.add(RESIDENT) }, restore: () => { world.frozen.delete(RESIDENT) }, reason: 'is frozen' },
      { name: 'archived', apply: () => { world.states.set(RESIDENT, 'archived') }, restore: () => { world.states.set(RESIDENT, 'active') }, reason: 'is archived' },
      { name: 'missing', apply: () => { world.states.delete(RESIDENT) }, restore: () => { world.states.set(RESIDENT, 'active') }, reason: 'does not exist' },
      { name: 'offboarding', apply: () => { world.workforce.set(RESIDENT, 'offboarding') }, restore: () => { world.workforce.set(RESIDENT, 'active') }, reason: 'workforce state is offboarding' },
      { name: 'reconciling', apply: () => { world.admission.beginReconciliation() }, restore: () => { world.admission.endReconciliation() }, reason: 'reconciliation' },
    ]
    for (const { name, apply, restore, reason } of cases) {
      apply()
      const refused = await sendGateway(stack.socketPath, '/svc/ping')
      expect(refused.statusCode, name).toBe(403)
      expect(parseErrorPayload(refused.body).error.message, name).toContain(reason)
      restore()
      expect((await sendGateway(stack.socketPath, '/svc/ping')).statusCode, `${name} restored`).toBe(200)
    }
    expect(stack.api.requests).toHaveLength(cases.length)
    expectNoSecrets(stack)
  })

  it('refuses every credential of a resident-owned environment when the residents service is not mounted', async () => {
    let world: ResidentWorld | undefined
    const stack = await boot(undefined, async (harness) => {
      world = await mountResidentWorld(harness, ENV, RESIDENT, { residents: false })
    })
    await grantCredential(world!, 'API_SECRET')
    const refused = await sendGateway(stack.socketPath, '/svc/ping')
    expect(refused.statusCode).toBe(403)
    expect(refused.body).toContain('residents service is not mounted')
    expect((await sendGateway(stack.socketPath, ADVERTISE)).statusCode).toBe(403)
    expect(stack.api.requests).toHaveLength(0)
  })

  it('treats an environment with a resident principal as resident-owned even without an owner record', async () => {
    const stack = await boot('resident:r-9')
    const refused = await sendGateway(stack.socketPath, '/svc/ping')
    expect(refused.statusCode).toBe(403)
    expect(refused.body).toContain("Resident 'r-9' cannot be verified")
  })

  it('does not apply resident checks to environments owned by something else', async () => {
    const stack = await boot('agent-1')
    expect((await sendGateway(stack.socketPath, '/svc/ping')).statusCode).toBe(200)
  })

  it('closes an open git push when the resident grant is revoked mid-stream', async () => {
    const stack = await bootResident()
    await grantCredential(stack.world, 'GH')
    const push = openGatewayRequest(stack.socketPath, PUSH, 'POST', CHUNKED)
    push.req.write('first-chunk')
    expect(await push.response).toBeDefined()
    expect(stack.git.events).toContain('request-chunk')

    await stack.world.ledger.revokeResident(RESIDENT)
    push.req.write('second-chunk')
    expect((await push.settled).completed).toBe(false)
    await wait(100)
    expect(stack.git.events).not.toContain('request-end')
    expect(revocations(stack)).toEqual(['git-credential:deny:github'])
    expectNoSecrets(stack)
  })

  it('closes an open streamed response when the resident is frozen mid-stream', async () => {
    const stack = await bootResident()
    await grantCredential(stack.world, 'API_SECRET')
    const stream = openGatewayRequest(stack.socketPath, '/svc/stream', 'GET', {})
    stream.req.end()
    const response = await stream.response
    expect(response).toBeDefined()
    stack.world.frozen.add(RESIDENT)
    expect((await stream.settled).completed).toBe(false)
    expect(revocations(stack)).toEqual(['gateway:deny:svc'])
  })

  it('stops a request whose grant is revoked while its credential is being resolved or its body is arriving', async () => {
    const stack = await bootResident()
    await grantCredential(stack.world, 'API_SECRET')
    await grantCredential(stack.world, 'GH')

    let release!: () => void
    stack.credentials.gate = new Promise<void>((resolve) => { release = resolve })
    const resolving = [sendGateway(stack.socketPath, '/svc/ping'), sendGateway(stack.socketPath, ADVERTISE)]
      .map(async reply => await reply.then(() => 'replied', () => 'dropped'))
    await wait(60)
    await stack.world.ledger.revokeResident(RESIDENT)
    release()
    expect(await Promise.all(resolving)).toEqual(['dropped', 'dropped'])
    stack.credentials.gate = undefined
    expect(stack.api.requests).toHaveLength(0)
    expect(stack.git.requests).toHaveLength(0)

    await grantCredential(stack.world, 'API_SECRET')
    const upload = openGatewayRequest(stack.socketPath, '/svc/upload', 'POST', { 'content-length': '8' })
    upload.req.write('half')
    await wait(60)
    await stack.world.ledger.revokeResident(RESIDENT)
    upload.req.end('done')
    expect((await upload.settled).completed).toBe(false)
    expect(stack.api.requests).toHaveLength(0)
    expect(revocations(stack)).toHaveLength(3)
  })

  it('refuses a resident a credential no grant has ever named, until a grant exists', async () => {
    const stack = await bootResident()
    const service = await sendGateway(stack.socketPath, '/svc/ping')
    const git = await sendGateway(stack.socketPath, ADVERTISE)
    expect([service.statusCode, git.statusCode]).toEqual([403, 403])
    expect(parseErrorPayload(service.body).error.code).toBe('CREDENTIAL_NOT_GRANTED')
    expect(service.body).toContain('holds no active grant')
    expect(stack.api.requests).toHaveLength(0)
    expect(stack.git.requests).toHaveLength(0)
    await grantCredential(stack.world, 'API_SECRET')
    await grantCredential(stack.world, 'GH')
    expect((await sendGateway(stack.socketPath, '/svc/ping')).statusCode).toBe(200)
    expect((await sendGateway(stack.socketPath, ADVERTISE)).statusCode).toBe(200)
    await stack.world.ledger.revokeResident(RESIDENT)
    expect((await sendGateway(stack.socketPath, '/svc/ping')).statusCode).toBe(403)
    expect((await sendGateway(stack.socketPath, ADVERTISE)).statusCode).toBe(403)
  })

  it('drops requests that become tainted while their credential is being resolved', async () => {
    const stack = await boot('agent-1')
    let release!: () => void
    stack.credentials.gate = new Promise<void>((resolve) => { release = resolve })
    const waiting = [
      sendGateway(stack.socketPath, '/svc/exfil', { method: 'POST', body: 'data' }),
      sendGateway(stack.socketPath, ADVERTISE),
    ].map(async reply => await reply.then(() => 'replied', () => 'dropped'))
    await wait(60)
    stack.harness.ctx.egress.setTainted(ENV, true)
    release()
    expect(await Promise.all(waiting)).toEqual(['dropped', 'dropped'])
    expect(stack.api.requests).toHaveLength(0)
    expect(stack.git.requests).toHaveLength(0)
  })

  it('closes in-flight git pushes and parked uploads when the environment becomes tainted', async () => {
    const stack = await boot('agent-1')
    const push = openGatewayRequest(stack.socketPath, PUSH, 'POST', CHUNKED)
    push.req.write('first-chunk')
    expect(await push.response).toBeDefined()
    const upload = openGatewayRequest(stack.socketPath, '/svc/exfil', 'POST', { 'content-length': '1000' })
    upload.req.write('x')
    await wait(60)

    stack.harness.ctx.egress.setTainted(ENV, true, 'untrusted web content')
    expect((await push.settled).completed).toBe(false)
    expect((await upload.settled).completed).toBe(false)
    await wait(100)
    expect(stack.git.events).not.toContain('request-end')
    expect(stack.api.requests).toHaveLength(0)
    expect([...revocations(stack)].sort()).toEqual(['gateway:deny:svc', 'git-credential:deny:github'])
    const revoked = stack.harness.ctx.egress.listAudit({ environmentId: ENV }).filter(event => event.action === 'tunnel-revoke')
    expect(revoked.every(event => event.tainted && event.posture === 'strict')).toBe(true)

    const later = await sendGateway(stack.socketPath, PUSH, { method: 'POST', body: 'late' })
    expect(later.statusCode).toBe(403)
  })

  it('closes in-flight requests when the policy narrows to disabled', async () => {
    const stack = await boot('agent-1')
    const push = openGatewayRequest(stack.socketPath, PUSH, 'POST', CHUNKED)
    push.req.write('first-chunk')
    expect(await push.response).toBeDefined()

    await stack.harness.ctx.egress.setPolicy(ENV, { agentId: 'agent-1', posture: 'disabled' })
    expect((await push.settled).completed).toBe(false)
    expect(revocations(stack)).toEqual(['git-credential:deny:github'])
    expect((await sendGateway(stack.socketPath, '/svc/ping')).statusCode).toBe(403)
  })

  it('closes an in-flight request whose principal loses the grant when the policy is replaced', async () => {
    const stack = await boot('agent-1')
    const stream = openGatewayRequest(stack.socketPath, '/svc/stream', 'GET', {})
    stream.req.end()
    expect(await stream.response).toBeDefined()
    await stack.harness.ctx.egress.setPolicy(ENV, { agentId: 'someone-else', posture: 'balanced' })
    expect((await stream.settled).completed).toBe(false)
    expect(revocations(stack)).toEqual(['gateway:deny:svc'])
  })

  it('drops a bodyless 204 response before writing status or headers when revoked while waiting for the upstream head', async () => {
    let releaseUpstream!: () => void
    const upstreamGate = new Promise<void>((resolve) => { releaseUpstream = resolve })
    let upstreamHit!: () => void
    const reachedUpstream = new Promise<void>((resolve) => { upstreamHit = resolve })
    const api = await startLoopbackHttpsUpstream(['api.upstream.test'], (_req, res) => {
      upstreamHit()
      void upstreamGate.then(() => {
        res.writeHead(204, { 'x-leaked-header': 'must-not-reach-client' })
        res.end()
      })
    })
    cleanups.push(() => api.close())
    const harness = await bootEgressHarness({
      secrets: { API_SECRET },
      upstreamCaPems: [api.cert.certPem],
      routes: new Map([['api.upstream.test:443', api.port]]),
      config: {
        dnsForwarderEnabled: false,
        upstreamTimeoutMs: 5_000,
        services: {
          svc: {
            upstream: 'https://api.upstream.test/v1',
            credentialRef: 'API_SECRET',
            inject: { kind: 'header', name: 'X-Api-Key' },
            allowedAgents: ['resident:r-1'],
          },
        },
      },
    })
    cleanups.push(() => harness.dispose())
    const world = await mountResidentWorld(harness, ENV, RESIDENT)
    await grantCredential(world, 'API_SECRET')
    const attachment = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'net', policy: { posture: 'balanced' } })
    cleanups.push(() => attachment.release())
    const socketPath = harness.ctx.egress.getGatewayAddress(ENV)!.socketPath

    const pending = openGatewayRequest(socketPath, '/svc/head', 'GET', {})
    pending.req.end()
    await reachedUpstream
    // Revoke the grant while the upstream response head has not been written yet (without calling revalidate()).
    await world.ledger.revokeResident(RESIDENT)
    releaseUpstream()

    expect(await pending.response).toBeUndefined()
    expect((await pending.settled).completed).toBe(false)
    expect(harness.ctx.egress.listAudit({ environmentId: ENV }).some(event => event.action === 'tunnel-revoke')).toBe(true)
  })

  it('fails closed when resident requires workforce admission and workforce is not mounted', async () => {
    const api = await startLoopbackHttpsUpstream(['api.upstream.test'], (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
    cleanups.push(() => api.close())
    const harness = await bootEgressHarness({
      secrets: { API_SECRET },
      upstreamCaPems: [api.cert.certPem],
      routes: new Map([['api.upstream.test:443', api.port]]),
      config: {
        dnsForwarderEnabled: false,
        services: {
          svc: {
            upstream: 'https://api.upstream.test/v1',
            credentialRef: 'API_SECRET',
            inject: { kind: 'header', name: 'X-Api-Key' },
            allowedAgents: [`resident:${RESIDENT}`],
          },
        },
      },
    })
    cleanups.push(() => harness.dispose())
    await harness.ctx.plugin(createResidentPlugin({ clock: harness.clock }), ResidentConfig({ requireWorkforceAdmission: true }))
    harness.ctx.residents.registerCharterResolver({
      hasPreset: () => true,
      hasSkill: () => true,
      hasScope: () => true,
      hasHuman: () => true,
      verifyApproval: () => 'accepted',
    })
    const charter: CharterDraft = {
      role: { title: 'Analyst' },
      purpose: 'Analyze findings.',
      domains: [{ kind: 'space-page', id: 'page-1' }],
      accountabilities: ['Report'],
      duties: [{
        id: DutyId('duty-1'),
        kind: 'routine',
        triggers: [{ kind: 'schedule', config: { cron: '0 9 * * 1' } }],
        procedure: 'Summarize.',
        output: 'report-page',
        autonomy: 1,
        topicKey: { template: 'digest:{week}' },
        cooldownMs: 0,
        maxActivationsPerDay: 1,
      }],
      autonomy: {
        'read': 3, 'write-domain': 2, 'task': 2, 'message-agent': 2, 'message-human': 1,
        'external-send': 1, 'merge-deploy': 0, 'spend': 0, 'workforce': 0,
      },
      budget: { dailyTokenLimit: 100_000 },
      scopes: [{ scope: { kind: 'space-page', id: 'page-1' }, access: 'write' }],
      escalation: [{ kind: 'human', principal: 'owner' }],
      quietHours: [{ cron: '0 22 * * *', durationMinutes: 480, timeZone: 'UTC' }],
      presetId: 'default',
      personaPage: { spaceId: 'space-1', pageId: 'persona-1' },
      kpis: [{ metric: 'reports', target: 1 }],
    }
    const approval: ApprovalRef = { kind: 'human', principal: 'owner', at: new Date(1000), requestId: 'req-1' }
    await harness.ctx.residents.provision({ id: RESIDENT, name: 'Ada', charter }, approval)

    const attachment = await harness.ctx.egress.attach({
      environmentId: ENV,
      networkName: 'net',
      policy: { posture: 'balanced' },
      agentId: `resident:${RESIDENT}`,
    })
    cleanups.push(() => attachment.release())
    const socketPath = harness.ctx.egress.getGatewayAddress(ENV)!.socketPath

    // Workforce is not mounted -> gateway refuses credentials (fail closed).
    const refused = await sendGateway(socketPath, '/svc/ping')
    expect(refused.statusCode).toBe(403)
    expect(parseErrorPayload(refused.body).error.code).toBe('CREDENTIAL_NOT_GRANTED')
    expect(refused.body).toContain('Required workforce admission is not available.')
    expect(api.requests).toHaveLength(0)

    // Admission alone is not enough: without the grant ledger the resident holds no grant for the credential.
    const unregisterWorkforce = harness.ctx.residents.registerAdmissionPrecondition({ deny: () => undefined }, 'workforce')
    const ungranted = await sendGateway(socketPath, '/svc/ping')
    expect(ungranted.statusCode).toBe(403)
    expect(ungranted.body).toContain('grants service is not mounted')
    // A ledger that lists the credential as open admits the request; removing admission fails closed again.
    const grants = await harness.ctx.storageDomain.open(credentialGrantDomainSpec)
    cleanups.push(() => grants.close())
    const ledger = new ResidentCredentialGrantLedger(grants, () => 1000, undefined, new Set(['API_SECRET']))
    harness.ctx.provide('workforceCredentialGrants', ledger)
    expect((await sendGateway(socketPath, '/svc/ping')).statusCode).toBe(200)
    unregisterWorkforce()
    expect((await sendGateway(socketPath, '/svc/ping')).statusCode).toBe(403)
    expect(api.requests).toHaveLength(1)
  })
})
