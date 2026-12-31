vi.mock('../src/web-document.ts', () => ({ authenticateWebHost: async () => 'test-cookie', serveWebDocument: vi.fn(), forwardWebRequest: vi.fn() }))
/** Welcome startup uses the Host before transitioning to the workspace. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindowConstructorOptions } from 'electron'
import type { DesktopLocale } from '../src/locale.ts'
import type { AccountView } from '@moonweaveai/orsus-account/types'
import type { WelcomeOperations } from '../src/welcome-api.ts'
import { DESKTOP_IPC } from '../src/ipc.ts'

const state = vi.hoisted(() => ({
  appListeners: new Map<string, (...args: unknown[]) => void>(),
  dialogLocale: undefined as (() => DesktopLocale) | undefined,
  beforeRead: vi.fn(async () => {}),
  beforeWelcome: vi.fn(async () => {}),
  copy: vi.fn(),
  accountListener: undefined as ((value: AccountView) => void) | undefined,
  accountState: vi.fn<() => Promise<AccountView>>().mockResolvedValue({
    status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' },
  }),
  quit: vi.fn(),
  focusApp: vi.fn(),
  startHost: vi.fn().mockResolvedValue({ url: 'http://127.0.0.1:3080/?token=test', injections: [] }),
  stopHost: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  loadWorkspace: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined),
  showWorkspace: vi.fn(),
  hideWorkspace: vi.fn(),
  showInactiveWorkspace: vi.fn(),
  focusWorkspace: vi.fn(),
  moveTopWorkspace: vi.fn(),
  openDevTools: vi.fn(),
  closeWelcome: vi.fn(),
  /** `closed` callbacks of the open welcome window, run by a case that closes it. */
  welcomeClosed: [] as (() => void)[],
  welcomeLocale: undefined as DesktopLocale | undefined,
  preference: 'zh',
  hasApiKey: false,
  userData: '',
  startSignIn: vi.fn(),
  welcomeVisible: true,
  focusWelcome: vi.fn(),
  destroyWorkspace: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  contents: undefined as { mainFrame: { url: string } } | undefined,
  windowOptions: undefined as BrowserWindowConstructorOptions | undefined,
  menu: vi.fn(),
  operations: undefined as WelcomeOperations | undefined,
  nativeTheme: { themeSource: 'system', shouldUseDarkColors: false },
}))

