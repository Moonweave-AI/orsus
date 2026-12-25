/** Second windows the application page opens to show one right-sidebar tab outside its own window. */
import type { BrowserWindow, BrowserWindowConstructorOptions, HandlerDetails } from 'electron'

/** Window names of `client-ui-sidebar-right`; the application page is the only caller of this handler. */
const TOOL_WINDOW_NAME = /^orsus-tool-\d+$/

/**
 * Decide whether a `window.open` call of the application page opens a tool window.
 *
 * The admitted document is empty and stays empty: the page draws into it. Electron
 * passes the page's sandbox and isolation settings on, and no preload script.
 * @param details - the requested address and window name.
 * @param backgroundColor - fill shown before the page draws.
 * @returns options of the admitted window, or undefined for every other request.
 */
export function toolWindowOptions(
  { url, frameName }: Pick<HandlerDetails, 'url' | 'frameName'>, backgroundColor: string,
): BrowserWindowConstructorOptions | undefined {
  if (url !== 'about:blank' || !TOOL_WINDOW_NAME.test(frameName)) return undefined
  return {
    width: 650, height: 640, minWidth: 320, minHeight: 320, autoHideMenuBar: true, backgroundColor,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false },
  }
}

/**
 * Keep a tool window on its empty document; links inside it follow the page's own rule.
 * @param window - the admitted window.
 * @param openExternal - opens an HTTP address in the system browser.
 */
export function guardToolWindow(window: BrowserWindow, openExternal: (url: string) => void): void {
  const external = (url: string): void => {
    if (['http:', 'https:'].includes(new URL(url).protocol)) openExternal(url)
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    external(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    event.preventDefault()
    external(url)
  })
}
