/** Observe native Douban authorization only in an isolated first-party login window. */
import { randomUUID } from 'node:crypto'
import { BrowserWindow, session, type Session } from 'electron'
import {
  DOUBAN_NATIVE_CALLBACK, isDoubanNativeAuthorizationUrl, parseDoubanNativeCallback,
} from '@moonweaveai/cantilune-feed-collector/desktop-provider'

const LOGIN_ORIGINS = ['https://www.douban.com', 'https://accounts.douban.com']

function loginDocument(value: string): boolean {
  const url = URL.parse(value)
  return url !== null && !url.username && !url.password && LOGIN_ORIGINS.includes(url.origin)
}

/** Shell-owned attempts; callback URLs never pass through renderer IPC or a shared browser session. */
export class DesktopDoubanNativeAuth {
  private readonly attempts = new Map<AbortController, Promise<string | null>>()
  private disposed = false

  /** @param parent - Current shell window, omitted when no application window is open. */
  constructor(private readonly parent: () => BrowserWindow | undefined) {}

  /** Open the publisher's fixed authorization URL and observe its registered callback.
   * @param url - Exact authorization URL produced by the native protocol owner.
   * @param signal - Host attempt cancellation and authorization deadline.
   * @returns The observed callback URL, or null after manual close, denied navigation, or load failure. Cancellation rejects.
   */
  authorize(url: string, signal: AbortSignal): Promise<string | null> {
    signal.throwIfAborted()
    if (this.disposed || !isDoubanNativeAuthorizationUrl(url)) return Promise.resolve(null)
    const controller = new AbortController()
    const attempt = this.run(url, AbortSignal.any([signal, controller.signal]))
    this.attempts.set(controller, attempt)
    return attempt.finally(() => { this.attempts.delete(controller) })
  }

  /** Cancel and await all windows when their Host generation stops; later generations may authorize again. */
  async releaseAll(): Promise<void> {
    const pending = [...this.attempts]
    for (const [controller] of pending) controller.abort()
    await Promise.allSettled(pending.map(([, attempt]) => attempt))
  }

  /** Refuse new authorization and await window/session cleanup before shell shutdown. */
  async dispose(): Promise<void> {
    this.disposed = true
    await this.releaseAll()
  }

  private async run(url: string, signal: AbortSignal): Promise<string | null> {
    const browserSession = session.fromPartition(`dsh-douban-auth-${randomUUID()}`, { cache: false })
    let value: string | null
    try { value = await this.observe(url, signal, browserSession) } finally {
      browserSession.webRequest.onBeforeRequest(null)
      browserSession.removeAllListeners('will-download')
      try { await browserSession.closeAllConnections() } finally {
        await Promise.all([browserSession.clearStorageData(), browserSession.clearAuthCache()])
      }
    }
    signal.throwIfAborted()
    return value
  }

  private async observe(url: string, signal: AbortSignal, browserSession: Session): Promise<string | null> {
    const parent = this.parent()
    const window = new BrowserWindow({ width: 720, height: 820, autoHideMenuBar: true,
      ...(parent && !parent.isDestroyed() && { parent }),
      webPreferences: { session: browserSession, nodeIntegration: false, contextIsolation: true, sandbox: true,
        webSecurity: true, webviewTag: false, devTools: false, spellcheck: false, navigateOnDragDrop: false } })
    try {
      const contents = window.webContents
      const result = Promise.withResolvers<string | null>()
      let settled = false
      const finish = (value: string | null): void => {
        if (settled) return
        settled = true
        if (!window.isDestroyed()) window.destroy()
        result.resolve(value)
      }
      const cancel = () => { finish(null) }
      const callback = new URL(DOUBAN_NATIVE_CALLBACK)
      const navigate = (value: string, mainFrame: boolean): boolean => {
        const target = URL.parse(value)
        if (target?.origin === callback.origin && target.pathname === callback.pathname) {
          if (mainFrame) finish(parseDoubanNativeCallback(value) === undefined ? null : value)
          return false
        }
        if (loginDocument(value)) return true
        if (mainFrame) finish(null)
        return false
      }
      const download = (event: Electron.Event) => { event.preventDefault() }
      browserSession.setPermissionRequestHandler((_contents, _permission, allow) => { allow(false) })
      browserSession.setPermissionCheckHandler(() => false)
      browserSession.setDevicePermissionHandler(() => false)
      browserSession.on('will-download', download)
      browserSession.webRequest.onBeforeRequest((details, answer) => {
        const mainFrame = details.resourceType === 'mainFrame'
        const document = mainFrame || details.resourceType === 'subFrame'
        const blocked = document ? !loginDocument(details.url) : !details.url.startsWith('https:')
        answer({ cancel: blocked })
        if (document && blocked) navigate(details.url, mainFrame)
      })
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-navigate', (event, target) => {
        if (!loginDocument(target)) { event.preventDefault(); navigate(target, true) }
      })
      contents.on('will-redirect', (event, target, _inPlace, mainFrame) => {
        if (!loginDocument(target)) { event.preventDefault(); navigate(target, mainFrame) }
      })
      contents.on('will-attach-webview', (event) => { event.preventDefault() })
      contents.on('login', (event, _details, _authInfo, answer) => { event.preventDefault(); answer() })
      contents.on('did-fail-load', (_event, code, _description, _target, mainFrame) => {
        if (mainFrame && code !== -3) finish(null)
      })
      contents.on('render-process-gone', cancel)
      window.once('closed', cancel)
      signal.addEventListener('abort', cancel, { once: true })
      try {
        signal.throwIfAborted()
        void window.loadURL(url).catch(() => { finish(null) })
        const value = await result.promise
        signal.throwIfAborted()
        return value
      } finally {
        signal.removeEventListener('abort', cancel)
        if (!window.isDestroyed()) window.destroy()
        browserSession.off('will-download', download)
      }
    } finally { if (!window.isDestroyed()) window.destroy() }
  }
}