vi.mock('../src/crash-report.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/crash-report.ts')>(),
  writeCrashReport: vi.fn(async () => undefined),
  pruneCrashReports: vi.fn(async () => {}),
}))
vi.mock('electron', () => ({
  clipboard: { writeText: state.copy },
  app: {
    isPackaged: false,
    name: 'Harness',
    requestSingleInstanceLock: () => true,
    setAsDefaultProtocolClient: vi.fn(),
    whenReady: () => Promise.resolve(),
    getLocale: () => 'en',
    getVersion: () => '1.0.0',
    setAboutPanelOptions: vi.fn(),
    getAppPath: () => '/development-app',
    getPath: (name: string) => name === 'userData' ? state.userData : `/development-${name}`,
    setAppLogsPath: vi.fn(),
    commandLine: { hasSwitch: () => false },
    getPreferredSystemLanguages: () => ['en-US'],
    on: (name: string, callback: (...args: unknown[]) => void) => { state.appListeners.set(name, callback) },
    focus: state.focusApp,
    setActivationPolicy: vi.fn(),
    quit: state.quit,
    exit: vi.fn(),
  },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
  BrowserWindow: class {
    constructor(options: BrowserWindowConstructorOptions) { state.windowOptions = options }
    private ready: (() => void) | undefined
    webContents = { mainFrame: { url: 'orsus-app://app/' }, setWindowOpenHandler: vi.fn(),
      on: vi.fn(), once: vi.fn(), send: vi.fn(), openDevTools: state.openDevTools }
    static getAllWindows() { return [] }
    once(name: string, callback: () => void) { if (name === 'ready-to-show') this.ready = callback; return this }
    on() { return this }
    isDestroyed() { return false }
    isMinimized() { return false }
    isVisible() { return true }
    getBounds() { return { x: 0, y: 0, width: 1280, height: 820 } }
    restore = vi.fn()
    focus = state.focusWorkspace
    moveTop = state.moveTopWorkspace
    hide = state.hideWorkspace
    destroy = state.destroyWorkspace
    show = state.showWorkspace
    showInactive = state.showInactiveWorkspace
    async loadURL(url: string) { state.contents = this.webContents; await state.loadWorkspace(url); this.ready?.() }
  },
  net: { fetch: vi.fn() },
  nativeTheme: state.nativeTheme,
  session: { defaultSession: {
    cookies: { get: vi.fn(async () => []) },
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), webRequest: { onBeforeSendHeaders: vi.fn() },
  } },
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  ipcMain: {
    handle: (name: string, callback: (...args: unknown[]) => unknown) => { state.handlers.set(name, callback) },
    on: (name: string, callback: (...args: unknown[]) => void) => { state.listeners.set(name, callback) },
  },
  dialog: { showErrorBox: vi.fn(), showMessageBox: vi.fn() },
  Menu: { buildFromTemplate: state.menu, setApplicationMenu: vi.fn() },
  nativeImage: { createFromPath: (path: string) => ({ path }) },
}))
// The Windows tray relabels through Menu as well; keep the menu call counts below platform-neutral.
vi.mock('../src/screen-shell.ts', () => ({ DesktopScreenShell: class {
  start() { return { accelerator: 'Control+Alt+Space', registered: true as const, conflict: false as const } }
  setLocale() {}
  barWebContents() { return undefined }
  handleHostMessage() {}
  primaryWindowShown() {}
  primaryWindowHidden() {}
  status() { return { active: false, running: false, phase: 'idle' as const, barExpanded: false } }
  openFromEntry() {}
  showFirstUseAgain() { return { completed: false, show: true } }
  openPermissionSettings() { return Promise.resolve(true) }
  toggleBarFromTray() {}
  stopFromTray() {}
  recheckPermissionsOnFocus() { return Promise.resolve() }
  probePermissions() { return Promise.resolve({ platform: 'win32' as const, status: 'not-required' as const, message: 'nothing to grant' as const, permissions: [] }) }
  inspect() { return { shortcutStatus: { accelerator: 'Control+Alt+Space', registered: true as const, conflict: false as const } } }
  dispose() {}
} }))
vi.mock('../src/tray.ts', () => ({ DesktopTray: class { relabel() {} dispose() {} } }))

vi.mock('../src/paths.ts', () => ({ resolveDesktopPaths: () => ({ profile: '/profile' }) }))
vi.mock('../src/settings.ts', () => ({ readDesktopSettings: () => ({ updates: { allowTestAuthPopupWindow: false } }) }))
vi.mock('../src/login-shell-environment.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/login-shell-environment.ts')>(),
  readDesktopLoginShellEnvironment: async (base: NodeJS.ProcessEnv) => ({ environment: base, failures: [] }),
}))
vi.mock('../src/project-manager.ts', () => ({ DesktopProjectManager: class {
  applyRelease = vi.fn(async () => {})
  canRecoverProfile = vi.fn(() => true)
} }))
vi.mock('../src/host-process.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/host-process.ts')>(),
  DesktopHostProcess: class {
    start = state.startHost
    stop = state.stopHost
    sendScreenMessage = vi.fn()
    sendAgentTabMessage = vi.fn()
    fetch() {
      return Promise.resolve(Response.json({
        loggedIn: false, hasApiKey: state.hasApiKey, writable: true, localePreference: state.preference,
      }))
    }
  },
}))
vi.mock('../src/welcome-backend.ts', () => ({
  connectDesktopWelcome: async () => ({
    analyticsEnabled: async () => false,
    readLocalePreference: async () => state.preference,
    read: async () => {
      await state.beforeRead()
      return { loggedIn: false, hasApiKey: state.hasApiKey, writable: true, localePreference: state.preference }
    },
    save: async () => ({ ok: true }),
    account: {
      watch: (listener: (value: AccountView) => void) => {
        state.accountListener = listener
        return () => {}
      },
      state: state.accountState,
      start: state.startSignIn,
    },
  }),
}))
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  readFile: vi.fn(async () => '{}'),
}))
vi.mock('../src/update-dialog.ts', () => ({ DesktopUpdateDialog: class {
  constructor(_preload: string, locale: () => DesktopLocale) { state.dialogLocale = locale }
  dispose() {}
} }))
vi.mock('../src/update-coordinator.ts', () => ({ DesktopUpdateCoordinator: class {
  state = { phase: 'idle' }
  check = vi.fn(async () => this.state)
  dispose = vi.fn()
} }))
vi.mock('../src/welcome-window.ts', () => ({
  openWelcomeWindow: async (locale: DesktopLocale, operations: WelcomeOperations) => {
    state.welcomeLocale = locale
    state.operations = operations
    await state.beforeWelcome()
    return { once: (_name: 'closed', closed: () => void) => { state.welcomeClosed.push(closed) }, close: state.closeWelcome, isDestroyed: () => false, isMinimized: () => false, restore: vi.fn(),
      isVisible: () => state.welcomeVisible, getBounds: () => ({ x: 0, y: 0, width: 960, height: 640 }),
      show: vi.fn(), focus: state.focusWelcome, webContents: { send: vi.fn() } }
  },
}))

