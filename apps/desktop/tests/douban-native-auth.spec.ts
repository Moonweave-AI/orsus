/** Native authorization can return only a callback observed by its own isolated first-party window. */
import { EventEmitter } from 'node:events'
import type { BrowserWindowConstructorOptions } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DesktopDoubanNativeAuth } from '../src/douban-native-auth.ts'

const AUTHORIZE = 'https://www.douban.com/service/auth2/auth?client_id=045c09b3d67e222f0d141d1b837a668d&redirect_uri=https://test.douban.com/oauth-callback&response_type=code'
const CALLBACK = 'https://test.douban.com/oauth-callback?code=observed-native-code'
const native = vi.hoisted(() => ({ create: vi.fn<(options: BrowserWindowConstructorOptions) => object>(), partition: vi.fn() }))
vi.mock('electron', () => ({
  BrowserWindow: function (options: BrowserWindowConstructorOptions) { return native.create(options) },
  session: { fromPartition: native.partition },
}))

function makeSession() {
  return Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: vi.fn<(handler: (
      contents: unknown, permission: string, answer: (allowed: boolean) => void) => void) => void>(),
    setPermissionCheckHandler: vi.fn<(handler: () => boolean) => void>(),
    setDevicePermissionHandler: vi.fn<(handler: () => boolean) => void>(),
    webRequest: { onBeforeRequest: vi.fn<(handler: ((details: { resourceType: string; url: string },
      answer: (result: { cancel: boolean }) => void) => void) | null) => void>() },
    closeAllConnections: vi.fn(async () => {}), clearStorageData: vi.fn(async () => {}), clearAuthCache: vi.fn(async () => {}),
  })
}
function makeWindow() {
  let destroyed = false
  const window = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn<(handler: () => { action: string }) => void>() }),
    loadURL: vi.fn(async (_url: string) => {}), isDestroyed: () => destroyed,
    destroy: () => { if (!destroyed) { destroyed = true; window.emit('closed') } },
  })
  return window
}
let auth: DesktopDoubanNativeAuth
let browserSession: ReturnType<typeof makeSession>
let window: ReturnType<typeof makeWindow>
beforeEach(() => {
  vi.clearAllMocks()
  browserSession = makeSession(); window = makeWindow()
  native.partition.mockReturnValue(browserSession); native.create.mockReturnValue(window)
  auth = new DesktopDoubanNativeAuth(() => undefined)
})
afterEach(async () => { await auth.dispose() })

it('intercepts the exact main-frame callback before network access and returns it only after erasing the session', async () => {
  const pending = auth.authorize(AUTHORIZE, new AbortController().signal)
  expect(native.partition.mock.calls[0]?.[0]).toMatch(/^orsus-douban-auth-[a-f0-9-]+$/)
  expect(native.partition.mock.calls[0]?.[0]).not.toContain('persist:')
  expect(native.create.mock.calls[0]?.[0].webPreferences).toMatchObject({ session: browserSession,
    nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, devTools: false })
  expect(native.create.mock.calls[0]?.[0].webPreferences?.preload).toBeUndefined()
  expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(AUTHORIZE)
  const request = browserSession.webRequest.onBeforeRequest.mock.calls[0]?.[0]
  if (!request) throw new Error('Missing native authorization request guard')
  const answer = vi.fn()
  request({ resourceType: 'mainFrame', url: CALLBACK }, answer)
  expect(answer).toHaveBeenCalledExactlyOnceWith({ cancel: true })
  await expect(pending).resolves.toBe(CALLBACK)
  expect(window.isDestroyed()).toBe(true)
  expect(browserSession.closeAllConnections).toHaveBeenCalledOnce()
  expect(browserSession.clearStorageData).toHaveBeenCalledOnce()
  expect(browserSession.clearAuthCache).toHaveBeenCalledOnce()
  expect(browserSession.webRequest.onBeforeRequest).toHaveBeenLastCalledWith(null)
})

it.each(['will-navigate', 'will-redirect'])('observes the native %s callback and blocks its document load', async (eventName) => {
  const pending = auth.authorize(AUTHORIZE, new AbortController().signal)
  const event = { preventDefault: vi.fn() }
  window.webContents.emit(eventName, event, CALLBACK, false, true)
  await expect(pending).resolves.toBe(CALLBACK)
  expect(event.preventDefault).toHaveBeenCalledOnce()
})

it.each([
  'https://test.douban.com.evil.example/oauth-callback?code=bad',
  'https://test.douban.com/oauth-callback/extra?code=bad',
  'https://user:secret@test.douban.com/oauth-callback?code=bad',
  'https://test.douban.com/oauth-callback?code=first&code=second',
  'https://test.douban.com/oauth-callback?code=bad&error=denied',
  'https://test.douban.com/oauth-callback?code=bad#fragment',
  'douban:///callback?code=bad', 'file:///private/secret',
])('refuses an untrusted or malformed callback without returning its value: %s', async (url) => {
  const pending = auth.authorize(AUTHORIZE, new AbortController().signal)
  window.webContents.emit('will-redirect', { preventDefault: vi.fn() }, url, false, true)
  await expect(pending).resolves.toBeNull()
})

