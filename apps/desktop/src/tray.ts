/** System tray and menu bar: the always-present way back to a hidden window, active screen controls, and explicit quit entry. */

import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import type { DesktopLocale } from './locale.ts'

/** Active full-screen session state controlling visibility of tray bar and stop entries. */
export interface DesktopTrayScreenSession {
  readonly active: boolean
  readonly barVisible: boolean
}

/** Main-process actions the tray triggers; all run the same paths as the window, bar, and application menu. */
export interface DesktopTrayOptions {
  /** Icon asset path (Windows multi-size `.ico`, macOS template PNG, or Linux PNG). */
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
  /** Resize the loaded image to 18×18 and mark it as a macOS menu-bar template icon when supported. */
  readonly templateImage?: boolean
  /** Optional compact macOS menu-bar label rendered beside the icon (e.g. `" Orsus"`). */
  readonly macTitle?: string
}

/** Tray icon present throughout the macOS and Windows application lifetime and during full-screen sessions on Linux. */
export class DesktopTray {
  private tray: Tray | undefined
  private screenSession: DesktopTrayScreenSession = { active: false, barVisible: false }

  /** @param options - Icon path, locale reader, and the open, quit, and optional screen-session actions. */
  constructor(private readonly options: DesktopTrayOptions) {
    let image = nativeImage.createFromPath(options.iconPath)
    if (options.templateImage === true) {
      if (typeof image.resize === 'function') {
        image = image.resize({ width: 18, height: 18 })
      }
      if (typeof image.setTemplateImage === 'function') {
        image.setTemplateImage(true)
      }
    }
    const tray = new Tray(image)
    this.tray = tray
    if (options.templateImage !== true) tray.on('click', () => { options.open() })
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
    if (this.options.macTitle !== undefined && typeof tray.setTitle === 'function') {
      const label = this.options.macTitle.trim()
      tray.setTitle(this.screenSession.active ? ` • ${label}` : ` ${label}`)
    }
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
