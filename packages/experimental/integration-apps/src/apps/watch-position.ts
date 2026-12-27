/**
 * What a poll of several chats remembers between two reads, so that history is never taken for news.
 * @module @moonweaveai/orsus-experimental-integration-apps/watch-position
 */

import { z } from 'zod'

/** Most message keys kept; more than the newest messages of all watched chats together. */
const MAX_KEYS = 5_000
/** Most chats whose newest message time is kept. */
const MAX_CHATS = 500
/** A message may arrive this much later than a newer one of the same chat and still count as new. */
const LATE_MS = 120_000

const stored = z.object({
  chat: z.string().optional(),
  keys: z.array(z.string()).default([]),
  from: z.number().optional(),
  marks: z.record(z.string(), z.number()).default({}),
  dirDigest: z.string().optional(),
})

function parsed(raw: string | undefined): z.infer<typeof stored> | undefined {
  if (raw === undefined || raw === '') return undefined
  try {
    return stored.safeParse(JSON.parse(raw)).data
  } catch (error: unknown) {
    // A cursor of another kind starts the watch anew, which reports nothing old.
    void error
    return undefined
  }
}

/** Most message keys kept for a watch of one chat. */
const MAX_SEEN = 400

/** The messages that earlier reads of one chat returned. */
export interface SeenMessages {
  /**
   * Remember one message of this read.
   * @param key - message key.
   * @returns true when it must be reported; never on the first read, which only remembers what is already there.
   */
  isNew(key: string): boolean
  /**
   * Write the keys down.
   * @returns the cursor of the next read.
   */
  cursor(): string
}

/**
 * Continue a watch of one chat, whose service returns only its newest messages.
 * @param raw - cursor of the last read.
 * @returns the messages that are known.
 */
export function seenMessages(raw: string | undefined): SeenMessages {
  const previous = raw ? z.object({ keys: z.array(z.string()) }).safeParse(JSON.parse(raw)).data?.keys : undefined
  const known = new Set(previous)
  const read: string[] = []
  return {
    isNew(key) {
      read.push(key)
      if (previous === undefined || known.has(key)) return false
      known.add(key)
      return true
    },
    cursor: () => JSON.stringify({ keys: [...new Set([...read, ...previous ?? []])].slice(0, MAX_SEEN) }),
  }
}

/** Position of one watch. */
export interface WatchPosition {
  /** False on the first read, which only remembers what is already there. */
  readonly started: boolean
  /** Directory digest of the last read that got the whole directory. */
  readonly dirDigest: string | undefined
  /**
   * Whether an earlier read returned this message.
   * @param key - message key, unique over all watched chats.
   * @returns true when it is known.
   */
  knows(key: string): boolean
  /**
   * Remember one message of this read.
   * @param chat - its chat.
   * @param key - message key, unique over all watched chats.
   * @param at - when it was written, in epoch milliseconds.
   * @returns true when it must be reported.
   */
  isNew(chat: string, key: string, at: number): boolean
  /**
   * Write the position down.
   * @param dirDigest - digest of the directory; absent when this read did not get all of it.
   * @returns the cursor of the next read.
   */
  cursor(dirDigest?: string): string
}

/**
 * Continue a watch.
 * @param raw - cursor of the last read.
 * @param watched - what the connection watches; another value starts anew.
 * @returns the position.
 */
export function watchPosition(raw: string | undefined, watched: string): WatchPosition {
  const last = parsed(raw)
  const previous = last?.chat === watched ? last : undefined
  const known = new Set(previous?.keys)
  const marks = new Map(Object.entries(previous?.marks ?? {}))
  const newest = new Map<string, number>()
  const read: { readonly chat: string; readonly key: string; readonly at: number }[] = []
  return {
    started: previous !== undefined,
    dirDigest: previous?.dirDigest,
    knows: key => known.has(key),
    isNew(chat, key, at) {
      read.push({ chat, key, at })
      newest.set(chat, Math.max(newest.get(chat) ?? 0, at))
      if (previous === undefined || known.has(key)) return false
      known.add(key)
      const mark = marks.get(chat)
      return mark === undefined ? at > (previous.from ?? 0) : at > mark - LATE_MS
    },
    cursor(dirDigest = previous?.dirDigest) {
      const from = previous?.from ?? (newest.size === 0 ? Date.now() : Math.max(...newest.values()))
      for (const [chat, at] of newest) {
        const mark = Math.max(at, marks.get(chat) ?? 0)
        marks.delete(chat)
        marks.set(chat, mark)
      }
      // The time alone tells that an older message is known, so only the newest need their key.
      const recent = read.filter(({ chat, at }) => at > (marks.get(chat) ?? 0) - LATE_MS).map(({ key }) => key)
      return JSON.stringify({
        chat: watched,
        from,
        marks: Object.fromEntries([...marks].slice(-MAX_CHATS)),
        keys: [...new Set([...recent, ...previous?.keys ?? []])].slice(0, MAX_KEYS),
        ...(dirDigest === undefined ? {} : { dirDigest }),
      })
    },
  }
}
