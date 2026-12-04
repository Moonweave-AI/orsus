/**
 * Labels of files the agent wrote. `untrusted` labels are durable and never evicted; `internal` labels are kept in
 * memory with a fixed capacity.
 * @module @moonweaveai/dsh-experimental-taint/files
 */

import { realpathSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { z } from 'zod'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/dsh-storage-domain'
import type { TaintLevel } from './types.ts'

/** Storage domain `taint_file`: canonical paths of files that hold untrusted content. */
export const taintFileDomainSpec = defineDomain({
  name: 'taint_file',
  version: 1,
  tables: {
    untrusted: domainTable<string, boolean>(z.boolean()),
  },
})

/** Opened `taint_file` domain. */
export type TaintFileDomain = Domain<typeof taintFileDomainSpec>

/**
 * The path with every symbolic link of its existing part resolved; the missing tail is kept as written.
 * @param path - absolute path.
 * @returns the canonical path, so an alias of a file names the same label.
 */
export function canonicalPath(path: string): string {
  const tail: string[] = []
  let current = path
  for (;;) {
    try {
      return join(realpathSync(current), ...tail.reverse())
    } catch (error) {
      // The path or an ancestor does not exist yet; the nearest existing ancestor names the directory it will live in.
      const parent = dirname(current)
      if (!(error instanceof Error) || !('code' in error) || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) return path
      tail.push(basename(current))
      current = parent
    }
  }
}

/** Trust of file content by canonical path. */
export class FileLabels {
  private readonly internal = new Map<string, true>()
  private readonly untrusted = new Set<string>()

  /**
   * @param capacity - most `internal` labels kept; the oldest is evicted at capacity and then reads as unlabeled.
   * @param domain - durable record of `untrusted` labels; its entries are loaded now.
   * @param report - receives a durable write that failed; the label still holds in memory.
   */
  constructor(
    private readonly capacity: number,
    private readonly domain: TaintFileDomain,
    private readonly report: (error: unknown) => void,
  ) {
    for (const [path, held] of domain.table('untrusted').entries()) if (held) this.untrusted.add(path)
  }

  /**
   * Read the label of one file.
   * @param path - canonical path.
   * @returns `untrusted` or `internal` for a file the agent wrote, or undefined when the agent did not write it or an
   * `internal` label was evicted.
   */
  get(path: string): TaintLevel | undefined {
    if (this.untrusted.has(path)) return 'untrusted'
    return this.internal.has(path) ? 'internal' : undefined
  }

  /**
   * Read the lowest label of the files the agent wrote under a directory.
   * @param directory - canonical directory path.
   * @returns `untrusted` when any file below it is untrusted, `internal` when only internal labels are held, otherwise undefined.
   */
  lowestUnder(directory: string): TaintLevel | undefined {
    const prefix = directory.endsWith(sep) ? directory : `${directory}${sep}`
    for (const path of this.untrusted) if (path.startsWith(prefix)) return 'untrusted'
    for (const path of this.internal.keys()) if (path.startsWith(prefix)) return 'internal'
    return undefined
  }

  /**
   * Whether any file is labeled untrusted.
   * @returns true when at least one untrusted label is held.
   */
  hasUntrusted(): boolean {
    return this.untrusted.size > 0
  }

  /**
   * Record the label of a file after a write. A whole-file write takes the writer's label; a partial edit keeps the
   * lower of the old label and the writer's.
   * @param path - canonical path.
   * @param written - trust of the content just written.
   * @param whole - whether the write replaced the whole file.
   */
  set(path: string, written: TaintLevel, whole: boolean): void {
    const untrusted = written === 'untrusted' || (!whole && this.untrusted.has(path))
    if (untrusted) {
      this.internal.delete(path)
      if (this.untrusted.has(path)) return
      this.untrusted.add(path)
      this.persist(this.domain.table('untrusted').put(path, true))
      return
    }
    if (this.untrusted.delete(path)) this.persist(this.domain.table('untrusted').delete(path))
    this.internal.delete(path)
    this.internal.set(path, true)
    if (this.internal.size > this.capacity) {
      for (const oldest of this.internal.keys()) {
        this.internal.delete(oldest)
        break
      }
    }
  }

  private persist(work: Promise<unknown>): void {
    work.catch((error: unknown) => { this.report(error) })
  }
}
