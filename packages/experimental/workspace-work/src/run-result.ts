/**
 * Result of a finished agent run, read from the events of the Session turn that settled it.
 * @module
 */

import type { RunResultRecord } from './schema.ts'

/** Longest summary a run record stores, in characters. */
export const MAX_RESULT_SUMMARY = 4000

/** Most changed or delivered files a run record lists. */
export const MAX_RESULT_FILES = 50

/** The fields of a Session event the collector reads. */
export interface ResultSessionEvent {
  readonly type: string
  readonly data?: unknown
  readonly seq?: number
  readonly time?: number
}

/** The part of a `workspaceChanges` turn summary a run record keeps. */
export interface TurnChangesSummary {
  readonly files: readonly {
    readonly display: string
    readonly added: number
    readonly deleted: number
    readonly binary?: boolean
    readonly oversized?: boolean
  }[]
  readonly total: number
  readonly tests?: { readonly passed: number; readonly failed: number; readonly skipped: number; readonly command?: string }
}

/** What one turn has produced so far. */
export interface TurnDraft {
  turn: number | undefined
  summary: string | undefined
  /** Sequence of the turn's latest `workspace/changes` event. */
  changesSeq: number | undefined
  delivered: string[]
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

/** Collects, per Session, what the current turn produced. */
export class RunResultDrafts {
  private readonly drafts = new Map<string, TurnDraft>()

  /**
   * Record one Session event.
   * @param sessionId - Session the event belongs to.
   * @param event - the appended event.
   */
  observe(sessionId: string, event: ResultSessionEvent): void {
    const data = recordOf(event.data)
    if (event.type === 'turn/start') {
      const turn = typeof data['turn'] === 'number' ? data['turn'] : undefined
      this.drafts.set(sessionId, { turn, summary: undefined, changesSeq: undefined, delivered: [] })
      return
    }
    const draft = this.drafts.get(sessionId)
    if (draft === undefined) return
    if (event.type === 'assistant/message') {
      const content = recordOf(data['message'])['content']
      if (!Array.isArray(content)) return
      const text = content.map(recordOf)
        .flatMap(part => part['type'] === 'text' && typeof part['text'] === 'string' ? [part['text']] : [])
        .join('\n').trim()
      if (text !== '') draft.summary = text.slice(0, MAX_RESULT_SUMMARY)
    } else if (event.type === 'workspace/changes') {
      draft.changesSeq = event.seq
    } else if (event.type === 'deliverables/presented') {
      const files = data['files']
      if (!Array.isArray(files)) return
      for (const file of files.map(recordOf)) {
        if (typeof file['path'] === 'string' && !draft.delivered.includes(file['path'])) draft.delivered.push(file['path'])
      }
    }
  }

  /**
   * Remove and return the Session's draft.
   * @param sessionId - Session whose turn settled.
   * @returns the draft, or undefined when no turn start was seen.
   */
  take(sessionId: string): TurnDraft | undefined {
    const draft = this.drafts.get(sessionId)
    this.drafts.delete(sessionId)
    return draft
  }

  /** Drop every draft. */
  clear(): void {
    this.drafts.clear()
  }
}

/**
 * Build the stored result of a settled turn.
 * @param draft - what the turn produced.
 * @param changes - the turn's changed-file summary, when the Host records one.
 * @param endedAt - instant the turn ended, in epoch milliseconds.
 * @returns the result fields; absent fields were not recorded.
 */
export function runResultOf(draft: TurnDraft | undefined, changes: TurnChangesSummary | undefined, endedAt: number): RunResultRecord {
  const changed = changes?.files.map(file => file.binary === true || file.oversized === true
    ? { path: file.display }
    : { path: file.display, added: file.added, deleted: file.deleted }) ?? []
  const listed = new Set(changed.map(file => file.path))
  const files = [...changed, ...(draft?.delivered ?? []).filter(path => !listed.has(path)).map(path => ({ path }))]
  return {
    endedAt,
    ...draft?.turn === undefined ? {} : { turn: draft.turn },
    ...draft?.summary === undefined ? {} : { summary: draft.summary },
    ...files.length === 0 ? {} : {
      files: files.slice(0, MAX_RESULT_FILES),
      filesTotal: (changes?.total ?? 0) + files.length - changed.length,
    },
    ...changes?.tests === undefined ? {} : {
      tests: {
        passed: changes.tests.passed, failed: changes.tests.failed, skipped: changes.tests.skipped,
        ...changes.tests.command === undefined ? {} : { command: changes.tests.command },
      },
    },
  }
}

/**
 * Apply a changed-file summary announced after its turn had already settled.
 * @param stored - the result recorded at settlement.
 * @param changes - the turn's changed-file summary.
 * @returns the result with the summary's files, keeping the stored files without line counts (delivered files)
 *   that the summary does not list.
 */
export function withLateChanges(stored: RunResultRecord, changes: TurnChangesSummary): RunResultRecord {
  const listed = new Set(changes.files.map(file => file.display))
  const delivered = (stored.files ?? []).filter(file => file.added === undefined && !listed.has(file.path)).map(file => file.path)
  const turn = { turn: stored.turn, summary: stored.summary, changesSeq: undefined, delivered }
  return { ...stored, ...runResultOf(turn, changes, stored.endedAt) }
}
