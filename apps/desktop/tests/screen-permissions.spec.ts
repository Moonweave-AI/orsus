import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MACOS_PERMISSION_SETTINGS_URLS,
  ScreenPermissionsPoller,
  SharedScreenPermissionProbe,
  createMacOSNativeHelperPermissionProbe,
  createMacOSPermissionIdentity,
  invokeMacOSNativePermissionCheck,
  openScreenPermissionSettings,
  probeScreenPermissions,
  promptScreenPermission,
  resolveAppBundlePath,
  resolveLinuxSessionType,
  resolveMacOSNativeHelperPath,
  revealAppBundle,
  screenPermissionSettingsUrl,
  type MacOSScreenSystemPreferences,
  type NativePermissionHelperProcess,
} from '../src/screen-permissions.ts'

afterEach(() => {
  vi.useRealTimers()
})

vi.mock('electron', () => ({ shell: {}, systemPreferences: {} }))

function createMacPreferences(overrides: Partial<MacOSScreenSystemPreferences> = {}) {
  const getMediaAccessStatus = vi.fn(
    (mediaType: 'screen' | 'microphone') => overrides.getMediaAccessStatus?.(mediaType) ?? 'granted',
  )
  const askForMediaAccess = vi.fn(
    async (mediaType: 'microphone') => overrides.askForMediaAccess?.(mediaType) ?? true,
  )
  const isTrustedAccessibilityClient = vi.fn(
    (prompt: boolean) => overrides.isTrustedAccessibilityClient?.(prompt) ?? true,
  )
  const preferences: MacOSScreenSystemPreferences = {
    getMediaAccessStatus,
    askForMediaAccess,
    isTrustedAccessibilityClient,
  }
  return { preferences, getMediaAccessStatus, askForMediaAccess, isTrustedAccessibilityClient }
}

