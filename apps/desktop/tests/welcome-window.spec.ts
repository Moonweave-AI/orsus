import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import { needsWelcome, WELCOME_IPC } from '../src/welcome-api.ts'

const electron = vi.hoisted(() => ({
  create: vi.fn<(options: unknown) => ReturnType<typeof createWindow>>(),
  root: '/desktop-app',
  handlers: new Map<string, (event: unknown, value?: unknown, attributes?: unknown) => Promise<unknown>>(),
}))
vi.mock('electron', () => ({
  nativeTheme: { shouldUseDarkColors: false },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
  app: { getAppPath: () => electron.root },
  BrowserWindow: vi.fn(function (options: unknown) { return electron.create(options) }),
  ipcMain: {
    handle: (name: string, handler: (event: unknown, value?: unknown, attributes?: unknown) => Promise<unknown>) => {
      if (electron.handlers.has(name)) throw new Error(`duplicate IPC handler: ${name}`)
      electron.handlers.set(name, handler)
    },
    removeHandler: (name: string) => electron.handlers.delete(name),
  },
}))

const { openWelcomeWindow, welcomeWindowOptions } = await import('../src/welcome-window.ts')

function createWindow() {
  return {
    webContents: {
      mainFrame: {},
      setWindowOpenHandler: vi.fn<(handler: () => { action: string }) => void>(),
      on: vi.fn<(name: string, handler: (event: { preventDefault(): void }) => void) => void>(),
    },
    loadFile: vi.fn<(path: string) => Promise<undefined>>().mockResolvedValue(undefined),
    isDestroyed: vi.fn().mockReturnValue(false),
    isMinimized: () => false,
    isVisible: () => true,
    getBounds: () => ({ x: 0, y: 0, width: 960, height: 640 }),
    destroy: vi.fn(),
    show: vi.fn(),
    once: vi.fn<(name: string, callback: () => void) => void>(),
  }
}

beforeEach(() => { electron.create.mockReset(); electron.handlers.clear() })

const operations = {
  analyticsEnabled: async () => true,
  takeNotice: async () => undefined,
  startSignIn: async () => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out' as const, attempt: null }),
  register: async () => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out' as const, attempt: null }),
  signInWithPassword: async () => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out' as const, attempt: null }),
  requestPasswordReset: vi.fn(async () => 60), resetPassword: vi.fn(async () => undefined),
  startOAuth: async () => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out' as const, attempt: null }),
  cancelSignIn: async () => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out' as const, attempt: null }),
  copySignInLink: async () => undefined,
  reopenSignInLink: vi.fn(async () => undefined),
  readProfile: vi.fn(async () => ({ name: 'QA Name', picture: false })),
  readAccountPicture: vi.fn(async () => null),
  finishProfile: vi.fn(async () => undefined),
  listProviders: () => Promise.resolve([]),
  listModels: () => Promise.resolve([]),
  saveApiKey: () => Promise.resolve({ ok: true as const }),
  skip: () => Promise.resolve(),
}

