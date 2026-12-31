import type { SignInAttemptId } from '@moonweaveai/orsus-account/types'
/** Native welcome window and its presentation-only renderer. */

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain, nativeTheme, type BrowserWindowConstructorOptions, type IpcMainInvokeEvent } from 'electron'
import type { DesktopLocale } from './locale.ts'
import { revealWindow } from './reveal-window.ts'
import { WELCOME_IPC, type WelcomeOperations } from './welcome-api.ts'

/**
 * Resolve the welcome window's initial size, native material, and controls.
 * @param platform - operating system hosting Electron.
 * @param locale - shell-owned localized copy.
 * @returns sandboxed window options with a locale-only preload.
 */
export function welcomeWindowOptions(platform: NodeJS.Platform, locale: DesktopLocale): BrowserWindowConstructorOptions {
  return {
    width: 1120,
    height: 760,
    minWidth: 480,
    minHeight: 560,
    useContentSize: true,
    center: true,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: locale.messages.welcomeTitle,
    backgroundColor: platform === 'darwin' || platform === 'win32' ? '#00000000' : '#FFFFFF',
    ...(platform === 'darwin' ? {
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 21, y: 21 },
      vibrancy: 'menu',
      visualEffectState: 'active',
    } as const : {}),
    ...(platform === 'win32' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#f2f2f6' : '#222227', height: 42 },
      backgroundMaterial: 'acrylic',
    } as const : {}),
    ...(platform === 'linux' ? {
      icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'resources', 'icon-windows.png'),
    } : {}),
    webPreferences: {
      preload: fileURLToPath(new URL('./preload-welcome.cjs', import.meta.url)),
      additionalArguments: [`--orsus-welcome-locale=${locale.id}`],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  }
}

let disposeActiveHandlers: (() => void) | undefined

/**
 * Open the process's sole welcome window with desktop-owned operations.
 * Replaces IPC ownership immediately; the caller closes the previous native window.
 * @param locale - shell-owned localized copy.
 * @param operations - credential write and this-launch-only skip actions.
 * @returns the visible window; a failed load destroys it before rejecting.
 */