describe('screen permissions', () => {
  it('probes macOS Screen Recording, Accessibility, Input Monitoring, and Microphone without prompting', async () => {
    const mac = createMacPreferences({
      getMediaAccessStatus: mediaType => mediaType === 'screen' ? 'denied' : 'not-determined',
      isTrustedAccessibilityClient: () => false,
    })

    const report = await probeScreenPermissions({
      platform: 'darwin',
      systemPreferences: mac.preferences,
      probeInputMonitoring: async () => 'granted' as const,
    })

    expect(mac.isTrustedAccessibilityClient).toHaveBeenCalledExactlyOnceWith(false)
    expect(mac.askForMediaAccess).not.toHaveBeenCalled()
    expect(report).toEqual({
      platform: 'darwin',
      status: 'missing-permissions',
      permissions: [
        {
          kind: 'screen-recording',
          status: 'denied',
          required: true,
          settingsUrl: MACOS_PERMISSION_SETTINGS_URLS['screen-recording'],
        },
        {
          kind: 'accessibility',
          status: 'denied',
          required: true,
          settingsUrl: MACOS_PERMISSION_SETTINGS_URLS.accessibility,
        },
        {
          kind: 'input-monitoring',
          status: 'granted',
          required: false,
          settingsUrl: MACOS_PERMISSION_SETTINGS_URLS['input-monitoring'],
        },
        {
          kind: 'microphone',
          status: 'not-determined',
          required: false,
          settingsUrl: MACOS_PERMISSION_SETTINGS_URLS.microphone,
        },
      ],
    })
  })

  it('reports macOS ready when required permissions are granted and defaults Input Monitoring when helper is absent', async () => {
    const mac = createMacPreferences()
    const report = await probeScreenPermissions({
      platform: 'darwin',
      systemPreferences: mac.preferences,
    })

    expect(report.platform).toBe('darwin')
    expect(report.status).toBe('ready')
    const inputMonitoring = report.permissions.find(entry => entry.kind === 'input-monitoring')
    expect(inputMonitoring).toEqual({
      kind: 'input-monitoring',
      status: 'unknown',
      required: false,
      settingsUrl: MACOS_PERMISSION_SETTINGS_URLS['input-monitoring'],
      detail: 'native helper probe unavailable',
    })
  })

  it('opens macOS Privacy deep links and prompts Accessibility/Microphone cleanly', async () => {
    const openExternal = vi.fn(async () => {})
    const mac = createMacPreferences({
      getMediaAccessStatus: () => 'denied' as const,
      isTrustedAccessibilityClient: () => true,
      askForMediaAccess: async () => true,
    })

    expect(await openScreenPermissionSettings('screen-recording', { platform: 'darwin', openExternal })).toBe(true)
    expect(openExternal).toHaveBeenLastCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    )

    expect(await openScreenPermissionSettings('accessibility', { platform: 'darwin', openExternal })).toBe(true)
    expect(openExternal).toHaveBeenLastCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    )

    expect(await promptScreenPermission('accessibility', { platform: 'darwin', systemPreferences: mac.preferences })).toEqual({
      status: 'granted',
      openedSettings: false,
    })
    expect(mac.isTrustedAccessibilityClient).toHaveBeenCalledWith(true)

    expect(await promptScreenPermission('microphone', { platform: 'darwin', systemPreferences: mac.preferences })).toEqual({
      status: 'granted',
      openedSettings: false,
    })
    expect(mac.askForMediaAccess).toHaveBeenCalledWith('microphone')

    expect(await promptScreenPermission('screen-recording', {
      platform: 'darwin',
      systemPreferences: mac.preferences,
      openExternal,
    })).toEqual({
      status: 'denied',
      openedSettings: true,
    })
  })

  it('reports Windows real microphone privacy status, ms-settings deep link, and optional UIPI target-elevation status', async () => {
    const openExternal = vi.fn(async () => {})
    const report = await probeScreenPermissions({
      platform: 'win32',
      systemPreferences: {
        getMediaAccessStatus: () => 'granted' as const,
      },
      detectWindowsElevation: {
        detect: () => ({
          processElevated: false,
          targetElevated: true,
          uipiBlocked: true,
          notice: 'Target window is elevated; take over manually for this step.',
        }),
      },
    })

    expect(report).toEqual({
      platform: 'win32',
      status: 'not-required',
      message: 'nothing to grant',
      permissions: [
        { kind: 'screen-recording', status: 'not-required', required: false },
        { kind: 'accessibility', status: 'not-required', required: false },
        { kind: 'input-monitoring', status: 'not-required', required: false },
        {
          kind: 'microphone',
          status: 'granted',
          required: false,
          settingsUrl: 'ms-settings:privacy-microphone',
        },
      ],
      elevation: {
        processElevated: false,
        targetElevated: true,
        uipiBlocked: true,
        notice: 'Target window is elevated; take over manually for this step.',
      },
    })
    expect(screenPermissionSettingsUrl('screen-recording', 'win32')).toBeUndefined()
    expect(await openScreenPermissionSettings('screen-recording', { platform: 'win32', openExternal })).toBe(false)
    expect(openExternal).not.toHaveBeenCalled()

    // Denied Windows microphone privacy reports denied status with ms-settings:privacy-microphone and opens Settings.
    const deniedReport = await probeScreenPermissions({
      platform: 'win32',
      systemPreferences: {
        getMediaAccessStatus: () => 'denied' as const,
      },
    })
    expect(deniedReport.permissions.find(entry => entry.kind === 'microphone')).toEqual({
      kind: 'microphone',
      status: 'denied',
      required: false,
      settingsUrl: 'ms-settings:privacy-microphone',
    })
    expect(screenPermissionSettingsUrl('microphone', 'win32')).toBe('ms-settings:privacy-microphone')
    expect(await openScreenPermissionSettings('microphone', { platform: 'win32', openExternal })).toBe(true)
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('ms-settings:privacy-microphone')

    expect(await promptScreenPermission('microphone', {
      platform: 'win32',
      systemPreferences: { getMediaAccessStatus: () => 'denied' as const },
      openExternal,
    })).toEqual({
      status: 'denied',
      openedSettings: true,
    })
    expect(openExternal).toHaveBeenCalledTimes(2)
  })

  it('probes Linux X11, Wayland (with and without portals), and unknown session types', async () => {
    expect(resolveLinuxSessionType({ XDG_SESSION_TYPE: 'x11' })).toBe('x11')
    expect(resolveLinuxSessionType({ XDG_SESSION_TYPE: 'wayland' })).toBe('wayland')
    expect(resolveLinuxSessionType({ WAYLAND_DISPLAY: 'wayland-0' })).toBe('wayland')
    expect(resolveLinuxSessionType({ DISPLAY: ':0' })).toBe('x11')
    expect(resolveLinuxSessionType({})).toBe('unknown')

    const x11Report = await probeScreenPermissions({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'x11' },
      probeLinuxPortals: {
        probe: () => ({ globalShortcuts: false, screenCast: false, remoteDesktop: false }),
      },
    })
    expect(x11Report).toMatchObject({
      platform: 'linux',
      status: 'ready',
      sessionType: 'x11',
      portals: { globalShortcuts: false, screenCast: false, remoteDesktop: false },
    })

    const waylandDegraded = await probeScreenPermissions({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'wayland' },
      probeLinuxPortals: {
        probe: () => ({ globalShortcuts: true, screenCast: true, remoteDesktop: true }),
      },
    })
    expect(waylandDegraded).toMatchObject({
      platform: 'linux',
      status: 'degraded',
      sessionType: 'wayland',
      portals: { globalShortcuts: true, screenCast: true, remoteDesktop: true },
    })

    const waylandUnavailable = await probeScreenPermissions({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'wayland' },
      probeLinuxPortals: {
        probe: () => ({ globalShortcuts: true, screenCast: false, remoteDesktop: false }),
      },
    })
    expect(waylandUnavailable).toMatchObject({
      platform: 'linux',
      status: 'unavailable',
      sessionType: 'wayland',
    })

    const unknownReport = await probeScreenPermissions({
      platform: 'linux',
      env: {},
    })
    expect(unknownReport).toMatchObject({
      platform: 'linux',
      status: 'unavailable',
      sessionType: 'unknown',
    })
  })

  it('resolves and invokes the macOS native helper checkScreenPermissions RPC and falls back cleanly when absent', async () => {
    const resolved = await resolveMacOSNativeHelperPath({
      arch: 'arm64',
      env: { ORSUS_CUA_NATIVE_HELPER_PATH: '/custom/orsus-cua-native' },
      checkExecutable: async candidate => candidate === '/custom/orsus-cua-native',
    })
    expect(resolved).toBe('/custom/orsus-cua-native')

    const missing = await resolveMacOSNativeHelperPath({
      arch: 'arm64',
      env: {},
      checkExecutable: async () => false,
    })
    expect(missing).toBeUndefined()

    // Mocked JSONL native helper responds to checkScreenPermissions with live boolean flags.
    const written: string[] = []
    const kill = vi.fn(() => true)
    const snapshot = await invokeMacOSNativePermissionCheck('/custom/orsus-cua-native', {
      timeoutMs: 500,
      spawnProcess: (): NativePermissionHelperProcess => {
        const stdin = new PassThrough()
        const stdout = new PassThrough()
        const emitter = new EventEmitter()
        stdin.on('data', (chunk: Buffer) => {
          written.push(chunk.toString('utf8'))
          stdout.write(`${JSON.stringify({
            id: 'screen-permissions-check',
            result: {
              screenRecording: true,
              accessibility: true,
              listenEvent: true,
              sessionLocked: false,
            },
          })}\n`)
        })
        return Object.assign(emitter, {
          stdin,
          stdout,
          kill,
        })
      },
    })

    expect(JSON.parse(written.join(''))).toEqual({
      id: 'screen-permissions-check',
      method: 'checkScreenPermissions',
      params: {},
    })
    expect(snapshot).toEqual({
      screenRecording: true,
      accessibility: true,
      listenEvent: true,
      sessionLocked: false,
    })
    expect(kill).toHaveBeenCalled()

    // A positive helper result is a diagnostic only: the app's own denial decides status.
    const mac = createMacPreferences({
      getMediaAccessStatus: mediaType => mediaType === 'screen' ? 'denied' : 'granted',
      isTrustedAccessibilityClient: () => false,
    })
    const liveReport = await probeScreenPermissions({
      platform: 'darwin',
      systemPreferences: mac.preferences,
      probeNativeHelper: async () => snapshot,
    })
    expect(liveReport).toMatchObject({
      platform: 'darwin',
      status: 'missing-permissions',
      permissions: [
        { kind: 'screen-recording', status: 'denied', required: true, helperStatus: 'granted' },
        { kind: 'accessibility', status: 'denied', required: true, helperStatus: 'granted' },
        { kind: 'input-monitoring', status: 'granted', required: false },
        { kind: 'microphone', status: 'granted', required: false },
      ],
    })

    // The helper's refusal overrides the app's own yes: capture and input would fail.
    const refusedByHelper = await probeScreenPermissions({
      platform: 'darwin',
      systemPreferences: createMacPreferences({
        getMediaAccessStatus: () => 'granted' as const,
        isTrustedAccessibilityClient: () => true,
      }).preferences,
      probeNativeHelper: async () => ({ ...snapshot, screenRecording: false, accessibility: false }),
    })
    expect(refusedByHelper).toMatchObject({
      status: 'missing-permissions',
      permissions: [
        { kind: 'screen-recording', status: 'denied', helperStatus: 'denied' },
        { kind: 'accessibility', status: 'denied', helperStatus: 'denied' },
        {}, {},
      ],
    })

    // Missing helper binary degrades cleanly without throwing.
    const absentProbe = createMacOSNativeHelperPermissionProbe({
      arch: 'arm64',
      env: {},
      checkExecutable: async () => false,
    })
    expect(await absentProbe()).toBeUndefined()
  })

  it('marks a denied permission stale when an earlier build recorded a grant, and records the current build when granted', async () => {
    const recorded: Partial<Record<'accessibility' | 'screen-recording', string>> = { accessibility: 'old-build' }
    const recordGranted = vi.fn(async (kind: 'accessibility' | 'screen-recording', digest: string) => { recorded[kind] = digest })
    const identity = {
      appBundlePath: '/Applications/Orsus.app',
      currentDigest: async () => 'new-build',
      readLastGranted: async () => ({ ...recorded }),
      recordGranted,
    }
    const denied = createMacPreferences({
      getMediaAccessStatus: () => 'granted' as const,
      isTrustedAccessibilityClient: () => false,
    })
    const report = await probeScreenPermissions({ platform: 'darwin', systemPreferences: denied.preferences, identity })
    expect(report).toMatchObject({ appBundlePath: '/Applications/Orsus.app' })
    expect(report.permissions.find(entry => entry.kind === 'accessibility')).toMatchObject({ status: 'denied', stale: true })
    expect(report.permissions.find(entry => entry.kind === 'screen-recording')?.stale).toBeUndefined()
    expect(recordGranted).toHaveBeenCalledExactlyOnceWith('screen-recording', 'new-build')

    // Denied with no earlier recorded grant is not stale; granting records this build.
    delete recorded.accessibility
    const fresh = await probeScreenPermissions({ platform: 'darwin', systemPreferences: denied.preferences, identity })
    expect(fresh.permissions.find(entry => entry.kind === 'accessibility')?.stale).toBeUndefined()
    const granted = createMacPreferences()
    await probeScreenPermissions({ platform: 'darwin', systemPreferences: granted.preferences, identity })
    expect(recordGranted).toHaveBeenCalledWith('accessibility', 'new-build')
  })

  it('persists the code identity digest in userData and changes it when the executable changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orsus-perm-identity-'))
    try {
      const app = join(dir, 'Orsus.app', 'Contents', 'MacOS')
      await mkdir(app, { recursive: true })
      const exe = join(app, 'Orsus')
      await writeFile(exe, 'build-one')
      const userData = join(dir, 'userData')
      const first = createMacOSPermissionIdentity({ executablePath: exe, userDataPath: userData })
      expect(first.appBundlePath).toBe(join(dir, 'Orsus.app'))
      const digestOne = await first.currentDigest()
      await first.recordGranted('accessibility', digestOne)
      await writeFile(exe, 'build-two')
      const second = createMacOSPermissionIdentity({ executablePath: exe, userDataPath: userData })
      expect(await second.readLastGranted()).toEqual({ accessibility: digestOne })
      expect(await second.currentDigest()).not.toBe(digestOne)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('opens the exact Accessibility pane when the system prompt does not grant', async () => {
    const openExternal = vi.fn(async () => {})
    const denied = createMacPreferences({ isTrustedAccessibilityClient: () => false })
    expect(await promptScreenPermission('accessibility', {
      platform: 'darwin', systemPreferences: denied.preferences, openExternal,
    })).toEqual({ status: 'denied', openedSettings: true })
    expect(openExternal).toHaveBeenCalledWith(MACOS_PERMISSION_SETTINGS_URLS.accessibility)
  })

  it('resolves the running bundle from the executable path', () => {
    expect(resolveAppBundlePath('/Applications/Orsus.app/Contents/MacOS/Orsus')).toBe('/Applications/Orsus.app')
    expect(resolveAppBundlePath('/tmp/electron')).toBe('/tmp/electron')
  })

  it('shares one probe across concurrent and rapid callers and spawns the helper once', async () => {
    let now = 0
    const helper = vi.fn(async () => ({ screenRecording: true, accessibility: true, listenEvent: true, sessionLocked: false }))
    const mac = createMacPreferences()
    const shared = new SharedScreenPermissionProbe({
      probe: () => probeScreenPermissions({ platform: 'darwin', systemPreferences: mac.preferences, probeNativeHelper: helper }),
      ttlMs: 1000,
      now: () => now,
    })
    await Promise.all(Array.from({ length: 12 }, () => shared.get()))
    expect(helper).toHaveBeenCalledTimes(1)
    now = 400
    await Promise.all(Array.from({ length: 12 }, () => shared.get()))
    expect(helper).toHaveBeenCalledTimes(1)
    now = 1200
    await shared.get()
    expect(helper).toHaveBeenCalledTimes(2)
    // Forced calls: the first starts a probe; the others share one follow-up instead of one probe each.
    const forced = await Promise.all([shared.get({ force: true }), shared.get({ force: true }), shared.get({ force: true })])
    expect(forced).toHaveLength(3)
    expect(helper).toHaveBeenCalledTimes(4)
    shared.invalidate()
    await shared.get()
    expect(helper).toHaveBeenCalledTimes(5)
  })

  it('does not cache a failed probe', async () => {
    const probe = vi.fn()
      .mockRejectedValueOnce(new Error('probe failed'))
      .mockResolvedValue({ platform: 'unsupported', status: 'unavailable', message: 'x', permissions: [] })
    const shared = new SharedScreenPermissionProbe({ probe })
    await expect(shared.get()).rejects.toThrow('probe failed')
    await expect(shared.get()).resolves.toMatchObject({ platform: 'unsupported' })
    expect(probe).toHaveBeenCalledTimes(2)
    expect(() => new SharedScreenPermissionProbe({ probe, ttlMs: -1 })).toThrow('ttlMs')
  })

  it('reveals the exact bundle path', () => {
    const reveal = vi.fn()
    revealAppBundle('/Applications/Orsus.app', reveal)
    expect(reveal).toHaveBeenCalledExactlyOnceWith('/Applications/Orsus.app')
  })

  it('ignores a late permission result and refreshes the reopened sheet without overlapping probes', async () => {
    vi.useFakeTimers()
    const pending = Promise.withResolvers<boolean>()
    const onChange = vi.fn()
    let calls = 0
    const probe = vi.fn(async () => {
      const granted = ++calls === 1 ? await pending.promise : true
      return { platform: 'darwin', status: granted ? 'ready' : 'missing-permissions', permissions: [] } as const
    })
    const poller = new ScreenPermissionsPoller({ probe, onChange })
    poller.start()
    poller.stop()
    poller.start()
    expect(probe).toHaveBeenCalledOnce()
    pending.resolve(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange).toHaveBeenCalledWith({ platform: 'darwin', status: 'ready', permissions: [] })
    poller.dispose()
  })

  it('polls live permission changes while visible, deduplicates identical reports, and stops cleanly', async () => {
    vi.useFakeTimers()
    let granted = false
    const reports: string[] = []
    const poller = new ScreenPermissionsPoller({
      intervalMs: 250,
      probe: async () => ({
        platform: 'darwin',
        status: granted ? 'ready' : 'missing-permissions',
        permissions: [
          { kind: 'screen-recording', status: granted ? 'granted' : 'denied', required: true },
        ],
      }),
      onChange: (report) => { reports.push(report.status) },
    })

    poller.start()
    await vi.waitFor(() => { expect(reports).toEqual(['missing-permissions']) })

    // Identical tick is deduplicated.
    await vi.advanceTimersByTimeAsync(250)
    expect(reports).toEqual(['missing-permissions'])

    // Transition emits immediately on next poll tick.
    granted = true
    await vi.advanceTimersByTimeAsync(250)
    expect(reports).toEqual(['missing-permissions', 'ready'])

    poller.dispose()
    expect(poller.isRunning).toBe(false)
    granted = false
    await vi.advanceTimersByTimeAsync(500)
    expect(reports).toEqual(['missing-permissions', 'ready'])
  })
})
