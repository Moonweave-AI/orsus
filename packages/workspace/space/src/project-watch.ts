/** Observation of a project directory and everything below it. */

import { lstatSync, readdirSync, watch, type FSWatcher } from 'node:fs'
import { basename, join } from 'node:path'

const IGNORED_SEGMENTS = new Set(['.git', 'node_modules', '.orsus-trash', '.dsh-trash', '.DS_Store'])
/** Platforms whose operating system reports changes of a whole tree. */
const TREE_WATCH_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set(['darwin', 'win32'])
/** Failures of a folder below the project that this user may not read or that has already gone. */
const SKIPPED_FOLDER_ERRORS: ReadonlySet<unknown> = new Set(['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR'])

/**
 * Whether a project path belongs to version control, installed packages, or the trash.
 * @param path - path relative to the project directory, with `/` separators.
 * @returns `true` when changes of this path are not project changes.
 */
export function isIgnoredProjectPath(path: string): boolean {
  return path.split('/').some(segment => IGNORED_SEGMENTS.has(segment))
}

/** Receivers of {@link watchProjectDirectory}. */
export interface ProjectWatchListener {
  /**
   * Receives one change outside the ignored paths.
   * @param path - changed path relative to the directory, with `/` separators; empty when any path may have changed.
   */
  changed(path: string): void
  /**
   * Receives the failure that ended the observation, such as a removed directory or the system's watch limit.
   * @param error - the operating system error.
   */
  failed(error: Error): void
}

/** A running observation. */
export interface ProjectWatch {
  /** Stop the observation; no listener is called afterwards. */
  close(): void
}

/** Observes each folder on its own, for platforms without a tree watch. */
class FolderWatches implements ProjectWatch {
  /** Watched folders by path relative to the directory; the directory itself is `''`. */
  private readonly folders = new Map<string, FSWatcher>()
  private closed = false

  constructor(private readonly directory: string, private readonly listener: ProjectWatchListener) {
    try {
      this.observe('', false)
    } catch (error) {
      this.close()
      throw error
    }
  }

  close(): void {
    this.closed = true
    this.forget('')
  }

  private report(path: string): void {
    if (!this.closed) this.listener.changed(path)
  }

  private observe(folder: string, report: boolean): void {
    if (this.closed) return
    let entries
    try {
      // Watched before it is read, so that nothing created in between is missed.
      const watcher = watch(join(this.directory, folder), { persistent: false }, (event, name) => {
        try {
          this.receive(folder, event, name)
        } catch (error) {
          this.fail(error)
        }
      })
      watcher.on('error', (error) => { this.fail(error) })
      this.folders.set(folder, watcher)
      entries = readdirSync(join(this.directory, folder), { withFileTypes: true })
    } catch (error) {
      if (folder !== '' && error instanceof Error && 'code' in error && SKIPPED_FOLDER_ERRORS.has(error.code)) return
      throw error
    }
    for (const entry of entries) {
      const path = folder === '' ? entry.name : `${folder}/${entry.name}`
      if (isIgnoredProjectPath(path)) continue
      if (report) this.report(path)
      if (entry.isDirectory()) this.observe(path, report)
    }
  }

  private receive(folder: string, event: string, name: string | null): void {
    if (name === null) {
      this.report(folder)
      return
    }
    const path = folder === '' ? name : `${folder}/${name}`
    if (isIgnoredProjectPath(path)) return
    const directory = this.isDirectory(path)
    // The system reports a change of the folder itself under the folder's own name.
    const own = directory === undefined && name === basename(join(this.directory, folder))
    this.report(own ? folder : path)
    if (own && folder === '' && event === 'rename') {
      this.forget('')
      this.observe('', false)
      return
    }
    // A folder of the same name may be a new one, which its former watch does not see.
    if (event === 'rename') this.forget(path)
    if (directory === true && !this.folders.has(path)) this.observe(path, true)
  }

  private isDirectory(path: string): boolean | undefined {
    try {
      return lstatSync(join(this.directory, path)).isDirectory()
    } catch (_goneOrHidden: unknown) {
      // The path has gone, or it lies in a folder that was replaced by a file or that this user may no longer read.
      return undefined
    }
  }

  private forget(folder: string): void {
    for (const [path, watcher] of this.folders) {
      if (folder !== '' && path !== folder && !path.startsWith(`${folder}/`)) continue
      watcher.close()
      this.folders.delete(path)
    }
  }

  private fail(error: unknown): void {
    if (this.closed) return
    this.close()
    this.listener.failed(error instanceof Error ? error : new Error(String(error)))
  }
}

/**
 * Report changes below `directory` until the observation is closed or fails. Folders that this user cannot read are
 * skipped, and links are not followed.
 * Node's recursive watch on Linux throws outside any caller when it meets an unreadable folder or the system's watch
 * limit, so platforms without a tree watch observe each folder.
 * @param directory - absolute path of an existing directory.
 * @param listener - receivers of changes and of the failure that ends the observation.
 * @param platform - operating system to observe for; defaults to the current one.
 * @returns the running observation.
 * @throws the filesystem error when `directory` cannot be observed.
 */
export function watchProjectDirectory(
  directory: string, listener: ProjectWatchListener, platform: NodeJS.Platform = process.platform,
): ProjectWatch {
  if (!TREE_WATCH_PLATFORMS.has(platform)) return new FolderWatches(directory, listener)
  const watcher = watch(directory, { recursive: true, persistent: false }, (_event, name) => {
    const path = (name ?? '').replaceAll('\\', '/')
    if (!isIgnoredProjectPath(path)) listener.changed(path)
  })
  watcher.on('error', (error) => {
    watcher.close()
    listener.failed(error)
  })
  return watcher
}
