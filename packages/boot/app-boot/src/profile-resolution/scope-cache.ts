/**
 * Keeps the installation package graph between computations. A record holds the graph together with the file
 * system state of everything it was read from, so a later computation only has to compare that state.
 * A record that is missing, damaged, unwritable or out of date leaves the graph to be read again.
 */

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '@moonweaveai/orsus-atomic-write'

/** Changes to what the installation graph reads or returns require a new number. */
const RECORD_FORMAT = 1
/** A change this close to the computation may not move a timestamp again, so the graph is not kept. */
const UNSETTLED_MS = 2_000

/** One package of the installation graph: name, directory, declaring manifest, and version or null. */
export type ScopePackage = readonly [name: string, packageDir: string, declarer: string, version: string | null]

/** The values a record must match before it is used. */
export interface ScopeKey {
  /** package.json path of the installation as this launch names it. */
  anchor: string
  /** The same manifest with its directory resolved through links. */
  canonical: string
  /** Bundles whose unreadable manifests the graph tolerates. */
  skipped: readonly string[]
  /** Orsus version that computed the graph. */
  version: string
}

/** A path's state: modification time, change time, size and file number, or null when it does not exist. */
type State = string | null

function stateOf(path: string): { state: State; changedMs: number } {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat === undefined
    ? { state: null, changedMs: 0 }
    : { state: `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`, changedMs: Math.max(stat.mtimeMs, stat.ctimeMs) }
}

/** Everything one graph computation read, in the state it was first seen. */
export class ScopeInputs {
  private readonly states = new Map<string, State>()
  private readonly started = Date.now()
  private unsettled = false

  /**
   * Record one input in its present state; only its first call per path counts.
   * @param path - a file whose content, or a directory whose entries, the graph depends on; it may be absent.
   */
  add(path: string): void {
    if (this.states.has(path)) return
    const { state, changedMs } = stateOf(path)
    this.states.set(path, state)
    if (changedMs > this.started - UNSETTLED_MS) this.unsettled = true
  }

  /**
   * List what was recorded.
   * @returns the recorded paths and states, or undefined when one of them changed too recently to be trusted.
   */
  settled(): readonly (readonly [string, State])[] | undefined {
    return this.unsettled ? undefined : [...this.states]
  }
}

function recordPath(directory: string, { anchor, canonical, skipped }: ScopeKey): string {
  const name = createHash('sha256').update(JSON.stringify([anchor, canonical, skipped])).digest('hex').slice(0, 24)
  return join(directory, `installation-${name}.json`)
}

function isState(value: unknown): value is readonly [string, State] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string'
    && (value[1] === null || typeof value[1] === 'string')
}

function isScopePackage(value: unknown): value is ScopePackage {
  return Array.isArray(value) && value.length === 4 && value.slice(0, 3).every(item => typeof item === 'string')
    && (value[3] === null || typeof value[3] === 'string')
}

/**
 * Read the graph kept for one key.
 * @param directory - directory holding the records.
 * @param key - values the record must have been computed for.
 * @returns the packages in their recorded order, or undefined when the graph has to be read again.
 */
export function readScopeRecord(directory: string, key: ScopeKey): readonly ScopePackage[] | undefined {
  try {
    const record: unknown = JSON.parse(readFileSync(recordPath(directory, key), 'utf8'))
    if (typeof record !== 'object' || record === null || !('format' in record) || record.format !== RECORD_FORMAT
      || !('key' in record) || JSON.stringify(record.key) !== JSON.stringify(key)
      || !('inputs' in record) || !Array.isArray(record.inputs) || !record.inputs.every(isState)
      || !('packages' in record) || !Array.isArray(record.packages) || !record.packages.every(isScopePackage)) return undefined
    return record.inputs.every(([path, state]) => stateOf(path).state === state) ? record.packages : undefined
  } catch (_unusableRecord) {
    // Absent, unreadable or cut short: the computation that follows reads the packages and reports real failures.
    return undefined
  }
}

/**
 * Keep a computed graph.
 * @param directory - directory holding the records; created when absent.
 * @param key - values the graph was computed for.
 * @param inputs - everything the computation read.
 * @param packages - the computed packages.
 * @returns once the record is written, or once it is clear that none will be.
 */
export async function writeScopeRecord(
  directory: string, key: ScopeKey, inputs: ScopeInputs, packages: readonly ScopePackage[],
): Promise<void> {
  const states = inputs.settled()
  if (states === undefined) return
  try {
    await writeFileAtomic(
      recordPath(directory, key),
      JSON.stringify({ format: RECORD_FORMAT, key, inputs: states, packages }),
      { mode: 0o600, dirMode: 0o700 },
    )
  } catch (_unwritableCache) {
    // A read-only or full disk costs the next start this computation again and nothing else.
  }
}
