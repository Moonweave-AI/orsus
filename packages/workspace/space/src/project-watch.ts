/** Observation of a project directory and everything below it. */

import { lstatSync, readdirSync, watch, type FSWatcher } from 'node:fs'
import { basename, join } from 'node:path'

const IGNORED_SEGMENTS = new Set(['.git', 'node_modules', '.orsus-trash', '.dsh-trash', '.DS_Store'])
/** Platforms whose operating system reports changes of a whole tree. */
const TREE_WATCH_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set(['darwin', 'win32'])
/** Failures of a folder below the project that this user may not read or that has already gone. */
const SKIPPED_FOLDER_ERRORS: ReadonlySet<unknown> = new Set(['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'EBUSY', 'ELOOP', 'ENAMETOOLONG'])
/** Changes arriving within this time of the first one are delivered together. */
const CHANGE_WINDOW_MS = 200
/** Beyond this many paths in one window, any path may have changed. */
const CHANGE_PATH_LIMIT = 200
/** Pause before an interrupted observation is opened again; it doubles up to {@link RETRY_PAUSE_MAX_MS}. */
const RETRY_PAUSE_MS = 1_000
const RETRY_PAUSE_MAX_MS = 60_000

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
   * Receives the failure that interrupted the observation, such as a removed directory or the system's watch limit.
   * The observation opens again by itself with growing pauses and then reports the empty path.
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

/** One observation, which ends at its first failure. */
function observeOnce(directory: string, listener: ProjectWatchListener, platform: NodeJS.Platform): ProjectWatch {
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

/**
 * Report changes below `directory` until the observation is closed. Changes that arrive together are delivered
 * once per path, shortly after the first of them. Folders that this user cannot read are skipped, and links are not
 * followed. An observation that fails opens again with growing pauses.
 * Node's recursive watch on Linux throws outside any caller when it meets an unreadable folder or the system's watch
 * limit, so platforms without a tree watch observe each folder.
 * @param directory - absolute path of an existing directory.
 * @param listener - receivers of changes and of failures that interrupt the observation.
 * @param platform - operating system to observe for; defaults to the current one.
 * @returns the running observation.
 * @throws the filesystem error when `directory` cannot be observed at the start.
 */
export function watchProjectDirectory(
  directory: string, listener: ProjectWatchListener, platform: NodeJS.Platform = process.platform,
): ProjectWatch {
  let closed = false
  let current: ProjectWatch | undefined
  let pending: Set<string> | undefined
  let delivery: NodeJS.Timeout | undefined
  let retry: NodeJS.Timeout | undefined
  let pause = RETRY_PAUSE_MS
  let openedAt = 0
  const collect = (path: string): void => {
    if (closed) return
    if (pending === undefined) {
      const paths = new Set<string>()
      pending = paths
      delivery = setTimeout(() => {
        pending = undefined
        for (const changed of paths.size > CHANGE_PATH_LIMIT ? [''] : paths) {
          if (!isClosed()) listener.changed(changed)
        }
      }, CHANGE_WINDOW_MS)
      delivery.unref()
    }
    pending.add(path)
  }
  const isClosed = (): boolean => closed
  const open = (): void => {
    current = observeOnce(directory, { changed: collect, failed: interrupted }, platform)
    openedAt = Date.now()
  }
  const reopenLater = (): void => {
    retry = setTimeout(() => {
      try {
        open()
      } catch (_stillUnobservable: unknown) {
        // The listener already has the failure that interrupted the observation.
        reopenLater()
        return
      }
      collect('')
    }, pause)
    retry.unref()
    pause = Math.min(pause * 2, RETRY_PAUSE_MAX_MS)
  }
  const interrupted = (error: Error): void => {
    if (closed) return
    current = undefined
    // An observation that lasted is not part of the earlier series of failures.
    if (Date.now() - openedAt > RETRY_PAUSE_MAX_MS) pause = RETRY_PAUSE_MS
    listener.failed(error)
    if (!isClosed()) reopenLater()
  }
  open()
  return {
    close() {
      closed = true
      clearTimeout(delivery)
      clearTimeout(retry)
      current?.close()
    },
  }
}