const startRecord = () => join(state.userData, 'desktop', 'start-window.json')
const recordLastStart = (record: object) => { writeFileSync(startRecord(), JSON.stringify(record)) }
const lastStart = (): unknown => JSON.parse(readFileSync(startRecord(), 'utf8'))

beforeEach(() => {
  state.userData = mkdtempSync(join(tmpdir(), 'orsus-welcome-user-data-'))
  mkdirSync(join(state.userData, 'desktop'))
  // Like the first start after an update: nothing is known about the person.
  recordLastStart({})
})
afterEach(() => {
  rmSync(state.userData, { recursive: true, force: true })
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([false, true])('starts welcome onboarding without carrying update focus into login or skip (Windows update=%s)', async (updated) => {
  vi.resetModules()
  vi.clearAllMocks()
  state.preference = 'zh'
  state.hasApiKey = false
  state.operations = undefined
  state.accountState.mockResolvedValue({ status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } })
  if (updated) vi.stubGlobal('process', { ...process, platform: 'win32', argv: ['desktop', '--updated'] })
  vi.useFakeTimers()
  vi.stubEnv('ORSUS_DESKTOP_SEARXNG', '0')
  vi.stubEnv('ORSUS_CLIENT_VERSION', '1.2.3')
  vi.stubEnv('ORSUS_DESKTOP_DEV_PROJECT_DIR', '/development-profile')
  vi.stubEnv('ORSUS_DESKTOP_NODE_BINARY', '/runtime/node')
  vi.stubEnv('ORSUS_DESKTOP_PNPM_ENTRY', '/runtime/pnpm')
  vi.stubEnv('ORSUS_DESKTOP_ORSUS_DIR', '/runtime/orsus')
  vi.stubEnv('ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR', '/runtime/primary-runtime')
  vi.stubEnv('ORSUS_DESKTOP_HOST_INSPECT_PORT', undefined)
  vi.stubEnv('ORSUS_DESKTOP_OPEN_DEVTOOLS', '0')
  vi.stubEnv('ORSUS_DESKTOP_MANDATORY_UPDATE_CONFIG', undefined)
  vi.stubEnv('ORSUS_DESKTOP_UPDATE_JOURNAL_DIR', undefined)
  const reading = Promise.withResolvers<undefined>()
  const loading = Promise.withResolvers<undefined>()
  state.beforeRead.mockReturnValueOnce(reading.promise)
  state.beforeWelcome.mockReturnValueOnce(loading.promise)
  const activate = () => {
    state.appListeners.get('second-instance')!()
    state.appListeners.get('open-url')!({ preventDefault: vi.fn() }, 'orsus://open')
  }
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.beforeRead).toHaveBeenCalledOnce() })
  try {
    // An activation during the start shows the boot page, which the welcome window then replaces.
    activate()
    expect(state.showWorkspace).toHaveBeenCalledTimes(2)
    reading.resolve(undefined)
    await vi.waitFor(() => { expect(state.beforeWelcome).toHaveBeenCalledOnce() })
    activate()
    expect(state.showWorkspace).toHaveBeenCalledTimes(4)
    expect(state.hideWorkspace).not.toHaveBeenCalled()
  } finally {
    reading.resolve(undefined)
    loading.resolve(undefined)
  }
  await vi.waitFor(() => { expect(state.operations).toBeDefined() })
  expect(state.startHost).toHaveBeenCalledOnce()
  expect(state.loadWorkspace).toHaveBeenCalledExactlyOnceWith('orsus-app://app/')
  await vi.waitFor(() => { expect(state.hideWorkspace).toHaveBeenCalledOnce() })
  state.showWorkspace.mockClear()
  state.focusWorkspace.mockClear()
  state.loadWorkspace.mockClear()
  expect(state.welcomeLocale).toMatchObject({ id: 'zh-CN' })
  expect(await state.operations!.takeNotice()).toBeUndefined()
  expect(state.dialogLocale!().id).toBe('zh-CN')
  const attemptId = 'login' as NonNullable<AccountView['attempt']>['id']
  const account: AccountView = { status: 'signed-out', links: { usageUrl: '', topUpUrl: '' },
    attempt: { id: attemptId, phase: 'waiting-browser', authorizeUrl: 'http://127.0.0.1:4321/auth/authorize' } }
  state.accountState.mockResolvedValue(account)
  await state.operations!.copySignInLink(attemptId)
  expect(state.copy).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:4321/auth/authorize?theme=light')
  state.nativeTheme.shouldUseDarkColors = true
  await state.operations!.copySignInLink(attemptId)
  expect(state.copy).toHaveBeenLastCalledWith('http://127.0.0.1:4321/auth/authorize?theme=dark')
  state.nativeTheme.shouldUseDarkColors = false
  await expect(state.operations!.copySignInLink('stale' as typeof attemptId)).rejects.toThrow('login link is unavailable')
  state.accountState.mockResolvedValue({ ...account, attempt: { id: attemptId, phase: 'expired' } })
  await expect(state.operations!.copySignInLink(attemptId)).rejects.toThrow('login link is unavailable')
  expect(state.copy).toHaveBeenCalledTimes(2)
  state.accountState.mockResolvedValue(account)
  state.copy.mockImplementationOnce(() => Promise.reject(new Error('clipboard refused')))
  await expect(state.operations!.copySignInLink(attemptId)).rejects.toThrow('clipboard refused')
  await state.operations!.skip()
  expect(state.loadWorkspace).not.toHaveBeenCalled()
  expect(state.showWorkspace).toHaveBeenCalledOnce()
  expect(state.moveTopWorkspace).not.toHaveBeenCalled()
  expect(state.focusWorkspace).not.toHaveBeenCalled()
  expect(state.windowOptions).toMatchObject({
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 }, vibrancy: 'sidebar' } : {}),
    webPreferences: { contextIsolation: true, sandbox: true },
  })
  expect(state.closeWelcome).toHaveBeenCalledOnce()
  activate()
  expect(state.showWorkspace).toHaveBeenCalledTimes(3)
  expect(state.quit).not.toHaveBeenCalled()
  expect(state.stopHost).not.toHaveBeenCalled()
  const contents = state.contents as { mainFrame: { url: string }; send: ReturnType<typeof vi.fn> }
  expect(contents.send).toHaveBeenCalledWith(DESKTOP_IPC.enterWorkspace)
  const event = { sender: contents, senderFrame: contents.mainFrame }
  const bootstrap = state.handlers.get(DESKTOP_IPC.localeBootstrap)!
  expect(await bootstrap(event)).toEqual({ languages: ['en-US'], preference: 'zh' })
  state.preference = 'en'
  expect(await bootstrap(event)).toEqual({ languages: ['en-US'], preference: 'en' })
  const changed = state.listeners.get(DESKTOP_IPC.localeChanged)!
  const initialMenus = state.menu.mock.calls.length
  changed({ ...event, senderFrame: {} }, 'en')
  changed(event, 42)
  expect(state.menu).toHaveBeenCalledTimes(initialMenus)
  changed(event, 'en')
  expect(state.dialogLocale!().id).toBe('en')
  expect(state.menu).toHaveBeenCalledTimes(initialMenus + 1)
  expect(await bootstrap(event)).toEqual({ languages: ['en-US'], preference: 'en' })
  const welcomeCount = state.beforeWelcome.mock.calls.length
  const signedIn: AccountView = { ...account, status: 'credential-stored', attempt: null }
  const signedOut: AccountView = { ...account, status: 'signed-out', attempt: null }
  // A credential that ended by itself keeps the workspace open while an API key can still work.
  state.hasApiKey = true
  state.accountListener!(signedIn)
  state.accountListener!({ ...signedOut, expired: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(state.beforeWelcome).toHaveBeenCalledTimes(welcomeCount)
  expect(await state.operations!.takeNotice()).toBeUndefined()
  // Signing out leads to the start page, with an API key too.
  state.accountListener!(signedOut)
  await vi.waitFor(() => { expect(state.beforeWelcome).toHaveBeenCalledTimes(welcomeCount + 1) })
  expect(await state.operations!.takeNotice()).toBe('signed-out')
  expect(await state.operations!.takeNotice()).toBeUndefined()
  state.accountListener!(signedOut)
  await vi.advanceTimersByTimeAsync(0)
  expect(state.beforeWelcome).toHaveBeenCalledTimes(welcomeCount + 1)
  expect(await state.operations!.takeNotice()).toBeUndefined()
  state.showWorkspace.mockClear()
  state.focusWorkspace.mockClear()
  state.focusApp.mockClear()
  vi.stubEnv('ORSUS_DESKTOP_OPEN_DEVTOOLS', '1')
  state.accountListener!({ ...account, status: 'credential-stored', attempt: { id: attemptId, phase: 'succeeded' } })
  await vi.waitFor(() => { expect(state.focusWorkspace).toHaveBeenCalledOnce() })
  expect(state.showInactiveWorkspace).not.toHaveBeenCalled()
  expect(state.showWorkspace).toHaveBeenCalledTimes(2)
  expect(state.moveTopWorkspace).not.toHaveBeenCalled()
  expect(state.openDevTools).toHaveBeenCalledOnce()
  if (process.platform === 'darwin') expect(state.focusApp).toHaveBeenCalledWith({ steal: true })
  state.showWorkspace.mockClear()
  state.focusWorkspace.mockClear()
  state.appListeners.get('open-url')!({ preventDefault: vi.fn() }, 'orsus://open')
  expect(state.showWorkspace).toHaveBeenCalledOnce()
  expect(state.focusWorkspace).toHaveBeenCalledOnce()

}, 30_000) // The first case pays the cold transform of the main.ts module graph (about 8s on macOS), not a hang.

