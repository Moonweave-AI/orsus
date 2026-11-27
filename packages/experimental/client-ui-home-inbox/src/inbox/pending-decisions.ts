/**
 * Client owner of Inbox decisions that outlive the view that made them: approvals in their undo window, their
 * outcomes, and unsent notes and replies. It lives as long as the Inbox registration.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { InboxDecisionReport, InboxDecisionRequest, InboxViewer } from './types.ts'

/** How long an approval can be undone before it is sent. */
export const APPROVAL_UNDO_MS = 8000

/**
 * Latest time after the click at which an approval is still sent: the undo window plus 7 seconds for a delayed timer.
 * A timer that runs later, after a suspended device or a throttled tab, sends nothing. This is a fixed safety limit.
 */
export const APPROVAL_SEND_DEADLINE_MS = 15_000

/** How long a sent approval may stay unanswered before its outcome is reported as unknown. A fixed safety limit. */
export const APPROVAL_SEND_TIMEOUT_MS = 30_000

/** One approval that has not been answered by the Host. */
export interface PendingApproval {
  /** Identifies the approval within this owner. */
  readonly key: number
  /** Items approved together; they cannot be decided again while the approval is unanswered. */
  readonly ids: readonly string[]
  /** Title of a single approved item; absent for a batch. */
  readonly title: string | undefined
  /** `window` can be undone; `sending` has left the page. */
  readonly phase: 'window' | 'sending'
}

/**
 * Result the member is told about. `approved` and `cancelled` fade; every other kind stays until dismissed.
 * `not-sent` and `identity-changed` decided nothing. `unknown` may or may not have been saved. `change-refused` and
 * `change-unknown` report another Inbox change whose view had closed before it was answered.
 */
export type DecisionNotice = { readonly key: number } & (
  | { readonly kind: 'approved' | 'cancelled' | 'not-sent' | 'identity-changed' | 'unknown' | 'change-unknown' }
  | { readonly kind: 'refused' | 'refused-role' | 'change-refused'; readonly count: number }
)

/** A notice before the owner numbers it. */
export type DecisionNoticeInput =
  | { readonly kind: 'change-unknown' }
  | { readonly kind: 'change-refused'; readonly count: number }

/** Observable state of the owner. */
export interface DecisionsSnapshot {
  /** Approvals the Host has not answered, oldest first. */
  readonly pending: readonly PendingApproval[]
  /** Results not yet dismissed, oldest first. */
  readonly notices: readonly DecisionNotice[]
  /** Advances whenever stored Inbox items may have changed. `settled` lists the ids the Host confirmed. */
  readonly completed: { readonly sequence: number; readonly settled: readonly string[] }
}

/** Unsent text a member typed on one item. */
export interface InboxDraft {
  /** Decision note. */
  readonly note: string
  /** Reply to the sender. */
  readonly reply: string
}

const EMPTY_DRAFT: InboxDraft = { note: '', reply: '' }

/** The Space member access the owner and its overlay observe. */
export interface MemberAccessSource {
  /** Current access; its signal is absent or aborted while no member is verified. */
  readonly getSnapshot: () => { readonly signal: AbortSignal | undefined }
  /**
   * @returns who is signed in, as a signal that permission refreshes keep. Absent while nobody is verified; without
   * it no approval is sent.
   */
  readonly getIdentity?: () => AbortSignal | undefined
  /** @returns a disposer that stops calling `listener` after changes. */
  readonly subscribe: (listener: () => void) => () => void
}

/** Services the owner needs. */
export interface PendingDecisionsOptions {
  /** The `inbox.decide` Remote method. */
  readonly send: (request: InboxDecisionRequest, signal: AbortSignal) => Promise<RemoteResult<InboxDecisionReport>>
  /** Current Space member access. */
  readonly memberAccess: MemberAccessSource
  /** Called after the Host settled at least one approval. */
  readonly onSettled: () => void
  /** Page that warns before unloading while an approval is unanswered. */
  readonly page: Pick<Window, 'addEventListener' | 'removeEventListener'>
}

