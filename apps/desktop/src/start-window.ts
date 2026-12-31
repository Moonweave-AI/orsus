/** Remembers which window the last start needed, so that the next one can open it before the Host answers. */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** What the shell knows about the person before the Host runs. */
export interface StartWindow {
  /** The person has neither an account nor an API key, so the start leads to the welcome page. */
  readonly welcome: boolean
  /** Language the person chose, or null while Orsus follows the system. */
  readonly locale: string | null
}

/** One small file in the shell's own data; the Host's answer always replaces what it says. */
export class StartWindowMemory {
  private readonly path: string
  private known: StartWindow | undefined

  /** @param userData - Electron's userData directory. */
  constructor(userData: string) { this.path = join(userData, 'desktop', 'start-window.json') }

  /** @returns what the last start or {@link remember} recorded, or undefined when nothing is known. */
  get last(): StartWindow | undefined { return this.known }

  /**
   * Read the record of the last start.
   * @param homes - folders that exist on every device where Orsus ran before.
   * @returns the record; the welcome page on a device without one of the folders; undefined when nothing is known, as on
   * the first start after an update from a version without this file.
   */
  read(homes: readonly (string | undefined)[]): StartWindow | undefined {
    let raw: string
    try { raw = readFileSync(this.path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('desktop start: the last window is unreadable', error)
      else if (!homes.some(home => home !== undefined && existsSync(home))) this.known = { welcome: true, locale: null }
      return this.known
    }
    try {
      const value: unknown = JSON.parse(raw)
      if (typeof value === 'object' && value !== null && 'welcome' in value && typeof value.welcome === 'boolean'
        && 'locale' in value && (value.locale === null || typeof value.locale === 'string')) {
        this.known = { welcome: value.welcome, locale: value.locale }
      }
    } catch (error) { console.warn('desktop start: the last window is unreadable', error) }
    return this.known
  }

  /**
   * Record the window that the next start needs. A failed write leaves the next start with the loading page.
   * @param next - the Host's current answer.
   */
  remember(next: StartWindow): void {
    if (this.known?.welcome === next.welcome && this.known.locale === next.locale) return
    this.known = next
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      writeFileSync(this.path, `${JSON.stringify(next)}\n`, { mode: 0o600 })
    } catch (error) { console.warn('desktop start: could not remember the window', error) }
  }
}