function prepareWelcomeStart(): void {
  vi.resetModules()
  vi.clearAllMocks()
  state.preference = 'zh'
  state.hasApiKey = false
  state.operations = undefined
  state.welcomeClosed.length = 0
  state.welcomeVisible = true
  state.accountState.mockResolvedValue({ status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } })
  vi.useFakeTimers()
  vi.stubEnv('ORSUS_DESKTOP_SEARXNG', '0')
  vi.stubEnv('ORSUS_CLIENT_VERSION', '1.2.3')
  vi.stubEnv('ORSUS_DESKTOP_DEV_PROJECT_DIR', '/development-profile')
  vi.stubEnv('ORSUS_DESKTOP_NODE_BINARY', '/runtime/node')
  vi.stubEnv('ORSUS_DESKTOP_PNPM_ENTRY', '/runtime/pnpm')
  vi.stubEnv('ORSUS_DESKTOP_ORSUS_DIR', '/runtime/orsus')
  vi.stubEnv('ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR', '/runtime/primary-runtime')
  vi.stubEnv('ORSUS_DESKTOP_HOST_INSPECT_PORT', undefined)
  vi.stubEnv('ORSUS_DESKTOP_OPEN_DEVTOOLS', '0')
  vi.stubEnv('ORSUS_DESKTOP_MANDATORY_UPDATE_CONFIG', undefined)
  vi.stubEnv('ORSUS_DESKTOP_UPDATE_JOURNAL_DIR', undefined)
}

