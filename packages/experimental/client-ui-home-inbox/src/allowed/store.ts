/** State of the "Allowed from now on" list: loaded when Settings shows it, and read again after a removal. */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { RemoteResult } from '@moonweaveai/orsus-api-remotes/client'
import type { LastingAnswerView, WithdrawAnswerRequest } from '@moonweaveai/orsus-experimental-autonomy/allowance-types'

/** The Host functions the list uses. */
export interface AllowedAnswersRemote {
  /** Read the answers that still cover calls. */
  listAnswers(signal: AbortSignal): Promise<RemoteResult<readonly LastingAnswerView[]>>
  /** Take one answer back. */
  withdrawAnswer(request: WithdrawAnswerRequest, signal: AbortSignal): Promise<RemoteResult<void>>
}

/** What the list shows. */
export interface AllowedAnswersState {
  /** `hidden` when this member may not manage answers. */
  readonly status: 'loading' | 'ready' | 'failed' | 'hidden'
  readonly answers: readonly LastingAnswerView[]
  /** Answer whose removal runs. */
  readonly removing?: string | undefined
  /** Result of the latest removal. */
  readonly notice?: 'removed' | 'removeFailed' | undefined
}

/** The list's state with its two actions. */
export interface AllowedAnswersStore {
  readonly state: SnapshotStore<AllowedAnswersState>
  /** Read the list again. */
  readonly load: () => Promise<void>
  /** Take one answer back, then read the list again. */
  readonly remove: (answer: LastingAnswerView) => Promise<void>
}

const NOT_ALLOWED: ReadonlySet<string> = new Set(['autonomy-allowance/forbidden', 'autonomy-allowance/unauthenticated'])

type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code?: string }

/** Call the Host; a lost connection is a failure without a code of the Host. */
async function call<T>(run: () => Promise<RemoteResult<T>>): Promise<Answer<T>> {
  try {
    const result = await run()
    return result.ok ? result : { ok: false, code: result.error.code }
  } catch (_connectionLost: unknown) {
    return { ok: false }
  }
}

/**
 * Create the state of the list.
 * @param remote - the Host functions.
 * @param signal - ends when the page's plugin unloads.
 * @returns the state and its actions; the actions report failures in the state and do not reject.
 */
export function createAllowedAnswers(remote: AllowedAnswersRemote, signal: AbortSignal): AllowedAnswersStore {
  const state = createSnapshotStore<AllowedAnswersState>({ status: 'loading', answers: [] })
  let reads = 0
  const load = async (): Promise<void> => {
    const read = ++reads
    const result = await call(() => remote.listAnswers(signal))
    if (signal.aborted || read !== reads) return
    const current = state.getSnapshot()
    if (result.ok) state.set({ ...current, status: 'ready', answers: result.value })
    else state.set({ ...current, status: result.code !== undefined && NOT_ALLOWED.has(result.code) ? 'hidden' : 'failed' })
  }
  return {
    state,
    load,
    remove: async (answer) => {
      if (state.getSnapshot().removing !== undefined) return
      state.set({ ...state.getSnapshot(), removing: answer.id, notice: undefined })
      const result = await call(() => remote.withdrawAnswer({ kind: answer.kind, id: answer.id }, signal))
      // Another window took it back first: the list is what the person wanted.
      const notice = result.ok || result.code === 'autonomy-allowance/not-found' ? 'removed' : 'removeFailed'
      if (signal.aborted) return
      const current = state.getSnapshot()
      state.set({
        ...current, removing: undefined, notice,
        answers: notice === 'removed' ? current.answers.filter(item => item.id !== answer.id) : current.answers,
      })
      await load()
    },
  }
}