describe('desktop welcome window', () => {
  it.each(['darwin', 'win32', 'linux'] as const)('opens a resizable, sandboxed %s welcome window', (platform) => {
    const options = welcomeWindowOptions(platform, resolveDesktopLocale('zh-CN'))
    expect(options).toMatchObject({
      width: 1120, height: 760, minWidth: 480, minHeight: 560, useContentSize: true, center: true, show: false,
      resizable: true, maximizable: false, fullscreenable: false,
      webPreferences: {
        nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
        additionalArguments: ['--orsus-welcome-locale=zh-CN'],
      },
    })
    expect(options.webPreferences?.preload).toMatch(/preload-welcome\.cjs$/u)
    if (platform === 'darwin') {
      expect(options.vibrancy).toBe('menu')
      expect(options.visualEffectState).toBe('active')
      expect(options.trafficLightPosition).toEqual({ x: 21, y: 21 })
    } else if (platform === 'win32') {
      expect(options.backgroundMaterial).toBe('acrylic')
      expect(options.titleBarOverlay).toMatchObject({ height: 42 })
    } else {
      expect(options.backgroundColor).toBe('#FFFFFF')
      expect(options.vibrancy).toBeUndefined()
      expect(options.backgroundMaterial).toBeUndefined()
    }
  })

  it('waits for its local document and blocks renderer navigation', async () => {
    const window = createWindow()
    const loaded = Promise.withResolvers<undefined>()
    window.loadFile.mockReturnValue(loaded.promise)
    electron.create.mockReturnValue(window)
    const opening = openWelcomeWindow(resolveDesktopLocale('en'), operations)
    expect(window.show).not.toHaveBeenCalled()
    expect(window.loadFile).toHaveBeenCalledWith(join(electron.root, 'renderer', 'welcome.html'))
    expect(window.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: 'deny' })
    const event = { preventDefault: vi.fn() }
    window.webContents.on.mock.calls[0]![1](event)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    loaded.resolve(undefined)
    expect(await opening).toBe(window)
    expect(window.show).toHaveBeenCalledOnce()
  })

  it('destroys a window whose document fails to load', async () => {
    const window = createWindow()
    window.loadFile.mockRejectedValue(new Error('missing welcome document'))
    electron.create.mockReturnValue(window)
    await expect(openWelcomeWindow(resolveDesktopLocale('en'), operations)).rejects.toThrow('missing welcome document')
    expect(window.destroy).toHaveBeenCalledOnce()
    expect(electron.handlers.size).toBe(0)
    expect(window.show).not.toHaveBeenCalled()
  })

  it('does not show a window closed while its document was loading', async () => {
    const window = createWindow()
    window.isDestroyed.mockReturnValue(true)
    electron.create.mockReturnValue(window)
    await openWelcomeWindow(resolveDesktopLocale('en'), operations)
    expect(window.show).not.toHaveBeenCalled()
    expect(window.destroy).not.toHaveBeenCalled()
  })

  it('accepts actions only from its own top frame and removes handlers on close', async () => {
    const window = createWindow()
    electron.create.mockReturnValue(window)
    const saveApiKey = vi.fn(operations.saveApiKey)
    const skip = vi.fn(operations.skip)
    const copySignInLink = vi.fn(operations.copySignInLink)
    const takeNotice = vi.fn(async () => 'session-expired' as const)
    await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, saveApiKey, skip, copySignInLink, takeNotice })
    const own = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    const take = electron.handlers.get(WELCOME_IPC.takeNotice)!
    await expect(take({ ...own, senderFrame: {} })).rejects.toThrow('unowned frame')
    expect(takeNotice).not.toHaveBeenCalled()
    expect(await take(own)).toBe('session-expired')
    expect(takeNotice).toHaveBeenCalledOnce()
    const save = electron.handlers.get(WELCOME_IPC.saveApiKey)!
    await expect(save({ sender: {}, senderFrame: {} }, 'sk-test')).rejects.toThrow('unowned frame')
    await expect(save({ ...own, senderFrame: {} }, 'sk-test')).rejects.toThrow('unowned frame')
    expect(await save(own, 'deepseek', 'bad key')).toEqual({ ok: false })
    expect(saveApiKey).not.toHaveBeenCalled()
    expect(await save(own, 'deepseek', 'sk-test')).toEqual({ ok: true })
    await electron.handlers.get(WELCOME_IPC.skip)!(own)
    expect(skip).toHaveBeenCalledOnce()
    const copy = electron.handlers.get(WELCOME_IPC.copyLink)!
    await expect(copy({ ...own, senderFrame: {} }, 'attempt')).rejects.toThrow('unowned frame')
    await expect(copy(own, 42)).rejects.toThrow('invalid attempt')
    await copy(own, 'attempt')
    expect(copySignInLink).toHaveBeenCalledExactlyOnceWith('attempt')
    window.once.mock.calls[0]![1]()
    expect(electron.handlers.size).toBe(0)
  })

  it('fences password recovery to the owning frame and forwards only confirmed results', async () => {
    const window = createWindow()
    electron.create.mockReturnValue(window)
    const requestPasswordReset = vi.fn(async (_email: string) => 45)
    const resetPassword = vi.fn(async (_token: string, _password: string) => undefined)
    await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, requestPasswordReset, resetPassword })
    const own = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    const request = electron.handlers.get(WELCOME_IPC.requestReset)!
    const reset = electron.handlers.get(WELCOME_IPC.resetPassword)!
    await expect(request({ ...own, senderFrame: {} }, 'reader@example.com')).rejects.toThrow('unowned frame')
    await expect(reset(own, 42, 'replacement')).rejects.toThrow('invalid password reset')
    expect(requestPasswordReset).not.toHaveBeenCalled()
    expect(resetPassword).not.toHaveBeenCalled()
    await expect(request(own, 'reader@example.com')).resolves.toBe(45)
    await reset(own, 'test-reset-code', 'replacement')
    expect(requestPasswordReset).toHaveBeenCalledExactlyOnceWith('reader@example.com')
    expect(resetPassword).toHaveBeenCalledExactlyOnceWith('test-reset-code', 'replacement')
  })

  it('does not show a superseded window when its delayed document finishes loading', async () => {
    const previous = createWindow()
    const current = createWindow()
    const loaded = Promise.withResolvers<undefined>()
    previous.loadFile.mockReturnValue(loaded.promise)
    electron.create.mockReturnValueOnce(previous).mockReturnValueOnce(current)
    const opening = openWelcomeWindow(resolveDesktopLocale('en'), operations)
    await openWelcomeWindow(resolveDesktopLocale('en'), operations)
    loaded.resolve(undefined)
    await opening
    expect(previous.show).not.toHaveBeenCalled()
    expect(current.show).toHaveBeenCalledOnce()
    previous.once.mock.calls[0]![1]()
    current.once.mock.calls[0]![1]()
  })

  it('replaces handlers before the previous native window emits closed', async () => {
    const previous = createWindow()
    const current = createWindow()
    electron.create.mockReturnValueOnce(previous).mockReturnValueOnce(current)
    const previousStart = vi.fn(operations.startSignIn)
    const currentStart = vi.fn(operations.startSignIn)
    await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, startSignIn: previousStart })
    const previousHandler = electron.handlers.get(WELCOME_IPC.start)!
    const previousSender = { sender: previous.webContents, senderFrame: previous.webContents.mainFrame }
    await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, startSignIn: currentStart })
    const currentHandler = electron.handlers.get(WELCOME_IPC.start)!
    await expect(previousHandler(previousSender)).rejects.toThrow('unowned frame')
    await expect(currentHandler(previousSender)).rejects.toThrow('unowned frame')
    previous.once.mock.calls[0]![1]()
    expect(electron.handlers.get(WELCOME_IPC.start)).toBe(currentHandler)
    await currentHandler({ sender: current.webContents, senderFrame: current.webContents.mainFrame })
    expect(currentStart).toHaveBeenCalledOnce()
    expect(previousStart).not.toHaveBeenCalled()
    current.once.mock.calls[0]![1]()
    expect(electron.handlers.size).toBe(0)
  })

  it('shows the entry after logout only without a separately configured API key', () => {
    expect(needsWelcome({ loggedIn: true, hasApiKey: false })).toBe(false)
    expect(needsWelcome({ loggedIn: false, hasApiKey: false })).toBe(true)
    expect(needsWelcome({ loggedIn: false, hasApiKey: true })).toBe(false)
    expect(needsWelcome({ loggedIn: true, hasApiKey: true })).toBe(false)
  })
})

