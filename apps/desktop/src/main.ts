import type { AccountView, SignInAttemptId } from '@moonweaveai/orsus-account/types'
import type { ProductEventMap, ProductEvent } from '@moonweaveai/orsus-client-product-analytics/types'
import { WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.ts'
import { serveYangshipinWidget } from './yangshipin-widget.ts'
import { serveBeRealWidget } from './bereal-widget.ts'
/** Electron shell: desktop project ownership, custom protocol, windows, and lifecycle. */

import { existsSync, readFileSync } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { desktopHostNode } from './node-environment.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  session,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron'
import { resolveDesktopPaths } from './paths.ts'
import {
  LEGACY_ORSUS_HOME_ENV,
  ORSUS_HOME_ENV,
  assertUserDataDecoupledFromRuntime,
  defaultOrsusHome,
  hasOrsusUserData,
  legacyCantiluneHome,
  legacyDshHome,
  mergeLegacyHomeOnce,
} from '@moonweaveai/orsus-home-paths'
import { DesktopProjectManager } from './project-manager.ts'
import { DesktopHostFatalError, DesktopHostProcess, DesktopHostUncleanExitError } from './host-process.ts'
import { DesktopPlatformView, PLATFORM_IPC, platformBounds } from './platform-view.ts'
import { installDesktopDirectoryPicker } from './directory-picker.ts'
import { installMicrophonePermissions } from './microphone-permissions.ts'
import { DesktopBackendController, DesktopHostRestarts } from './backend-controller.ts'
import { registerDesktopFeedIpc } from './feed-ipc.ts'
import {
  DESKTOP_IPC,
  SCHEME,
  assertDesktopSender,
  type DesktopScreenStateEvent,
  type DesktopScreenStatus,
  type DesktopUpdateState,
} from './ipc.ts'
import { readDeviceInfo } from './device-info.ts'
import { desktopUpdateReadyConfirmation, formatDesktopMessage, resolveDesktopLocale, resolveDesktopStartupLocale } from './locale.ts'
import { claimDesktopSingleInstance, extractDeepLinkUrl } from './single-instance.ts'
import { desktopUpdateChannel } from './update-channel.ts'
import { DesktopUpdateCoordinator } from './update-coordinator.ts'
import {
  GitHubReleaseUpdater,
  applyDownloadedArtifact,
  resolveGitHubReleaseUpdaterConfig,
} from './github-release-updater.ts'
import { environmentProxy } from './update-fetch.ts'
import { readForegroundWindowState, readSystemIdleTime } from './presence.ts'
import {
  beginPendingUpdateVerification,
  completePendingUpdateVerification,
  createPreUpdateBackup,
  deferPendingUpdateVerification,
  markPendingUpdateFailed,
} from './update-backup.ts'
import { DesktopCommandManager } from './command-management.ts'
import { serveWebDocument, authenticateWebHost, forwardWebRequest } from './web-document.ts'
import { DesktopFatalRecovery } from './fatal-recovery.ts'
import { requestDatabaseRestore } from './database-restore.ts'
import { pruneCrashReports, RendererConsoleTail, writeCrashReport, type CrashReportSource } from './crash-report.ts'
import { openWelcomeWindow } from './welcome-window.ts'
import { revealWindow } from './reveal-window.ts'
import { WELCOME_IPC, needsWelcome, type WelcomeNotice } from './welcome-api.ts'
import { connectDesktopWelcome, type DesktopWelcomeBackend } from './welcome-backend.ts'
import { DesktopUpdateJournal } from './update-journal.ts'
import { DesktopUpdatePreparationError } from './update-error.ts'
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from './update-schedule.ts'
import { desktopUpdateErrorSummary, presentDesktopUpdate } from './update-presentation.ts'
import { desktopErrorState } from './startup-error.ts'
import { startupProblemOf } from '@moonweaveai/orsus-app-boot'
import { readDesktopLoginShellEnvironment, resolveDesktopLoginShellConfig } from './login-shell-environment.ts'
import { DesktopMandatoryUpdatePolicy, resolveDesktopPolicyConfig, type DesktopPolicyState } from './mandatory-update-policy.ts'
import { desktopClientMetadata, desktopClientVersion } from './client-metadata.ts'
import { DesktopMandatoryUpdateWindow } from './mandatory-update-window.ts'
import { DesktopPolicyTestAuth } from './policy-test-auth.ts'
import { readDesktopSettings } from './settings.ts'
import { StartWindowMemory } from './start-window.ts'
import { DesktopUpdateDialog, type UpdateDialogOptions } from './update-dialog.ts'
import { readDesktopRuntime } from './runtime-tree.ts'
import { DesktopFeedBrowser } from './feed-browser.ts'
import { DesktopDoubanNativeAuth } from './douban-native-auth.ts'
import { DesktopBrowserGuests } from './browser-guests.ts'
import { installDesktopShortcuts } from './keyboard.ts'
import { DesktopUpdateOverlays } from './update-overlay.ts'
import { DesktopQuitConfirmation } from './quit-confirmation.ts'
import { DesktopTray } from './tray.ts'
import { guardToolWindow, toolWindowOptions } from './tool-window.ts'
import { embeddedPicture } from './account-picture.ts'
import { DesktopBackgroundNotice } from './background-notice.ts'
import { DESKTOP_SEARXNG_ORIGIN, startDesktopSearxng, type DesktopSearxngProcess } from './searxng-service.ts'
import type { DesktopToHostAgentTabMessage, DesktopToHostScreenMessage } from './host-protocol.ts'
import { DesktopAgentTabViews, adaptElectronWindowForAgentTab } from './agent-tab-views.ts'
import { SCREEN_BAR_HOST, SCREEN_OVERLAY_HOST } from './screen-ipc.ts'
import { serveScreenBarDocument } from './screen-bar-window.ts'
import { serveScreenOverlayDocument } from './screen-overlay-window.ts'
import { DesktopScreenShell } from './screen-shell.ts'
import { ScreenWindowProtection } from './screen-protection.ts'

let focusPrimaryWindow = (): void => {}
let handleDeepLink = (_url: string): void => {}
/** Window that owns a fatal dialog on Windows; absent before the first window exists. */
let primaryWindow = (): BrowserWindow | undefined => undefined
/** Schedules a new process when a launch arrives during the quit; reports whether it took the launch over. */
let startAgainAfterQuit = (): boolean => false
let queuedDeepLink: string | undefined
let stopForRecovery = async (): Promise<void> => {}
let shuttingDown = false
/**
 * Set by quit entries that must not ask: crash recovery exit and restart, and the
 * development restart command. The installer handoff has its own before-quit branch.
 */
let skipQuitConfirmation = false
let windowsLanguage: string | undefined
/**
 * Whether the backend has reached ready: false until the first ready, back to
 * false when a restart returns it to starting, frozen during shutdown so a
 * failure while tearing down a ready backend still reads as `running`.
 */
let backendReady = false
/** Error-level console output of the primary window, attached to crash reports. */
const rendererConsole = new RendererConsoleTail()

// Platform-conventional logs directory (macOS ~/Library/Logs/<name>, otherwise under userData);
// set before ready so the first fatal report already resolves under it. An explicit --user-data-dir
// keeps crash-report reads, pruning, and writes inside that directory instead of ~/Library/Logs/Orsus.
if (app.commandLine.hasSwitch('user-data-dir')) {
  app.setAppLogsPath(join(app.getPath('userData'), 'logs'))
} else {
  app.setAppLogsPath()
}

function currentDesktopLocale(): ReturnType<typeof resolveDesktopLocale> {
  return resolveDesktopLocale(windowsLanguage ?? app.getLocale())
}
/** Quit without the task confirmation; the caller has already decided the application must stop. */
function quitWithoutConfirmation(): void {
  skipQuitConfirmation = true
  app.quit()
}
const recovery = new DesktopFatalRecovery({
  messages: () => currentDesktopLocale().messages,
  show: (options) => {
    // An unowned Windows dialog can open behind other applications, where neither the tray nor a second start reaches it.
    const owner = process.platform === 'win32' ? primaryWindow() : undefined
    if (owner === undefined || owner.isDestroyed()) return dialog.showMessageBox(options)
    revealWindow(owner)
    return dialog.showMessageBox(owner, options)
  },
  stop: () => { shuttingDown = true; return stopForRecovery() },
  disablePlugins: async () => {
    const manager = new DesktopProjectManager(resolveDesktopPaths(), runtimeResources())
    const backupPath = await manager.disableAllPlugins()
    console.info('Desktop profile recovery completed:', { profilePatchBackup: backupPath ?? null, homePatch: 'unchanged' })
  },
  exit: () => { quitWithoutConfirmation() },
  restart: () => { app.relaunch(); quitWithoutConfirmation() },
  restoreDatabase: (databasePath, backupPath) =>
    requestDatabaseRestore(resolveDesktopPaths().home ?? defaultOrsusHome(), databasePath, backupPath),
  openAddress: address => shell.openExternal(address),
  logsDirectory: () => app.getPath('logs'),
  writeReport: (error, source) => persistCrashReport(error, source),
})

function persistCrashReport(error: unknown, source: CrashReportSource): Promise<string | undefined> {
  return writeCrashReport(app.getPath('logs'), {
    source,
    phase: backendReady ? 'running' : 'startup',
    error,
    ...(error instanceof DesktopHostFatalError && error.diagnostic !== undefined ? { hostDiagnostic: error.diagnostic } : {}),
    rendererConsole: rendererConsole.snapshot(),
    app: {
      name: app.name, version: app.getVersion(), platform: process.platform, arch: process.arch,
      electron: process.versions.electron, node: process.versions.node, locale: currentDesktopLocale().id,
    },
    time: new Date(),
  })
}

function reportFatal(error: unknown, source: CrashReportSource): void {
  console.error(error)
  if (shuttingDown) {
    // No dialog during shutdown, but the report still records what failed on the way out.
    void persistCrashReport(error, source)
    return
  }
  void recovery.report(error, source).catch((failure: unknown) => { console.error(failure); app.exit(1) })
}

protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
    codeCache: true,
  },
}])

interface RuntimeResources {
  readonly nodeBin: string
  readonly node: string
  readonly pnpm: string
  readonly orsus: string
}

interface DevelopmentBundleStamp {
  readonly home?: string
  readonly runtimeDir?: string
  readonly primaryRuntime?: string
}

