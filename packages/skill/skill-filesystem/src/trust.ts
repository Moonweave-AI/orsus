/**
 * Project folders whose skills a person allowed to load, kept in the Harness home. The home is closed to file
 * tools and confined commands, and no setting or tool writes this file, so an agent cannot grant trust.
 *
 * @module @moonweaveai/orsus-skill-filesystem/src/trust
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'

/** File name inside the Harness home. */
export const TRUSTED_FOLDERS_FILE = 'trusted-skill-folders.json'

/**
 * The trusted folders of one Harness home. A folder is trusted only as itself, by its real path: neither a parent
 * nor a child of a listed folder is trusted by it.
 */
export class TrustedFolders {
  private readonly file: string
  private queue: Promise<unknown> = Promise.resolve()

  /** @param home - Harness home that owns the list. */
  constructor(private readonly home: string) {
    this.file = join(home, TRUSTED_FOLDERS_FILE)
  }

  /**
   * Read the trusted folders.
   * @returns real paths in the order they were trusted; empty before the first one.
   * @throws when the file cannot be read or is not the expected document, so that callers trust nothing.
   */
  async list(): Promise<string[]> {
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const value: unknown = JSON.parse(text)
    const folders = typeof value === 'object' && value !== null && 'folders' in value ? value.folders : undefined
    if (!Array.isArray(folders) || !folders.every(folder => typeof folder === 'string')) {
      throw new Error(`${this.file} is not a list of trusted folders`)
    }
    return folders
  }

  /**
   * Whether a folder is trusted.
   * @param folder - folder to check; symbolic links are resolved.
   * @returns false as well for a folder that does not exist on this computer.
   * @throws as {@link list}.
   */
  async has(folder: string): Promise<boolean> {
    const trusted = await this.list()
    if (trusted.length === 0) return false
    const real = await realpath(folder).catch(() => undefined)
    return real !== undefined && trusted.includes(real)
  }

  /**
   * Trust one existing folder.
   * @param folder - folder a person chose; symbolic links are resolved before it is stored.
   * @throws when the folder is not an existing directory or the list cannot be read or written.
   */
  async add(folder: string): Promise<void> {
    const real = await realpath(folder)
    if (!(await stat(real)).isDirectory()) throw new Error(`${folder} is not a directory`)
    await this.change(folders => folders.includes(real) ? folders : [...folders, real])
  }

  /**
   * Withdraw trust from one folder.
   * @param folder - a path as {@link list} returns it; the folder itself may be gone.
   * @throws when the list cannot be read or written.
   */
  async remove(folder: string): Promise<void> {
    await this.change(folders => folders.filter(entry => entry !== folder))
  }

  private change(edit: (folders: string[]) => string[]): Promise<void> {
    const next = this.queue.then(async () => {
      const folders = edit(await this.list())
      await mkdir(this.home, { recursive: true, mode: 0o700 })
      const temp = `${this.file}.${randomUUID()}.tmp`
      try {
        await writeFile(temp, `${JSON.stringify({ version: 1, folders }, null, 2)}\n`, { mode: 0o600 })
        await renameWithRetry(temp, this.file)
      } finally {
        await rm(temp, { force: true })
      }
    })
    this.queue = next.catch(() => {})
    return next
  }
}