it('shows the main window during a slow start and lets the welcome page replace it', async () => {
  prepareWelcomeStart()
  const loading = Promise.withResolvers<undefined>()
  state.beforeWelcome.mockReturnValueOnce(loading.promise)
  await import('../src/main.ts')
  try {
    await vi.waitFor(() => { expect(state.beforeWelcome).toHaveBeenCalledOnce() })
    // The boot page also covers a welcome page that is slow to load.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(state.showWorkspace).toHaveBeenCalledOnce()
    expect(state.hideWorkspace).not.toHaveBeenCalled()
  } finally {
    loading.resolve(undefined)
  }
  await vi.waitFor(() => { expect(state.hideWorkspace).toHaveBeenCalledOnce() })
}, 30_000)

it('brings the welcome page back when the quit that closed it stays open or fails', async () => {
  prepareWelcomeStart()
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.hideWorkspace).toHaveBeenCalledOnce() })
  const closeWelcomePage = () => { for (const closed of state.welcomeClosed.splice(0)) closed() }
  closeWelcomePage()
  expect(state.quit).toHaveBeenCalledOnce()
  state.appListeners.get('second-instance')!()
  await vi.waitFor(() => { expect(state.hideWorkspace).toHaveBeenCalledTimes(2) })
  expect(state.showWorkspace).not.toHaveBeenCalled()
  closeWelcomePage()
  // No dialog answers in this suite, so asking the person fails.
  const event = { preventDefault: vi.fn() }
  state.appListeners.get('before-quit')!(event)
  expect(event.preventDefault).toHaveBeenCalledOnce()
  await vi.waitFor(() => { expect(state.hideWorkspace).toHaveBeenCalledTimes(3) })
  expect(console.error).toHaveBeenCalledWith('desktop quit: confirmation unavailable', expect.any(Error))
}, 30_000)