function readDevelopmentBundleStamp(): DevelopmentBundleStamp | undefined {
  if (app.isPackaged) return undefined
  const resourcesPath = (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath
  if (typeof resourcesPath !== 'string' || resourcesPath === '') return undefined
  const stampPath = join(resourcesPath, 'orsus-development.json')
  if (!existsSync(stampPath)) return undefined
  try {
    const parsed: unknown = JSON.parse(readFileSync(stampPath, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const record = parsed as Record<string, unknown>
    return {
      ...(typeof record.home === 'string' && record.home !== '' ? { home: record.home } : {}),
      ...(typeof record.runtimeDir === 'string' && record.runtimeDir !== '' ? { runtimeDir: record.runtimeDir } : {}),
      ...(typeof record.primaryRuntime === 'string' && record.primaryRuntime !== '' ? { primaryRuntime: record.primaryRuntime } : {}),
    }
  } catch (_stampReadError) {
    // Unreadable or malformed development stamp falls back to explicit environment configuration.
    return undefined
  }
}

function runtimeResources(): RuntimeResources {
  const development = !app.isPackaged
  const stamp = development ? readDevelopmentBundleStamp() : undefined
  const node = process.execPath
  const nodeBin = development ? join(app.getAppPath(), 'scripts', 'node-bin') : join(process.resourcesPath, 'runtime', 'bin')
  const pnpm = (development ? process.env.ORSUS_DESKTOP_PNPM_ENTRY : undefined)
    ?? (development ? join(app.getAppPath(), 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
      : join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'))
  const orsus = (development ? process.env.ORSUS_DESKTOP_ORSUS_DIR : undefined)
    ?? (development ? (stamp?.runtimeDir ?? join(app.getAppPath(), '.desktop-build', 'development', 'project')) : join(app.getAppPath(), 'orsus'))
  return { node, nodeBin, pnpm, orsus }
}

async function resolveDevelopmentPrimaryRuntime(appRoot: string, orsus: string): Promise<string> {
  const configured = process.env.ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR
  if (configured !== undefined && configured !== '') return configured
  if (configured === '') {
    throw new Error('orsus desktop: ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR is required for an unpackaged launch')
  }
  const stampPrimaryRuntime = readDevelopmentBundleStamp()?.primaryRuntime
  if (stampPrimaryRuntime !== undefined && stampPrimaryRuntime !== '') return stampPrimaryRuntime
  if (process.platform !== 'darwin' || process.env.ORSUS_DESKTOP_DEV_APP !== '1') {
    throw new Error('orsus desktop: ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR is required for an unpackaged launch')
  }
  // Older canonical macOS launchers identify the development app without recording its runtime path.
  const { schemaVersion, platform, arch, release } = readDesktopRuntime(orsus)
  // The descriptor reader forwards the on-disk schema unchanged, including unsupported versions.
  const diskVersion: number = schemaVersion
  if (diskVersion !== 1 || platform !== 'darwin' || arch !== process.arch || (arch !== 'arm64' && arch !== 'x64')) {
    throw new Error('orsus desktop: incompatible development runtime descriptor. Run pnpm run start:desktop to prepare it.')
  }
  const directory = join(appRoot, '.desktop-build', 'targets', `mac-${arch}`, 'runtime', 'primary-runtime')
  let metadata: unknown
  try {
    metadata = JSON.parse(await readFile(join(directory, 'runtime.json'), 'utf8'))
  } catch (cause) {
    throw new Error(`orsus desktop: cannot read primary runtime metadata in ${directory}. Run pnpm run start:desktop to prepare it.`, { cause })
  }
  if (typeof metadata !== 'object' || metadata === null || !('desktopVersion' in metadata) || metadata.desktopVersion !== release.version
    || !('platform' in metadata) || metadata.platform !== platform || !('arch' in metadata) || metadata.arch !== arch) {
    throw new Error(`orsus desktop: incompatible primary runtime metadata in ${directory}. Run pnpm run start:desktop to prepare it.`)
  }
  return directory
}

function developmentHostInspectPort(enabled: boolean): number | undefined {
  const configured = process.env.ORSUS_DESKTOP_HOST_INSPECT_PORT
  if (!enabled || configured === undefined || configured === '') return undefined
  const port = Number(configured)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('orsus desktop: ORSUS_DESKTOP_HOST_INSPECT_PORT must be an integer from 1 through 65535')
  }
  return port
}

/**
 * Opaque chrome fallback matching the built-in sidebar palette (the
 * `--dsw-bg-chrome` token of each theme). An approximation for
 * custom themes: Windows swaps in the renderer's measured palette over the
 * windowsAppearance IPC, and macOS shows it only while minimized or hidden.
 * @returns the sidebar fill hex for the active system color scheme.
 */
function chromeFallbackFill(): string {
  return nativeTheme.shouldUseDarkColors ? '#0b0b0d' : '#f6f6f8'
}

/**
 * Add the effective Desktop palette to a first-party or Platform authorization URL so the
 * login page opens in the application's theme without mutating external OAuth
 * provider URLs such as Google or GitHub.
 * @param authorizeUrl - validated authorization URL.
 * @param platformOrigin - Platform origin (or Platform page URL) eligible for `theme`.
 * @returns the authorization URL carrying `theme=light` or `theme=dark` for
 * loopback `/auth/authorize` or when its origin matches `platformOrigin`.
 */
function platformLoginUrl(authorizeUrl: string, platformOrigin?: string): string {
  const url = new URL(authorizeUrl)
  const isLocalAuth = url.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && url.pathname === '/auth/authorize'
  if (isLocalAuth) {
    url.searchParams.set('theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
    return url.href
  }
  if (platformOrigin === undefined || platformOrigin === '') return url.href
  try {
    if (url.origin !== new URL(platformOrigin).origin) return url.href
  } catch {
    return url.href
  }
  url.searchParams.set('theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  return url.href
}

/** A start longer than this shows the main window, whose boot page says that Orsus is still loading. */
const STARTUP_WINDOW_DELAY_MS = 2_000

/** Cleanup beyond this ends the process anyway, because it holds the instance lock without a window or a tray icon. */
const QUIT_CLEANUP_LIMIT_MS = 30_000

function createWindow(preload: string, show = false, primary = false): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 520,
    minHeight: 600,
    show,
    ...(process.platform === 'win32' && primary ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: { height: WINDOWS_TITLEBAR_HEIGHT, color: chromeFallbackFill(),
        symbolColor: nativeTheme.shouldUseDarkColors ? '#f2f2f6' : '#222227' },
    } : {}),
    // hiddenInset places traffic lights inside the sidebar; sidebar vibrancy
    // needs a transparent window background to show through the page.
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 16, y: 18 },
      vibrancy: 'sidebar' as const,
      // 'active' keeps the vibrancy material stable when the window blurs;
      // 'followWindow' washes the sidebar out behind an unfocused window.
      visualEffectState: 'active' as const,
      backgroundColor: '#00000000',
    } : {}),
    ...(process.platform === 'linux' ? {
      icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'resources', 'icon-windows.png'),
    } : {}),
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: primary,
      devTools: true,
    },
  })
  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    const toolWindow = primary ? toolWindowOptions({ url, frameName }, chromeFallbackFill()) : undefined
    if (toolWindow !== undefined) return { action: 'allow', overrideBrowserWindowOptions: toolWindow }
    if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('did-create-window', (child) => { guardToolWindow(child, (url) => { void shell.openExternal(url) }) })
  if (process.platform === 'darwin' || process.platform === 'win32') {
    // Fullscreen hides native window controls; overlays drop their caption clearance.
    const sendFullscreen = (): void => {
      if (!window.isDestroyed()) window.webContents.send(DESKTOP_IPC.windowFullscreen, window.isFullScreen())
    }
    window.on('enter-full-screen', sendFullscreen)
    window.on('leave-full-screen', sendFullscreen)
    // Reloads and navigations re-register the preload listener; resend the
    // current state so a fullscreen reload does not fall back to windowed CSS.
    window.webContents.on('did-finish-load', sendFullscreen)
  }
  if (process.platform === 'darwin') {
    // Deminiaturize reattaches the NSVisualEffectView material late
    // (electron/electron#25368), so a transparent window shows the desktop
    // through the sidebar until then. Paint an opaque base while minimized or
    // hidden so the deminiaturize animation and the reattachment gap show a
    // solid fill; restoring flips back, and the null -> 'sidebar' transition
    // forces the material to reattach.
    const applyBackdrop = (): void => {
      if (window.isDestroyed()) return
      if (window.isMinimized() || !window.isVisible()) {
        window.setVibrancy(null)
        window.setBackgroundColor(chromeFallbackFill())
      } else {
        window.setVibrancy('sidebar')
        window.setBackgroundColor('#00000000')
      }
    }
    window.on('minimize', applyBackdrop)
    window.on('hide', applyBackdrop)
    window.on('restore', applyBackdrop)
    window.on('show', applyBackdrop)
  }
  window.webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
    const items: MenuItemConstructorOptions[] = []
    if (isEditable) {
      items.push(
        { role: 'undo', enabled: editFlags.canUndo },
        { role: 'redo', enabled: editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: editFlags.canCut },
        { role: 'copy', enabled: editFlags.canCopy },
        { role: 'paste', enabled: editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: editFlags.canSelectAll },
      )
    } else if (selectionText.length > 0) {
      items.push({ role: 'copy', enabled: editFlags.canCopy })
    }
    // Empty accelerators suppress Electron's default shortcut labels for native roles.
    if (items.length > 0) {
      const messages = currentDesktopLocale().messages
      Menu.buildFromTemplate(items.map(item => ({
        ...item,
        ...(process.platform === 'win32' && item.role !== undefined && item.role in messages
          ? { label: messages[item.role as keyof typeof messages] } : {}),
        accelerator: '',
      }))).popup({ window })
    }
  })
  window.webContents.on('will-navigate', (event, url) => {
    const destination = new URL(url)
    const current = new URL(window.webContents.getURL())
    if (destination.protocol !== `${SCHEME}:`
      && !(destination.protocol === 'http:' && destination.origin === current.origin)) {
      event.preventDefault()
      if (['http:', 'https:'].includes(destination.protocol)) void shell.openExternal(url)
    }
  })
  return window
}

