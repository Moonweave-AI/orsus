/** Shared React and store helpers for lab pages: member-scoped mounting, derived sources, and outcome mapping. */

import { Archive, FolderPlus, LockKeyhole } from 'lucide-react'
import { createElement, useCallback, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { Button } from '../Button.tsx'
import { Spin } from './Spin.tsx'
import { useLabT } from './shared/copy.ts'
import css from './kit.module.css'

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
  /** Identifies the local owner's page; present while that page may stay on screen without a live signal. */
  readonly presentationRevision?: number | undefined
  /** True while the Host has not yet said who this window acts as. */
  readonly pending?: boolean | undefined
  /** True once the Host has said that this window acts as no member. */
  readonly unbound?: boolean | undefined
}

/**
 * Whether a protected page may be on screen: a live member signal, or the local owner's page during a lost connection.
 * @param access - verified member state source.
 * @returns true while the page may be shown.
 */
export function mayPresent(access: LabSource<MemberAccessSnapshot>): boolean {
  const { signal, presentationRevision } = access.getSnapshot()
  return (signal !== undefined && !signal.aborted) || presentationRevision !== undefined
}

/** Why no Space can be opened: there is `none`, or all are `archived`. */
export type NoSpaceReason = 'none' | 'archived'

/** Tells a protected page that no Space can be opened, and leads to the place that creates or restores one. */
export interface MemberPageNoSpace {
  /** Why this window has no Space; false while the list of Spaces loads or when it could not be read. */
  readonly source: LabSource<false | NoSpaceReason>
  /** Open the page where a person creates or restores a Space. */
  readonly create: () => void
}

/** Ways out of a protected page that has no member. */
export interface MemberPageHelp {
  /** Optional click handler that asks the Host again who this window acts as. */
  readonly onRetry?: (() => void) | undefined
  /** Optional invitation to create or restore a Space; it replaces the notice while there is none. */
  readonly noSpace?: MemberPageNoSpace | undefined
}

/** Props of {@link MemberPageNotice}. */
export interface MemberPageNoticeProps extends MemberPageHelp {
  /** Localized heading shown inside the status region. */
  readonly message: string
  /** Optional localized explanation below the heading; defaults to the lab dictionary copy. */
  readonly desc?: string | undefined
}

const HAS_SPACE: LabSource<false> = { getSnapshot: () => false, subscribe: () => () => {} }

/**
 * Render the place of a protected page whose Space is not open for this window. Signing in happens only when Orsus
 * starts, so the notice offers another try and no sign-in. Without an open Space it invites to create or restore one.
 * @param props - localized message, optional description, and the ways out.
 * @returns centered notice.
 */
export function MemberPageNotice(props: MemberPageNoticeProps): ReactNode {
  const { message, desc, onRetry, noSpace } = props
  const labT = useLabT()
  const source = noSpace?.source ?? HAS_SPACE
  const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source])
  const missing = useSyncExternalStore(subscribe, () => source.getSnapshot())
  const archived = missing === 'archived'
  const action = missing !== false && noSpace !== undefined
    ? { run: noSpace.create, label: labT(archived ? 'memberPageArchivedOpen' : 'memberPageCreate'), variant: 'accent' as const }
    : onRetry === undefined ? undefined : { run: onRetry, label: labT('memberPageRetry'), variant: 'secondary' as const }
  return createElement(
    'div',
    { className: css.authGate },
    createElement(
      'span',
      { className: css.emptyIcon, 'aria-hidden': true },
      createElement(archived ? Archive : missing === 'none' ? FolderPlus : LockKeyhole, { size: 20, strokeWidth: 1.6 }),
    ),
    createElement(
      'div',
      { className: css.emptyText },
      createElement('div', { className: css.emptyTitle, role: 'status' },
        missing === false ? message : labT(archived ? 'memberPageArchived' : 'memberPageNoSpace')),
      createElement('p', null, missing === false ? desc ?? labT('memberPageDesc')
        : labT(archived ? 'memberPageArchivedDesc' : 'memberPageNoSpaceDesc')),
    ),
    action === undefined
      ? null
      : createElement(Button, { size: 'sm', variant: action.variant, onClick: action.run }, action.label),
  )
}

