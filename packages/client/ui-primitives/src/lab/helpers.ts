/** Shared React and store helpers for lab pages: member-scoped mounting, derived sources, and outcome mapping. */

import { createElement, useCallback, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'

/** Minimal subscribable snapshot source. */
export interface LabSource<T> {
  /** Read the current snapshot. */
  getSnapshot(): T
  /** Subscribe to snapshot changes and return the unsubscribe callback. */
  subscribe(listener: () => void): () => void
}

/**
 * Derive a memoized external store source from an upstream source.
 * @param source - upstream subscribable snapshot source.
 * @param project - pure projection from upstream snapshot to derived view.
 * @returns memoized source that recomputes only when the upstream snapshot reference changes.
 */
export function deriveSource<Input, Output>(source: LabSource<Input>, project: (input: Input) => Output): LabSource<Output> {
  const memo = { of: source.getSnapshot(), view: project(source.getSnapshot()) }
  return {
    getSnapshot: () => {
      const current = source.getSnapshot()
      if (current !== memo.of) {
        memo.of = current
        memo.view = project(current)
      }
      return memo.view
    },
    subscribe: listener => source.subscribe(listener),
  }
}

/** Member access snapshot shape consumed by {@link memberPage}. */
export interface MemberAccessSnapshot {
  readonly revision: number
  readonly signal: AbortSignal | undefined
}

/**
 * Bind a panel to the shared Space member access generation.
 * @param access - verified member state source.
 * @param Page - protected panel.
 * @param signIn - locale-bound sign-in notice.
 * @returns a component that mounts each member's panel in a separate React instance.
 */
export function memberPage<Props extends object>(
  access: LabSource<MemberAccessSnapshot>, Page: ComponentType<Props>, signIn: () => string,
): (props: Props) => ReactNode {
  return function MemberPage(props: Props): ReactNode {
    const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [])
    const { revision, signal } = useSyncExternalStore(subscribe, () => access.getSnapshot())
    if (signal === undefined || signal.aborted) return createElement('p', { role: 'status' }, signIn())
    return createElement(Page, { ...props, key: revision })
  }
}

/** Structural store result accepted by {@link mapStoreOutcome}. */
export type StoreResultLike<Value, Reason, Binding> =
  | { readonly ok: true; readonly value: Value; readonly undo?: { undo(): Promise<StoreResultLike<Value, Reason, Binding>> } | undefined }
  | { readonly ok: false; readonly status: 'pending' }
  | { readonly ok: false; readonly status: 'unavailable' }
  | { readonly ok: false; readonly status: 'in-use'; readonly bindings: readonly Binding[] }
  | { readonly ok: false; readonly status: 'refused' | 'invalid' | 'forbidden'; readonly reason: Reason }

/** Mapped action outcome carrying a dictionary key on failure and an optional mapped undo callback on success. */
export type MappedOutcome<Value, Key extends string, ExtraFailure = never> =
  | { readonly ok: true; readonly value: Value; readonly undo?: () => Promise<MappedOutcome<Value, Key, ExtraFailure>> }
  | { readonly ok: false; readonly key: Key }
  | ExtraFailure

/**
 * Convert a workspace store result into a typed page outcome.
 * @param result - result returned by `store.act` or `undo`.
 * @param reasonKey - maps a Host refusal reason to a dictionary key.
 * @param onInUse - optional mapper for `in-use` binding failures.
 * @returns success with mapped undo callback, or failure with dictionary key.
 */
export function mapStoreOutcome<Value, Reason, Binding, Key extends string, ExtraFailure = never>(
  result: StoreResultLike<Value, Reason, Binding>,
  reasonKey: (reason: Reason) => Key,
  onInUse?: (bindings: readonly Binding[]) => ExtraFailure,
): MappedOutcome<Value, Key, ExtraFailure> {
  if (result.ok) {
    const { undo } = result
    if (undo === undefined) return { ok: true, value: result.value }
    return { ok: true, value: result.value, undo: async () => mapStoreOutcome(await undo.undo(), reasonKey, onInUse) }
  }
  if (result.status === 'pending') return { ok: false, key: 'reason.pending' as Key }
  if (result.status === 'unavailable') return { ok: false, key: 'reason.unavailable' as Key }
  if (result.status === 'in-use') {
    if (onInUse !== undefined) return onInUse(result.bindings)
    return { ok: false, key: 'reason.in-use' as Key }
  }
  return { ok: false, key: reasonKey(result.reason) }
}