async function main(): Promise<void> {
  const desktopSettings = readDesktopSettings(app.getPath('userData'))
  void pruneCrashReports(app.getPath('logs'))
  const journalDirectory = process.env.ORSUS_DESKTOP_UPDATE_JOURNAL_DIR
  const updateJournal = journalDirectory === undefined ? undefined : new DesktopUpdateJournal(journalDirectory, app.getVersion())
  const resources = runtimeResources()
  const hasExplicitHomeOverride = Boolean(process.env[ORSUS_HOME_ENV]?.trim() || process.env[LEGACY_ORSUS_HOME_ENV]?.trim())
  if (!hasExplicitHomeOverride) {
    const stampHome = readDevelopmentBundleStamp()?.home
    if (stampHome !== undefined && stampHome !== '') {
      process.env[ORSUS_HOME_ENV] = stampHome
    }
  }
  const effectiveExplicitHomeOverride = Boolean(process.env[ORSUS_HOME_ENV]?.trim() || process.env[LEGACY_ORSUS_HOME_ENV]?.trim())
  if (!effectiveExplicitHomeOverride) {
    const primaryOrsusHome = defaultOrsusHome()
    if (existsSync(primaryOrsusHome)) {
      for (const legacyHome of [legacyDshHome(), legacyCantiluneHome()]) {
        if (!hasOrsusUserData(legacyHome)) continue
        const merged = await mergeLegacyHomeOnce(primaryOrsusHome, legacyHome).catch((error: unknown) => {
          console.warn(`desktop home migration: failed merging ${legacyHome} into ${primaryOrsusHome}`, error)
          return undefined
        })
        if (merged?.merged === true) {
          console.info(`desktop home migration: copied ${String(merged.copiedFiles.length)} missing file(s) from ${legacyHome} into ${primaryOrsusHome}`)
        }
      }
    }
  }
  const paths = resolveDesktopPaths()
  const startWindow = new StartWindowMemory(app.getPath('userData'))
  const lastStart = startWindow.read([paths.home, paths.profile])
  const backupHome = paths.home
  if (backupHome !== undefined) {
    assertUserDataDecoupledFromRuntime(backupHome, resources.orsus)
    const recoveryOutcome = await beginPendingUpdateVerification(backupHome).catch((error: unknown) => {
      console.error('desktop update backup: startup recovery check failed', error)
      return undefined
    })
    if (recoveryOutcome?.status === 'restored') {
      console.warn(
        `desktop update backup: restored ${String(recoveryOutcome.restoredFiles.length)} file(s) from ${recoveryOutcome.backupDir} after failed startup migration (${recoveryOutcome.fromVersion} -> ${recoveryOutcome.toVersion})`,
      )
    }
  }
  const development = !app.isPackaged
  const primaryRuntime = development
    ? await resolveDevelopmentPrimaryRuntime(app.getAppPath(), resources.orsus)
    : join(process.resourcesPath, 'runtime', 'primary-runtime')
  const activeProject = paths.profile
  const manager = new DesktopProjectManager(paths, resources)
  // Dock and Finder launches inherit only launchd's environment; every Host shares one login-shell read.
  const loginShellRead = new AbortController()
  // The probe runs in its own process group, which outlives Desktop unless the read is aborted.
  app.on('will-quit', () => { loginShellRead.abort() })
  const loginShell = readDesktopLoginShellEnvironment(process.env, resolveDesktopLoginShellConfig(process.env), {
    signal: loginShellRead.signal,
  }).then((result) => {
    for (const failure of result.failures) console.warn(`desktop login shell: ${failure.shell} failed (${failure.reason})`)
    return result.environment
  })
  let hostEnvironment: NodeJS.ProcessEnv = process.env
  const prepareHostEnvironment = async (): Promise<void> => { hostEnvironment = await loginShell }
  let quitPhase: 'idle' | 'stopping' | 'ready' = 'idle'
  let startup: Promise<void> | undefined
  let workspaceRecovery: Promise<void> | undefined
  let mainWindow: BrowserWindow | undefined
  let welcomeWindow: BrowserWindow | undefined
  let enteredWorkspace = false
  // The person opened the start window from a workspace that needs no sign-in, so closing it leads back there.
  let startIsOptional = false
  // NSIS passes --updated when it launches the application after installation.
  let raiseAfterUpdate = process.platform === 'win32' && process.argv.includes('--updated')
  let shellInstallerOwnsQuit = false
  let requireCleanStop = false
  let updateStoppedHost = false
  let updateStopFailure: DesktopHostUncleanExitError | undefined
  let updateState: DesktopUpdateState = { phase: 'idle' }
  const systemLanguages = app.getPreferredSystemLanguages()
  let locale = resolveDesktopStartupLocale(lastStart?.locale ?? null, systemLanguages)
  windowsLanguage = locale.id
  let mandatoryPolicy: DesktopMandatoryUpdatePolicy | undefined
  let mandatoryUI: DesktopMandatoryUpdateWindow | undefined
  let policyAuth: DesktopPolicyTestAuth | undefined
  let tray: DesktopTray | undefined
  let screenTray: DesktopTray | undefined
  let mainWindowSteppedAsideForScreen = false
  let screenShell: DesktopScreenShell | undefined
  /** Creates the screen shell and returns why it could not; set once startup reaches it. */
  const screenShellStarter: { start?: () => unknown } = {}
  let offeringScreenShell: Promise<void> | undefined
  const offerScreenShell = async (): Promise<void> => {
    while (screenShell === undefined && screenShellStarter.start !== undefined && !shuttingDown) {
      const failure = screenShellStarter.start()
      // A new shell learns here of a Host that started before it existed.
      if (failure === undefined) {
        if (backendReady) (screenShell as DesktopScreenShell | undefined)?.hostReady()
        return
      }
      const { response } = await ordinaryMessageBox({
        type: 'warning', title: locale.messages.screenStartFailedTitle, message: locale.messages.screenStartFailed,
        detail: failure instanceof Error ? failure.message : '',
        buttons: [locale.messages.retryStart, locale.messages.updateAcknowledge], defaultId: 0, cancelId: 1,
      })
      if (response !== 0) return
    }
  }
  const windowProtection = process.platform === 'win32'
    ? new ScreenWindowProtection({
      windows: () => BrowserWindow.getAllWindows(),
      mainWindow: () => mainWindow,
      keep: window => screenShell?.isOverlayWindow(window) === true,
    })
    : undefined
  if (windowProtection !== undefined) {
    app.on('browser-window-created', (_event, window) => { windowProtection.windowCreated(window) })
  }
  let agentTabViews: DesktopAgentTabViews | undefined
  let activeDesktopHost: DesktopHostProcess | undefined
  /**
   * The operating system is ending the session: the quit skips its confirmation. Windows sets it
   * on the definitive session-end message. macOS sets it on the power-off notification, which
   * another application can still cancel, so the next focus or show of the main window clears it.
   */
  let sessionEnding = false
  const isQuitting = (): boolean => quitPhase !== 'idle'
  const currentMainWindow = (): BrowserWindow | undefined => mainWindow
  const ordinaryDialogs = new Set<AbortController>()
  const currentDialogWindow = (): BrowserWindow | undefined => welcomeWindow ?? mainWindow
  const updateOverlays = new DesktopUpdateOverlays()
  const updateDialog = new DesktopUpdateDialog(fileURLToPath(new URL('./preload-update-dialog.cjs', import.meta.url)), () => locale, updateOverlays)
  const isMandatory = (): boolean => mandatoryPolicy?.state.blocking === true
  const ordinaryMessageBox = async (options: UpdateDialogOptions): Promise<Electron.MessageBoxReturnValue> => {
    const controller = new AbortController()
    ordinaryDialogs.add(controller)
    try {
      const parent = currentDialogWindow()
      if (parent === undefined) return { response: options.cancelId ?? 0, checkboxChecked: false }
      return await updateDialog.show(parent, { ...options, signal: controller.signal })
    }
    finally { ordinaryDialogs.delete(controller) }
  }
  // Copy comes from the same locale as the update prompts so the dialog
  // chrome and its content never mix languages.
  const showAbout = async (): Promise<void> => {
    await ordinaryMessageBox({ type: 'info', title: locale.messages.aboutMenu, message: locale.messages.aboutProduct,
      detail: formatDesktopMessage(locale.messages.aboutVersion, { version: app.getVersion() }),
      buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
  }
  const commandManager = new DesktopCommandManager({
    resources: process.resourcesPath,
    isPackaged: app.isPackaged,
    isInstalledLocation: () => process.platform !== 'darwin' || app.isInApplicationsFolder(),
    isInstalling: () => updateState.phase === 'installing',
    isQuitting,
    messages: () => currentDesktopLocale().messages,
    show: ordinaryMessageBox,
  })
  const appPreload = fileURLToPath(new URL('./preload-app.cjs', import.meta.url))
  const applicationUrl = `${SCHEME}://app/`
  let hostUrl: string | undefined
  let hostCookie: string | undefined
  const browserGuests = new DesktopBrowserGuests(() => hostUrl)
  browserGuests.onShareChanged((change) => { agentTabViews?.sharingChanged(change) })
  browserGuests.onAgentIdle((sessionId) => { agentTabViews?.agentIdle(sessionId) })
  const ensureAgentTabViews = (): DesktopAgentTabViews => {
    agentTabViews ??= new DesktopAgentTabViews({
      shared: browserGuests,
      hostUrl: () => hostUrl,
      getDockWindow: () => {
        const win = currentMainWindow()
        return win === undefined ? undefined : adaptElectronWindowForAgentTab(win)
      },
      sendToHost: (message) => {
        if (activeDesktopHost !== undefined) {
          activeDesktopHost.sendAgentTabMessage(message)
        } else {
          backend.host?.sendAgentTabMessage(message)
        }
      },
    })
    return agentTabViews
  }
  const doubanAuth = new DesktopDoubanNativeAuth(currentDialogWindow)
  const feedBrowser = new DesktopFeedBrowser(() => hostUrl, {
    timeoutMs: 30000, maxItems: 30, maxBytes: 16777216, maxReads: 4,
  })
  let feedAdmission = false
  let welcomeBackend: DesktopWelcomeBackend | undefined
  const welcomeReady = Promise.withResolvers<undefined>()
  /** The welcome page can open before the Host, so its requests wait for the first ready Host. */
  const readyWelcomeBackend = async (): Promise<DesktopWelcomeBackend> => {
    await welcomeReady.promise
    if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return welcomeBackend
  }
  let reportedLaunch = false
  let analyticsEnabled = false
  const track = async <K extends keyof ProductEventMap>(eventName: K, attributes: ProductEventMap[K]): Promise<void> => {
    const event = { eventName, attributes, timestamp: Date.now() } as ProductEvent
    try {
      if (analyticsEnabled) await welcomeBackend?.report(event)
    } catch (_error) { /* Analytics cannot interrupt native actions. */ }
  }
  let stopAccount: (() => void) | undefined
  let openedAuthorization: string | undefined
  let returnedAttempt: string | undefined
  let welcomeRegistrationPending = false
  let pendingWelcomeNotice: WelcomeNotice | undefined
  let wasSignedInOrExpired = false
  const assertProductSender = (event: IpcMainInvokeEvent): void => {
    assertDesktopSender(event, ['app'])
    if (mainWindow === undefined || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
      || event.senderFrame === null || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('orsus desktop: rejected IPC from an unowned renderer')
    }
  }
  let navigation: { window: BrowserWindow; url: string; promise: Promise<void> } | undefined
  const navigateMain = (url: string): Promise<void> => {
    const window = mainWindow
    if (isQuitting() || window === undefined || window.isDestroyed()) return Promise.resolve()
    if (navigation?.window === window && navigation.url === url) return navigation.promise
    const next = { window, url, promise: Promise.resolve() }
    next.promise = window.loadURL(url).catch((error: unknown) => {
      if (isQuitting() || shuttingDown || window.isDestroyed() || navigation !== next
        || (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) return
      navigation = undefined
      throw error
    })
    navigation = next
    return next.promise
  }
  const platformView = new DesktopPlatformView(join(app.getAppPath(), 'lib', 'preload-platform-account.cjs'),
    () => locale.id === 'zh-CN' ? 'zh_CN' : 'en_US',
    process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : null)
  const authReturnTemplate = join(app.isPackaged ? app.getAppPath() + '.unpacked' : app.getAppPath(), 'renderer', 'auth-return.html')
  let searxngOrigin = DESKTOP_SEARXNG_ORIGIN
  const backend = new DesktopBackendController((onFailure) => {
    const hostInspectPort = developmentHostInspectPort(development)
    let acceptingHostFeeds = true
    const hostFeedsAllowed = () => acceptingHostFeeds && !isQuitting() && !shuttingDown && updateState.phase !== 'installing'
    const hostRoot = development ? resources.orsus : join(`${app.getAppPath()}.unpacked`, 'orsus')
    const host = new DesktopHostProcess(desktopHostNode(primaryRuntime), hostRoot, activeProject,
      hostInspectPort, {
        ...hostEnvironment,
        ORSUS_CLIENT_VERSION: desktopClientVersion(),
        ORSUS_SYSTEM_LANGUAGE: locale.id,
        ORSUS_DESKTOP_AUTH_RETURN_TEMPLATE: authReturnTemplate,
        ORSUS_SEARXNG_BASE_URL: searxngOrigin,
      }, onFailure,
      primaryRuntime,
      resources, (next) => { platformView.setSession(next) }, {
        catalog: () => feedBrowser.catalog(),
        authorizeDouban: (url, signal) => hostFeedsAllowed() ? doubanAuth.authorize(url, signal) : Promise.resolve(null),
        accountKey: (source, flow, signal, scope, resource) => hostFeedsAllowed()
          ? feedBrowser.accountKey(source, flow, signal, scope, resource) : Promise.resolve(null),
        read: (source, flow, input, signal, expectedAccountKey) => hostFeedsAllowed()
          ? feedBrowser.collectForHost(source, flow, input, signal, expectedAccountKey) : Promise.resolve({ status: 'unavailable' }),
        search: (source, query, signal, expectedAccountKey) => hostFeedsAllowed()
          ? feedBrowser.searchForHost(source, query, signal, expectedAccountKey) : Promise.resolve({ status: 'unavailable' }),
        detail: (source, flow, item, signal, expectedAccountKey) => hostFeedsAllowed()
          ? feedBrowser.readDetailForHost(source, flow, item, signal, expectedAccountKey) : Promise.resolve({ status: 'unavailable' }),
      }, (screenMessage) => {
        screenShell?.handleHostMessage(screenMessage)
      }, (agentTabMessage) => {
        if (host !== activeDesktopHost) return
        void ensureAgentTabViews().handleHostMessage(agentTabMessage).catch((error: unknown) => {
          if ('requestId' in agentTabMessage && 'tabId' in agentTabMessage && host === activeDesktopHost) {
            host.sendAgentTabMessage({
              type: 'agentTab.error', requestId: agentTabMessage.requestId, tabId: agentTabMessage.tabId,
              code: 'TAB_OPERATION_FAILED', message: locale.messages.agentTabActionFailed,
            })
          }
          console.error('desktop agent tab handler failed', error)
        })
      })
    activeDesktopHost = host
    return {
      start: async () => {
        const ready = await host.start()
        if (screenShell !== undefined) {
          host.sendScreenMessage({ type: 'screen.shortcut.status', status: screenShell.inspect().shortcutStatus })
        }
        hostCookie = await authenticateWebHost(ready.url)
        hostUrl = ready.url
        if (queuedDeepLink !== undefined) {
          const pending = queuedDeepLink
          queuedDeepLink = undefined
          handleDeepLink(pending)
        }
        welcomeBackend = await connectDesktopWelcome(ready.url, (input, init) => net.fetch(input, init), async () => (await session.defaultSession.cookies.get({ url: ready.url })).map(cookie => `${cookie.name}=${cookie.value}`).join('; '))
        analyticsEnabled = await welcomeBackend.analyticsEnabled().catch(() => false)
        if (!reportedLaunch) { reportedLaunch = true; void track('desktop_app_launch', {}) }
        stopAccount?.()
        const accountBackend = welcomeBackend.account
        let previousAccountStatus: AccountView['status'] | undefined
        let hadActiveSignInAttempt = false
        const bringAppWindowToFront = (): void => {
          const win = welcomeWindow ?? mainWindow
          if (win && !win.isDestroyed()) {
            revealWindow(win)
            win.focus()
          }
          if (process.platform === 'darwin') app.focus({ steal: true })
        }
        stopAccount = accountBackend.watch((state) => {
          if (isQuitting()) return
          if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
          const attempt = state.attempt
          const attemptActive = attempt !== null && ['initializing', 'waiting-browser', 'exchanging', 'committing'].includes(attempt.phase)
          const authorizeUrl = attempt?.phase === 'waiting-browser' ? attempt.authorizeUrl : undefined
          const authorization = attempt !== null && authorizeUrl !== undefined ? `${attempt.id}\n${authorizeUrl}` : undefined
          if (authorization !== undefined && authorizeUrl !== undefined && openedAuthorization !== authorization) {
            openedAuthorization = authorization
            void shell.openExternal(platformLoginUrl(authorizeUrl, state.links.usageUrl)).catch(() => undefined)
          }
          const attemptFinished = (attempt?.phase === 'failed' || attempt?.phase === 'expired' || attempt?.phase === 'succeeded') && returnedAttempt !== attempt.id
          const signInCompleted = state.status === 'credential-stored'
            && (previousAccountStatus === 'signed-out'
              || (hadActiveSignInAttempt && (attempt === null || attempt.phase === 'succeeded'))
              || (attempt?.phase === 'succeeded' && returnedAttempt !== attempt.id))
          if (attemptFinished) {
            returnedAttempt = attempt.id
            focusPrimaryWindow()
            if (process.platform === 'darwin') app.focus({ steal: true })
          }
          // Only a person this device meets for the first time is asked for a name and a picture.
          if (attempt?.phase === 'succeeded' && welcomeWindow !== undefined && !enteredWorkspace) welcomeRegistrationPending = attempt.created === true
          if (!welcomeRegistrationPending && state.status === 'credential-stored' && welcomeWindow !== undefined && (attempt === null || attempt.phase === 'succeeded')) {
            void enterWorkspace({ activate: signInCompleted }).then(() => {
              if (signInCompleted) bringAppWindowToFront()
            }).catch(() => undefined)
          } else if (signInCompleted) {
            bringAppWindowToFront()
          }
          const signedOut = wasSignedInOrExpired && state.status === 'signed-out' && state.expired !== true
          const ended = previousAccountStatus === 'credential-stored' && state.expired === true
          if (signedOut || ended) {
            void readWelcomeState().then(async (value) => {
              // A sign-in happens only at the start, so signing out leads there. A sign-in that ended by itself leaves
              // a person with an API key at work.
              if ((signedOut || needsWelcome(value)) && !isQuitting()) {
                await returnToStart(signedOut ? 'signed-out' : 'session-expired')
                if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
              }
              return undefined
            }).catch((error: unknown) => { console.error('desktop welcome: could not open after sign-out', error) })
          }
          previousAccountStatus = state.status
          hadActiveSignInAttempt = attemptActive
          wasSignedInOrExpired = state.status === 'credential-stored' || state.expired === true
        }, () => {
          // The stream reconnects; a transport failure does not change account state.
        }, undefined, (enabled) => { analyticsEnabled = enabled })
        feedAdmission = true
      },
      stop: async () => {
        acceptingHostFeeds = false
        feedAdmission = false
        if (activeDesktopHost === host) {
          agentTabViews?.closeAll('host-stopped')
          activeDesktopHost = undefined
        }
        await Promise.all([feedBrowser.releaseAll(), doubanAuth.releaseAll()])
        analyticsEnabled = false
        stopAccount?.()
        try { await host.stop(requireCleanStop) }
        catch (error) {
          if (!requireCleanStop || !(error instanceof DesktopHostUncleanExitError)) throw error
          // Backend cleanup succeeded; installation still rejects the unsuccessful task teardown.
          updateStopFailure = error
        }
      },
      updateTasks: (action: 'inspect' | 'lock' | 'unlock') => host.updateTasks(action),
      inspectQuit: () => host.inspectQuit(),
      sendScreenMessage: (message: DesktopToHostScreenMessage) => host.sendScreenMessage(message),
      sendAgentTabMessage: (message: DesktopToHostAgentTabMessage) => host.sendAgentTabMessage(message),
    }
  }, (state) => {
    if (state.phase === 'error') {
      screenShell?.hostLost()
      // A Host that ends during use is replaced; a first start that fails is shown to the person at once.
      if (backendReady || restartingHost) void hostRestarts.failed(state.failure)
      else reportFatal(state.failure, 'host')
    } else if (!shuttingDown) {
      backendReady = state.phase === 'ready'
      // Only a ready backend hands out its Host, so what was asked while it started is sent from here.
      if (backendReady) screenShell?.hostReady()
    }
  })
  let restartingHost = false
  const hostRestarts = new DesktopHostRestarts({
    allowed: () => !isQuitting() && !shuttingDown && !recovery.active && updateState.phase !== 'installing',
    record: (failure) => {
      restartingHost = true
      console.error(failure)
      void persistCrashReport(failure, 'host')
    },
    start: async () => {
      const hostReady = backend.start(prepareHostEnvironment)
      startup = hostReady
      try { await hostReady }
      finally { if (startup === hostReady) startup = undefined }
    },
    resume: async () => {
      restartingHost = false
      if (!enteredWorkspace) return
      // The replacement has a new port and credential, so the page loads again.
      navigation = undefined
      await navigateMain(applicationUrl)
    },
    giveUp: (failure) => {
      restartingHost = false
      if (!isQuitting()) reportFatal(failure, 'host')
    },
  })

  const updateErrors = new WeakMap<DesktopUpdateState, Promise<void>>()
  const showUpdateFailure = (state: DesktopUpdateState): Promise<void> => {
    if (state.phase !== 'error') return Promise.resolve()
    if (isMandatory()) { mandatoryUI?.sync(); return Promise.resolve() }
    let shown = updateErrors.get(state)
    if (shown === undefined) {
      shown = ordinaryMessageBox({ type: 'error', title: locale.messages.updateFailedTitle,
        message: desktopUpdateErrorSummary(state, locale.messages),
        technicalDetails: state.technicalDetails ?? state.message ?? '' }).then(() => {})
      updateErrors.set(state, shown)
    }
    return shown
  }
  const publishUpdate = (state: DesktopUpdateState): DesktopUpdateState => {
    updateJournal?.state(state)
    updateState = state
    mandatoryUI?.sync()
    if (state.phase === 'downloading' || state.phase === 'verifying') {
      const percent = Math.floor(state.percent ?? 0)
      updateDialog.updateProgress({ percent, label: state.phase === 'verifying' ? locale.messages.updateVerifying
        : formatDesktopMessage(locale.messages.updateDownloading, { percent: String(percent) }) })
    }
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(DESKTOP_IPC.updatesPresentation, presentDesktopUpdate(state))
    }
    if (state.phase === 'error' && state.failedOperation !== 'check') {
      const restoreHost = state.failedOperation === 'install' && updateStoppedHost && !isQuitting()
      shellInstallerOwnsQuit = false
      updateStoppedHost = false
      if (restoreHost) {
        // Only confirmed process exit permits replacement before another installation confirmation.
        const hostReady = backend.start(prepareHostEnvironment)
        startup = hostReady
        const recovery = hostReady.then(async () => {
          if (isQuitting()) return
          // A replacement Host can have a new port, cookie, or boot injections even at the same URL.
          navigation = undefined
          await navigateMain(applicationUrl)
          if (backend.host !== undefined) updateJournal?.action('workspace-ready')
        })
        workspaceRecovery = recovery
        void recovery.catch((error: unknown) => { reportFatal(error, 'main') }).finally(() => {
          if (startup === hostReady) startup = undefined
          if (workspaceRecovery === recovery) workspaceRecovery = undefined
        })
      }
      void showUpdateFailure(state).catch((error: unknown) => { console.error(error) })
    }
    return state
  }

  const readWelcomeState = async () => {
    if (backend.host === undefined || welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return welcomeBackend.read()
  }
  stopForRecovery = () => backend.close()

  let stopSearxng: DesktopSearxngProcess['stop'] | undefined
  let searxngStarting: Promise<void> | undefined
  /** Settles once the search address is known, so the Host does not wait for the search service to listen. */
  const startSearxng = (): Promise<void> => {
    if (stopSearxng !== undefined) return Promise.resolve()
    if (searxngStarting !== undefined) return searxngStarting
    const announced = Promise.withResolvers<undefined>()
    void startDesktopSearxng({
      home: join(paths.profile, '..', '..'),
      dataDirectory: app.getPath('userData'),
      primaryRuntime,
      onOrigin: (origin) => { searxngOrigin = origin; announced.resolve(undefined) },
    }).then(async (searxng) => {
      searxngOrigin = searxng.origin
      if (isQuitting()) await searxng.stop()
      else stopSearxng = () => searxng.stop()
    }).catch((searxngError: unknown) => {
      searxngStarting = undefined
      console.warn('desktop: bundled SearXNG unavailable; continuing with direct web-search fallback', searxngError)
    }).finally(() => { announced.resolve(undefined) })
    searxngStarting = announced.promise
    return searxngStarting
  }
  const reconcileBackend = (): Promise<void> => {
    startup ??= (async () => {
      await navigateMain(applicationUrl)
      await startSearxng()
      await backend.start(async () => {
        await Promise.all([manager.applyRelease(), prepareHostEnvironment()])
      })
      if (backend.host !== undefined) await openInitialWindow()
      if (backend.host !== undefined) {
        updateJournal?.action('workspace-ready')
        if (backupHome !== undefined) {
          void completePendingUpdateVerification(backupHome).catch((backupError: unknown) => {
            console.warn('desktop update backup: post-boot cleanup failed', backupError)
          })
        }
      }
      // The existing Web document resumes through the boot IPC response.
    })().catch((error: unknown) => {
      updateJournal?.action('workspace-failed')
      if (backupHome !== undefined) {
        // Another program, a lock, or a damaged file is no fault of the update: the next start must not roll back.
        void (startupProblemOf(error) === undefined
          ? markPendingUpdateFailed(backupHome, desktopErrorState(error).message)
          : deferPendingUpdateVerification(backupHome)).catch(() => undefined)
      }
      reportFatal(error, 'main')
      throw error
    }).finally(() => { startup = undefined })
    return startup
  }

  const givenProxy = environmentProxy(process.env)
  const updateSession = givenProxy === undefined ? undefined : session.fromPartition('orsus-updates')
  if (givenProxy !== undefined) await updateSession?.setProxy(givenProxy)
  const updateFetch: typeof fetch = (input, init) => {
    const url = input instanceof URL ? input.href : input
    return updateSession === undefined ? net.fetch(url, init) : updateSession.fetch(url, init)
  }
  const manifest: unknown = JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8'))
  const updateChannel = desktopUpdateChannel(manifest)
  const githubUpdater = new GitHubReleaseUpdater(resolveGitHubReleaseUpdaterConfig(process.env, manifest, {
    allowPrerelease: updateChannel === 'nightly',
    fetchImpl: updateFetch,
    launchInstaller: async (artifact) => {
      await applyDownloadedArtifact(artifact, {
        unattended: true,
        execPath: process.execPath,
        pid: process.pid,
        openFallback: async (filePath) => {
          const openError = await shell.openPath(filePath)
          if (openError !== '') throw new Error(openError)
        },
      })
      quitWithoutConfirmation()
    },
  }))
  const updates = new DesktopUpdateCoordinator(
    publishUpdate,
    async (restartOptions) => {
      await commandManager.idle()
      await workspaceRecovery
      await startup?.catch(() => undefined)
      const host = backend.host
      if (host === undefined) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
      const active = await host.updateTasks('inspect')
      const ready = desktopUpdateReadyConfirmation(locale.messages, updates.state.version ?? '', process.platform)
      const confirmation: Electron.MessageBoxOptions = {
        type: active ? 'warning' : 'info', title: locale.messages.updateTitle,
        message: active ? locale.messages.updateActiveTasks : locale.messages.updateDownloadComplete,
        detail: active ? locale.messages.updateActiveTasksDetail : ready.detail,
        buttons: active ? [locale.messages.updateStopTasks, locale.messages.updateLater]
          : [locale.messages.updateRestartNow, locale.messages.updateRestartLater],
        defaultId: 1, cancelId: 1,
      }
      if (isMandatory()) {
        if (!await mandatoryUI?.confirm(updates.state.version ?? '', active)) return false
      } else if (restartOptions?.oneClick !== true) {
        const parent = currentDialogWindow()
        if (parent === undefined) return false
        const result = await updateDialog.show(parent, confirmation)
        if (result.response !== 0 || isMandatory()) return false
      }
      // The update lock rejects new HTTP requests, including analytics intake.
      await track('desktop_upgrade_install_restart_click', {})
      if (backend.host !== host) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
      try {
        const stillActive = await host.updateTasks('lock')
        if (restartOptions?.oneClick !== true && stillActive && !active) {
          throw new DesktopUpdatePreparationError('tasks-changed', locale.messages.updateTasksChanged)
        }
        mandatoryUI?.preparingRestart(stillActive)
        // The embedded Platform document holds credentials issued by the Host that is about to stop.
        await platformView.closeAndWait()
        requireCleanStop = true
        updateStopFailure = undefined
        await backend.stop()
        updateStoppedHost = true
        await stopSearxng?.().catch((searxngError: unknown) => { console.error(searxngError) })
        // The backend's async cleanup callback can assign this after the reset above.
        const stopFailure = updateStopFailure as DesktopHostUncleanExitError | undefined
        if (stopFailure !== undefined) throw new DesktopUpdatePreparationError('stop-failed', locale.messages.updateStopFailed, stopFailure.message)
        if (backupHome !== undefined) {
          await createPreUpdateBackup({
            orsusHome: backupHome,
            fromVersion: app.getVersion(),
            toVersion: updates.state.version ?? 'unknown',
          })
        }
        updateJournal?.action('install-confirmed')
        shellInstallerOwnsQuit = true
      } catch (error) {
        if (!updateStoppedHost) await host.updateTasks('unlock').catch((unlockError: unknown) => { console.error(unlockError) })
        throw error
      } finally {
        requireCleanStop = false
      }
      return true
    },
    undefined, undefined, undefined,
    (success, reason) => { void track('desktop_upgrade_download_result', { is_success: success, ...reason === undefined ? {} : { error_reason: reason } }) },
    updateChannel,
    githubUpdater,
  )

  const updateSchedule = new DesktopUpdateSchedule(updates, resolveDesktopUpdateScheduleConfig(process.env))

  const downloadUpdate = async (version: string): Promise<DesktopUpdateState> => {
    void track('desktop_upgrade_click', {})
    updateJournal?.action('download-requested')
    const controller = new AbortController()
    const parent = currentDialogWindow()
    const progress = !isMandatory() && parent !== undefined ? updateDialog.show(parent, {
      title: locale.messages.updateTitle,
      message: formatDesktopMessage(locale.messages.updateReleaseTitle, { version }),
      ...(updates.state.notes === undefined ? {} : { notes: updates.state.notes }),
      progress: { label: formatDesktopMessage(locale.messages.updateDownloading, { percent: '0' }), percent: 0 },
      buttons: [locale.messages.updateHideProgress], cancelId: 0, signal: controller.signal,
    }) : undefined
    if (progress !== undefined) ordinaryDialogs.add(controller)
    let state: DesktopUpdateState
    try { state = await updates.download(version) }
    finally {
      ordinaryDialogs.delete(controller)
      controller.abort()
      await progress
    }
    if (state.phase !== 'ready' || isQuitting()) return state
    // Only a completed user-driven download opens this prompt; cancelling installation does not reopen it.
    // A confirmation on a hidden window would go unseen, so it waits for the next show; the mandatory
    // flow keeps its own taskbar and Dock attention instead.
    if (!isMandatory()) await windowShown()
    if (isQuitting()) return state
    return updates.install(version)
  }
  const windowShown = (): Promise<void> => new Promise((resolve) => {
    const window = currentDialogWindow()
    if (window === undefined || window.isDestroyed() || window.isVisible()) { resolve(); return }
    window.once('show', () => { resolve() })
    window.once('closed', () => { resolve() })
  })

  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url)
    if (url.hostname === 'yangshipin-widget') return serveYangshipinWidget(request)
    if (url.hostname === 'bereal-widget') {
      return serveBeRealWidget(request, join(resources.orsus, 'node_modules', '@moonweaveai', 'orsus-web-frontend', 'dist'))
    }
    // Shell-owned documents live in the application bundle and never pass through the Host.
    if (url.hostname === 'shell') return serveWebDocument(request, join(app.getAppPath(), 'renderer'))
    if (url.hostname === SCREEN_BAR_HOST) {
      return Promise.resolve(serveScreenBarDocument(request, { bundleDir: join(app.getAppPath(), 'lib', 'screen-bar') }))
    }
    if (url.hostname === SCREEN_OVERLAY_HOST) return Promise.resolve(serveScreenOverlayDocument(request))
    if (url.hostname === 'app') {
      if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/')
        || ['/favicon.svg', '/manifest.webmanifest'].includes(url.pathname)) {
        return serveWebDocument(request, join(resources.orsus, 'node_modules', '@moonweaveai', 'orsus-web-frontend', 'dist'))
      }
      if (backend.host === undefined || hostUrl === undefined || hostCookie === undefined) {
        return Promise.resolve(new Response(null, { status: 503 }))
      }
      return forwardWebRequest(request, hostUrl, hostCookie)
    }
    return Promise.resolve(new Response(null, { status: 404 }))
  })

  installDesktopDirectoryPicker(() => mainWindow)
  installMicrophonePermissions(session.defaultSession, () => mainWindow?.webContents, () => screenShell?.barWebContents())
  const shortcuts = installDesktopShortcuts(() => mainWindow, app.getPath('userData'),
    process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux', () => { refreshApplicationMenu() }, window => updateOverlays.input(window))
  app.on('will-quit', () => {
    shortcuts.dispose()
    screenShell?.dispose()
  })

  ipcMain.handle(DESKTOP_IPC.boot, async (event) => {
    assertDesktopSender(event, ['app'])
    await startup
    const host = activeDesktopHost
    if (host === undefined || backend.host === undefined || hostUrl === undefined) throw new Error('Desktop Host is unavailable')
    const injections = await host.bootInjections()
    if (host !== activeDesktopHost) throw new Error('Desktop Host changed during startup')
    return { injections, streamBaseUrl: new URL(hostUrl).origin }
  })

  ipcMain.handle(DESKTOP_IPC.bootFailed, (event, message: unknown) => {
    assertDesktopSender(event, ['app'])
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('orsus desktop: rejected startup failure from a non-primary frame')
    }
    if (typeof message !== 'string') throw new Error('orsus desktop: startup failure must be text')
    reportFatal(new Error(message), 'web-boot')
  })

  const assertFeedSender = (event: IpcMainInvokeEvent): void => {
    assertProductSender(event)
    if (!feedAdmission || shuttingDown || updateState.phase === 'installing') throw new Error('Desktop feeds are stopping')
  }
  registerDesktopFeedIpc(ipcMain, feedBrowser, assertFeedSender)

  ipcMain.handle(DESKTOP_IPC.browserAcquire, (event, workspace: unknown) => {
    assertProductSender(event)
    return browserGuests.acquire(event.sender, workspace)
  })
  ipcMain.handle(DESKTOP_IPC.browserRelease, (event, lease: unknown) => {
    assertProductSender(event)
    return browserGuests.release(event.sender, lease)
  })
  ipcMain.handle(DESKTOP_IPC.browserControl, (event, request: unknown) => {
    assertProductSender(event)
    browserGuests.control(event.sender, request)
  })

  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['ws://127.0.0.1/*', 'wss://127.0.0.1/*'] }, (details, callback) => {
    if (hostUrl === undefined || hostCookie === undefined || details.webContentsId !== mainWindow?.webContents.id) {
      callback({})
      return
    }
    const target = new URL(hostUrl)
    const requested = new URL(details.url)
    if (requested.host !== target.host || requested.protocol !== (target.protocol === 'https:' ? 'wss:' : 'ws:')) { callback({}); return }
    const headers = Object.fromEntries(Object.entries(details.requestHeaders).map(([name, value]) => [name.toLowerCase(), value]))
    if (headers.origin !== 'orsus-app://app') { callback({ cancel: true }); return }
    callback({ requestHeaders: { ...headers, origin: target.origin, cookie: hostCookie, 'sec-fetch-site': 'same-origin' } })
  })

  const assertMainApplication = (event: IpcMainInvokeEvent): BrowserWindow => {
    const owner = mainWindow
    if (owner === undefined || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame
      || !event.senderFrame.url.startsWith('orsus-app://app/')) throw new Error('Rejected Platform command')
    return owner
  }
  ipcMain.on(PLATFORM_IPC.bootstrap, (event) => {
    try { event.returnValue = platformView.bootstrap(event) }
    catch { event.returnValue = null }
  })
  ipcMain.handle(PLATFORM_IPC.open, (event, page: unknown, bounds: unknown) => {
    const owner = assertMainApplication(event)
    if (page !== 'usage' && page !== 'top-up') throw new Error('Invalid Platform page')
    return platformView.open(owner, page, platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.bounds, (event, bounds: unknown) => {
    assertMainApplication(event)
    platformView.setBounds(platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.close, (event) => { assertMainApplication(event); platformView.close() })
  // Only the main window may synchronize its palette with the native material.
  ipcMain.on(DESKTOP_IPC.nativeThemeSet, (event, source: unknown) => {
    if (mainWindow === undefined || event.sender !== mainWindow.webContents) return
    if (source === 'light' || source === 'dark' || source === 'system') nativeTheme.themeSource = source
  })
  ipcMain.handle(DESKTOP_IPC.localeBootstrap, async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame
      || new URL(event.senderFrame.url).origin !== new URL(applicationUrl).origin) {
      throw new Error('desktop welcome: rejected locale request from an unowned frame')
    }
    if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return { languages: systemLanguages, preference: await welcomeBackend.readLocalePreference() }
  })
  ipcMain.on(DESKTOP_IPC.localeChanged, (event, next: unknown) => {
    const window = mainWindow
    if (window === undefined || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
      || typeof next !== 'string') return
    const current = resolveDesktopStartupLocale(next, systemLanguages)
    if (current.id === locale.id) return
    locale = current
    screenShell?.setLocale(locale.id)
    platformView.notifyLocaleChanged()
    windowsLanguage = locale.id
    refreshApplicationMenu()
  })
  ipcMain.handle(DESKTOP_IPC.updatesStatus, (event) => {
    assertProductSender(event)
    return presentDesktopUpdate(updates.state)
  })
  ipcMain.handle(DESKTOP_IPC.deviceInfo, (event) => {
    assertProductSender(event)
    return readDeviceInfo()
  })
  ipcMain.handle(DESKTOP_IPC.openStart, (event) => {
    assertProductSender(event)
    startIsOptional = true
    return returnToStart()
  })
  ipcMain.handle(DESKTOP_IPC.systemIdleTime, (event) => {
    assertProductSender(event)
    return readSystemIdleTime(() => powerMonitor.getSystemIdleTime())
  })
  ipcMain.handle(DESKTOP_IPC.foregroundWindowState, (event) => {
    assertProductSender(event)
    return readForegroundWindowState({
      focusedWindow: BrowserWindow.getFocusedWindow(),
      appName: app.name,
    })
  })
  ipcMain.handle(DESKTOP_IPC.screenOpen, (event, rawDetail: unknown) => {
    assertProductSender(event)
    const detail = typeof rawDetail === 'object' && rawDetail !== null ? rawDetail as Record<string, unknown> : undefined
    const source = typeof detail?.source === 'string' ? detail.source : undefined
    const sessionId = typeof detail?.sessionId === 'string' ? detail.sessionId : undefined
    const open = (): void => {
      screenShell?.openFromEntry({
        ...(source === undefined ? {} : { source }),
        ...(sessionId === undefined ? {} : { sessionId }),
      })
    }
    if (screenShell !== undefined) { open(); return }
    offeringScreenShell ??= offerScreenShell().finally(() => { offeringScreenShell = undefined })
    return offeringScreenShell.then(open)
  })
  ipcMain.handle(DESKTOP_IPC.screenIsActive, (event) => {
    assertProductSender(event)
    return screenShell?.isActive ?? false
  })
  ipcMain.handle(DESKTOP_IPC.screenStatus, (event): DesktopScreenStatus => {
    assertProductSender(event)
    return screenShell?.status() ?? { active: false, running: false, phase: 'idle', barExpanded: false }
  })
  ipcMain.handle(DESKTOP_IPC.screenStop, (event) => {
    assertProductSender(event)
    screenShell?.stopFromTray()
  })
  ipcMain.handle(DESKTOP_IPC.screenOpenPermissionSettings, (event, rawKind: unknown) => {
    assertProductSender(event)
    if (rawKind !== 'screen-recording' && rawKind !== 'accessibility'
      && rawKind !== 'input-monitoring' && rawKind !== 'microphone') {
      throw new Error('orsus desktop: invalid screen permission kind')
    }
    return screenShell === undefined ? Promise.resolve(false) : screenShell.openPermissionSettings(rawKind)
  })
  ipcMain.handle(DESKTOP_IPC.onboardingApiKey, async (event) => {
    assertProductSender(event)
    return (await readWelcomeState()).hasApiKey
  })
  ipcMain.on(DESKTOP_IPC.onboardingActive, (event, active: unknown) => {
    const window = mainWindow
    if (window === undefined || window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame !== window.webContents.mainFrame
      || !event.senderFrame.url.startsWith(`${SCHEME}://app/`) || typeof active !== 'boolean') return
    window.setMinimumSize(active ? 960 : 520, 600)
    if (active) {
      const { width, height } = window.getBounds()
      if (width < 960) window.setSize(960, height)
    }
  })
  ipcMain.handle(DESKTOP_IPC.updatesOpen, async (event) => {
    assertProductSender(event)
    await openUpdatePrompt()
  })
  ipcMain.handle(DESKTOP_IPC.updatesCheck, async (event) => {
    assertProductSender(event)
    return presentDesktopUpdate(await updateSchedule.check(true))
  })
  ipcMain.handle(DESKTOP_IPC.updatesUpdateAndRestart, async (event) => {
    assertProductSender(event)
    void track('desktop_upgrade_click', {})
    updateJournal?.action('download-requested')
    return presentDesktopUpdate(await updates.updateAndRestart())
  })

  let promptOperation: Promise<void> | undefined
  let policyAuthenticationQueued = false
  const openUpdatePrompt = (manual = false): Promise<void> => {
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
    }
    let failedOperation: 'check' | 'download' | 'install' = 'check'
    promptOperation ??= Promise.resolve().then(async () => {
      if (manual) updateJournal?.action('check-requested')
      const joinedPolicyAuthentication = authenticationOperation !== undefined
      if (joinedPolicyAuthentication) await authenticatePolicy()
      if (isMandatory()) {
        mandatoryUI?.focus()
        if (manual) await Promise.all([checkPolicyManually(), updateSchedule.check(true)])
        return
      }
      let controller: AbortController | undefined
      let progress: Promise<unknown> | undefined
      try {
        let state = updates.state
        if (manual || state.phase === 'idle' || (state.phase === 'error' && state.failedOperation === 'check')) {
          controller = new AbortController()
          ordinaryDialogs.add(controller)
          const parent = currentDialogWindow()
          progress = parent === undefined ? Promise.resolve() : updateDialog.show(parent, { type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateChecking, buttons: [locale.messages.later], cancelId: 0, signal: controller.signal })
          if (!joinedPolicyAuthentication) {
            void checkPolicyManually('deferred').catch((error: unknown) => { console.error(error) })
          }
          state = await updateSchedule.check(true)
        }
        if (isMandatory()) { mandatoryUI?.focus(); return }
        if (state.phase === 'error' && state.failedOperation === 'check') { await showUpdateFailure(state); return }
        if (state.phase === 'idle') {
          await ordinaryMessageBox({ type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateCurrent,
            detail: formatDesktopMessage(locale.messages.updateCurrentDetail, { version: app.getVersion() }) })
          return
        }
        if (state.phase === 'ready' || (state.phase === 'error' && state.failedOperation === 'install')) {
          if (state.version !== undefined) {
            failedOperation = 'install'
            await showUpdateFailure(await updates.install(state.version))
          }
          return
        }
        if ((state.phase !== 'available' && !(state.phase === 'error' && state.failedOperation === 'download')) || state.version === undefined) return
        if (state.phase === 'available') {
          const current = app.getVersion()
          const size = state.size === undefined ? undefined
            : new Intl.NumberFormat(locale.id, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 }).format(state.size / 1_000_000)
          const result = await ordinaryMessageBox({ title: locale.messages.updateCheckTitle,
            message: formatDesktopMessage(locale.messages.updateReleaseTitle, { version: state.version }),
            detail: size === undefined ? formatDesktopMessage(locale.messages.updateReleaseVersion, { current })
              : formatDesktopMessage(locale.messages.updateReleaseSize, { current, size }),
            ...(state.notes === undefined ? {} : { notes: state.notes }),
            buttons: [locale.messages.updateDownloadAndInstall, locale.messages.later], cancelId: 1 })
          if (result.response !== 0) return
        }
        if (!isMandatory()) {
          controller?.abort()
          failedOperation = 'download'
          await showUpdateFailure(await downloadUpdate(state.version))
        }
      } finally {
        controller?.abort()
        if (controller !== undefined) ordinaryDialogs.delete(controller)
        await progress
      }
    }).catch((error: unknown) => showUpdateFailure({ phase: 'error', failedOperation,
      message: desktopErrorState(error).message }))
      .finally(() => { promptOperation = undefined; flushQueuedPolicyAuthentication() })
    return promptOperation
  }

  let authenticationOperation: Promise<DesktopPolicyState | undefined> | undefined
  const authenticatePolicy = () => {
    if (authenticationOperation !== undefined) { policyAuth?.focus(); updateDialog.focus() }
    authenticationOperation ??= runPolicyAuthentication().finally(() => { authenticationOperation = undefined })
    return authenticationOperation
  }
  const flushQueuedPolicyAuthentication = (): void => {
    if (!policyAuthenticationQueued || promptOperation !== undefined || authenticationOperation !== undefined
      || isMandatory() || isQuitting()) return
    policyAuthenticationQueued = false
    void authenticatePolicy().catch((error: unknown) => { console.error(error) })
  }
  const queuePolicyAuthentication = (): void => {
    if (!desktopSettings.updates.allowTestAuthPopupWindow) return
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
      return
    }
    policyAuthenticationQueued = true
    flushQueuedPolicyAuthentication()
  }
  const runPolicyAuthentication = async () => {
    if (!desktopSettings.updates.allowTestAuthPopupWindow
      || policyAuth === undefined || mandatoryPolicy === undefined || isQuitting()) return undefined
    const parent = mandatoryUI?.confirmationWindow ?? currentDialogWindow()
    if (parent === undefined) return undefined
    const consent = await updateDialog.show(parent, { type: 'info', title: locale.messages.policyLoginTitle,
      message: locale.messages.policyLoginRequired, buttons: [locale.messages.policyLogin, locale.messages.later], cancelId: 1 })
    if (consent.response !== 0 || isQuitting()) return undefined
    const outcome = await policyAuth.login()
    if (isQuitting() || outcome === 'cancelled') return undefined
    if (outcome === 'failed') {
      await updateDialog.show(parent, { type: 'error', title: locale.messages.policyLoginTitle,
        message: locale.messages.policyLoginFailed, buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
      return undefined
    }
    // Drain a pre-login request before asking the server to evaluate the new cookies.
    await mandatoryPolicy.check('login-return')
    if (isQuitting()) return undefined
    return mandatoryPolicy.check('login-return', true)
  }

  const checkPolicyManually = async (authentication: 'immediate' | 'deferred' = 'immediate') => {
    if (authenticationOperation !== undefined) return authenticatePolicy()
    const policy = await mandatoryPolicy?.check('manual', true)
    if (policy?.error !== 'authentication-required' || !desktopSettings.updates.allowTestAuthPopupWindow) return policy
    if (authentication === 'immediate') return authenticatePolicy()
    queuePolicyAuthentication()
    return policy
  }

  const automaticCheck = (): void => {
    if (!isQuitting()) void mandatoryPolicy?.check('foreground-or-resume').catch((error: unknown) => { console.error(error) })
    if (!isQuitting()) void updateSchedule.check().catch((error: unknown) => { console.error(error) })
  }
  const reconcileScreenOnPower = (): void => {
    if (!isQuitting()) screenShell?.powerResumed()
  }
  powerMonitor.on('resume', automaticCheck)
  powerMonitor.on('resume', reconcileScreenOnPower)
  powerMonitor.on('unlock-screen', reconcileScreenOnPower)
  app.on('will-quit', () => {
    updateSchedule.dispose()
    powerMonitor.off('resume', automaticCheck)
    powerMonitor.off('resume', reconcileScreenOnPower)
    powerMonitor.off('unlock-screen', reconcileScreenOnPower)
    updates.dispose()
  })

  const applicationIconPath = development ? join(app.getAppPath(), 'resources', 'icon-windows.png')
    : join(process.resourcesPath, 'icon.png')
  app.setAboutPanelOptions({
    applicationName: 'Orsus',
    applicationVersion: app.getVersion(),
    version: '',
    copyright: 'MoonweaveAI',
    iconPath: applicationIconPath,
  })
  // A custom application menu replaces Electron's default menu, so macOS needs
  // its standard menus and application hide commands declared explicitly.
  // Keep app.name stable: Electron derives its default userData directory from it.
  const darwin = process.platform === 'darwin'
  const platformMenus = (): MenuItemConstructorOptions[] => darwin
    ? [shortcuts.fileMenu(currentDesktopLocale().messages), { role: 'editMenu' }, { role: 'windowMenu' }]
    : [{ role: 'editMenu' }]
  const hideCommands: MenuItemConstructorOptions[] = darwin
    ? [{ role: 'hide', label: currentDesktopLocale().messages.hideApplication },
      { role: 'hideOthers', label: currentDesktopLocale().messages.hideOtherApplications },
      { role: 'unhide', label: currentDesktopLocale().messages.showAllApplications }, { type: 'separator' }]
    : []
  const applicationItems = (): MenuItemConstructorOptions[] => [
    // Windows has no system About panel; Electron's fallback is a plain
    // message box, so the shell shows its own dimmed dialog instead.
    process.platform === 'win32'
      ? { label: currentDesktopLocale().messages.aboutMenu,
        click: () => { void showAbout().catch((error: unknown) => { console.error(error) }) } }
      : { label: currentDesktopLocale().messages.aboutMenu, role: 'about' },
    { type: 'separator' },
    { label: currentDesktopLocale().messages.checkUpdatesMenu, click: () => { void openUpdatePrompt(true) } },
    ...process.platform === 'darwin' || process.platform === 'win32'
      ? [{ label: currentDesktopLocale().messages.cliCommandMenu, click: () => { void commandManager.show() } }] : [],
    ...development ? [
      { type: 'separator' as const },
      { label: currentDesktopLocale().messages.reloadPageMenu, role: 'reload' as const },
      { label: currentDesktopLocale().messages.restartAppHostMenu, click: () => {
        if (isQuitting()) return
        const launcherPath = process.platform === 'darwin' ? join(dirname(process.execPath), 'HarnessDev') : undefined
        if (launcherPath !== undefined && existsSync(launcherPath)) {
          app.relaunch({ execPath: launcherPath })
        } else {
          app.relaunch()
        }
        quitWithoutConfirmation()
      } },
    ] : [],
    { type: 'separator' },
    ...hideCommands,
    { role: 'quit', ...(darwin ? { label: currentDesktopLocale().messages.quitApplication }
      : process.platform === 'win32' ? { label: currentDesktopLocale().messages.exitApplication } : {}) },
  ]
  const devToolsItems: MenuItemConstructorOptions[] = [
    { role: 'toggleDevTools', visible: false },
    { role: 'toggleDevTools', visible: false, accelerator: 'F12' },
  ]
  const refreshApplicationMenu = (): void => {
    Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === 'win32' ? devToolsItems : [{
      label: darwin ? app.name : currentDesktopLocale().messages.application,
      submenu: [...applicationItems(), ...devToolsItems],
    }, ...platformMenus()]))
    tray?.relabel()
    screenTray?.relabel()
  }
  refreshApplicationMenu()
  const trayIconPath = process.platform === 'darwin'
    ? join(development ? join(app.getAppPath(), 'resources') : process.resourcesPath, 'trayTemplate.png')
    : development ? join(app.getAppPath(), 'resources', 'tray-windows.ico') : join(process.resourcesPath, 'tray.ico')
  // A macOS accessory activation policy hides the whole application from the Dock.
  const ensureAppPresence = (): void => {
    if (process.platform !== 'darwin') return
    app.setActivationPolicy('regular')
    if (app.dock !== undefined && !app.dock.isVisible()) {
      void app.dock.show().catch((error: unknown) => { console.warn('desktop Dock: unavailable', error) })
    }
  }
  ensureAppPresence()
  const ensureScreenTray = (): DesktopTray | undefined => {
    if (tray !== undefined) return tray
    if (screenTray !== undefined) return screenTray
    try {
      screenTray = new DesktopTray({
        iconPath: development ? join(app.getAppPath(), 'resources', 'icon.png') : join(process.resourcesPath, 'icon.png'),
        locale: currentDesktopLocale,
        open: () => { focusPrimaryWindow() },
        quit: () => { app.quit() },
        screen: {
          toggleBar: () => { screenShell?.toggleBarFromTray() },
          stop: () => { screenShell?.stopFromTray() },
        },
      })
    } catch (error) {
      console.warn('desktop screen tray: unavailable', error)
    }
    return screenTray
  }
  const disposeScreenTray = (): void => {
    screenTray?.dispose()
    screenTray = undefined
  }
  if (process.platform === 'win32' || process.platform === 'darwin') {
    // The tray is the way back to a hidden window; without it, relaunching the application still focuses it.
    try {
      tray = new DesktopTray({ iconPath: trayIconPath, templateImage: process.platform === 'darwin', locale: currentDesktopLocale,
        open: () => { focusPrimaryWindow() }, quit: () => { app.quit() },
        screen: {
          toggleBar: () => { screenShell?.toggleBarFromTray() },
          stop: () => { screenShell?.stopFromTray() },
        } })
    } catch (error) { console.warn('desktop tray: unavailable', error) }
  }
  const backgroundNotice = process.platform === 'win32'
    ? new DesktopBackgroundNotice({ markerPath: join(app.getPath('userData'), 'background-close-confirmed'),
      locale: () => locale, show: ordinaryMessageBox, focus: () => { updateDialog.focus() } })
    : undefined
  const quitDialogParent = (): BrowserWindow | undefined => {
    const window = mainWindow
    if (window === undefined || window.isDestroyed() || !window.isVisible() || !enteredWorkspace || isMandatory()
      || (process.platform !== 'darwin' && tray === undefined)) return undefined
    return window
  }
  const quitConfirmation = new DesktopQuitConfirmation({
    locale: () => locale,
    inspect: () => backend.host?.inspectQuit(),
    showWindow: (options) => {
      const parent = quitDialogParent()
      return parent === undefined ? undefined : updateDialog.show(parent, options)
    },
    inspectDrafts: async () => {
      const parent = quitDialogParent()
      if (parent === undefined || !parent.webContents.mainFrame.url.startsWith(applicationUrl)) return undefined
      const timeout = new AbortController()
      try {
        const limit = delay(350, undefined, { signal: timeout.signal }).catch(() => undefined)
        // This product-owned callback supplies presentation metadata only; it cannot authorize the quit.
        const count: unknown = await Promise.race([parent.webContents.executeJavaScript('window.orsusConversationDraftCount?.()'), limit])
        return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined
      } catch (_error) {
        // A closing or unavailable renderer cannot report saved drafts.
        return undefined
      } finally { timeout.abort() }
    },
    background: () => {
      const window = mainWindow
      if (window !== undefined && !window.isDestroyed() && !isQuitting() && !isMandatory()) hideMainWindow(window)
    },
    shouldSkip: () => {
      try { return readFileSync(join(app.getPath('userData'), 'skip-quit-confirmation'), 'utf8') === 'confirmed\n' }
      catch (_error) { return false }
    },
    skipNext: async () => {
      try { await writeFile(join(app.getPath('userData'), 'skip-quit-confirmation'), 'confirmed\n') }
      catch (error) { console.warn('desktop quit: could not save confirmation preference', error) }
    },
    // No owner window: a hidden window stays hidden and the native box is its own top-level window.
    show: options => dialog.showMessageBox(options),
    // macOS raises the open alert with the application; Electron exposes no handle to the Windows task
    // dialog, so a repeated request there only joins the open decision.
    focus: () => {
      updateDialog.focus('quit')
      if (process.platform === 'darwin') app.focus({ steal: true })
    },
    // The task dialog draws its main icon at the system icon size; the multi-size ICO yields that
    // size directly, where the 1024 px PNG would be scaled down by GDI.
    ...(process.platform === 'win32' ? { icon: nativeImage.createFromPath(trayIconPath) } : {}),
  })

  if (process.platform === 'win32') {
    ipcMain.handle(DESKTOP_IPC.windowsMenu, (event, name: unknown, x: unknown, y: unknown) => {
      assertDesktopSender(event, ['app'])
      if (mainWindow === undefined || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('desktop menu: rejected sender')
      if ((name !== 'application' && name !== 'edit')
        || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
        || x < 0 || y < 0 || x > 100_000 || y > 100_000) throw new Error('desktop menu: invalid popup request')
      const window = mainWindow
      // Editor-owned history listens to key events rather than Chromium's native undo stack.
      const editItem = (label: string, keyCode: string, modifiers: Array<'control'>, accelerator?: string): MenuItemConstructorOptions => ({
        label,
        ...(accelerator === undefined ? {} : { accelerator }),
        click: () => {
          shortcuts.sendEditingKey(keyCode, modifiers)
        },
      })
      const items: MenuItemConstructorOptions[] = name === 'application' ? applicationItems() : [
        editItem(currentDesktopLocale().messages.undo, 'Z', ['control'], 'Ctrl+Z'),
        editItem(currentDesktopLocale().messages.redo, 'Y', ['control'], 'Ctrl+Y'),
        { type: 'separator' },
        editItem(currentDesktopLocale().messages.cut, 'X', ['control'], 'Ctrl+X'),
        editItem(currentDesktopLocale().messages.copy, 'C', ['control'], 'Ctrl+C'),
        editItem(currentDesktopLocale().messages.paste, 'V', ['control'], 'Ctrl+V'),
        editItem(currentDesktopLocale().messages.delete, 'Delete', []),
        { type: 'separator' },
        editItem(currentDesktopLocale().messages.selectAll, 'A', ['control'], 'Ctrl+A'),
      ]
      const zoom = mainWindow.webContents.getZoomFactor()
      return new Promise<void>((resolve) => {
        Menu.buildFromTemplate(items).popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve })
      })
    })
    ipcMain.on(DESKTOP_IPC.windowsAppearance, (event, language: unknown, color: unknown, symbolColor: unknown) => {
      if (mainWindow === undefined || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame) return
      if (!event.senderFrame.url.startsWith(`${SCHEME}://app/`)) return
      if (typeof language === 'string' && /^[a-zA-Z]+(?:-[a-zA-Z0-9]+)*$/u.test(language)) {
        windowsLanguage = language
      }
      // Empty colors precede client stylesheet installation; only CSS color values cross IPC.
      const validColor = (value: unknown): value is string => typeof value === 'string'
        && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/iu.test(value)
      if (validColor(color) && validColor(symbolColor)) mainWindow.setTitleBarOverlay({ color, symbolColor })
    })
  }

  const hideMainWindow = (window: BrowserWindow): void => {
    if (process.platform === 'darwin' && window.isFullScreen()) {
      // Hiding a fullscreen window leaves an empty black space; leave fullscreen first.
      window.once('leave-full-screen', () => { if (!window.isDestroyed()) window.hide() })
      window.setFullScreen(false)
    } else {
      window.hide()
    }
  }
  const createMainWindow = (): BrowserWindow => {
    const window = createWindow(appPreload, false, true)
    mainWindow = window
    const feedOwner = window.webContents
    feedOwner.once('destroyed', () => { void feedBrowser.releaseOwner(feedOwner).catch(console.error) })
    browserGuests.bind(window, (guest, name) => shortcuts.attachGuest(window, guest, name))
    shortcuts.attach(window)
    window.webContents.on('did-create-window', (child) => { shortcuts.attachToolWindow(child) })
    window.on('focus', automaticCheck)
    // An API key added after "Set up later" changes what the next start needs.
    window.on('blur', () => { if (enteredWorkspace && startWindow.last?.welcome === true) rememberStart() })
    window.on('focus', () => {
      if (enteredWorkspace) screenShell?.primaryWindowShown()
      void screenShell?.recheckPermissionsOnFocus()
    })
    // Closing hides on macOS and Windows: the page and the Host keep running, and the next show resumes the same document.
    // Linux ships without a tray or dock reopen affordance, so closing the window quits the application.
    window.on('close', (event) => {
      if (isQuitting() || shellInstallerOwnsQuit || sessionEnding || process.platform === 'linux') return
      event.preventDefault()
      if (updateDialog.isOpen) { updateDialog.focus(); return }
      const hide = (): void => {
        if (!isQuitting() && !shellInstallerOwnsQuit && !sessionEnding && !window.isDestroyed()) hideMainWindow(window)
      }
      if (backgroundNotice === undefined) hide()
      else backgroundNotice.close(hide)
    })
    window.on('show', () => {
      ensureAppPresence()
      if (enteredWorkspace) screenShell?.primaryWindowShown()
    })
    window.on('restore', () => {
      if (enteredWorkspace) screenShell?.primaryWindowShown()
    })
    // A running full-screen session must not lose its bar when the Orsus window closes, hides, or minimizes.
    window.on('hide', () => { screenShell?.primaryWindowHidden() })
    window.on('minimize', () => { screenShell?.primaryWindowHidden() })
    if (process.platform === 'win32') {
      // Shutdown, restart, and log-off must not wait on a confirmation. query-session-end is only a
      // question that another application can veto without any follow-up message, so it does not count.
      window.on('session-end', () => { sessionEnding = true })
    } else {
      // The macOS power-off notification arrives before the terminate request; a cancelled shutdown
      // leaves the process running, and user attention on the window shows the session continues.
      window.on('focus', () => { sessionEnding = false })
      window.on('show', () => { sessionEnding = false })
    }
    window.on('closed', () => {
      if (mainWindow === window) mainWindow = undefined
      if (process.platform === 'linux' && !isQuitting() && !recovery.active) screenShell?.dispose()
    })
    // The page cancels unloading while it holds unsaved work. Electron then keeps the page without telling the user,
    // which would leave a quit or install stuck after the Host has stopped.
    window.webContents.on('will-prevent-unload', (event) => {
      if (isQuitting() || shuttingDown || shellInstallerOwnsQuit || sessionEnding || recovery.active) {
        event.preventDefault()
        return
      }
      const { messages } = currentDesktopLocale()
      const choice = dialog.showMessageBoxSync(window, {
        type: 'warning', title: messages.aboutProduct, message: messages.unsavedLeaveTitle, detail: messages.unsavedLeaveDetail,
        buttons: [messages.unsavedLeave, messages.unsavedStay], defaultId: 1, cancelId: 1, noLink: true,
      })
      if (choice === 0) event.preventDefault()
    })
    window.webContents.on('console-message', (details) => {
      if (details.level !== 'error') return
      rendererConsole.push(`${details.sourceId}:${String(details.lineNumber)} ${details.message}`)
    })
    window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3 && !isQuitting() && !window.isDestroyed()) {
        reportFatal(new Error(`Desktop page failed to load: ${url} (${String(code)}: ${description})`), 'renderer')
      }
    })
    window.webContents.on('preload-error', (_event, _path, error) => {
      if (!isQuitting() && !window.isDestroyed()) reportFatal(error, 'renderer')
    })
    window.webContents.on('render-process-gone', (_event, details) => {
      navigation = undefined
      if (!isQuitting() && !window.isDestroyed() && details.reason !== 'clean-exit') {
        reportFatal(new Error(`Desktop renderer exited: ${details.reason}`), 'renderer')
      }
    })
    return window
  }
  const enterWorkspace = async ({ activate = true }: { activate?: boolean } = {}): Promise<void> => {
    if (isQuitting()) return
    const window = mainWindow ?? createMainWindow()
    await navigateMain(applicationUrl)
    if (isQuitting() || recovery.active || window.isDestroyed()) return
    revealWindow(window, { activate })
    enteredWorkspace = true
    startIsOptional = false
    rememberStart()
    if (welcomeWindow !== undefined) {
      welcomeWindow.close()
      window.webContents.send(DESKTOP_IPC.enterWorkspace)
    }
    welcomeWindow = undefined
    if (raiseAfterUpdate) {
      raiseAfterUpdate = false
      window.moveTop()
      window.focus()
    }
    if (activate && development && process.env.ORSUS_DESKTOP_OPEN_DEVTOOLS !== '0') {
      window.webContents.openDevTools({ mode: 'detach' })
    }
  }
  let openingWelcome: Promise<void> | undefined
  /** The person closed the welcome page on macOS, so a Host that becomes ready later opens no window by itself. */
  let startClosed = false
  const showWelcome = (): Promise<void> => {
    if (isQuitting()) return Promise.resolve()
    if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) {
      if (!welcomeWindow.isVisible()) void track('auth_page_view', {})
      revealWindow(welcomeWindow)
      welcomeWindow.focus()
      return Promise.resolve()
    }
    const currentSignInLink = async (id: SignInAttemptId): Promise<string> => {
      const state = await welcomeBackend?.account.state()
      if (state?.attempt?.id !== id || state.attempt.phase !== 'waiting-browser' || state.attempt.authorizeUrl === undefined) {
        throw new Error('desktop welcome: login link is unavailable')
      }
      return platformLoginUrl(state.attempt.authorizeUrl, state.links.usageUrl)
    }
    const register = async (operation: () => Promise<AccountView>): Promise<AccountView> => {
      welcomeRegistrationPending = true
      try { return await operation() }
      catch (error) { welcomeRegistrationPending = false; throw error }
    }
    openingWelcome ??= (async () => {
      let abandoned = false
      /** A request that waited for the Host ends with its window, so that nothing opens after the person closed it. */
      const requestBackend = async (): Promise<DesktopWelcomeBackend> => {
        const ready = await readyWelcomeBackend()
        if (abandoned) throw new Error('desktop welcome: the window was closed')
        return ready
      }
      welcomeWindow = await openWelcomeWindow(locale, {
        analytics: track,
        analyticsEnabled: () => Promise.resolve(analyticsEnabled),
        takeNotice: () => {
          const notice = pendingWelcomeNotice
          pendingWelcomeNotice = undefined
          return Promise.resolve(notice)
        },
        getAccountState: async () => {
          return (await requestBackend()).account.state()
        },
        startSignIn: async () => {
          return (await requestBackend()).account.start(desktopClientMetadata(locale.id))
        },
        register: async (email, password) => {
          const { account } = await requestBackend()
          return register(() => account.register(desktopClientMetadata(locale.id), email, password))
        },
        signInWithPassword: async (email, password) => {
          const { account } = await requestBackend()
          welcomeRegistrationPending = false
          return account.signInWithPassword(desktopClientMetadata(locale.id), email, password)
        },
        requestPasswordReset: async (email) => {
          return (await requestBackend()).account.requestPasswordReset(email)
        },
        resetPassword: async (token, password) => {
          await (await requestBackend()).account.resetPassword(token, password)
        },
        startOAuth: async (provider, intent) => {
          const { account } = await requestBackend()
          const start = () => account.startOAuth(desktopClientMetadata(locale.id), provider, intent)
          if (intent === 'register') return register(start)
          welcomeRegistrationPending = false
          return start()
        },
        configureOAuthProvider: async (input) => {
          return (await requestBackend()).account.configureOAuthProvider(input)
        },
        signInWithVerifiedToken: async (provider, token) => {
          const { account } = await requestBackend()
          welcomeRegistrationPending = false
          return account.signInWithVerifiedToken(provider, token)
        },
        startDeviceFlow: async (provider, clientId) => {
          const { account } = await requestBackend()
          welcomeRegistrationPending = false
          return account.startDeviceFlow(provider, clientId)
        },
        cancelSignIn: async (id) => {
          return (await requestBackend()).account.cancel(id)
        },
        copySignInLink: async (id) => { await clipboard.writeText(await currentSignInLink(id)) },
        reopenSignInLink: async (id) => { await shell.openExternal(await currentSignInLink(id)) },
        readProfile: async () => {
          if (!welcomeRegistrationPending || welcomeBackend === undefined) throw new Error('desktop welcome: no registration')
          const { account } = welcomeBackend
          const [profile, state] = await Promise.all([account.profile(desktopClientMetadata(locale.id)), account.state()])
          const provider = state.attempt?.provider
          return {
            name: profile.name, picture: profile.accountPicture !== null,
            ...(provider === 'google' || provider === 'github' ? { provider } : {}),
          }
        },
        readAccountPicture: async () => {
          if (!welcomeRegistrationPending || welcomeBackend === undefined) throw new Error('desktop welcome: no registration')
          const { accountPicture } = await welcomeBackend.account.profile(desktopClientMetadata(locale.id))
          return accountPicture === null ? null : embeddedPicture(accountPicture, (url, init) => net.fetch(url, init))
        },
        finishProfile: async (change) => {
          if (!welcomeRegistrationPending || welcomeBackend === undefined
            || (await welcomeBackend.account.state()).status !== 'credential-stored') {
            throw new Error('desktop welcome: no completed registration')
          }
          if (change !== null) await welcomeBackend.account.saveProfile(change)
          await enterWorkspace()
        },
        listProviders: async () => (await requestBackend()).providers(),
        listModels: async (providerId, apiKey) => (await requestBackend()).models(providerId, apiKey),
        saveApiKey: async (providerId, apiKey, modelId) => {
          if (backend.host === undefined || welcomeBackend === undefined) return { ok: false }
          const saved = await welcomeBackend.saveProvider(providerId, apiKey, modelId)
          if (!saved.ok) return saved
          await enterWorkspace()
          return { ok: true }
        },
        skip: async () => { await requestBackend(); await enterWorkspace() },
      })
      const window = welcomeWindow
      window.once('closed', () => {
        abandoned = true
        void welcomeBackend?.account.state().then((state) => {
          if (state.attempt !== null && !enteredWorkspace) return welcomeBackend?.account.cancel(state.attempt.id)
          return undefined
        }).catch(() => undefined)
      })
      window.once('closed', () => {
        welcomeRegistrationPending = false
        if (welcomeWindow === window) welcomeWindow = undefined
        if (enteredWorkspace || recovery.active) return
        if (startIsOptional && !isQuitting()) {
          void enterWorkspace().catch((error: unknown) => { reportFatal(error, 'main') })
          return
        }
        // Nothing runs before the workspace opens. macOS keeps the Dock convention and drops the
        // unused main window so the next activation rebuilds the welcome; elsewhere the close quits.
        if (process.platform === 'darwin') {
          startClosed = true
          // Destroying the window while it loads would end the start of the Host with it.
          if (startup === undefined) mainWindow?.destroy()
        } else app.quit()
      })
      if (isQuitting() || recovery.active || enteredWorkspace) window.close()
      else mainWindow?.hide()
    })().finally(() => { openingWelcome = undefined })
    return openingWelcome
  }
  const returnToStart = async (notice?: WelcomeNotice): Promise<void> => {
    if (notice !== undefined) {
      pendingWelcomeNotice ??= notice
      startIsOptional = false
    }
    enteredWorkspace = false
    rememberStart()
    try { await showWelcome() }
    catch (error) {
      // The workspace is still open.
      enteredWorkspace = true
      startIsOptional = false
      throw error
    }
  }
  /** Record what the next start needs; a Host that cannot answer now leaves the last record. */
  const rememberStart = (): void => {
    void readWelcomeState().then((state) => { startWindow.remember({ welcome: needsWelcome(state), locale: state.localePreference }) })
      .catch((error: unknown) => { console.warn('desktop start: the Host did not say what the next start needs', error) })
  }
  const openInitialWindow = async (): Promise<void> => {
    if (isQuitting() || recovery.active) return
    welcomeReady.resolve(undefined)
    const state = await readWelcomeState()
    if (isQuitting() || backend.state.phase !== 'ready') return
    startWindow.remember({ welcome: needsWelcome(state), locale: state.localePreference })
    locale = resolveDesktopStartupLocale(state.localePreference, systemLanguages)
    screenShell?.setLocale(locale.id)
    windowsLanguage = locale.id
    refreshApplicationMenu()
    if (startClosed) return
    if (!enteredWorkspace && needsWelcome({ loggedIn: state.loggedIn, hasApiKey: state.hasApiKey })) {
      // A later login must retain its own activation policy instead of replaying startup focus.
      raiseAfterUpdate = false
      // The welcome window hides a main window shown during the start once it has opened. One that opened before the
      // Host stays as it is, also minimized or hidden, because the person may already be working in another application.
      if (welcomeWindow === undefined || welcomeWindow.isDestroyed()) await showWelcome()
    } else {
      await enterWorkspace()
    }
  }
  focusPrimaryWindow = () => {
    ensureAppPresence()
    if (isQuitting()) return
    startClosed = false
    mainWindowSteppedAsideForScreen = false
    if (enteredWorkspace) screenShell?.primaryWindowShown()
    if (isMandatory()) { mandatoryUI?.focus(); return }
    const window = welcomeWindow ?? mainWindow
    if (window === undefined || window.isDestroyed()) {
      try { createMainWindow() } catch (error) { reportFatal(error, 'main'); return }
      void (backend.state.phase === 'ready' ? openInitialWindow() : startWindow.last?.welcome === true ? showWelcome()
        : navigateMain(applicationUrl)).catch((error: unknown) => { reportFatal(error, 'main') })
      return
    }
    if (window === mainWindow && !enteredWorkspace && !recovery.active && backend.state.phase === 'ready'
      && startup === undefined && openingWelcome === undefined) {
      // The start is over and neither window is open, as after a welcome window closed by an unfinished quit.
      void openInitialWindow().catch((error: unknown) => { reportFatal(error, 'main') })
      return
    }
    if (window === mainWindow && !enteredWorkspace && !recovery.active && startup !== undefined && openingWelcome === undefined
      && startWindow.last?.welcome === true) {
      void showWelcome().catch((error: unknown) => { reportFatal(error, 'main') })
      return
    }
    // During the start this is the boot page, which says that Orsus is loading.
    revealWindow(window)
    window.focus()
  }
  primaryWindow = () => welcomeWindow ?? mainWindow
  let startsAgain = false
  startAgainAfterQuit = () => {
    if (!isQuitting() || sessionEnding) return false
    if (!startsAgain) { startsAgain = true; app.relaunch() }
    return true
  }

  handleDeepLink = (rawUrl: string): void => {
    let parsed: URL
    try { parsed = new URL(rawUrl) }
    catch { return }
    if (parsed.protocol !== 'orsus:' && parsed.protocol !== 'dsh:') return
    if (parsed.hostname === 'open' && (parsed.pathname === '' || parsed.pathname === '/')) {
      focusPrimaryWindow()
      return
    }
    if (parsed.hostname === 'auth' && (parsed.pathname === '/callback' || parsed.pathname === '/callback/')) {
      if (hostUrl === undefined) {
        queuedDeepLink = rawUrl
        focusPrimaryWindow()
        return
      }
      const target = new URL(`/api/auth/oauth/callback${parsed.search}`, hostUrl)
      void net.fetch(target.href, { method: 'GET', redirect: 'manual' }).catch(() => undefined)
      focusPrimaryWindow()
    }
  }
  const initialDeepLink = extractDeepLinkUrl(process.argv)
  if (initialDeepLink !== undefined) queuedDeepLink = initialDeepLink

  if (app.isPackaged || process.env.ORSUS_DESKTOP_DEV_APP === '1') app.setAsDefaultProtocolClient('orsus')
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleDeepLink(url)
  })

  if (process.platform === 'darwin') {
    // Returning from System Settings re-checks screen permissions once; the shell coalesces concurrent probes.
    app.on('did-become-active', () => { void screenShell?.recheckPermissionsOnFocus() })
  }
  app.on('activate', (_event, hasVisibleWindows) => {
    const primary = welcomeWindow ?? mainWindow
    const primaryHidden = primary === undefined || primary.isDestroyed() || !primary.isVisible() || primary.isMinimized()
    if (!hasVisibleWindows || primaryHidden || mainWindowSteppedAsideForScreen || screenShell?.isShowingSetup) focusPrimaryWindow()
    else ensureAppPresence()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  if (process.platform !== 'win32') powerMonitor.on('shutdown', () => { sessionEnding = true })
  const finishQuit = (): void => {
    quitPhase = 'stopping'
    shuttingDown = true
    updateJournal?.action('quit-requested')
    quitConfirmation.dispose()
    backgroundNotice?.dispose()
    screenShell?.dispose()
    agentTabViews?.dispose()
    tray?.dispose()
    disposeScreenTray()
    stopAccount?.()
    if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.hide()
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.hide()
    updateSchedule.dispose()
    updateDialog.dispose()
    mandatoryUI?.dispose()
    let limit: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<void>((resolve) => {
      limit = setTimeout(() => { console.error('desktop quit: cleanup did not finish in time'); resolve() }, QUIT_CLEANUP_LIMIT_MS)
    })
    void Promise.race([expired, Promise.allSettled([
      feedBrowser.dispose(),
      doubanAuth.dispose(),
      Promise.resolve(mandatoryPolicy?.dispose()).then(() => policyAuth?.dispose()),
      stopSearxng?.() ?? Promise.resolve(),
      backend.close(),
      platformView.dispose(),
    ].map(cleanup => cleanup.catch((error: unknown) => { console.error(error) })))])
      .finally(() => { clearTimeout(limit); quitPhase = 'ready'; app.quit() })
  }
  app.on('before-quit', (event) => {
    if (shellInstallerOwnsQuit) {
      shuttingDown = true
      quitConfirmation.dispose()
      backgroundNotice?.dispose()
      screenShell?.dispose()
      agentTabViews?.dispose()
      updateJournal?.action('quit-requested')
      tray?.dispose()
      disposeScreenTray()
      updateDialog.dispose()
      mandatoryUI?.dispose()
      // Installation preparation already awaited Platform storage cleanup.
      void stopSearxng?.().catch((error: unknown) => { console.error(error) })
      void platformView.dispose().catch((error: unknown) => { console.error(error) })
      return
    }
    if (quitPhase !== 'idle') {
      if (quitPhase === 'stopping') event.preventDefault()
      return
    }
    event.preventDefault()
    if (skipQuitConfirmation || sessionEnding) { finishQuit(); return }
    void quitConfirmation.confirm().catch((error: unknown) => {
      console.error('desktop quit: confirmation unavailable', error)
      return false
    }).then((approved) => {
      if (isQuitting() || shellInstallerOwnsQuit) return
      if (approved) { finishQuit(); return }
      // A quit that started from closing the welcome window destroyed it; a cancelled or failed quit needs it back.
      if (!enteredWorkspace && !recovery.active) void showWelcome().catch((error: unknown) => { reportFatal(error, 'main') })
    })
  })

  const desktopTimingsEnabled = process.env.ORSUS_DESKTOP_TIMINGS === '1'
  const mainWindowStartNs = desktopTimingsEnabled ? process.hrtime.bigint() : undefined
  mainWindow = createMainWindow()
  if (mainWindowStartNs !== undefined) {
    const durationMs = Number(process.hrtime.bigint() - mainWindowStartNs) / 1_000_000
    console.info(`[orsus-timing] desktop.main-window-create ${durationMs.toFixed(3)}ms`)
  }
  const screenFirstUseMarker = join(app.getPath('userData'), 'screen-first-use-completed')
  screenShellStarter.start = (): unknown => {
    const screenShellStartNs = desktopTimingsEnabled ? process.hrtime.bigint() : undefined
    try {
      screenShell = new DesktopScreenShell({
        locale: locale.id,
        barPreloadPath: fileURLToPath(new URL('./screen-bar-preload.cjs', import.meta.url)),
        overlayPreloadPath: fileURLToPath(new URL('./screen-overlay-preload.cjs', import.meta.url)),
        barLayout: { topMargin: 8 },
        permissionIdentity: {
          executablePath: app.getPath('exe'),
          userDataPath: app.getPath('userData'),
          salt: app.getVersion(),
        },
        // Runs only after the person clicks "Quit and reopen" in the permissions sheet.
        relaunchApp: () => {
          app.relaunch()
          quitWithoutConfirmation()
        },
        firstUseCompleted: existsSync(screenFirstUseMarker),
        onFirstUseChange: (next) => {
          void (next.completed
            ? writeFile(screenFirstUseMarker, 'completed\n')
            : unlink(screenFirstUseMarker)
          ).catch(() => undefined)
        },
        sendToHost: message => backend.host?.sendScreenMessage(message) ?? false,
        sendAudioFrame: (packet) => {
          if (!backend.host?.sendScreenMessage({ type: 'screen.audio', dataBase64: Buffer.from(packet).toString('base64') })) {
            screenShell?.pushVoiceEvent({ kind: 'error', code: 'host-starting', message: 'host-starting' })
          }
        },
        onOpenConversation: (sessionId) => {
          mainWindowSteppedAsideForScreen = false
          focusPrimaryWindow()
          if (sessionId && enteredWorkspace && mainWindow && !mainWindow.isDestroyed() && !isMandatory()) {
            mainWindow.webContents.send(DESKTOP_IPC.screenStateChanged, {
              active: screenShell?.isActive ?? false,
              openSessionId: sessionId,
            })
          }
        },
        onStepAsideMainWindow: () => {
          const activeTray = ensureScreenTray()
          const win = mainWindow
          if (win !== undefined && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
            mainWindowSteppedAsideForScreen = true
            if (process.platform === 'win32') win.minimize()
            else if (activeTray !== undefined || process.platform === 'darwin') hideMainWindow(win)
            else win.minimize()
          }
        },
        onRestoreMainWindow: () => {
          const win = mainWindow
          if (win !== undefined && !win.isDestroyed() && win.isMinimized()) {
            win.restore()
          }
          if (!mainWindowSteppedAsideForScreen) return
          mainWindowSteppedAsideForScreen = false
          focusPrimaryWindow()
        },
        isPrimaryWindowVisible: () => mainWindow !== undefined && !mainWindow.isDestroyed() && mainWindow.isVisible(),
        copyText: async (text) => { await clipboard.writeText(text) },
        openLink: async (url) => { await shell.openExternal(url) },
        onProtectWindows: (stepAside) => {
          windowProtection?.request()
          if (stepAside === 'all' && mainWindow !== undefined && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
            mainWindowSteppedAsideForScreen = true
            mainWindow.minimize()
          }
        },
        onStatusChange: (status) => {
          if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
            const event: DesktopScreenStateEvent = { active: status.active, status }
            mainWindow.webContents.send(DESKTOP_IPC.screenStateChanged, event)
          }
        },
        onTraySessionChange: (next) => {
          if (tray !== undefined) {
            tray.setScreenSession(next)
            return
          }
          if (next.active || next.barVisible) {
            ensureScreenTray()?.setScreenSession(next)
          } else {
            disposeScreenTray()
          }
        },
        timingsEnabled: desktopTimingsEnabled,
      })
      const status = screenShell.start()
      if (screenShellStartNs !== undefined) {
        const durationMs = Number(process.hrtime.bigint() - screenShellStartNs) / 1_000_000
        console.info(`[orsus-timing] desktop.screen-shell-init ${durationMs.toFixed(3)}ms`)
      }
      if (status.conflict) {
        console.warn(`desktop screen shortcut: could not register ${status.accelerator}: ${status.reason}`)
      }
      const inspectFile = process.env.ORSUS_DESKTOP_SCREEN_INSPECT_FILE
      if (inspectFile !== undefined && inspectFile !== '') {
        const activeShell = screenShell
        void activeShell.probePermissions().then(
          permissions => writeFile(inspectFile, `${JSON.stringify({ shell: activeShell.inspect(), permissions }, null, 2)}\n`),
        ).catch((inspectError: unknown) => {
          console.warn('desktop screen shell: failed writing inspection snapshot', inspectError)
        })
      }
      return undefined
    } catch (screenShellError) {
      console.warn('desktop screen shell: initialization failed; continuing without full-screen shell', screenShellError)
      screenShell?.dispose()
      screenShell = undefined
      return screenShellError
    }
  }
  screenShellStarter.start()
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop policy: invalid application manifest')
  const developmentPolicy = app.isPackaged ? undefined : process.env.ORSUS_DESKTOP_MANDATORY_UPDATE_CONFIG
  const policyInput: unknown = app.isPackaged
    ? ('orsusMandatoryUpdatePolicy' in manifest ? manifest.orsusMandatoryUpdatePolicy : undefined)
    : developmentPolicy === undefined ? undefined : JSON.parse(developmentPolicy) as unknown
  const policyConfig = resolveDesktopPolicyConfig(policyInput, !app.isPackaged)
  if (policyConfig !== undefined) {
    if (policyConfig.authentication === 'feishu-test') {
      policyAuth = new DesktopPolicyTestAuth(policyConfig.origin, policyConfig.allowedAuthOrigins, locale,
        () => mandatoryUI?.confirmationWindow ?? currentDialogWindow(),
        (event) => { console.info(`desktop policy authentication: ${event}`); updateJournal?.action(`policy-login-${event}`) })
    }
    if (!['win32', 'darwin', 'linux'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch)) throw new Error('desktop policy: unsupported platform')
    let wasBlocking = false
    mandatoryPolicy = new DesktopMandatoryUpdatePolicy(policyConfig, {
      platform: process.platform as 'win32' | 'darwin' | 'linux', arch: process.arch as 'x64' | 'arm64',
      channel: updateChannel,
      bundledOrsusVersion: app.isPackaged ? readDesktopRuntime(resources.orsus).release.version : app.getVersion(),
    }, (state) => {
      if (state.error !== 'authentication-required') policyAuthenticationQueued = false
      if (state.blocking) {
        for (const controller of ordinaryDialogs) controller.abort()
        if (!wasBlocking) updateDialog.cancel()
      }
      mandatoryUI?.sync()
      if (state.blocking && !wasBlocking) void updateSchedule.check(false, true).catch((error: unknown) => { console.error(error) })
      wasBlocking = state.blocking
    }, policyAuth?.request, () => desktopClientMetadata(locale.id))
    const policy = mandatoryPolicy
    mandatoryUI = new DesktopMandatoryUpdateWindow({
      overlays: updateOverlays,
      preload: fileURLToPath(new URL('./preload-mandatory.cjs', import.meta.url)), locale,
      allowedPageOrigins: policyConfig.allowedPageOrigins, parent: () => mainWindow,
      policy: () => policy.state, update: () => updates.state,
      refresh: async () => { await Promise.all([checkPolicyManually(), updateSchedule.check(true)]) },
      download: downloadUpdate, install: version => updates.install(version),
    })
    void mandatoryPolicy.check('launch').then((state) => {
      if (app.isPackaged && state.error === 'authentication-required' && !isQuitting()) queuePolicyAuthentication()
    }).catch((error: unknown) => { console.error(error) })
  }
  automaticCheck()
  const revealWhileStarting = (): void => {
    const window = mainWindow
    if (isQuitting() || recovery.active || enteredWorkspace || startClosed || welcomeWindow !== undefined
      || window === undefined || window.isDestroyed()) return
    revealWindow(window)
  }
  // A person who was not signed in goes straight to the welcome page, and Orsus loads behind it.
  if (lastStart?.welcome === true) void showWelcome().catch((error: unknown) => { reportFatal(error, 'main') })
  // The welcome page then gets twice the time before the boot page stands in for it.
  const startupReveal = setTimeout(revealWhileStarting, lastStart?.welcome === true ? 2 * STARTUP_WINDOW_DELAY_MS : STARTUP_WINDOW_DELAY_MS)
  await reconcileBackend().catch(() => undefined)
  clearTimeout(startupReveal)
  // A start that opened neither the welcome nor the workspace still leaves a window to act on.
  revealWhileStarting()
  // Window lifecycle callbacks run while backend startup is pending.
  if (isQuitting()) return
  const window = currentMainWindow()
  if (window !== undefined && development && process.env.ORSUS_DESKTOP_OPEN_DEVTOOLS !== '0') {
    window.webContents.openDevTools({ mode: 'detach' })
  }
  publishUpdate(updateState)
}

const ownsDesktopInstance = claimDesktopSingleInstance(app, (argv) => {
  if (startAgainAfterQuit()) return
  const deepLink = extractDeepLinkUrl(argv)
  if (deepLink !== undefined) handleDeepLink(deepLink)
  else focusPrimaryWindow()
})

if (ownsDesktopInstance) void app.whenReady().then(main).catch(async (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(error)
  const diagnosticFile = process.env.ORSUS_DESKTOP_DIAGNOSTIC_FILE
  if (diagnosticFile !== undefined) {
    await writeFile(diagnosticFile, `${error instanceof Error ? error.stack ?? message : message}\n`).catch(() => undefined)
  }
  reportFatal(error, 'main')
}).catch((error: unknown) => {
  console.error(error)
  app.exit(1)
})