export async function openWelcomeWindow(locale: DesktopLocale, operations: WelcomeOperations): Promise<BrowserWindow> {
  const options = welcomeWindowOptions(process.platform, locale)
  const window = new BrowserWindow(options)
  disposeActiveHandlers?.()
  let active = true
  const disposeHandlers = (): void => {
    if (!active) return
    active = false
    for (const channel of [
      WELCOME_IPC.analyticsEnabled, WELCOME_IPC.analytics, WELCOME_IPC.takeNotice, WELCOME_IPC.getState, WELCOME_IPC.saveApiKey,
      WELCOME_IPC.providers, WELCOME_IPC.models,
      WELCOME_IPC.skip, WELCOME_IPC.start, WELCOME_IPC.register, WELCOME_IPC.password, WELCOME_IPC.oauth,
      WELCOME_IPC.configureOAuth, WELCOME_IPC.verifyToken, WELCOME_IPC.startDeviceFlow,
      WELCOME_IPC.cancel, WELCOME_IPC.copyLink, WELCOME_IPC.requestReset, WELCOME_IPC.resetPassword,
      WELCOME_IPC.reopenLink, WELCOME_IPC.readProfile, WELCOME_IPC.readAccountPicture, WELCOME_IPC.finishProfile,
    ]) {
      ipcMain.removeHandler(channel)
    }
    disposeActiveHandlers = undefined
  }
  disposeActiveHandlers = disposeHandlers
  const assertSender = (event: IpcMainInvokeEvent): void => {
    if (!active || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('desktop welcome: rejected action from an unowned frame')
    }
  }
  ipcMain.handle(WELCOME_IPC.analyticsEnabled, (event) => {
    assertSender(event)
    return operations.analyticsEnabled()
  })
  ipcMain.handle(WELCOME_IPC.analytics, async (event, eventName: unknown, attributes: unknown) => {
    assertSender(event)
    if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) throw new Error('desktop welcome: invalid analytics attributes')
    if (eventName === 'auth_page_click' && 'button_name' in attributes && Object.keys(attributes).length === 1
      && (attributes.button_name === 'sign_in' || attributes.button_name === 'api-key')) {
      await operations.analytics?.(eventName, { button_name: attributes.button_name })
    } else if ((eventName === 'auth_page_view' || eventName === 'api_key_save_click') && Object.keys(attributes).length === 0) {
      await operations.analytics?.(eventName, {})
    } else throw new Error('desktop welcome: invalid analytics event')
  })
  ipcMain.handle(WELCOME_IPC.takeNotice, async (event) => { assertSender(event); return operations.takeNotice() })
  ipcMain.handle(WELCOME_IPC.getState, async (event) => {
    assertSender(event)
    if (operations.getAccountState === undefined) throw new Error('desktop welcome: account state unavailable')
    return operations.getAccountState()
  })
  ipcMain.handle(WELCOME_IPC.providers, (event) => {
    assertSender(event)
    return operations.listProviders()
  })
  ipcMain.handle(WELCOME_IPC.models, (event, providerId: unknown, apiKey: unknown) => {
    assertSender(event)
    if (typeof providerId !== 'string' || typeof apiKey !== 'string') return []
    return operations.listModels(providerId, apiKey)
  })
  ipcMain.handle(WELCOME_IPC.saveApiKey, async (event, providerId: unknown, value: unknown, modelId: unknown) => {
    assertSender(event)
    if (typeof providerId !== 'string' || providerId.length === 0 || typeof value !== 'string' || !/^[\x21-\x7e]+$/.test(value)) return { ok: false }
    if (modelId !== undefined && (typeof modelId !== 'string' || modelId.length === 0)) return { ok: false }
    return modelId === undefined ? operations.saveApiKey(providerId, value) : operations.saveApiKey(providerId, value, modelId)
  })
  ipcMain.handle(WELCOME_IPC.skip, async (event) => {
    assertSender(event)
    await operations.skip()
  })
  ipcMain.handle(WELCOME_IPC.start, async (event) => { assertSender(event); return operations.startSignIn() })
  ipcMain.handle(WELCOME_IPC.register, async (event, email: unknown, password: unknown) => {
    assertSender(event)
    if (typeof email !== 'string' || typeof password !== 'string') throw new Error('desktop welcome: invalid registration')
    return operations.register(email, password)
  })
  ipcMain.handle(WELCOME_IPC.password, async (event, email: unknown, password: unknown) => {
    assertSender(event)
    if (typeof email !== 'string' || typeof password !== 'string') throw new Error('desktop welcome: invalid sign-in')
    return operations.signInWithPassword(email, password)
  })
  ipcMain.handle(WELCOME_IPC.requestReset, async (event, email: unknown) => {
    assertSender(event)
    if (typeof email !== 'string') throw new Error('desktop welcome: invalid recovery email')
    return operations.requestPasswordReset(email)
  })
  ipcMain.handle(WELCOME_IPC.resetPassword, async (event, token: unknown, password: unknown) => {
    assertSender(event)
    if (typeof token !== 'string' || typeof password !== 'string') throw new Error('desktop welcome: invalid password reset')
    await operations.resetPassword(token, password)
  })
  ipcMain.handle(WELCOME_IPC.oauth, async (event, provider: unknown, intent: unknown) => {
    assertSender(event)
    if ((provider !== 'google' && provider !== 'github' && provider !== 'apple') || (intent !== 'login' && intent !== 'register')) {
      throw new Error('desktop welcome: invalid provider')
    }
    return operations.startOAuth(provider, intent)
  })
  ipcMain.handle(WELCOME_IPC.configureOAuth, async (event, input: unknown) => {
    assertSender(event)
    if (operations.configureOAuthProvider === undefined) throw new Error('desktop welcome: OAuth configuration unavailable')
    if (typeof input !== 'object' || input === null || !('provider' in input) || !('clientId' in input)) {
      throw new Error('desktop welcome: invalid OAuth configuration')
    }
    const provider = input.provider
    const clientId = input.clientId
    const clientSecret = 'clientSecret' in input ? input.clientSecret : undefined
    if ((provider !== 'google' && provider !== 'github') || typeof clientId !== 'string'
      || (clientSecret !== undefined && typeof clientSecret !== 'string')) {
      throw new Error('desktop welcome: invalid OAuth configuration')
    }
    return operations.configureOAuthProvider({
      provider,
      clientId,
      ...(clientSecret === undefined ? {} : { clientSecret }),
    })
  })
  ipcMain.handle(WELCOME_IPC.verifyToken, async (event, provider: unknown, token: unknown) => {
    assertSender(event)
    if (operations.signInWithVerifiedToken === undefined) throw new Error('desktop welcome: token verification unavailable')
    if ((provider !== 'google' && provider !== 'github') || typeof token !== 'string' || token.trim() === '') {
      throw new Error('desktop welcome: invalid provider token')
    }
    return operations.signInWithVerifiedToken(provider, token)
  })
  ipcMain.handle(WELCOME_IPC.startDeviceFlow, async (event, provider: unknown, clientId: unknown) => {
    assertSender(event)
    if (operations.startDeviceFlow === undefined) throw new Error('desktop welcome: device flow unavailable')
    if (provider !== 'github' || (clientId !== undefined && typeof clientId !== 'string')) {
      throw new Error('desktop welcome: invalid device flow request')
    }
    return operations.startDeviceFlow(provider, clientId)
  })
  ipcMain.handle(WELCOME_IPC.cancel, async (event, id: unknown) => {
    assertSender(event)
    if (typeof id !== 'string') throw new Error('desktop welcome: invalid attempt')
    return operations.cancelSignIn(id as SignInAttemptId)
  })
  ipcMain.handle(WELCOME_IPC.copyLink, async (event, id: unknown) => {
    assertSender(event)
    if (typeof id !== 'string') throw new Error('desktop welcome: invalid attempt')
    return operations.copySignInLink(id as SignInAttemptId)
  })
  ipcMain.handle(WELCOME_IPC.reopenLink, (event, id: unknown) => {
    assertSender(event)
    if (typeof id !== 'string') throw new Error('desktop welcome: invalid attempt')
    return operations.reopenSignInLink(id as SignInAttemptId)
  })
  ipcMain.handle(WELCOME_IPC.readProfile, (event) => {
    assertSender(event)
    return operations.readProfile()
  })
  ipcMain.handle(WELCOME_IPC.readAccountPicture, (event) => {
    assertSender(event)
    return operations.readAccountPicture()
  })
  ipcMain.handle(WELCOME_IPC.finishProfile, (event, change: unknown) => {
    assertSender(event)
    if (change === null) return operations.finishProfile(null)
    if (typeof change !== 'object' || !('name' in change) || !(change.name === null || (typeof change.name === 'string'
      && change.name.trim() !== '' && change.name.length <= 200))) throw new Error('desktop welcome: invalid profile name')
    if (!('avatar' in change) || !(change.avatar === null || (typeof change.avatar === 'string' && change.avatar.length <= 200_000
      && /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/u.test(change.avatar)))) {
      throw new Error('desktop welcome: invalid profile avatar')
    }
    return operations.finishProfile({ name: change.name, avatar: change.avatar })
  })
  window.once('closed', disposeHandlers)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => { event.preventDefault() })
  try {
    await window.loadFile(join(app.getAppPath(), 'renderer', 'welcome.html'))
  } catch (error) {
    disposeHandlers()
    if (!window.isDestroyed()) window.destroy()
    throw error
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Another window can replace ownership during loadFile.
  if (active && !window.isDestroyed()) {
    revealWindow(window)
    void operations.analytics?.('auth_page_view', {})
  }
  return window
}
