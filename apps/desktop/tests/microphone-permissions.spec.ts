/** Desktop media permissions exclude external pages, subframes and camera requests. */
import type { Session, WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { installMicrophonePermissions } from '../src/microphone-permissions.ts'

const access = vi.hoisted(() => ({ getMediaAccessStatus: vi.fn(() => 'granted'), askForMediaAccess: vi.fn(async () => true) }))
vi.mock('electron', () => ({ systemPreferences: access }))
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks() })
function fixture(platform: NodeJS.Platform = 'darwin') {
  vi.stubGlobal('process', { ...process, platform })
  const setPermissionCheckHandler = vi.fn<Session['setPermissionCheckHandler']>()
  const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
  const primary = {} as WebContents
  installMicrophonePermissions({ setPermissionCheckHandler, setPermissionRequestHandler }, () => primary)
  return { primary, check: setPermissionCheckHandler.mock.calls[0]![0]!, request: setPermissionRequestHandler.mock.calls[0]![0]! }
}
it('allows only audio checks from the owned primary application frame', () => {
  const f = fixture(), details = { isMainFrame: true, mediaType: 'audio' as const }
  expect(f.check(f.primary, 'media', 'orsus-app://app', details)).toBe(true)
  expect(f.check(null, 'media', 'orsus-app://app', details)).toBe(false)
  expect(f.check({} as WebContents, 'media', 'orsus-app://app', details)).toBe(false)
  expect(f.check(f.primary, 'media', 'https://example.com', details)).toBe(false)
  expect(f.check(f.primary, 'media', 'invalid', details)).toBe(false)
  expect(f.check(f.primary, 'media', 'orsus-app://app', { ...details, isMainFrame: false })).toBe(false)
  expect(f.check(f.primary, 'media', 'orsus-app://app', { ...details, mediaType: 'video' })).toBe(false)
  expect(f.check(f.primary, 'clipboard-sanitized-write', 'orsus-app://app', details)).toBe(true)
})
it.each(['not-determined', 'granted', 'denied', 'restricted', 'unknown'] as const)(
  'reports existing macOS microphone authorization for %s', (status) => {
    const f = fixture()
    access.getMediaAccessStatus.mockReturnValueOnce(status)
    expect(f.check(f.primary, 'media', 'orsus-app://app', { isMainFrame: true, mediaType: 'audio' })).toBe(status === 'granted')
    expect(access.getMediaAccessStatus).toHaveBeenCalledExactlyOnceWith('microphone')
    expect(access.askForMediaAccess).not.toHaveBeenCalled()
  },
)
it.each([true, false])('waits for the first macOS authorization decision: %s', async (allowed) => {
  const f = fixture(), decision = Promise.withResolvers<boolean>(), done = vi.fn()
  access.getMediaAccessStatus.mockReturnValue('not-determined')
  access.askForMediaAccess.mockReturnValueOnce(decision.promise)
  try {
    f.request(f.primary, 'media', done, { isMainFrame: true, requestingUrl: 'orsus-app://app/', mediaTypes: ['audio'] })
    expect(access.askForMediaAccess).toHaveBeenCalledExactlyOnceWith('microphone')
    expect(done).not.toHaveBeenCalled()
  } finally { decision.resolve(allowed); await decision.promise }
  expect(done).toHaveBeenCalledExactlyOnceWith(allowed)
})
it('requests macOS microphone access and reports operating-system rejection', async () => {
  const f = fixture(), done = vi.fn(), details = { isMainFrame: true, requestingUrl: 'orsus-app://app/', mediaTypes: ['audio'] }
  f.request(f.primary, 'media', done, details)
  await vi.waitFor(() => { expect(done).toHaveBeenLastCalledWith(true) })
  expect(access.askForMediaAccess).toHaveBeenCalledWith('microphone')
  access.askForMediaAccess.mockRejectedValueOnce(new Error('permission denied'))
  f.request(f.primary, 'media', done, details)
  await vi.waitFor(() => { expect(done).toHaveBeenLastCalledWith(false) })
  for (const denied of [{ ...details, mediaTypes: ['audio', 'video'] }, { ...details, mediaTypes: [] },
    { ...details, isMainFrame: false }, { isMainFrame: true, requestingUrl: 'orsus-app://app/' }]) {
    f.request(f.primary, 'media', done, denied); expect(done).toHaveBeenLastCalledWith(false)
  }
  f.request(f.primary, 'clipboard-sanitized-write', done, details)
  expect(done).toHaveBeenLastCalledWith(true)
})
it.each(['win32', 'linux'] as const)('leaves system authorization to Chromium on %s', (platform) => {
  const f = fixture(platform), done = vi.fn()
  expect(f.check(f.primary, 'media', 'orsus-app://app', { isMainFrame: true, mediaType: 'audio' })).toBe(true)
  f.request(f.primary, 'media', done, { isMainFrame: true, requestingUrl: 'orsus-app://app/', mediaTypes: ['audio'] })
  expect(done).toHaveBeenCalledWith(true)
  expect(access.askForMediaAccess).not.toHaveBeenCalled()
})
it.each(['darwin', 'win32'] as const)('allows audio for the screen bar page and nothing else on %s', async (platform) => {
  vi.stubGlobal('process', { ...process, platform })
  access.getMediaAccessStatus.mockReturnValue('granted')
  access.askForMediaAccess.mockResolvedValue(true)
  const setPermissionCheckHandler = vi.fn<Session['setPermissionCheckHandler']>()
  const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
  const makeContents = (url: string): WebContents =>
    Object.assign({} as WebContents, { mainFrame: { url } as WebContents['mainFrame'] })
  const primary = makeContents('orsus-app://app/index.html')
  let liveBar: WebContents | undefined = makeContents('orsus-app://screen-bar/index.html')
  installMicrophonePermissions({ setPermissionCheckHandler, setPermissionRequestHandler }, () => primary, () => liveBar)
  const check = setPermissionCheckHandler.mock.calls[0]![0]!
  const request = setPermissionRequestHandler.mock.calls[0]![0]!
  const audioCheck = { isMainFrame: true, mediaType: 'audio' as const }

  // Allowed: main frame audio on the screen-bar document.
  expect(check(liveBar, 'media', 'orsus-app://screen-bar', audioCheck)).toBe(true)
  expect(check(liveBar, 'media', 'orsus-app://screen-bar/index.html', audioCheck)).toBe(true)
  const allowedDone = vi.fn()
  request(liveBar, 'media', allowedDone, {
    isMainFrame: true,
    requestingUrl: 'orsus-app://screen-bar/index.html',
    mediaTypes: ['audio'],
  })
  await vi.waitFor(() => { expect(allowedDone).toHaveBeenCalledExactlyOnceWith(true) })

  // Denied: camera/video, subframes, other paths/hosts, non-media permissions, and stale/replaced bar WebContents.
  expect(check(liveBar, 'media', 'orsus-app://screen-bar', { isMainFrame: true, mediaType: 'video' })).toBe(false)
  expect(check(liveBar, 'media', 'orsus-app://screen-bar', { isMainFrame: false, mediaType: 'audio' })).toBe(false)
  expect(check(liveBar, 'media', 'orsus-app://screen-bar/other.html', audioCheck)).toBe(false)
  expect(check(liveBar, 'media', 'orsus-app://screen-overlay/index.html', audioCheck)).toBe(false)
  expect(check(liveBar, 'media', 'https://example.com', audioCheck)).toBe(false)
  expect(check(liveBar, 'geolocation', 'orsus-app://screen-bar', audioCheck)).toBe(false)
  expect(check(liveBar, 'notifications', 'orsus-app://screen-bar', audioCheck)).toBe(false)

  for (const deniedRequest of [
    { permission: 'media' as const, details: { isMainFrame: true, requestingUrl: 'orsus-app://screen-bar/index.html', mediaTypes: ['video' as const] } },
    { permission: 'media' as const, details: { isMainFrame: true, requestingUrl: 'orsus-app://screen-bar/index.html', mediaTypes: ['audio' as const, 'video' as const] } },
    { permission: 'media' as const, details: { isMainFrame: false, requestingUrl: 'orsus-app://screen-bar/index.html', mediaTypes: ['audio' as const] } },
    { permission: 'media' as const, details: { isMainFrame: true, requestingUrl: 'orsus-app://screen-bar/other.html', mediaTypes: ['audio' as const] } },
    { permission: 'media' as const, details: { isMainFrame: true, requestingUrl: 'orsus-app://screen-overlay/index.html', mediaTypes: ['audio' as const] } },
    { permission: 'geolocation' as const, details: { isMainFrame: true, requestingUrl: 'orsus-app://screen-bar/index.html' } },
  ]) {
    const done = vi.fn()
    request(liveBar, deniedRequest.permission, done, deniedRequest.details)
    expect(done).toHaveBeenCalledExactlyOnceWith(false)
  }

  // After a bar window crash/recreation replaces liveBar, the destroyed bar's WebContents is rejected and the new one works.
  const oldBar = liveBar
  liveBar = makeContents('orsus-app://screen-bar/index.html')
  expect(check(oldBar, 'media', 'orsus-app://screen-bar', audioCheck)).toBe(false)
  expect(check(liveBar, 'media', 'orsus-app://screen-bar', audioCheck)).toBe(true)
})
