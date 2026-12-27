/**
 * The form of a Space snapshot that crosses the wire: page bodies are left out, operation receipts are bounded, and a
 * caller that already holds a view receives only the rows that differ. Safe to import in a browser.
 */

import type { SpaceSnapshot } from './public-types.ts'

/** Which operation receipts a view carries. Stored receipts are not affected, so repeated requests still find them. */
export interface SnapshotReceiptBounds {
  /** Most receipts, newest first. */
  readonly limit: number
  /** Oldest receipt age in milliseconds. */
  readonly maxAgeMs: number
}

/** Either a run of rows copied from the held section, as start index and count, or one new row. */
export type SnapshotRowRun = readonly [start: number, count: number] | { readonly row: unknown }

/** Differences between two views; its JSON text is what `snapshotChanges` returns. */
export interface SnapshotChanges {
  /** Fields that are not lists and now have another value. */
  readonly set: Readonly<Record<string, unknown>>
  /** Lists that differ, rebuilt from the held rows and the new ones. */
  readonly rows: Readonly<Record<string, readonly SnapshotRowRun[]>>
  readonly removed: readonly string[]
}

/** Answer to a changes request: a whole view when the held one is unknown, otherwise the differences. */
export interface SnapshotUpdate {
  readonly cursor: string
  readonly snapshot: SpaceSnapshot | null
  readonly changes: string | null
}

const PREVIEW_LINES = 2
const PREVIEW_LINE_LENGTH = 200

/**
 * Whether a Markdown line can be shown as a page's snippet: it is not blank and not a fence, callout, table, image, or
 * rule marker.
 * @param line - one line of page text.
 * @returns true for a line of prose.
 */