/** The owner's commands. */
export interface InboxDecisions {
  /** @returns the current state; the same object until it changes. */
  readonly getSnapshot: () => DecisionsSnapshot
  /**
   * @param listener - called after each state change.
   * @returns a disposer that stops the calls.
   */
  readonly subscribe: (listener: () => void) => () => void
  /**
   * Send an approval after the undo window, whatever the member navigates to meanwhile. It is cancelled with a
   * `not-sent` notice when the member identity it was made under ends before it is sent (sign-out, another member or
   * Space, a lost lease, or a connection reset), and when the send deadline has passed. Permission refreshes keep it.
   * The Host refuses it if another member is signed in or the item is no longer theirs.
   * @param request - approval bound to the member who made it.
   * @param title - title of a single approved item.
   */
  readonly approve: (request: InboxDecisionRequest & { readonly viewer: InboxViewer }, title: string | undefined) => void
  /** Cancel the newest approval that has not been sent. */
  readonly undo: () => void
  /**
   * Record that another Inbox change was answered after its view closed.
   * @param notice - failure to show, or absent when it succeeded.
   * @param settled - ids the Host confirmed.
   */
  readonly report: (notice: DecisionNoticeInput | undefined, settled: readonly string[]) => void
  /** @param key - notice to remove. */
  readonly dismiss: (key: number) => void
  /**
   * @param viewer - member who typed.
   * @param id - item the text belongs to.
   * @returns the unsent text, empty when there is none.
   */
  readonly draft: (viewer: InboxViewer, id: string) => InboxDraft
  /**
   * @param viewer - member who typed.
   * @param id - item the text belongs to.
   * @param patch - fields to replace.
   */
  readonly writeDraft: (viewer: InboxViewer, id: string, patch: Partial<InboxDraft>) => void
}

interface Entry {
  approval: PendingApproval
  readonly request: InboxDecisionRequest & { readonly viewer: InboxViewer }
  /** Stops the timer and the access observation that precede sending. */
  cancel: () => void
}

/**
 * Create the owner.
 * @param options - the send method, member access, change callback and page.
 * @returns the commands and a disposer. Disposal drops approvals that have not been sent and logs their number.
 */
