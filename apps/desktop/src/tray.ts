/** Windows system tray: the always-present way back to a hidden window, active screen controls, and explicit quit entry. */

import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import type { DesktopLocale } from './locale.ts'

/** Active full-screen session state controlling visibility of tray bar and stop entries. */
export interface DesktopTrayScreenSession {
  readonly active: boolean
  readonly barVisible: boolean
}

/** Main-process actions the tray triggers; all run the same paths as the window, bar, and application menu. */
export interface DesktopTrayOptions {
  /** Multi-size ICO rendered by `scripts/render-tray-icon.ts`; Windows picks the bitmap for the display scale. */
  readonly iconPath: string
  readonly locale: () => DesktopLocale
  /** Show and focus the primary window. */
  readonly open: () => void
  /** Request quit through the same confirmation as every other quit entry. */
  readonly quit: () => void
  /** Optional full-screen session controls, shown in the tray menu only while a screen session is active. */
  readonly screen?: {
    readonly toggleBar: () => void
    readonly stop: () => void
  }
}

/** Tray icon present for the whole run, not only while the window is hidden. */
export class DesktopTray {
  private tray: Tray | undefined
  private screenSession: DesktopTrayScreenSession = { active: false, barVisible: false }

  /** @param options - Icon path, locale reader, and the open, quit, and optional screen-session actions. */
  constructor(private readonly options: DesktopTrayOptions) {
    const tray = new Tray(nativeImage.createFromPath(options.iconPath))
    this.tray = tray
    tray.on('click', () => { options.open() })
    this.relabel()
  }

  /**
   * Update active screen-session visibility and rebuild the tray context menu.
   * @param session - Whether a full-screen session exists and whether its bar is currently shown.
   */
  setScreenSession(session: DesktopTrayScreenSession): void {
    if (this.tray === undefined) return
    if (this.screenSession.active === session.active && this.screenSession.barVisible === session.barVisible) return
    this.screenSession = { active: session.active, barVisible: session.barVisible }
    this.relabel()
  }

  /** Rebuild the tooltip and context menu in the current locale. */
  relabel(): void {
    const tray = this.tray
    if (tray === undefined) return
    const { messages } = this.options.locale()
    tray.setToolTip(messages.aboutProduct)
    const items: MenuItemConstructorOptions[] = [
      { label: messages.openApplication, click: () => { this.options.open() } },
    ]
    if (this.screenSession.active) {
      items.push(
        { type: 'separator' },
        {
          label: this.screenSession.barVisible ? messages.screenHideBar : messages.screenShowBar,
          click: () => { this.options.screen?.toggleBar() },
        },
        {
          label: messages.screenStopSession,
          click: () => { this.options.screen?.stop() },
        },
      )
    }
    items.push(
      { type: 'separator' },
      { label: messages.quitApplication, click: () => { this.options.quit() } },
    )
    tray.setContextMenu(Menu.buildFromTemplate(items))
  }

  /** Remove the icon; called once the quit is confirmed so no dead icon outlives the process. */
  dispose(): void {
    const tray = this.tray
    this.tray = undefined
    tray?.destroy()
  }
}
