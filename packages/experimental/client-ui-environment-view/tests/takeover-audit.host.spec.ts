/**
 * ADV-20 evidence: a takeover of the Agent's browser is audited with its start, its end, and a summary the next step
 * sees. The browser is a fake Chromium behind the real runtime and gateway; the human signs in on a local page that sets
 * a cookie.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { FsTargetKey, FsVersion, type FileSystem, type FsDirEntry, type FsTarget } from '@moonweaveai/orsus-fs'
import { createFakeClock, MemoryStorageMedia } from '@moonweaveai/orsus-agent-loop-testkit'
import { Config as BrowserConfig, createBrowserEnvironmentPlugin } from '@moonweaveai/orsus-experimental-browser-use-env'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { createRig, type Rig } from '../../browser-use-env/tests/support/harness.ts'
import { CdpClient } from '../../browser-use-env/tests/support/cdp-client.ts'
import { fakeWorld } from '../../browser-use-env/tests/support/fake-world.ts'
import { bootAuditInbox } from '../../human-inbox/tests/audit-harness.ts'
import { Config } from '../src/config.ts'
import { takeoverSummaryProjection, type TakeoverSummaryState } from '../src/summary-context.ts'
import { EnvironmentTakeover } from '../src/takeover.ts'
import type { ViewId } from '../src/types.ts'
import { environmentsOf, fakeOf, provideRequestContext, sid, type RequestContextFakes } from './support/helpers.ts'

const SECRET = 'cookie-value-that-must-never-be-logged'

describe('browser takeover audit', () => {
  let ctx: Context
  let rig: Rig
  let site: Server
  let siteUrl: string
  let log: Array<{ type: string; data: Record<string, unknown> }>
  let files: string[]
  let agent: Agent
  let request: RequestContextFakes
  let takeover: EnvironmentTakeover

  const targetOf = (path: string): FsTarget => ({ targetKey: FsTargetKey(path), displayPath: path })
  const workspace = fakeOf<FileSystem>({
    resolve: (path: string) => Promise.resolve(targetOf(path)),
    listDir: (): Promise<FsDirEntry[]> => Promise.resolve(files.map(name => ({ name, type: 'file', target: targetOf(`/work/${name}`), version: FsVersion('v1'), size: 3 }))),
  })
  const fold = (): TakeoverSummaryState => log.reduce<TakeoverSummaryState>((state, event) => takeoverSummaryProjection.apply(
    state, fakeOf<Parameters<typeof takeoverSummaryProjection.apply>[1]>(event),
  ), takeoverSummaryProjection.init())

  beforeEach(async () => {
    rig = await createRig()
    site = createServer((incoming, response) => {
      response.writeHead(200, { 'set-cookie': `session=${SECRET}; Path=/`, 'content-type': 'text/html' })
      response.end(`<title>signed in</title>${incoming.url ?? ''}`)
    })
    await new Promise<void>(resolve => site.listen({ host: '127.0.0.1', port: 0 }, resolve))
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
    log = []
    files = ['notes.md']
    agent = fakeOf<Agent>({ id: sid('s1'), ctx: new Context(), session: { append: (type: string, data: Record<string, unknown>) => { log.push({ type, data }) } } })
    const clock = createFakeClock(new Date('2026-12-05T00:00:00Z'))
    const inbox = await bootAuditInbox(new MemoryStorageMedia(), clock)
    ctx = inbox.ctx
    ctx.provide('agents', fakeOf<Context['agents']>({ get: () => agent }))
    ctx.provide('environments', environmentsOf(clock).service)
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    const binding = fakeOf<NonNullable<ReturnType<Context['environmentBindings']['current']>>>({
      data: { environmentId: 'env-a', isolation: 'container', display: 'available', workspacePath: '/work' },
    })
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: () => binding,
      filesystemOf: () => workspace,
    }))
    request = provideRequestContext(ctx, () => fold())
    takeover = new EnvironmentTakeover(ctx, Config({}), clock)
    await ctx.plugin(createBrowserEnvironmentPlugin({
      clock: systemClock,
      worlds: () => Promise.resolve(fakeWorld(rig.dir).world),
    }), BrowserConfig({
      chromiumCommand: 'fake-chromium', cdpPort: rig.config.cdpPort, pollIntervalMs: 5, startTimeoutMs: 2000, stopGraceMs: 500,
      policyDir: rig.config.policyDir, profileDir: rig.config.profileDir,
    }))
  })
  afterEach(async () => {
    await ctx.fiber.dispose()
    site.closeAllConnections()
    await new Promise<void>(resolve => site.close(() => { resolve() }))
    await rig.dispose()
  })

  it('reads back paired takeover records and the summary from the human audit stream', async () => {
    const endpoint = await ctx.browserEnvironment.open(agent, new AbortController().signal)
    await endpoint.ready()
    const viewer = brandString<ViewId>('login-view')
    const started = takeover.start(agent, 'browser', viewer)
    expect(takeover.inputAuthority(agent.id, viewer)).toBeUndefined()
    await vi.waitFor(() => { expect(takeover.inputAuthority(agent.id, viewer)).toBe(started.id) }, { timeout: 5_000 })

    // The human signs in: the page sets a cookie, the browser stores it, and a file lands in the workspace.
    const version = await (await fetch(`${endpoint.endpoint}/json/version`)).json() as { webSocketDebuggerUrl: string }
    const human = await CdpClient.connect(version.webSocketDebuggerUrl)
    const login = await fetch(`${siteUrl}/login/735012?token=${SECRET}`)
    const cookie = /session=([^;]+)/u.exec(login.headers.get('set-cookie') ?? '')?.[1] ?? ''
    await human.send('Target.createTarget', { url: `${siteUrl}/login/735012?token=${SECRET}#frag` })
    await human.send('Storage.setCookies', { cookies: [{ name: 'session', value: cookie, domain: '127.0.0.1', path: '/' }] })
    files = ['notes.md', 'statement.pdf']
    await vi.waitFor(() => { expect(rig.browser.targets.size).toBe(1) })

    const returned = await takeover.returnControl(sid('s1'), 'human')
    await human.close()
    expect(returned.id).toBe(started.id)

    expect(log.map(entry => `${entry.type}:${String(entry.data.phase)}`)).toEqual(['computer/takeover:started', 'computer/takeover:returned'])
    const [start, end] = log.map(entry => entry.data)
    expect(start).toMatchObject({
      takeoverId: started.id,
      target: 'environment',
      reason: 'manual',
      startedAt: started.startedAt,
      surface: 'browser',
      environmentId: 'env-a',
    })
    expect(end).toMatchObject({
      takeoverId: started.id,
      target: 'environment',
      reason: 'manual',
      returnReason: 'human',
      startedAt: started.startedAt,
      endedAt: expect.any(Number) as number,
      durationMs: expect.any(Number) as number,
    })
    const summary = String(end?.summary)
    expect(summary).toContain(`Page origins visited (1): ${siteUrl}`)
    expect(summary).toContain('Cookies set by domain (1): 127.0.0.1: session')
    expect(summary).toContain('created statement.pdf')
    expect(summary).not.toContain('notes.md')
    for (const forbidden of [SECRET, '735012', 'token=', '#frag', rig.dir, '/Users/']) expect(JSON.stringify(log)).not.toContain(forbidden)

    const stream = ctx.humanInbox.auditStream
    if (stream === undefined) throw new Error('The human inbox audit stream did not mount.')
    const audit = stream.read({ kind: 'environment-takeover', subject: 'env-a' })
    expect(audit.map(entry => entry.detail)).toEqual([
      { phase: 'started', takeoverId: started.id, target: 'environment', reason: 'manual', surface: 'browser' },
      { phase: 'ended', takeoverId: started.id, target: 'environment', reason: 'manual', surface: 'browser', returnReason: 'human', durationMs: 0 },
    ])
    expect(audit[1]?.summary).toContain('created statement.pdf')
    expect(audit[1]?.summary).toContain('Cookies set by domain (1): 127.0.0.1: session')
    expect(JSON.stringify(audit)).not.toContain(SECRET)

    // The next step shows exactly the logged summary.
    const [entry] = request.contexts
    expect(entry?.text({ agent })).toContain(summary)
  })
})
