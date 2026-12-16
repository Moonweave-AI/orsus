import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MACOS_PERMISSION_SETTINGS_URLS,
  ScreenPermissionsPoller,
  createMacOSNativeHelperPermissionProbe,
  invokeMacOSNativePermissionCheck,
  openScreenPermissionSettings,
  probeScreenPermissions,
  promptScreenPermission,
  resolveLinuxSessionType,
  resolveMacOSNativeHelperPath,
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
      getMediaAccessStatus: () => 'denied',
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

  it('reports Windows not-required ("nothing to grant") with optional UIPI target-elevation status', async () => {
    const openExternal = vi.fn(async () => {})
    const report = await probeScreenPermissions({
      platform: 'win32',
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
        { kind: 'microphone', status: 'not-required', required: false },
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
      env: { ORSUS_CUA_NATIVE_HELPER_PATH: '/custom/dsh-cua-native' },
      checkExecutable: async candidate => candidate === '/custom/dsh-cua-native',
    })
    expect(resolved).toBe('/custom/dsh-cua-native')

    const missing = await resolveMacOSNativeHelperPath({
      arch: 'arm64',
      env: {},
      checkExecutable: async () => false,
    })
    expect(missing).toBeUndefined()

    // Mocked JSONL native helper responds to checkScreenPermissions with live boolean flags.
    const written: string[] = []
    const kill = vi.fn(() => true)
    const snapshot = await invokeMacOSNativePermissionCheck('/custom/dsh-cua-native', {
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

    // Wiring live probeNativeHelper reflects real Input Monitoring and elevates Screen Recording/Accessibility status.
    const mac = createMacPreferences({
      getMediaAccessStatus: mediaType => mediaType === 'screen' ? 'unknown' : 'granted',
      isTrustedAccessibilityClient: () => false,
    })
    const liveReport = await probeScreenPermissions({
      platform: 'darwin',
      systemPreferences: mac.preferences,
      probeNativeHelper: async () => snapshot,
    })
    expect(liveReport).toMatchObject({
      platform: 'darwin',
      status: 'ready',
      permissions: [
        { kind: 'screen-recording', status: 'granted', required: true },
        { kind: 'accessibility', status: 'granted', required: true },
        { kind: 'input-monitoring', status: 'granted', required: false },
        { kind: 'microphone', status: 'granted', required: false },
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
