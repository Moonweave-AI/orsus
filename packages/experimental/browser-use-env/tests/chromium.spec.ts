/** Starting, probing, calling, and stopping one environment browser. */
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withClearServerNames } from '@moonweaveai/orsus-experimental-environment'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { BrowserEnvironmentError } from '../src/errors.ts'
import {
  chromiumArgv,
  cleanStaleSingletonLocks,
  EnvironmentBrowser,
  hostChromiumCandidates,
  isHeadlessShellExecutable,
  resolveChromiumCommand,
  resolvePathChromium,
  resolvePlaywrightChromium,
  type BrowserWorld,
} from '../src/chromium.ts'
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
      'fake-chromium', '--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${rig.config.cdpPort}`, `--user-data-dir=${rig.config.profileDir}`,
      '--no-first-run', '--no-default-browser-check', '--headless=new', '--no-sandbox', 'about:blank',
    ])
    expect(launch?.command).toEqual(withClearServerNames(launch?.argv ?? []))
    expect(launch?.env).toEqual({ XDG_CONFIG_HOME: `${rig.config.profileDir}/xdg-config`, XDG_CACHE_HOME: `${rig.config.profileDir}/xdg-cache` })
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

describe('Chromium cross-platform discovery, headless-shell flags, and SingletonLock isolation', () => {
  it('sorts full Playwright chromium-* directories ahead of chromium_headless_shell-* and prefers newer revisions', () => {
    const root = '/cache/ms-playwright'
    const existing = new Set([
      root,
      `${root}/chromium_headless_shell-1300/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
      `${root}/chromium-999/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
      `${root}/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
    ])
    const resolved = resolvePlaywrightChromium({
      platform: 'darwin',
      env: { PLAYWRIGHT_BROWSERS_PATH: root },
      homeDir: '/Users/tester',
      existsSync: path => existing.has(path),
      readdirSync: () => ['chromium_headless_shell-1300', 'chromium-999', 'chromium-1228', 'ffmpeg-1011'],
    })
    expect(resolved).toBe(`${root}/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`)

    // Falls back cleanly to chrome-headless-shell when only chromium_headless_shell-* is installed.
    const headlessOnly = new Set([
      root,
      `${root}/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
    ])
    expect(resolvePlaywrightChromium({
      platform: 'darwin',
      env: { PLAYWRIGHT_BROWSERS_PATH: root },
      homeDir: '/Users/tester',
      existsSync: path => headlessOnly.has(path),
      readdirSync: () => ['chromium_headless_shell-1228'],
    })).toBe(`${root}/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell`)
  })

  it('discovers macOS, Windows, Linux system browsers and PATH binaries with full browsers ahead of headless-shell', () => {
    const macCandidates = hostChromiumCandidates({ platform: 'darwin', homeDir: '/Users/alice', env: {} })
    expect(macCandidates).toContain('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    expect(macCandidates).toContain('/Applications/Arc.app/Contents/MacOS/Arc')
    expect(macCandidates).toContain('/Users/alice/Applications/Brave Browser.app/Contents/MacOS/Brave Browser')

    const winCandidates = hostChromiumCandidates({
      platform: 'win32',
      homeDir: 'C:\\Users\\alice',
      env: {
        PROGRAMFILES: 'C:\\Program Files',
        'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
        LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
      },
    })
    expect(winCandidates).toContain('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    expect(winCandidates).toContain('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
    expect(winCandidates).toContain('C:\\Users\\alice\\AppData\\Local\\Chromium\\Application\\chrome.exe')

    const linuxCandidates = hostChromiumCandidates({ platform: 'linux', homeDir: '/home/alice', env: {} })
    expect(linuxCandidates).toEqual(expect.arrayContaining([
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
      '/snap/bin/chromium',
    ]))

    const pathFiles = new Set(['/first/chrome-headless-shell', '/second/chromium'])
    expect(resolvePathChromium({
      platform: 'linux',
      env: { PATH: '/first:/second' },
      existsSync: path => pathFiles.has(path),
    })).toBe('/second/chromium')

    const winFiles = new Set(['C:\\Tools\\msedge.exe'])
    expect(resolveChromiumCommand(
      { chromiumCommand: 'chromium' },
      true,
      {
        platform: 'win32',
        homeDir: 'C:\\Users\\alice',
        env: { PATH: '"C:\\Tools";C:\\Other' },
        existsSync: path => winFiles.has(path),
        readdirSync: () => [],
      },
    )).toBe('C:\\Tools\\msedge.exe')
  })

  it('builds compatible CDP argv without --headless=new or GUI-only flags for chrome-headless-shell', () => {
    expect(isHeadlessShellExecutable('/cache/chrome-headless-shell-mac-arm64/chrome-headless-shell')).toBe(true)
    expect(isHeadlessShellExecutable('C:\\pw\\chrome-headless-shell-win64\\chrome-headless-shell.exe')).toBe(true)
    expect(isHeadlessShellExecutable('/cache/chrome-linux/headless_shell')).toBe(true)
    expect(isHeadlessShellExecutable('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')).toBe(false)

    const shellArgv = chromiumArgv(
      { chromiumCommand: 'chromium', display: undefined, chromiumSandbox: false },
      '/tmp/profile',
      9333,
      true,
      '/cache/chrome-headless-shell',
    )
    expect(shellArgv).toEqual([
      '/cache/chrome-headless-shell',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=9333',
      '--user-data-dir=/tmp/profile',
      '--no-first-run',
      '--disable-gpu',
      '--window-size=1280,900',
      '--no-sandbox',
      'about:blank',
    ])
    expect(shellArgv).not.toContain('--headless=new')
    expect(shellArgv).not.toContain('--disable-save-password-bubble')
    expect(shellArgv).not.toContain('--no-default-browser-check')
  })

  it('omits hardcoded proxy flags from isolated environment argv so container env and SSH hosts govern routing', () => {
    const isolatedChromium = chromiumArgv(
      { chromiumCommand: 'chromium', display: ':99', chromiumSandbox: false },
      '/workspace/.chromium-profile',
      9222,
      false,
      'chromium',
    )
    expect(isolatedChromium).toEqual([
      'chromium',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=9222',
      '--user-data-dir=/workspace/.chromium-profile',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      'about:blank',
    ])
    const isolatedShell = chromiumArgv(
      { chromiumCommand: 'chromium', display: undefined, chromiumSandbox: false },
      '/workspace/.chromium-profile',
      9222,
      false,
      '/cache/chrome-headless-shell',
    )
    expect(isolatedShell).toEqual([
      '/cache/chrome-headless-shell',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=9222',
      '--user-data-dir=/workspace/.chromium-profile',
      '--no-first-run',
      '--disable-gpu',
      '--window-size=1280,900',
      '--no-sandbox',
      'about:blank',
    ])
  })

  it('removes stale SingletonLock artifacts from dead PIDs and preserves locks owned by live PIDs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-singleton-lock-'))
    try {
      const deadDir = join(dir, 'dead')
      await mkdir(deadDir, { recursive: true })
      await symlink('macbook.local-999999', join(deadDir, 'SingletonLock'))
      await writeFile(join(deadDir, 'SingletonSocket'), 'stale')
      await writeFile(join(deadDir, 'SingletonCookie'), 'stale')

      expect(cleanStaleSingletonLocks(deadDir, () => false)).toBe(true)
      await expect(lstat(join(deadDir, 'SingletonLock'))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(lstat(join(deadDir, 'SingletonSocket'))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(lstat(join(deadDir, 'SingletonCookie'))).rejects.toMatchObject({ code: 'ENOENT' })

      const liveDir = join(dir, 'live')
      await mkdir(liveDir, { recursive: true })
      await symlink(`macbook.local-${process.pid}`, join(liveDir, 'SingletonLock'))
      expect(cleanStaleSingletonLocks(liveDir, pid => pid === process.pid)).toBe(false)
      expect((await lstat(join(liveDir, 'SingletonLock'))).isSymbolicLink()).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('isolates Host profile dirs when SingletonLock is held by a live PID and retries transient Host bind/lock exits', async () => {
    const rig = await createRig()
    const tempDir = await mkdtemp(join(tmpdir(), 'orsus-host-profile-'))
    try {
      const lockedProfile = join(tempDir, 'locked-profile')
      await mkdir(lockedProfile, { recursive: true })
      await symlink(`localhost-${process.pid}`, join(lockedProfile, 'SingletonLock'))

      const hostWorld = { ...rig.world.world, hostWorld: true }
      const browser = await EnvironmentBrowser.start(
        hostWorld,
        rig.config,
        (await import('@moonweaveai/orsus-util-time')).systemClock,
        new AbortController().signal,
        { profileDir: lockedProfile, cdpPort: rig.browser.port },
      )
      expect(browser.profileDir).not.toBe(lockedProfile)
      expect(browser.profileDir).toContain(`${lockedProfile}-session-`)
      const ephemeralDir = browser.profileDir
      await browser.stop()
      await expect(lstat(ephemeralDir)).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await lstat(join(lockedProfile, 'SingletonLock'))).isSymbolicLink()).toBe(true)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
      await rig.dispose()
    }
  })

  it('retries Host startup with a fresh ephemeral port and isolated profile when Chromium exits with code 21 or EADDRINUSE', async () => {
    const { PassThrough } = await import('node:stream')
    const { createServer: createHttp } = await import('node:http')
    const { systemClock } = await import('@moonweaveai/orsus-util-time')
    const tempDir = await mkdtemp(join(tmpdir(), 'orsus-host-retry-'))
    const servers: Array<ReturnType<typeof createHttp>> = []
    const spawnedPorts: number[] = []
    const spawnedProfiles: string[] = []
    let attempt = 0

    try {
      const closeWorld = vi.fn(async () => {})
      const world: BrowserWorld = {
        workspace: tempDir,
        hostWorld: true,
        close: closeWorld,
        subprocess: {
          spawn: (spec: SubprocessSpawnSpec): SubprocessHandle => {
            attempt += 1
            const portArg = spec.argv.find(arg => arg.startsWith('--remote-debugging-port=')) ?? ''
            const port = Number.parseInt(portArg.split('=')[1] ?? '0', 10)
            const profileArg = spec.argv.find(arg => arg.startsWith('--user-data-dir=')) ?? ''
            const profile = profileArg.slice('--user-data-dir='.length)
            spawnedPorts.push(port)
            spawnedProfiles.push(profile)

            const stderr = new PassThrough()
            const stdout = new PassThrough()
            const stdin = new PassThrough()
            const done = Promise.withResolvers<{ exitCode: number | null; signal: NodeJS.Signals | null }>()
            let exited = false
            const finish = (exitCode: number): void => {
              if (exited) return
              exited = true
              done.resolve({ exitCode, signal: null })
            }

            if (attempt === 1) {
              queueMicrotask(() => {
                stderr.write('Failed to create SingletonLock: exit 21\n')
                finish(21)
              })
            } else {
              const cdpServer = createHttp((_req, res) => {
                res.writeHead(200, { 'content-type': 'application/json' })
                res.end(JSON.stringify({
                  Browser: 'RetryChrome/1.0',
                  webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/retry`,
                }))
              })
              servers.push(cdpServer)
              cdpServer.listen(port, '127.0.0.1')
            }

            return {
              stdin,
              stdout,
              stderr,
              control: undefined,
              collected: {},
              done: done.promise,
              terminate: () => { finish(0) },
              waitForExit: async () => true,
            }
          },
        } as BrowserWorld['subprocess'],
      }
      const config = (await import('../src/config.ts')).Config({
        chromiumCommand: 'fake-chromium',
        pollIntervalMs: 10,
        startTimeoutMs: 2000,
        stopGraceMs: 100,
      })
      const baseProfile = join(tempDir, 'base-profile')
      const browser = await EnvironmentBrowser.start(
        world,
        config,
        systemClock,
        new AbortController().signal,
        { profileDir: baseProfile },
      )
      expect(attempt).toBe(2)
      expect(spawnedPorts).toHaveLength(2)
      expect(spawnedPorts[0]).toBeGreaterThan(0)
      expect(spawnedPorts[1]).toBeGreaterThan(0)
      expect(spawnedProfiles[0]).toBe(baseProfile)
      expect(spawnedProfiles[1]).toContain(`${baseProfile}-session-`)
      expect(browser.version.Browser).toBe('RetryChrome/1.0')
      await browser.stop()
      expect(closeWorld).toHaveBeenCalledTimes(1)
    } finally {
      for (const srv of servers) {
        srv.closeAllConnections()
        await new Promise<void>((resolve) => { srv.close(() => { resolve() }) })
      }
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