it('keeps legitimate login documents open and never accepts a child-frame callback as account authorization', async () => {
  const pending = auth.authorize(AUTHORIZE, new AbortController().signal)
  const event = { preventDefault: vi.fn() }
  window.webContents.emit('will-redirect', event, 'https://accounts.douban.com/passport/login?redir=provider', false, true)
  expect(event.preventDefault).not.toHaveBeenCalled()
  window.webContents.emit('will-redirect', event, CALLBACK, false, false)
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(window.isDestroyed()).toBe(false)
  expect(window.webContents.setWindowOpenHandler.mock.calls[0]?.[0]()).toEqual({ action: 'deny' })
  const answer = vi.fn()
  browserSession.setPermissionRequestHandler.mock.calls[0]?.[0](null, 'camera', answer)
  expect(answer).toHaveBeenCalledWith(false)
  expect(browserSession.setPermissionCheckHandler.mock.calls[0]?.[0]()).toBe(false)
  const download = { preventDefault: vi.fn() }
  browserSession.emit('will-download', download)
  expect(download.preventDefault).toHaveBeenCalledOnce()
  window.destroy()
  await expect(pending).resolves.toBeNull()
})

it('does not allocate a session for another client, callback override, or pre-cancelled request', async () => {
  for (const url of [AUTHORIZE + '&extra=value', AUTHORIZE.replace('045c09b3', '045c09b4'),
    AUTHORIZE.replace('https://test.douban.com/oauth-callback', 'https://attacker.example/callback')]) {
    await expect(auth.authorize(url, new AbortController().signal)).resolves.toBeNull()
  }
  expect(() => auth.authorize(AUTHORIZE, AbortSignal.abort())).toThrow()
  expect(native.create).not.toHaveBeenCalled()
  expect(native.partition).not.toHaveBeenCalled()
})

it('awaits cancellation cleanup, refuses work after disposal, and creates fresh sessions for independent attempts', async () => {
  const closed = Promise.withResolvers<undefined>()
  browserSession.closeAllConnections.mockReturnValueOnce(closed.promise)
  const controller = new AbortController()
  const pending = auth.authorize(AUTHORIZE, controller.signal)
  const rejected = expect(pending).rejects.toThrow()
  controller.abort()
  const disposal = auth.dispose()
  expect(window.isDestroyed()).toBe(true)
  expect(browserSession.clearStorageData).not.toHaveBeenCalled()
  closed.resolve(undefined)
  await rejected
  await disposal
  await expect(auth.authorize(AUTHORIZE, new AbortController().signal)).resolves.toBeNull()
  const fresh = new DesktopDoubanNativeAuth(() => undefined)
  window = makeWindow(); native.create.mockReturnValue(window)
  const retry = fresh.authorize(AUTHORIZE, new AbortController().signal)
  expect(native.partition.mock.calls[1]?.[0]).not.toBe(native.partition.mock.calls[0]?.[0])
  window.destroy()
  await expect(retry).resolves.toBeNull()
  await fresh.dispose()
})

it('erases an allocated session when window creation or permission setup fails', async () => {
  native.create.mockImplementationOnce(() => { throw new Error('Window allocation failed') })
  await expect(auth.authorize(AUTHORIZE, new AbortController().signal)).rejects.toThrow('Window allocation failed')
  expect(browserSession.closeAllConnections).toHaveBeenCalledOnce()
  expect(browserSession.clearStorageData).toHaveBeenCalledOnce()
  browserSession = makeSession(); native.partition.mockReturnValue(browserSession)
  browserSession.setPermissionRequestHandler.mockImplementationOnce(() => { throw new Error('Session setup failed') })
  await expect(auth.authorize(AUTHORIZE, new AbortController().signal)).rejects.toThrow('Session setup failed')
  expect(window.isDestroyed()).toBe(true)
  expect(browserSession.clearAuthCache).toHaveBeenCalledOnce()
})

it('discards a callback when its Host attempt is cancelled while session cleanup is pending', async () => {
  const closed = Promise.withResolvers<undefined>()
  browserSession.closeAllConnections.mockReturnValueOnce(closed.promise)
  const controller = new AbortController()
  const pending = auth.authorize(AUTHORIZE, controller.signal)
  const rejected = expect(pending).rejects.toThrow()
  window.webContents.emit('will-redirect', { preventDefault: vi.fn() }, CALLBACK, false, true)
  await vi.waitFor(() => { expect(browserSession.closeAllConnections).toHaveBeenCalledOnce() })
  controller.abort()
  closed.resolve(undefined)
  await rejected
  expect(browserSession.clearAuthCache).toHaveBeenCalledOnce()
})