export function isProseLine(line: string): boolean {
  return line.trim() !== '' && !/^\s*(?::::|```|>\s*\[!|\[!|\||!\[|---+\s*$)/u.test(line)
}

/** The first non-blank line, which describes a database, followed by the first lines of prose. */
function previewOf(text: string | null): string | undefined {
  if (text === null) return undefined
  const lines = text.split(/\r?\n/u)
  const first = lines.findIndex(line => line.trim() !== '')
  if (first === -1) return undefined
  const prose = lines.map((line, index) => ({ line, index })).filter(item => item.index !== first && isProseLine(item.line))
  return [lines[first] ?? '', ...prose.slice(0, PREVIEW_LINES).map(item => item.line)]
    .map(line => line.slice(0, PREVIEW_LINE_LENGTH)).join('\n')
}

/**
 * Reduce a full snapshot to what the client keeps: each revision that has a body is marked `bodyOmitted` with empty
 * `text` and `blocks`, head revisions keep a short `preview`, and receipts are bounded. A reader loads an omitted body
 * with `pageRevision`.
 * @param snapshot - authorized snapshot of one viewer.
 * @param bounds - which receipts to keep.
 * @param now - epoch milliseconds the receipt age is measured from.
 * @returns the view of the same snapshot.
 */
export function snapshotView(snapshot: SpaceSnapshot, bounds: SnapshotReceiptBounds, now: number): SpaceSnapshot {
  const heads = new Set(snapshot.pages.map(page => page.headRevisionId))
  const revisions = snapshot.revisions.map((revision) => {
    if (revision.text === null && revision.blocks.length === 0) return revision
    const preview = heads.has(revision.id) ? previewOf(revision.text) : undefined
    return { ...revision, text: null, blocks: [], bodyOmitted: true as const, ...preview === undefined ? {} : { preview } }
  })
  const receipts = snapshot.receipts
    .filter(receipt => Date.parse(receipt.createdAt) >= now - bounds.maxAgeMs).slice(-bounds.limit)
  return { ...snapshot, revisions, receipts }
}

/** A held view, as the JSON text of each row or field. */
type Sections = ReadonlyMap<string, string | readonly string[]>

function sectionsOf(view: SpaceSnapshot): Sections {
  return new Map(Object.entries(view).flatMap(([name, value]) => value === undefined ? []
    : [[name, Array.isArray(value) ? value.map(row => JSON.stringify(row)) : JSON.stringify(value)] as const]))
}

function runsOf(held: readonly string[], rows: readonly string[], values: readonly unknown[]): SnapshotRowRun[] {
  const positions = new Map(held.map((row, index) => [row, index]))
  const runs: SnapshotRowRun[] = []
  for (const [index, row] of rows.entries()) {
    const at = positions.get(row)
    if (at === undefined) {
      runs.push({ row: values[index] })
      continue
    }
    const last = runs.at(-1)
    if (last !== undefined && !('row' in last) && last[0] + last[1] === at) runs[runs.length - 1] = [last[0], last[1] + 1]
    else runs.push([at, 1])
  }
  return runs
}

function changesBetween(held: Sections, next: Sections, view: SpaceSnapshot): SnapshotChanges {
  const set: Record<string, unknown> = {}
  const rows: Record<string, SnapshotRowRun[]> = {}
  const values: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(view))
  for (const [name, section] of next) {
    const before = held.get(name)
    const value = values[name]
    if (typeof section === 'string') {
      if (before !== section) set[name] = value
    } else if (!Array.isArray(before)) set[name] = value
    else if (Array.isArray(value) && (before.length !== section.length || section.some((row, index) => row !== before[index]))) {
      rows[name] = runsOf(before, section, value)
    }
  }
  return { set, rows, removed: [...held.keys()].filter(name => !next.has(name)) }
}

/**
 * The views callers hold, so a later request can be answered with differences. Bounded: an evicted or unknown cursor,
 * as after a restart, is answered with a whole view.
 */
export class SnapshotViews {
  private readonly held = new Map<string, { readonly key: string; readonly sections: Sections }>()

  /** @param capacity - most views kept, least recently issued evicted first. */
  constructor(private readonly capacity: number) {}

  /**
   * Keep a view that is about to be sent whole.
   * @param key - the Space and viewer it was authorized for.
   * @param view - view being sent.
   * @returns the cursor the caller names to receive differences.
   */
  remember(key: string, view: SpaceSnapshot): string {
    return this.keep(key, sectionsOf(view))
  }

  /**
   * Answer a caller that holds an earlier view.
   * @param key - the Space and viewer the current view is authorized for; a cursor of another key is not used.
   * @param since - cursor of the held view, or null.
   * @param view - current authorized view.
   * @returns a new cursor with the whole view or the differences from the held one.
   */
  update(key: string, since: string | null, view: SpaceSnapshot): SnapshotUpdate {
    const held = since === null ? undefined : this.held.get(since)
    const sections = sectionsOf(view)
    const cursor = this.keep(key, sections)
    return held?.key === key
      ? { cursor, snapshot: null, changes: JSON.stringify(changesBetween(held.sections, sections, view)) }
      : { cursor, snapshot: view, changes: null }
  }

  private keep(key: string, sections: Sections): string {
    const cursor = globalThis.crypto.randomUUID()
    this.held.set(cursor, { key, sections })
    for (const oldest of this.held.keys()) {
      if (this.held.size <= this.capacity) break
      this.held.delete(oldest)
    }
    return cursor
  }
}

/**
 * Apply differences to the held view they were computed against.
 * @param previous - view exactly as received, without local edits.
 * @param changes - JSON text of {@link SnapshotChanges}.
 * @returns the new view; unchanged rows are the same objects as before.
 */
export function applySnapshotChanges(previous: SpaceSnapshot, changes: string): SpaceSnapshot {
  const parsed = JSON.parse(changes) as SnapshotChanges
  const held: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(previous))
  const rebuilt = Object.fromEntries(Object.entries(parsed.rows).map(([name, runs]) => {
    const before = held[name]
    if (!Array.isArray(before)) throw new Error(`snapshot changes name a list the held view lacks: ${name}`)
    return [name, runs.flatMap((run): unknown[] => 'row' in run ? [run.row] : before.slice(run[0], run[0] + run[1]))]
  }))
  const next = Object.assign({ ...previous }, parsed.set, rebuilt)
  for (const name of parsed.removed) Reflect.deleteProperty(next, name)
  return next
}