/**
 * Hold the place of a protected page until the Host says who this window acts as. The ring appears only after a delay,
 * so an ordinary page load shows no message that is withdrawn a moment later.
 * @returns the waiting surface.
 */
export function MemberPageWait(): ReactNode {
  const labT = useLabT()
  return createElement('div', { className: `${css.authGate} ${css.memberWait}`, 'role': 'status', 'aria-busy': true, 'aria-label': labT('pageLoading') }, createElement(Spin))
}

/** Options for {@link memberPage}. */
export interface MemberPageOptions extends MemberPageHelp {
  /** Optional localized description shown beneath the notice's heading. */
  readonly desc?: (() => string) | undefined
}

/**
 * Bind a panel to the shared Space member access. The local owner's panel keeps its instance, with loaded content and
 * unsaved drafts, through a lost connection and through permission changes; the Host still refuses every request
 * without a lease. Another member's panel remounts with each access revision, and a withdrawn member sees the
 * notice. Until the Host has said who this window acts as, the place of the page stays empty.
 * @param access - verified member state source.
 * @param Page - protected panel.
 * @param message - locale-bound heading of the notice.
 * @param options - optional ways out of the notice and description provider.
 * @returns a component that mounts each member's panel in a separate React instance.
 */
export function memberPage<Props extends object>(
  access: LabSource<MemberAccessSnapshot>,
  Page: ComponentType<Props>,
  message: () => string,
  options?: MemberPageOptions,
): (props: Props) => ReactNode {
  return function MemberPage(props: Props): ReactNode {
    const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [])
    const { revision, presentationRevision, pending } = useSyncExternalStore(subscribe, () => access.getSnapshot())
    if (!mayPresent(access)) {
      if (pending === true) return createElement(MemberPageWait)
      return createElement(MemberPageNotice, {
        message: message(),
        ...(options?.desc === undefined ? {} : { desc: options.desc() }),
        onRetry: options?.onRetry,
        noSpace: options?.noSpace,
      })
    }
    return createElement(Page, { ...props, key: presentationRevision === undefined ? `member:${revision}` : `local-owner:${presentationRevision}` })
  }
}

/** Reads one of the optional Space services that a page without its own Space dependency asks for. */
export type MemberServices = (name: 'uiSpaceMembers' | 'uiSpaceNavigateSetup' | 'uiSpaceMemberAccess') => unknown

/** Own words of the notice of {@link memberGate}. */
export interface MemberGateCopy {
  readonly title: () => string
  readonly body: () => string
}

/**
 * Say whether the Host binds no member to this window. A lost connection is not that, and neither is a composition
 * without Space membership.
 * @param get - reads the optional Space services by name.
 * @returns the subscribable answer.
 */
export function memberUnbound(get: MemberServices): LabSource<boolean> {
  const access = (): LabSource<MemberAccessSnapshot> | undefined => get('uiSpaceMemberAccess') as LabSource<MemberAccessSnapshot> | undefined
  return {
    getSnapshot: () => {
      const state = access()?.getSnapshot()
      return state?.unbound === true && state.signal === undefined
    },
    subscribe: listener => access()?.subscribe(listener) ?? (() => {}),
  }
}

/**
 * Wrap a page that also exists without Space membership, so that a window without a bound member sees the notice. Such
 * a window never receives the page's data, which would otherwise read as loading forever.
 * @param get - reads the optional Space services by name.
 * @param Page - the page to guard.
 * @param copy - own words of the notice; without them it says that the Space is not open.
 * @returns the guarded page component.
 */
