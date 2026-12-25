/**
 * Unsaved editor text of the Files tab, kept per Session, file system and path until it is saved or discarded.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/drafts
 */
import type { DraftLimits } from '../types.ts'

/** One unsaved edit. */
export interface FileDraft {
  /** The edited text. */
  readonly text: string
  /** The file text the edit started from. */
  readonly base: string
}

/** Unsaved edits, addressed by a key of Session id, file system and path joined by newlines. */
export interface DraftStore {
  readonly get: (key: string) => FileDraft | undefined
  readonly set: (key: string, draft: FileDraft) => void
  readonly delete: (key: string) => void
  /** Whether this draft is only in memory, so that unloading the page would lose it. */
  readonly held: (key: string) => boolean
  /** Keys of the oldest stored drafts whose removal would make room for a held one; empty when none would. */
  readonly oldest: (key: string) => readonly string[]
  /** Drop the named drafts, which the member has been shown, and store the held draft of `key`. */
  readonly makeRoom: (drop: readonly string[], key: string) => void
  /** Adopt the deployment's limits; until then nothing is turned away. */
  readonly setLimits: (limits: DraftLimits) => void
  /** Discard every draft of one Session, stored or held in memory. */
  readonly deleteSession: (sessionId: string) => void
  /** Release the page-leave warning. */
  readonly dispose: () => void
}

/** Text storage that can list its keys. */
export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

const PREFIX = 'orsus.workbench.draft.v1:'

interface StoredDraft extends FileDraft {
  /** Time of the last edit, which orders removal. */
  readonly at: number
}

function parse(raw: string | null): StoredDraft | undefined {
  const value: unknown = JSON.parse(raw ?? 'null')
  return typeof value === 'object' && value !== null
    && 'text' in value && typeof value.text === 'string' && 'base' in value && typeof value.base === 'string'
    && 'at' in value && typeof value.at === 'number'
    ? { text: value.text, base: value.base, at: value.at }
    : undefined
}

/** Bytes an entry takes, counting two for each UTF-16 unit as browser storage does. */
function entryBytes(key: string, raw: string): number {
  return 2 * (PREFIX.length + key.length + raw.length)
}

/**
 * Create the draft store. Drafts are written to `storage`, so they survive closing the tab, the pane and the page.
 * A draft over the limits, rejected by the storage, or holding a NUL character (not text the product shows)
 * stays in memory, and leaving the page then asks first.
 * @param storage - persistent text storage; a getter so that a blocked `localStorage` fails inside the store.
 * @param target - window whose unload is guarded.
 * @returns the store.
 */
export function createDraftStore(
  storage: () => DraftStorage = () => window.localStorage,
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
): DraftStore {
  const memory = new Map<string, FileDraft>()
  let limits: DraftLimits | undefined
  const warn = (event: Event): void => { event.preventDefault() }
  const guard = (): void => {
    if (memory.size > 0) target.addEventListener('beforeunload', warn)
    else target.removeEventListener('beforeunload', warn)
  }
  /** Stored drafts other than `except`, oldest first. */
  const entries = (except: string): { key: string; at: number; bytes: number }[] => {
    const found: { key: string; at: number; bytes: number }[] = []
    try {
      const store = storage()
      for (let index = 0; index < store.length; index += 1) {
        const name = store.key(index)
        if (name === null || !name.startsWith(PREFIX)) continue
        const key = name.slice(PREFIX.length)
        if (key === except) continue
        const raw = store.getItem(name)
        // Another window can remove an entry while this one lists them.
        if (raw === null) continue
        found.push({ key, at: parse(raw)?.at ?? 0, bytes: entryBytes(key, raw) })
      }
    } catch (_unreadable: unknown) {
      // Blocked storage or a damaged entry lists nothing to make room from.
    }
    return found.sort((left, right) => left.at - right.at)
  }
  const unstore = (key: string): void => {
    try {
      storage().removeItem(PREFIX + key)
    } catch (_blocked: unknown) {
      // Blocked storage holds no entry to remove.
    }
  }
  const fits = (count: number, bytes: number): boolean =>
    limits === undefined || (count <= limits.maxFiles && bytes <= limits.maxBytes)
  const set = (key: string, draft: FileDraft): void => {
    const raw = JSON.stringify({ text: draft.text, base: draft.base, at: Date.now() })
    const others = entries(key)
    const bytes = others.reduce((sum, entry) => sum + entry.bytes, entryBytes(key, raw))
    try {
      if (draft.text.includes('\0') || !fits(others.length + 1, bytes)) throw new Error('not storable')
      storage().setItem(PREFIX + key, raw)
      memory.delete(key)
    } catch (_rejected: unknown) {
      // Over the limits, quota or blocked storage: memory holds the draft and the page warns before unloading.
      unstore(key)
      memory.set(key, draft)
    }
    guard()
  }
  const remove = (key: string): void => {
    memory.delete(key)
    guard()
    unstore(key)
  }
  return {
    get: (key) => {
      const held = memory.get(key)
      if (held !== undefined) return held
      try {
        const stored = parse(storage().getItem(PREFIX + key))
        return stored === undefined ? undefined : { text: stored.text, base: stored.base }
      } catch (_unreadable: unknown) {
        // Blocked storage or a damaged entry holds no draft that could be shown.
        return undefined
      }
    },
    set,
    delete: remove,
    held: key => memory.has(key),
    oldest: (key) => {
      const draft = memory.get(key)
      if (draft === undefined || limits === undefined || draft.text.includes('\0')) return []
      const own = entryBytes(key, JSON.stringify({ text: draft.text, base: draft.base, at: Date.now() }))
      if (!fits(1, own)) return []
      const others = entries(key)
      let count = others.length + 1
      let bytes = others.reduce((sum, entry) => sum + entry.bytes, own)
      const drop: string[] = []
      for (const entry of others) {
        if (fits(count, bytes)) break
        drop.push(entry.key)
        count -= 1
        bytes -= entry.bytes
      }
      return drop
    },
    makeRoom: (drop, key) => {
      for (const name of drop) remove(name)
      const draft = memory.get(key)
      if (draft !== undefined) set(key, draft)
    },
    setLimits: (next) => { limits = next },
    deleteSession: (sessionId) => {
      const prefix = `${sessionId}\n`
      const keys = [...memory.keys(), ...entries('').map(entry => entry.key)]
      for (const key of new Set(keys)) if (key.startsWith(prefix)) remove(key)
    },
    dispose: () => { target.removeEventListener('beforeunload', warn) },
  }
}
