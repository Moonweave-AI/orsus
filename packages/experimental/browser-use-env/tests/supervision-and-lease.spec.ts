/**
 * Supervised per-resident browser isolation, persistent owner-scoped profiles, payment-method policy validation,
 * authenticated Agent-scoped CDP gateway boundary, and Environment input lease enforcement.
 */
import { request as httpRequest } from 'node:http'
import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import {
  InputLeaseController,
  SupervisedBrowserRegistry,
  type EnvironmentBinding,
  type EnvironmentId,
  type EnvironmentOwner,
} from '@moonweaveai/orsus-experimental-environment'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { systemClock } from '@moonweaveai/orsus-util-time'
import {
  browserScopeKey,
  Config,
  createBrowserEnvironmentPlugin,
  ownerScopeKey,
  PROFILE_POLICY,
  residentProfileDir,
  validateProfilePolicy,
  type BrowserEndpoint,
} from '../src/index.ts'
import { CdpGateway } from '../src/gateway.ts'
import { CdpClient } from './support/cdp-client.ts'
import { FakeBrowser } from './support/fake-browser.ts'
import { fakeWorld, type FakeWorld } from './support/fake-world.ts'
import { createRig, startBrowser, type Rig } from './support/harness.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

const sid = (value: string): SessionId => brandString<SessionId>(value)
const env = (value: string): EnvironmentId => brandString<EnvironmentId>(value)

function httpGet(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    outgoing.on('error', reject)
    outgoing.end()
  })
}

function wsUpgradeStatus(port: number, path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...headers,
      },
    })
    outgoing.on('response', (response) => { resolve(response.statusCode ?? 0); response.resume() })
    outgoing.on('upgrade', (_response, socket) => { socket.destroy(); resolve(101) })
    outgoing.on('error', reject)
    outgoing.end()
  })
}

interface ResidentPlace {
  readonly environmentId: EnvironmentId
  readonly owner: EnvironmentOwner
}