export function memberGate<Props extends object>(
  get: MemberServices, Page: ComponentType<Props>, copy?: MemberGateCopy,
): (props: Props) => ReactNode {
  const source = memberUnbound(get)
  const help = memberPageHelp(get)
  return function GuardedPage(props: Props): ReactNode {
    const labT = useLabT()
    const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [])
    const unbound = useSyncExternalStore(subscribe, () => source.getSnapshot())
    if (!unbound) return createElement(Page, props)
    return createElement(MemberPageNotice, { message: copy?.title() ?? labT('memberPageTitle'), desc: copy?.body(), ...help })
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

/**
 * Build the refusal-reason mapper of a page from the Host reasons its dictionary covers.
 * @param known - Host reason keys that have a `reason.<key>` dictionary entry.
 * @param fallback - dictionary key returned for any other reason.
 * @returns a mapper that returns `reason.<key>` for a known reason and `fallback` otherwise.
 */
export function knownReasonKey<Key extends string>(known: ReadonlySet<string>, fallback: Key): (reason: { readonly key: string }) => Key {
  return reason => (known.has(reason.key) ? `reason.${reason.key}` as Key : fallback)
}

/** Translator for the relative-age dictionary keys read by {@link relativeAgeText}. */
export type RelativeAgeTranslate = (key: 'ago.now' | 'ago.minutes' | 'ago.hours' | 'ago.days', params?: { readonly count: number }) => string

const MINUTE_MS = 60_000
const MINUTES_PER_HOUR = 60
const HOURS_PER_DAY = 24

/**
 * Relative age of an event.
 * @param t - translator of the page dictionary.
 * @param at - epoch milliseconds of the event.
 * @param now - epoch milliseconds of the reading.
 * @returns "just now", minutes, hours or days ago.
 */
export function relativeAgeText(t: RelativeAgeTranslate, at: number, now: number): string {
  const minutes = Math.floor((now - at) / MINUTE_MS)
  if (minutes < 1) return t('ago.now')
  if (minutes < MINUTES_PER_HOUR) return t('ago.minutes', { count: minutes })
  const hours = Math.floor(minutes / MINUTES_PER_HOUR)
  return hours < HOURS_PER_DAY ? t('ago.hours', { count: hours }) : t('ago.days', { count: Math.floor(hours / HOURS_PER_DAY) })
}

/** Subscribable breadcrumb list returned by {@link crumbSource}. */
export interface CrumbSource<Crumb> extends LabSource<readonly Crumb[]> {
  /** Re-read the crumbs and notify subscribers, for example after a locale change. */
  refresh(): void
}

/**
 * Hold a page's breadcrumb list in a source that re-reads on demand.
 * @param read - builds the current crumbs.
 * @returns the source; its snapshot changes identity on each `refresh`.
 */
export function crumbSource<Crumb>(read: () => readonly Crumb[]): CrumbSource<Crumb> {
  let current = read()
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    refresh: () => {
      current = read()
      for (const listener of listeners) listener()
    },
  }
}

/** Part of the optional Space members service that a member page reads. */
interface SpaceDirectorySource extends Partial<LabSource<{ readonly noSpace: false | NoSpaceReason }>> {
  readonly retry?: () => void
}

/**
 * Build the ways out of a member page without a member: ask the Host again who this window acts as, or create or
 * restore a Space.
 * @param get - reads the optional Space services by name.
 * @returns the retry and the invitation; both do nothing without those services.
 */
export function memberPageHelp(get: (name: 'uiSpaceMembers' | 'uiSpaceNavigateSetup') => unknown): Required<MemberPageHelp> {
  const members = (): SpaceDirectorySource | undefined => get('uiSpaceMembers') as SpaceDirectorySource | undefined
  return {
    onRetry: () => { members()?.retry?.() },
    noSpace: {
      source: {
        getSnapshot: () => members()?.getSnapshot?.().noSpace ?? false,
        subscribe: listener => members()?.subscribe?.(listener) ?? (() => {}),
      },
      create: () => { (get('uiSpaceNavigateSetup') as ((destination: 'home') => void) | undefined)?.('home') },
    },
  }
}

/**
 * Read a client service that the page's context type does not declare, such as a service of an optional plugin.
 * @param ctx - client context.
 * @param name - service name.
 * @returns the service, or undefined when no plugin provides it.
 */
export function optionalService(ctx: object, name: string): unknown {
  return (ctx as { get(service: string): unknown }).get(name)
}