it('accepts only permitted event fields and reads the current policy over IPC', async () => {
  const window = createWindow()
  electron.create.mockReturnValue(window)
  const analytics = vi.fn(async () => {})
  let enabled = true
  await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, analytics, analyticsEnabled: async () => enabled })
  const own = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
  const policy = electron.handlers.get(WELCOME_IPC.analyticsEnabled)!
  expect(await policy(own)).toBe(true)
  enabled = false
  expect(await policy(own)).toBe(false)
  const report = electron.handlers.get(WELCOME_IPC.analytics)!
  await report(own, 'auth_page_click', { button_name: 'api-key' })
  expect(analytics).toHaveBeenLastCalledWith('auth_page_click', { button_name: 'api-key' })
  await expect(report(own, 'auth_page_click', { button_name: 'api-key', token: 'private' })).rejects.toThrow('invalid analytics')
  await expect(report(own, 'desktop_app_launch', {})).rejects.toThrow('invalid analytics')
  await expect(report(own, 'auth_page_view', null)).rejects.toThrow('invalid analytics')
  await report(own, 'api_key_save_click', {})
  expect(analytics).toHaveBeenLastCalledWith('api_key_save_click', {})
})

it('wires custom OAuth configuration, verified token sign-in, and GitHub device flow over IPC with frame fencing', async () => {
  const window = createWindow()
  electron.create.mockReturnValue(window)
  const state = { links: { usageUrl: '', topUpUrl: '' }, status: 'signed-out' as const, attempt: null }
  const configureOAuthProvider = vi.fn(async () => state)
  const signInWithVerifiedToken = vi.fn(async () => state)
  const startDeviceFlow = vi.fn(async () => state)
  const getAccountState = vi.fn(async () => state)
  await openWelcomeWindow(resolveDesktopLocale('en'), {
    ...operations,
    getAccountState,
    configureOAuthProvider,
    signInWithVerifiedToken,
    startDeviceFlow,
  })
  const own = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
  const readState = electron.handlers.get(WELCOME_IPC.getState)!
  await expect(readState({ ...own, senderFrame: {} })).rejects.toThrow('unowned frame')
  await expect(readState(own)).resolves.toEqual(state)
  expect(getAccountState).toHaveBeenCalledOnce()
  const configure = electron.handlers.get(WELCOME_IPC.configureOAuth)!
  const verify = electron.handlers.get(WELCOME_IPC.verifyToken)!
  const device = electron.handlers.get(WELCOME_IPC.startDeviceFlow)!

  await expect(configure({ ...own, senderFrame: {} }, { provider: 'github', clientId: 'cid' })).rejects.toThrow('unowned frame')
  await expect(configure(own, { provider: 'apple', clientId: 'cid' })).rejects.toThrow('invalid OAuth configuration')
  await configure(own, { provider: 'github', clientId: 'cid', clientSecret: 'sec' })
  expect(configureOAuthProvider).toHaveBeenCalledExactlyOnceWith({ provider: 'github', clientId: 'cid', clientSecret: 'sec' })

  await expect(verify(own, 'github', '   ')).rejects.toThrow('invalid provider token')
  await verify(own, 'google', 'ya29.token')
  expect(signInWithVerifiedToken).toHaveBeenCalledExactlyOnceWith('google', 'ya29.token')

  await expect(device(own, 'google')).rejects.toThrow('invalid device flow request')
  await device(own, 'github', 'cid')
  expect(startDeviceFlow).toHaveBeenCalledExactlyOnceWith('github', 'cid')

  window.once.mock.calls[0]![1]()
  expect(electron.handlers.size).toBe(0)
})