it('opens the start page when the account ends by itself and no API key is left', async () => {
  prepareWelcomeStart()
  state.hasApiKey = true
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.showWorkspace).toHaveBeenCalledOnce() })
  const account: AccountView = { status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } }
  state.hasApiKey = false
  state.accountListener!({ ...account, status: 'credential-stored' })
  state.accountListener!({ ...account, expired: true })
  await vi.waitFor(() => { expect(state.beforeWelcome).toHaveBeenCalledOnce() })
  await vi.waitFor(() => { expect(state.hideWorkspace).toHaveBeenCalledOnce() })
  expect(await state.operations!.takeNotice()).toBe('session-expired')
}, 30_000)

it.each(['win32', 'darwin'])('returns to the workspace when a person closes the start page they opened from it (%s)', async (platform) => {
  prepareWelcomeStart()
  vi.stubGlobal('process', { ...process, platform })
  state.hasApiKey = true
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.showWorkspace).toHaveBeenCalledOnce() })
  const event = { sender: state.contents, senderFrame: state.contents!.mainFrame }
  await state.handlers.get(DESKTOP_IPC.openStart)!(event)
  expect(state.beforeWelcome).toHaveBeenCalledOnce()
  expect(state.hideWorkspace).toHaveBeenCalledOnce()
  expect(await state.operations!.takeNotice()).toBeUndefined()
  state.showWorkspace.mockClear()
  for (const closed of state.welcomeClosed.splice(0)) closed()
  await vi.waitFor(() => { expect(state.showWorkspace).toHaveBeenCalledOnce() })
  expect(state.quit).not.toHaveBeenCalled()
}, 30_000)

it('keeps the workspace reachable when the welcome page fails after signing out', async () => {
  prepareWelcomeStart()
  state.hasApiKey = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.showWorkspace).toHaveBeenCalledOnce() })
  const account: AccountView = { status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } }
  state.hasApiKey = false
  state.beforeWelcome.mockRejectedValueOnce(new Error('welcome page missing'))
  state.accountListener!({ ...account, status: 'credential-stored' })
  state.accountListener!(account)
  await vi.waitFor(() => { expect(console.error).toHaveBeenCalledWith('desktop welcome: could not open after sign-out', expect.any(Error)) })
  expect(state.hideWorkspace).not.toHaveBeenCalled()
  state.showWorkspace.mockClear()
  state.appListeners.get('second-instance')!()
  expect(state.showWorkspace).toHaveBeenCalledOnce()
  expect(state.beforeWelcome).toHaveBeenCalledOnce()
}, 30_000)

const signedOut: AccountView = { status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } }

it('opens the start page before the Host for a person who was not signed in, and lets its requests wait', async () => {
  prepareWelcomeStart()
  recordLastStart({ welcome: true, locale: 'zh' })
  const host = Promise.withResolvers<{ url: string; injections: never[] }>()
  state.startHost.mockReturnValueOnce(host.promise)
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.operations).toBeDefined() })
  expect(state.welcomeLocale).toMatchObject({ id: 'zh-CN' })
  const account = vi.fn()
  void state.operations!.getAccountState!().then(account)
  const entered = vi.fn()
  void state.operations!.skip().then(entered)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(state.showWorkspace).not.toHaveBeenCalled()
  expect(account).not.toHaveBeenCalled()
  expect(entered).not.toHaveBeenCalled()
  host.resolve({ url: 'http://127.0.0.1:3080/?token=test', injections: [] })
  await vi.waitFor(() => { expect(account).toHaveBeenCalledExactlyOnceWith(signedOut) })
  await vi.waitFor(() => { expect(entered).toHaveBeenCalledOnce() })
  expect(state.beforeWelcome).toHaveBeenCalledOnce()
  expect(state.closeWelcome).toHaveBeenCalledOnce()
  expect(state.showWorkspace).toHaveBeenCalled()
}, 30_000)