export function createPendingDecisions(options: PendingDecisionsOptions): InboxDecisions & { dispose(): void } {
  const entries = new Map<number, Entry>()
  const drafts = new Map<string, InboxDraft>()
  const listeners = new Set<() => void>()
  const lifetime = new AbortController()
  let sequence = 0
  let snapshot: DecisionsSnapshot = { pending: [], notices: [], completed: { sequence: 0, settled: [] } }
  let guarded = false

  const warn = (event: BeforeUnloadEvent): void => {
    event.preventDefault()
  }
  const guard = (wanted: boolean): void => {
    if (wanted === guarded) return
    guarded = wanted
    if (wanted) options.page.addEventListener('beforeunload', warn)
    else options.page.removeEventListener('beforeunload', warn)
  }
  const publish = (patch: Partial<DecisionsSnapshot> = {}): void => {
    snapshot = { ...snapshot, ...patch, pending: [...entries.values()].map(entry => entry.approval) }
    guard(entries.size > 0)
    for (const listener of [...listeners]) listener()
  }
  const completed = (settled: readonly string[]): DecisionsSnapshot['completed'] =>
    ({ sequence: snapshot.completed.sequence + 1, settled })
  const numbered = (notice: DecisionNoticeInput | { readonly kind: 'refused' | 'refused-role'; readonly count: number }
    | { readonly kind: Exclude<DecisionNotice['kind'], 'refused' | 'refused-role' | 'change-refused'> }): DecisionNotice =>
    ({ ...notice, key: ++sequence })
  const clearNotes = (viewer: InboxViewer, ids: readonly string[]): void => {
    for (const id of ids) write(viewer, id, { note: '' })
  }
  const draftKey = (viewer: InboxViewer, id: string): string => JSON.stringify([viewer.spaceId, viewer.principalId, id])
  const read = (viewer: InboxViewer, id: string): InboxDraft => drafts.get(draftKey(viewer, id)) ?? EMPTY_DRAFT
  function write(viewer: InboxViewer, id: string, patch: Partial<InboxDraft>): void {
    const next = { ...read(viewer, id), ...patch }
    if (next.note === '' && next.reply === '') drafts.delete(draftKey(viewer, id))
    else drafts.set(draftKey(viewer, id), next)
  }

  async function answer(request: InboxDecisionRequest): Promise<RemoteResult<InboxDecisionReport> | undefined> {
    const deadline = new AbortController()
    const expired = Promise.withResolvers<undefined>()
    const timer = setTimeout(() => {
      deadline.abort()
      expired.resolve(undefined)
    }, APPROVAL_SEND_TIMEOUT_MS)
    try {
      return await Promise.race([options.send(request, AbortSignal.any([lifetime.signal, deadline.signal])), expired.promise])
    } finally {
      clearTimeout(timer)
    }
  }

  async function send(entry: Entry): Promise<void> {
    entry.approval = { ...entry.approval, phase: 'sending' }
    publish()
    let notice: DecisionNotice
    let settled: readonly string[] = []
    try {
      const result = await answer(entry.request)
      if (result === undefined) {
        notice = numbered({ kind: 'unknown' })
      } else if (result.ok) {
        settled = result.value.settled
        notice = result.value.failed.length === 0
          ? numbered({ kind: 'approved' })
          : numbered({
            kind: result.value.failed.some(failure => failure.code === 'role-required') ? 'refused-role' : 'refused',
            count: result.value.failed.length,
          })
      } else if (result.error.code === 'inbox/identity-changed') {
        notice = numbered({ kind: 'identity-changed' })
      } else if (result.error.code === 'inbox/unauthenticated' || result.error.code === 'inbox/invalid-request') {
        notice = numbered({ kind: 'not-sent' })
      } else {
        notice = numbered({ kind: 'unknown' })
      }
    } catch (_error: unknown) {
      // The call failed without an answer, so the Host may or may not have saved it; the notice says so.
      notice = numbered({ kind: 'unknown' })
    }
    if (lifetime.signal.aborted) return
    if (settled.length === entry.request.ids.length) clearNotes(entry.request.viewer, settled)
    entries.delete(entry.approval.key)
    publish({ notices: [...snapshot.notices, notice], completed: completed(settled) })
    if (settled.length > 0) options.onSettled()
  }

  /** Drop an approval that has not been sent and say what happened to it. */
  function drop(entry: Entry, kind: 'cancelled' | 'not-sent'): void {
    entry.cancel()
    entries.delete(entry.approval.key)
    publish({ notices: [...snapshot.notices, numbered({ kind })] })
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    approve: (request, title) => {
      const signal = options.memberAccess.getIdentity?.()
      const notices = snapshot.notices.filter(notice => notice.kind !== 'approved' && notice.kind !== 'cancelled')
      if (signal === undefined || signal.aborted) {
        publish({ notices: [...notices, numbered({ kind: 'not-sent' })] })
        return
      }
      const clickedAt = Date.now()
      const key = ++sequence
      const held = (): boolean => !signal.aborted && options.memberAccess.getIdentity?.() === signal
      const withdrawn = (): void => { if (!held()) drop(entry, 'not-sent') }
      const timer = setTimeout(() => {
        if (!held() || Date.now() - clickedAt > APPROVAL_SEND_DEADLINE_MS) {
          drop(entry, 'not-sent')
          return
        }
        entry.cancel()
        void send(entry)
      }, APPROVAL_UNDO_MS)
      const stop = options.memberAccess.subscribe(withdrawn)
      signal.addEventListener('abort', withdrawn, { once: true })
      const entry: Entry = {
        approval: { key, ids: request.ids, title, phase: 'window' },
        request,
        cancel: () => {
          clearTimeout(timer)
          stop()
          signal.removeEventListener('abort', withdrawn)
        },
      }
      entries.set(key, entry)
      publish({ notices })
    },
    undo: () => {
      const entry = [...entries.values()].findLast(candidate => candidate.approval.phase === 'window')
      if (entry !== undefined) drop(entry, 'cancelled')
    },
    report: (notice, settled) => {
      publish({
        ...(notice === undefined ? {} : { notices: [...snapshot.notices, numbered(notice)] }),
        completed: completed(settled),
      })
    },
    dismiss: (key) => { publish({ notices: snapshot.notices.filter(notice => notice.key !== key) }) },
    draft: read,
    writeDraft: write,
    dispose: () => {
      const unsent = [...entries.values()].filter(entry => entry.approval.phase !== 'sending')
      for (const entry of unsent) entry.cancel()
      if (unsent.length > 0) console.warn(`Inbox closed with ${String(unsent.length)} approvals not sent; nothing was decided for them.`)
      lifetime.abort()
      entries.clear()
      drafts.clear()
      guard(false)
      listeners.clear()
    },
  }
}