it('reads the account of a new person and saves only a valid name and picture for them', async () => {
  const window = createWindow()
  electron.create.mockReturnValue(window)
  const finishProfile = vi.fn(async () => undefined)
  await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, readAccountPicture: async () => 'data:image/png;base64,AAAA', finishProfile })
  const own = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
  const call = async (name: string, value?: unknown, event: unknown = own) => electron.handlers.get(name)!(event, value)
  await expect(call(WELCOME_IPC.readAccountPicture, undefined, { ...own, senderFrame: {} })).rejects.toThrow('unowned frame')
  await expect(call(WELCOME_IPC.readAccountPicture)).resolves.toBe('data:image/png;base64,AAAA')
  await expect(call(WELCOME_IPC.readProfile)).resolves.toEqual({ name: 'QA Name', picture: false })

  const valid = [null, { name: null, avatar: null }, { name: 'Mia', avatar: 'data:image/jpeg;base64,AAAA' }]
  for (const change of valid) await call(WELCOME_IPC.finishProfile, change)
  expect(finishProfile.mock.calls).toEqual(valid.map(change => [change]))
  for (const change of [
    'Mia', { name: ' ', avatar: null }, { name: 'M'.repeat(201), avatar: null }, { name: 'Mia' },
    { name: null, avatar: 'data:image/svg+xml;base64,AAAA' }, { name: null, avatar: 'https://example.com/a.png' },
    { name: null, avatar: `data:image/png;base64,${'A'.repeat(200_000)}` },
  ]) await expect(call(WELCOME_IPC.finishProfile, change)).rejects.toThrow('invalid profile')
  expect(finishProfile).toHaveBeenCalledTimes(valid.length)
})