it('leaves the early start page for the workspace when the Host knows an API key', async () => {
  prepareWelcomeStart()
  recordLastStart({ welcome: true, locale: null })
  state.hasApiKey = true
  const host = Promise.withResolvers<{ url: string; injections: never[] }>()
  state.startHost.mockReturnValueOnce(host.promise)
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.operations).toBeDefined() })
  expect(state.welcomeLocale).toMatchObject({ id: 'en' })
  host.resolve({ url: 'http://127.0.0.1:3080/?token=test', injections: [] })
  await vi.waitFor(() => { expect(state.closeWelcome).toHaveBeenCalledOnce() })
  expect(state.showWorkspace).toHaveBeenCalledOnce()
  await vi.waitFor(() => { expect(lastStart()).toEqual({ welcome: false, locale: 'zh' }) })
}, 30_000)

it('keeps the boot page as the stand-in for an early start page that does not load', async () => {
  prepareWelcomeStart()
  recordLastStart({ welcome: true, locale: null })
  const loading = Promise.withResolvers<undefined>()
  state.beforeWelcome.mockReturnValueOnce(loading.promise)
  state.startHost.mockReturnValueOnce(new Promise(() => {}))
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.startHost).toHaveBeenCalledOnce() })
  await vi.advanceTimersByTimeAsync(4_000)
  expect(state.showWorkspace).toHaveBeenCalledOnce()
  loading.resolve(undefined)
  await vi.waitFor(() => { expect(state.hideWorkspace).toHaveBeenCalledOnce() })
}, 30_000)

it('opens no window by itself after the early start page was closed on macOS, and brings it back when asked', async () => {
  prepareWelcomeStart()
  vi.stubGlobal('process', { ...process, platform: 'darwin' })
  recordLastStart({ welcome: true, locale: null })
  const host = Promise.withResolvers<{ url: string; injections: never[] }>()
  state.startHost.mockReturnValueOnce(host.promise)
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.hideWorkspace).toHaveBeenCalledOnce() })
  await vi.waitFor(() => { expect(state.startHost).toHaveBeenCalledOnce() })
  const waiting = Promise.allSettled([state.operations!.skip(), state.operations!.startSignIn()])
  for (const closed of state.welcomeClosed.splice(0)) closed()
  expect(state.destroyWorkspace).not.toHaveBeenCalled()
  host.resolve({ url: 'http://127.0.0.1:3080/?token=test', injections: [] })
  await vi.waitFor(() => { expect(lastStart()).toEqual({ welcome: true, locale: 'zh' }) })
  await vi.advanceTimersByTimeAsync(10_000)
  expect((await waiting).map(result => result.status)).toEqual(['rejected', 'rejected'])
  expect(state.startSignIn).not.toHaveBeenCalled()
  expect(state.beforeWelcome).toHaveBeenCalledOnce()
  expect(state.showWorkspace).not.toHaveBeenCalled()
  state.appListeners.get('second-instance')!()
  await vi.waitFor(() => { expect(state.beforeWelcome).toHaveBeenCalledTimes(2) })
  expect(state.showWorkspace).not.toHaveBeenCalled()
}, 30_000)

it('leaves an early start page minimized when the Host becomes ready', async () => {
  prepareWelcomeStart()
  recordLastStart({ welcome: true, locale: null })
  const host = Promise.withResolvers<{ url: string; injections: never[] }>()
  state.startHost.mockReturnValueOnce(host.promise)
  await import('../src/main.ts')
  await vi.waitFor(() => { expect(state.hideWorkspace).toHaveBeenCalledOnce() })
  state.welcomeVisible = false
  host.resolve({ url: 'http://127.0.0.1:3080/?token=test', injections: [] })
  await vi.waitFor(() => { expect(lastStart()).toEqual({ welcome: true, locale: 'zh' }) })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(state.focusWelcome).not.toHaveBeenCalled()
  expect(state.showWorkspace).not.toHaveBeenCalled()
}, 30_000)
