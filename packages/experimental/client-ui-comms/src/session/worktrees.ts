/** Browser state of the worktree each Session works in, read from and changed through the workbench Host route. */

import type { Source } from '@moonweaveai/orsus-experimental-client-workspace-store/client'

/** Route of the workbench Host plugin; only the owner of the Host reaches it. */
const ROUTE = 'api/workbench.worktree'

/** One local branch offered for a worktree. */
export interface WorktreeBranch {
  readonly name: string
  readonly checkedOutElsewhere?: boolean
}

/** What the Host reports for one Session; `ok: false` hides the worktree controls. */
export type WorktreeState =
  | {
    readonly ok: true
    readonly current?: { readonly branch: string; readonly path: string }
    readonly branches: readonly WorktreeBranch[]
  }
  | { readonly ok: false; readonly code: string; readonly detail: string }

/** One change to a Session's worktree. */
export type WorktreeAction =
  | {
    readonly action: 'open'
    readonly branch: string
    readonly create: boolean
    /** Session whose current files the new worktree starts with. */
    readonly carryFrom?: string
  }
  | { readonly action: 'leave' }
  | { readonly action: 'remove'; readonly confirm?: boolean }

/** Outcome of a {@link WorktreeAction}. */
export type WorktreeResult =
  | { readonly ok: true }
  | {
    readonly ok: false
    readonly code: string
    readonly detail: string
    readonly unpushed?: number
    readonly ignored?: readonly string[]
  }

/** Read and change the worktrees of Sessions. */
export interface WorktreeClient {
  /** State per Session id, filled by {@link WorktreeClient.refresh}. */
  readonly states: Source<ReadonlyMap<string, WorktreeState>>
  /**
   * @param sessionId - Session whose state is read again.
   */
  refresh(sessionId: string): Promise<void>
  /**
   * @param sessionId - Session to change.
   * @param action - open, leave or remove.
   * @returns the Host's answer; a failed request reads as code `request-failed`.
   */
  run(sessionId: string, action: WorktreeAction): Promise<WorktreeResult>
  /**
   * Give a branch Session its own worktree on a new Git branch that starts with the source Session's current files.
   * @param sourceId - Session the branch was made from.
   * @param childId - the branch Session.
   * @param name - name of the branch Session, from which the Git branch name is made.
   * @returns the Host's answer.
   */
  openCopy(sourceId: string, childId: string, name: string): Promise<WorktreeResult>
}

/**
 * Make a new Git branch name from a Session name: its letters and digits joined by hyphens, with a number added
 * while the name is taken.
 * @param name - Session name.
 * @param branches - existing local branches.
 * @returns a valid branch name that no existing branch uses or nests under.
 */
export function newBranchName(name: string, branches: readonly WorktreeBranch[]): string {
  const base = name.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').slice(0, 60).replace(/^-+|-+$/g, '') || 'branch'
  // Compared without letter case: some file systems hold one ref file for both spellings.
  const taken = branches.map(branch => `${branch.name.toLowerCase()}/`)
  const free = (candidate: string): boolean => !taken.some(held => held.startsWith(`${candidate.toLowerCase()}/`))
  let candidate = base
  for (let n = 2; !free(candidate); n += 1) candidate = `${base}-${String(n)}`
  return candidate
}

/**
 * Create the client over the Host route.
 * @param fetcher - HTTP carrier; defaults to browser `fetch`.
 * @returns the client.
 */
export function createWorktreeClient(
  fetcher: (input: string, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init),
): WorktreeClient {
  let states: ReadonlyMap<string, WorktreeState> = new Map()
  const listeners = new Set<() => void>()
  const refresh = async (sessionId: string): Promise<void> => {
    let state: WorktreeState
    try {
      const response = await fetcher(`${ROUTE}?${new URLSearchParams({ sessionId }).toString()}`, { method: 'GET' })
      state = await response.json() as WorktreeState
    } catch (_unreachable) {
      // A Host without the route, or a member who may not reach it, gets no worktree controls.
      state = { ok: false, code: 'unavailable', detail: '' }
    }
    states = new Map(states).set(sessionId, state)
    for (const listener of listeners) listener()
  }
  const run: WorktreeClient['run'] = async (sessionId, action) => {
    let result: WorktreeResult
    try {
      const response = await fetcher(ROUTE, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, ...action }),
      })
      result = await response.json() as WorktreeResult
    } catch (error: unknown) {
      result = { ok: false, code: 'request-failed', detail: error instanceof Error ? error.message : '' }
    }
    await refresh(sessionId)
    return result
  }
  return {
    states: {
      getSnapshot: () => states,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    refresh,
    run,
    openCopy: async (sourceId, childId, name) => {
      await refresh(sourceId)
      const state = states.get(sourceId)
      const branch = newBranchName(name, state?.ok === true ? state.branches : [])
      return run(childId, { action: 'open', branch, create: true, carryFrom: sourceId })
    },
  }
}
