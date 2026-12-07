/** Starting, probing, calling, and stopping one environment browser. */
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { BrowserEnvironmentError } from '../src/errors.ts'
import { EnvironmentBrowser } from '../src/chromium.ts'
import { PROFILE_POLICY } from '../src/policy.ts'
import { createRig, startBrowser, type Rig } from './support/harness.ts'

describe('EnvironmentBrowser', () => {
  let rig: Rig
  beforeEach(async () => { rig = await createRig() })
  afterEach(async () => { await rig.dispose() })

  it('verifies the profile policy, launches Chromium headless, and waits for the debugging port', async () => {
    rig.browser.refuse = 2
    const browser = await startBrowser(rig)
    expect(PROFILE_POLICY).toMatchObject({ PasswordManagerEnabled: false, AutofillCreditCardEnabled: false, AutofillAddressEnabled: false })
    const [launch] = rig.world.launches
    expect(launch?.argv).toEqual([
      'fake-chromium', '--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${rig.config.cdpPort}`, `--user-data-dir=${join(rig.dir, 'profile')}`,
      '--no-first-run', '--no-default-browser-check', '--headless=new', '--no-sandbox', 'about:blank',
    ])
    expect(launch?.env).toEqual({ XDG_CONFIG_HOME: `${join(rig.dir, 'profile')}/xdg-config`, XDG_CACHE_HOME: `${join(rig.dir, 'profile')}/xdg-cache` })
    expect(browser.alive).toBe(true)
    expect(browser.wsPath).toBe('/devtools/browser/fake')
    expect(browser.version.Browser).toBe('FakeChrome/1.0')
    expect((await browser.readVersion()).webSocketDebuggerUrl).toContain('/devtools/browser/fake')
    await browser.stop()
    await browser.stop()
    expect(launch?.terminated).toBe(true)
    expect(rig.world.closed).toBe(1)
    expect(browser.alive).toBe(false)
    await browser.ended
  })

  it('runs headed on a configured display and keeps the Chromium sandbox when asked', async () => {
    await rig.dispose()
    rig = await createRig({ display: ':99', chromiumSandbox: true })
    const browser = await startBrowser(rig)
    const [launch] = rig.world.launches
    expect(launch?.env).toMatchObject({ DISPLAY: ':99' })
    expect(launch?.argv).not.toContain('--headless=new')
    expect(launch?.argv).not.toContain('--no-sandbox')
    await browser.stop()
  })

  it('fails with the exit detail when Chromium exits before it answers', async () => {
    rig.browser.refuse = 1000
    const pending = startBrowser(rig)
    await expect.poll(() => rig.world.launches.length).toBe(1)
    rig.world.launches[0]?.exit(3, 'no display')
    const failure = await pending.catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(BrowserEnvironmentError)
    expect(failure).toMatchObject({ code: 'BROWSER_ENV_START' })
    expect((failure as Error).message).toContain('exit code 3')
    expect((failure as Error).cause).toMatchObject({ message: 'no display' })
    expect(rig.world.closed).toBe(1)
  })

  it('fails with a bare exit code when Chromium prints nothing', async () => {
    rig.browser.refuse = 1000
    const pending = startBrowser(rig)
    await expect.poll(() => rig.world.launches.length).toBe(1)
    rig.world.launches[0]?.exit(9)
    await expect(pending).rejects.toThrow(/exit code 9$/u)
  })

  it('fails when the debugging port never answers within the start timeout', async () => {
    await rig.dispose()
    rig = await createRig({ startTimeoutMs: 60 })
    rig.browser.refuse = 1000
    const failure = await startBrowser(rig).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'BROWSER_ENV_START' })
    expect((failure as Error).message).toContain('no answer within 60 ms')
    expect(rig.world.launches[0]?.terminated).toBe(true)
    expect(rig.world.closed).toBe(1)
  })

  it('never writes the policy: a missing file stops the start before anything launches', async () => {
    await rig.dispose()
    rig = await createRig({ policyFileName: 'other.json' })
    await rm(rig.policyPath)
    const failure = await startBrowser(rig).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'BROWSER_ENV_POLICY' })
    expect((failure as Error).message).toContain('owned by root and not writable by the environment user')
    expect(rig.world.launches).toEqual([])
    expect(rig.world.closed).toBe(1)
    await expect(readFile(rig.policyPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([
    ['text that is not JSON', 'not json', 'not valid JSON'],
    ['a JSON value that is not an object', '[]', 'PasswordManagerEnabled'],
    ['JSON null', 'null', 'PasswordManagerEnabled'],
    ['a policy that leaves password saving on', JSON.stringify({ ...PROFILE_POLICY, PasswordManagerEnabled: true }), 'PasswordManagerEnabled not set as required'],
    ['a policy that omits sign-in settings', JSON.stringify({ PasswordManagerEnabled: false, AutofillCreditCardEnabled: false, AutofillAddressEnabled: false, PaymentMethodQueryEnabled: false }), 'BrowserSignin, SyncDisabled not set as required'],
  ])('rejects %s before launching Chromium', async (_name, content, detail) => {
    await writeFile(rig.policyPath, content)
    const failure = await startBrowser(rig).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'BROWSER_ENV_POLICY' })
    expect((failure as Error).message).toContain(detail)
    expect(rig.world.launches).toEqual([])
  })

  it('accepts a policy file that adds further policies', async () => {
    await writeFile(rig.policyPath, JSON.stringify({ ...PROFILE_POLICY, HomepageLocation: 'about:blank' }))
    await expect(startBrowser(rig)).resolves.toBeDefined()
  })

  it('reads only a bounded prefix of an oversized policy file', async () => {
    await writeFile(rig.policyPath, ' '.repeat(200 * 1024))
    await expect(startBrowser(rig)).rejects.toMatchObject({ code: 'BROWSER_ENV_POLICY' })
  })

  it('reports a policy reader whose outcome cannot be observed', async () => {
    rig.world.failReader = true
    await expect(startBrowser(rig)).rejects.toMatchObject({ code: 'BROWSER_ENV_POLICY' })
    expect(rig.world.closed).toBe(1)
  })

  it('fails when the Chromium process cannot be observed', async () => {
    rig.browser.refuse = 1000
    const pending = startBrowser(rig)
    await expect.poll(() => rig.world.launches.length).toBe(1)
    rig.world.launches[0]?.lose()
    await expect(pending).rejects.toThrow('the process could not be observed')
  })

  it('keeps polling while the debugging port answers with something that is not a version document', async () => {
    rig.browser.versionOverride = { Browser: 'booting' }
    const pending = startBrowser(rig)
    await expect.poll(() => rig.browser.versionRequests).toBeGreaterThan(0)
    rig.browser.versionOverride = undefined
    const browser = await pending
    expect(browser.alive).toBe(true)
    await browser.stop()
  })

  it.each(['incomplete document', 'stalled response'])('enforces the startup deadline for a %s', async (kind) => {
    const clock = createFakeClock(new Date(0))
    const schedule = vi.spyOn(clock, 'setTimeout')
    const controller = new AbortController()
    rig.browser.versionOverride = { Browser: 'booting' }
    rig.browser.stallVersion = kind === 'stalled response'
    let failure: unknown
    void EnvironmentBrowser.start(rig.world.world, rig.config, clock, controller.signal).catch((error: unknown) => { failure = error })
    try {
      await expect.poll(() => rig.browser.versionRequests).toBe(1)
      if (!rig.browser.stallVersion) {
        await expect.poll(() => schedule.mock.calls.some(([, delay]) => delay === rig.config.pollIntervalMs)).toBe(true)
      }
      await clock.advance(rig.config.startTimeoutMs)
      await expect.poll(() => failure).toMatchObject({
        code: 'BROWSER_ENV_START', message: expect.stringContaining(`no answer within ${rig.config.startTimeoutMs} ms`) as string,
      })
      expect(rig.world.launches[0]?.terminated).toBe(true)
      expect(rig.world.closed).toBe(1)
      expect(clock.pendingTimers).toBe(0)
    } finally {
      controller.abort()
      schedule.mockRestore()
    }
  })

  it('cancels startup while the browser has left the discovery response open', async () => {
    rig.browser.stallVersion = true
    const controller = new AbortController()
    const pending = startBrowser(rig, controller.signal)
    const outcome = pending.catch((error: unknown) => error)
    await expect.poll(() => rig.browser.versionRequests).toBe(1)
    const reason = new Error('startup cancelled')
    controller.abort(reason)
    await expect(outcome).resolves.toBe(reason)
    expect(rig.world.launches[0]?.terminated).toBe(true)
    expect(rig.world.closed).toBe(1)
  })

  it('stops waiting when the caller cancels', async () => {
    await rig.dispose()
    rig = await createRig({ pollIntervalMs: 5000 })
    rig.browser.refuse = 1000
    const controller = new AbortController()
    const pending = startBrowser(rig, controller.signal)
    await expect.poll(() => rig.browser.refuse).toBe(999)
    controller.abort(new Error('cancelled by caller'))
    await expect(pending).rejects.toThrow('cancelled by caller')
    expect(rig.world.closed).toBe(1)
  })

  it('refuses a version document without a debugging URL', async () => {
    const browser = await startBrowser(rig)
    rig.browser.versionOverride = { Browser: 'x' }
    await expect(browser.readVersion()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
    await browser.stop()
  })

  it('creates and disposes a context with browser-level calls', async () => {
    const browser = await startBrowser(rig)
    const created = await browser.call('Target.createBrowserContext', { disposeOnDetach: false })
    expect(rig.browser.contexts.has(created.browserContextId as string)).toBe(true)
    await browser.call('Target.disposeBrowserContext', { browserContextId: created.browserContextId })
    expect(rig.browser.contexts.size).toBe(0)
    await browser.stop()
  })

  it('reports refused, hung, and interrupted browser calls', async () => {
    const browser = await startBrowser(rig)
    rig.browser.failMethods.add('Target.createTarget')
    await expect(browser.call('Target.createTarget', {})).rejects.toThrow('Target.createTarget was refused: nope')
    rig.browser.noResult.add('Test.noMessage')
    await expect(browser.call('Test.noMessage', {})).rejects.toThrow('was refused: no result')
    rig.browser.ignored.add('Test.ignored')
    const clock = createFakeClock(new Date(0))
    const fastBrowser = await EnvironmentBrowser.start(rig.world.world, rig.config, clock, new AbortController().signal)
    const ignored = expect(fastBrowser.call('Test.ignored', {})).rejects.toThrow('Test.ignored timed out')
    await expect.poll(() => rig.browser.requests.some(request => request.method === 'Test.ignored')).toBe(true)
    await clock.advance(rig.config.startTimeoutMs)
    await ignored
    rig.browser.dropMethods.add('Test.dropped')
    await expect(browser.call('Test.dropped', {})).rejects.toThrow('lost its connection')
    await fastBrowser.stop()
    await browser.stop()
  })

  it('reports a failing browser connection', async () => {
    const browser = await startBrowser(rig)
    await rig.browser.close()
    await expect(browser.call('Target.getTargets', {})).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
    await browser.stop()
  })

  it('ignores replies to other requests while waiting for its own', async () => {
    const browser = await startBrowser(rig)
    await expect(browser.call('Test.noisy', {})).resolves.toEqual({})
    await browser.stop()
  })

  it('reports version documents that are not JSON, not 200, or not reachable', async () => {
    const browser = await startBrowser(rig)
    rig.browser.rawVersion = '{'
    await expect(browser.readVersion()).rejects.toThrow('invalid JSON')
    rig.browser.rawVersion = undefined
    rig.browser.refuse = 1
    await expect(browser.readVersion()).rejects.toThrow('HTTP 503')
    await rig.browser.close()
    await expect(browser.readVersion()).rejects.toThrow(/port forward to 127\.0\.0\.1:\d+ failed: relay: ECONNREFUSED/u)
    await browser.stop()
  })

  it('abandons a Chromium that ignores termination once the stop grace has passed', async () => {
    await rig.dispose()
    rig = await createRig({ stopGraceMs: 30 })
    const browser = await startBrowser(rig)
    const launch = rig.world.launches[0]
    if (launch !== undefined) launch.stubborn = true
    await browser.stop()
    expect(launch?.terminated).toBe(true)
    expect(rig.world.closed).toBe(1)
    launch?.exit(0)
  })

  it('treats a Chromium whose outcome cannot be observed as gone', async () => {
    const browser = await startBrowser(rig)
    rig.world.launches[0]?.lose()
    await browser.ended
    expect(browser.alive).toBe(false)
    await browser.stop()
  })

  it('treats an exited browser as not alive and releases its world once stopped', async () => {
    const browser = await startBrowser(rig)
    rig.world.launches[0]?.exit(1)
    await browser.ended
    expect(browser.alive).toBe(false)
    await browser.stop()
    expect(rig.world.closed).toBe(1)
  })
})