describe('per-resident browser supervision, persistent profiles, CDP auth, and input lease', () => {
  let rig: Rig
  let secondBrowser: FakeBrowser
  let ctx: Context
  let inputLeases: InputLeaseController
  let supervisedBrowsers: SupervisedBrowserRegistry
  let openedWorlds: FakeWorld[]
  let places: Map<Agent, ResidentPlace>
  const agents = new Map<string, Agent>()

  function agentOf(id: string, place: ResidentPlace): Agent {
    const agent = fakeOf<Agent>({ id: sid(id), ctx: new Context() })
    agents.set(id, agent)
    places.set(agent, place)
    return agent
  }

  async function mount(overrides: Partial<Config> = {}): Promise<void> {
    inputLeases = new InputLeaseController(systemClock)
    supervisedBrowsers = new SupervisedBrowserRegistry()
    ctx = new Context()
    ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => agents.get(id) }))
    ctx.provide('environments', fakeOf<Context['environments']>({
      holdGui: () => () => {},
      acquireInputLease: (id: EnvironmentId, op: { provider: string; holderId?: string }) =>
        inputLeases.acquireInputLease(id, op),
      beginExclusiveInput: (
        id: EnvironmentId,
        owner: string,
        opts?: { drainTimeoutMs?: number; signal?: AbortSignal },
      ) => inputLeases.beginExclusiveInput(id, owner, opts),
      endExclusiveInput: (
        id: EnvironmentId,
        token: Parameters<InputLeaseController['endExclusiveInput']>[1],
      ) => inputLeases.endExclusiveInput(id, token),
      isInputBlocked: (id: EnvironmentId) => inputLeases.isInputBlocked(id),
      activeInputCount: (id: EnvironmentId) => inputLeases.activeInputCount(id),
      registerSupervisedBrowser: (browser: Parameters<SupervisedBrowserRegistry['register']>[0]) => supervisedBrowsers.register(browser),
      getSupervisedBrowser: (id: EnvironmentId, owner?: EnvironmentOwner) => supervisedBrowsers.get(id, owner),
      listSupervisedBrowsers: (id: EnvironmentId) => supervisedBrowsers.list(id),
    }))
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: (agent: Agent) => {
        const place = places.get(agent)
        if (place === undefined) return undefined
        return fakeOf<EnvironmentBinding>({
          data: { environmentId: place.environmentId, isolation: 'container', workspacePath: rig.dir, owner: place.owner },
        })
      },
    }))
    let count = 0
    await ctx.plugin(createBrowserEnvironmentPlugin({
      clock: systemClock,
      worlds: () => {
        const targetPort = count++ % 2 === 0 ? rig.config.cdpPort : secondBrowser.port
        const world = fakeWorld(rig.dir, 'fake-chromium', targetPort)
        openedWorlds.push(world)
        return Promise.resolve(world.world)
      },
    }), Config({
      chromiumCommand: 'fake-chromium',
      cdpPort: rig.config.cdpPort,
      pollIntervalMs: 5,
      startTimeoutMs: 2000,
      stopGraceMs: 500,
      policyDir: rig.config.policyDir,
      profileDir: rig.config.profileDir,
      ...overrides,
    }))
  }

  async function connectCdp(endpoint: BrowserEndpoint): Promise<CdpClient> {
    const headers: Record<string, string> = endpoint.bearerSecret === undefined
      ? {}
      : { authorization: `Bearer ${endpoint.bearerSecret}` }
    const response = await fetch(`${endpoint.endpoint}/json/version`, { headers })
    expect(response.status).toBe(200)
    const version = await response.json() as { webSocketDebuggerUrl: string }
    return await CdpClient.connect(version.webSocketDebuggerUrl)
  }

  beforeEach(async () => {
    rig = await createRig()
    secondBrowser = new FakeBrowser()
    await secondBrowser.listen()
    openedWorlds = []
    places = new Map()
    agents.clear()
    await mount()
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    inputLeases.dispose()
    supervisedBrowsers.dispose()
    await secondBrowser.close()
    await rig.dispose()
  })

  it('derives deterministic owner-scoped profile paths and supervision keys', () => {
    const alice = { kind: 'resident', id: 'res-alice' } as const
    const bob = { kind: 'resident', id: 'res-bob' } as const
    expect(ownerScopeKey(undefined)).toBeUndefined()
    expect(ownerScopeKey(alice)).toBe('resident:res-alice')
    expect(browserScopeKey(env('e1'))).toBe('e1')
    expect(browserScopeKey(env('e1'), alice)).toBe('e1::resident:res-alice')
    expect(browserScopeKey(env('e1'), alice)).not.toBe(browserScopeKey(env('e1'), bob))

    const alicePath = residentProfileDir('/workspace/.chromium-profile/', alice)
    const bobPath = residentProfileDir('/workspace/.chromium-profile', bob)
    expect(alicePath).toBe(residentProfileDir('/workspace/.chromium-profile', alice))
    expect(alicePath).not.toBe(bobPath)
    expect(alicePath.startsWith('/workspace/.chromium-profile/resident-')).toBe(true)
    expect(residentProfileDir('/workspace/.chromium-profile/', undefined)).toBe('/workspace/.chromium-profile')
  })

  it('gives two residents isolated supervised browsers and persistent profiles that survive context close/reopen without sharing cookies or paths', async () => {
    const aliceOwner = { kind: 'resident', id: 'res-alice' } as const
    const bobOwner = { kind: 'resident', id: 'res-bob' } as const
    const sharedEnv = env('env-multi')
    const aliceTurn1 = agentOf('alice-t1', { environmentId: sharedEnv, owner: aliceOwner })
    const bobTurn1 = agentOf('bob-t1', { environmentId: sharedEnv, owner: bobOwner })

    const [epAlice1, epBob1] = await Promise.all([
      ctx.browserEnvironment.open(aliceTurn1),
      ctx.browserEnvironment.open(bobTurn1),
    ])
    const [readyAlice1, readyBob1] = await Promise.all([epAlice1.ready(), epBob1.ready()])

    // Strict per-(environment, resident) supervision: two separate Chromium launches and profile directories.
    expect(openedWorlds).toHaveLength(2)
    expect(readyAlice1.profileDir).toBe(residentProfileDir(rig.config.profileDir, aliceOwner))
    expect(readyBob1.profileDir).toBe(residentProfileDir(rig.config.profileDir, bobOwner))
    expect(readyAlice1.profileDir).not.toBe(readyBob1.profileDir)

    // Both supervised browsers are published on ctx.environments under their respective owners.
    const aliceHandle = ctx.environments.getSupervisedBrowser(sharedEnv, aliceOwner)
    const bobHandle = ctx.environments.getSupervisedBrowser(sharedEnv, bobOwner)
    expect(aliceHandle).toMatchObject({ environmentId: sharedEnv, owner: aliceOwner, profileDir: readyAlice1.profileDir, alive: true })
    expect(bobHandle).toMatchObject({ environmentId: sharedEnv, owner: bobOwner, profileDir: readyBob1.profileDir, alive: true })

    // Verify raw Chromium launched strictly bound to loopback and with owner-scoped --user-data-dir.
    const aliceArgv = openedWorlds[0]?.launches[0]?.argv ?? []
    const bobArgv = openedWorlds[1]?.launches[0]?.argv ?? []
    expect(aliceArgv).toContain('--remote-debugging-address=127.0.0.1')
    expect(bobArgv).toContain('--remote-debugging-address=127.0.0.1')
    expect(aliceArgv).toContain(`--user-data-dir=${String(readyAlice1.profileDir)}`)
    expect(bobArgv).toContain(`--user-data-dir=${String(readyBob1.profileDir)}`)

    // Cookies stay strictly isolated between residents.
    const [clientA, clientB] = await Promise.all([connectCdp(epAlice1), connectCdp(epBob1)])
    await clientA.send('Storage.setCookies', { cookies: [{ name: 'sid', value: 'alice-only', domain: '127.0.0.1' }] })
    await clientB.send('Storage.setCookies', { cookies: [{ name: 'sid', value: 'bob-only', domain: '127.0.0.1' }] })
    expect((await clientA.send('Storage.getCookies')).cookies).toEqual([{ name: 'sid', value: 'alice-only', domain: '127.0.0.1' }])
    expect((await clientB.send('Storage.getCookies')).cookies).toEqual([{ name: 'sid', value: 'bob-only', domain: '127.0.0.1' }])
    await clientA.close()
    await clientB.close()

    // Close Alice turn 1 (tearing down her context and supervised browser) and reopen Alice turn 2:
    // she reattaches to the EXACT same owner-scoped persistent profile directory!
    await aliceTurn1.ctx.fiber.dispose()
    await expect.poll(() => openedWorlds[0]?.closed).toBe(1)
    expect(ctx.environments.getSupervisedBrowser(sharedEnv, aliceOwner)).toBeUndefined()
    // Bob's supervised browser is completely unaffected.
    expect(ctx.environments.getSupervisedBrowser(sharedEnv, bobOwner)?.alive).toBe(true)

    const aliceTurn2 = agentOf('alice-t2', { environmentId: sharedEnv, owner: aliceOwner })
    const epAlice2 = await ctx.browserEnvironment.open(aliceTurn2)
    const readyAlice2 = await epAlice2.ready()
    expect(readyAlice2.profileDir).toBe(readyAlice1.profileDir)
    expect(readyAlice2.profileDir).not.toBe(readyBob1.profileDir)
  })

  it('enforces and validates Chromium managed policies blocking stored payment methods', async () => {
    expect(PROFILE_POLICY).toMatchObject({
      AutofillCreditCardEnabled: false,
      PaymentMethodQueryEnabled: false,
      PasswordManagerEnabled: false,
      AutofillAddressEnabled: false,
      BrowserSignin: 0,
      SyncDisabled: true,
    })
    expect(validateProfilePolicy(PROFILE_POLICY)).toEqual([])
    expect(validateProfilePolicy({ ...PROFILE_POLICY, AutofillCreditCardEnabled: true })).toEqual(['AutofillCreditCardEnabled'])
    expect(validateProfilePolicy({ ...PROFILE_POLICY, PaymentMethodQueryEnabled: true })).toEqual(['PaymentMethodQueryEnabled'])

    // Weakening payment-method policy blocks Chromium startup before spawning any process.
    await writeFile(rig.policyPath, JSON.stringify({ ...PROFILE_POLICY, AutofillCreditCardEnabled: true, PaymentMethodQueryEnabled: true }))
    const failed = await startBrowser(rig).catch((error: unknown) => error)
    expect(failed).toMatchObject({ code: 'BROWSER_ENV_POLICY' })
    expect((failed as Error).message).toContain('AutofillCreditCardEnabled, PaymentMethodQueryEnabled')
    expect(rig.world.launches).toEqual([])
  })

  it('refuses unauthenticated and cross-agent access to the authenticated CDP gateway', async () => {
    const browser = await startBrowser(rig, new AbortController().signal)
    const contextId = (await browser.call('Target.createBrowserContext', {})).browserContextId as string
    const token = 'a'.repeat(64)
    const bearerSecret = 's'.repeat(64)
    let readyCalls = 0
    const gateway = await CdpGateway.listen({
      port: 0,
      token,
      bearerSecret,
      agentId: 'agent-alice',
      maxConnections: 4,
      maxMessageBytes: 1024 * 1024,
      ready: () => {
        readyCalls += 1
        return Promise.resolve({ browser, contextId })
      },
    })
    try {
      expect(gateway.agentId).toBe('agent-alice')
      expect(gateway.bearerSecret).toBe(bearerSecret)

      // Agent-scoped credential verification rejects wrong agent, wrong token, missing bearer, or wrong bearer.
      expect(gateway.authorizeAgent('agent-alice', token, bearerSecret)).toBe(true)
      expect(gateway.authorizeAgent('agent-bob', token, bearerSecret)).toBe(false)
      expect(gateway.authorizeAgent('agent-alice', 'b'.repeat(64), bearerSecret)).toBe(false)
      expect(gateway.authorizeAgent('agent-alice', token)).toBe(false)
      expect(gateway.authorizeAgent('agent-alice', token, 'wrong')).toBe(false)

      // Unauthenticated HTTP & WS requests fail with 401 before touching ready().
      expect((await httpGet(gateway.port, `/${token}/json/version`)).status).toBe(401)
      expect((await httpGet(gateway.port, `/${token}/json/version`, { authorization: 'Bearer wrong' })).status).toBe(401)
      expect(await wsUpgradeStatus(gateway.port, `/devtools/browser/${token}`)).toBe(401)
      expect(await wsUpgradeStatus(gateway.port, `/devtools/browser/${token}`, { authorization: 'Bearer wrong' })).toBe(401)
      expect(readyCalls).toBe(0)

      // Valid bearer + wrong path token fails with 404.
      expect((await httpGet(gateway.port, '/wrong/json/version', { authorization: `Bearer ${bearerSecret}` })).status).toBe(404)
      expect(await wsUpgradeStatus(gateway.port, '/devtools/browser/wrong', { authorization: `Bearer ${bearerSecret}` })).toBe(404)

      // Valid bearer + valid token succeeds on both HTTP discovery and WebSocket upgrade.
      const ok = await httpGet(gateway.port, `/${token}/json/version`, { authorization: `Bearer ${bearerSecret}` })
      expect(ok.status).toBe(200)
      expect(await wsUpgradeStatus(gateway.port, `/devtools/browser/${token}`, { authorization: `Bearer ${bearerSecret}` })).toBe(101)
    } finally {
      await gateway.close()
      await browser.stop()
    }

    // Also test requireBearerAuth enabled via plugin config and session.authorizeAgent (with and without bearerSecret).
    const plain = agentOf('alice-plain', { environmentId: env('env-plain'), owner: { kind: 'resident', id: 'r-plain' } })
    const plainEp = await ctx.browserEnvironment.open(plain)
    const plainToken = new URL(plainEp.endpoint).pathname.slice(1)
    expect(plainEp.bearerSecret).toBeUndefined()
    expect(plainEp.authorizeAgent?.('alice-plain', plainToken)).toBe(true)
    expect(plainEp.authorizeAgent?.('bob-intruder', plainToken)).toBe(false)

    await ctx.fiber.dispose()
    await mount({ requireBearerAuth: true })
    const alice = agentOf('alice-bearer', { environmentId: env('env-auth'), owner: { kind: 'resident', id: 'r-auth' } })
    const endpoint = await ctx.browserEnvironment.open(alice)
    expect(endpoint.bearerSecret).toMatch(/^[\da-f]{64}$/u)
    const parsed = new URL(endpoint.endpoint)
    const epToken = parsed.pathname.slice(1)
    expect(endpoint.authorizeAgent?.('alice-bearer', epToken, endpoint.bearerSecret)).toBe(true)
    expect(endpoint.authorizeAgent?.('bob-intruder', epToken, endpoint.bearerSecret)).toBe(false)
    expect((await fetch(`${endpoint.endpoint}/json/version`)).status).toBe(401)
    expect((await fetch(`${endpoint.endpoint}/json/version`, { headers: { authorization: `Bearer ${String(endpoint.bearerSecret)}` } })).status).toBe(200)
  })

  it('drains in-flight browser operations before exclusive takeover and rejects concurrent dispatches until release', async () => {
    const envId = env('env-lease')
    const alice = agentOf('alice-lease', { environmentId: envId, owner: { kind: 'resident', id: 'r-lease' } })
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()

    const inFlight = ctx.browserEnvironment.run(alice, new AbortController().signal, async () => {
      entered.resolve(undefined)
      await gate.promise
      return 'browser-op-done'
    })
    await entered.promise
    expect(ctx.environments.activeInputCount(envId)).toBe(1)

    let takeoverGranted = false
    const exclusivePending = ctx.environments.beginExclusiveInput(envId, 'human-takeover', { drainTimeoutMs: 5000 }).then((lease) => {
      takeoverGranted = true
      return lease
    })

    // While draining, new browser dispatches fail closed immediately with ENVIRONMENT_INPUT_LEASED.
    await expect(
      ctx.browserEnvironment.run(alice, new AbortController().signal, () => Promise.resolve('blocked')),
    ).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_LEASED', environmentId: envId })
    expect(takeoverGranted).toBe(false)

    // Complete in-flight op -> takeover drains and grants.
    gate.resolve(undefined)
    expect(await inFlight).toBe('browser-op-done')
    const lease = await exclusivePending
    expect(takeoverGranted).toBe(true)
    expect(lease.drainedOperations).toBe(1)

    // While takeover is active, browser dispatches stay rejected.
    await expect(
      ctx.browserEnvironment.run(alice, new AbortController().signal, () => Promise.resolve('still-blocked')),
    ).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_LEASED' })

    // Releasing takeover immediately allows browser dispatches again.
    expect(ctx.environments.endExclusiveInput(envId, lease.token)).toBe(true)
    expect(
      await ctx.browserEnvironment.run(alice, new AbortController().signal, () => Promise.resolve('resumed')),
    ).toBe('resumed')
  })
})
