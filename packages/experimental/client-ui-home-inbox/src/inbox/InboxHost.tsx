import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SpaceMemberEntry } from '@moonweaveai/orsus-client-ui-space/client'
import { Toast } from '@moonweaveai/orsus-client-ui-primitives'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { KindView, StoreResult, StoreUndo } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { isSpaceViewer } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { InboxEntity, PersonEntity } from './kinds.ts'
import type { InboxActionInput, InboxContainer } from './container.ts'
import { allowancesByItem } from './AllowanceNote.tsx'
import { InboxPage } from './InboxPage.tsx'
import type { ApprovalCards } from './approval-cards.ts'
import { answerFields, localizedItem, reminderLabel, type InboxLoadState, type InboxOutcome, type InboxTranslate } from './model.ts'
import { isListed } from './priority.ts'

/** Props of {@link InboxHost}: the container's hook sources as bound selector hooks, plus its actions. */
export interface InboxHostProps {
  readonly t: InboxTranslate
  /** Bound `hooks.inbox`. */
  readonly useInbox: <T>(select: (view: KindView<InboxEntity>) => T) => T
  /** Bound `hooks.items`. */
  readonly useItems: <T>(select: (items: readonly InboxEntity[]) => T) => T
  /** Bound `hooks.people`. */
  readonly usePeople: <T>(select: (people: readonly PersonEntity[]) => T) => T
  /** Bound `hooks.members`: the Space member directory, which names people the `person` kind does not hold. */
  readonly useMembers?: <T>(select: (members: readonly SpaceMemberEntry[]) => T) => T
  /** The container's action runner. */
  readonly act: (name: string, input: InboxActionInput) => Promise<StoreResult>
  /** The container's reload. */
  readonly refetch: () => Promise<void>
  readonly runAgain?: InboxContainer['runAgain'] | undefined
  /** Open the work session or channel that raised an item. */
  readonly onOpenSource?: ((item: InboxEntity) => void) | undefined
  /** Open the agent settings. */
  readonly onOpenAgentSettings?: (() => void) | undefined
  /** The container's history reader. */
  readonly history?: InboxContainer['history'] | undefined
  /** The container's linked-entity names. */
  readonly titleOf?: InboxContainer['titleOf'] | undefined
  /** Copy and takeover of the exact-change cards. */
  /** Selector hook over the `allowance` cache; absent shows no allowance. */
  readonly useAllowances?: SnapshotSelectorHook<unknown> | undefined
  readonly cards?: ApprovalCards | undefined
  /** Bound `hooks.locale`: the active UI locale, for dates. */
  readonly useLocale?: (<T>(select: (locale: string | undefined) => T) => T) | undefined
  /** Open the notification settings. */
  readonly onOpenNotifications?: (() => void) | undefined
  /** Subscribe to an external request to focus a specific Inbox item id. */
  readonly onFocusItem?: ((listener: (id: string) => void) => () => void) | undefined
  /** Clock source in epoch milliseconds; defaults to `Date.now`. */
  readonly clock?: (() => number) | undefined
}

/** Stand-in for a composition without a locale source: dates follow the system locale. */
function fixedLocale<T>(select: (locale: string | undefined) => T): T {
  return select(undefined)
}

/** Interval at which the clock advances, so snoozed items return close to their wake time. */
const TICK_MS = 30_000

/**
 * Localized reason of a failed action.
 * @param result - the store result.
 * @param t - Inbox translate.
 * @param action - the action name; a refused answer names why the question takes none.
 * @returns the reason text for a failure, or undefined when the action applied.
 */
export function failureText(result: StoreResult, t: InboxTranslate, action?: string): string | undefined {
  if (result.ok) return undefined
  if (result.status === 'unavailable') return t('couldNotReachTheWorkspace')
  // The Host takes an answer only while the asking call still waits; both reasons mean it does not.
  if (action === 'answerInbox' && (result.reason.key === 'inbox.question-closed' || result.reason.key === 'inbox.decision-invalid')) {
    return t('questionNoLongerWaiting')
  }
  switch (result.reason.key) {
    case 'inbox.not-open': return t('thisItemWasAlreadyHandled')
    case 'inbox.scope-not-offered': return t('thisRequestCannotBeAllowed')
    case 'inbox.agent-decides': return t('anAgentCannotDecide')
    case 'inbox.decision-forbidden': return t('onlyAnApproverCanDecide')
    case 'inbox.answer-empty': return t('writeAnAnswerOrPick')
    case 'inbox.answer-incomplete': return t('answerEach')
    default: return t('couldNotCompleteThisAction')
  }
}

const noAllowances = <T,>(select: (value: unknown) => T): T => select(undefined)

const NO_MEMBERS: readonly SpaceMemberEntry[] = []
const noMembers = <T,>(select: (members: readonly SpaceMemberEntry[]) => T): T => select(NO_MEMBERS)

/** Cached people, followed by the Space members that have no `person` entity. */
function withMembers(persons: readonly PersonEntity[], members: readonly SpaceMemberEntry[]): readonly PersonEntity[] {
  const known = new Set<string>(persons.map(person => person.id))
  const rest = members.filter(member => !known.has(member.principalId)).map((member): PersonEntity => ({
    id: brandString<EntityId>(member.principalId), rev: 0, name: member.name,
    kind: member.human ? 'human' : 'agent', status: 'active', self: false,
  }))
  return rest.length === 0 ? persons : [...persons, ...rest]
}

/**
 * Connect the Inbox page to the container's bound hooks and actions. Holds only view state: the open item and the clock.
 * @param props - bound hooks, translate, and the container's actions.
 * @returns the page.
 */
export function InboxHost({
  t, useInbox, useItems, usePeople, act, refetch, runAgain, onOpenSource, onOpenAgentSettings, onOpenNotifications, onFocusItem,
  history, titleOf, cards, useAllowances = noAllowances, useMembers = noMembers, useLocale = fixedLocale, clock = Date.now,
}: InboxHostProps) {
  const locale = useLocale(value => value)
  const status = useInbox((view): InboxLoadState => view.status === 'error' ? 'error' : view.status === 'ready' ? 'ready' : 'loading')
  const all = useItems(value => value)
  // The locale is a dependency: notice text follows it while the store's items stay the same.
  const persons = usePeople(all => all)
  const members = useMembers(all => all)
  const people = useMemo(() => withMembers(persons, members), [persons, members])
  const viewer = isSpaceViewer(persons)
  const items = useMemo(() => {
    const nameOf = (id: string) => people.find(person => person.id === id)?.name
    return all.filter(isListed).map(item => localizedItem(item, t, nameOf))
  }, [all, people, t, locale])
  const allowanceCache = useAllowances(value => value)
  const allowances = useMemo(() => allowancesByItem(allowanceCache), [allowanceCache])
  const [selectedId, setSelectedId] = useState<string>()
  useEffect(() => onFocusItem?.((id) => { setSelectedId(id) }), [onFocusItem])
  // `#/inbox/<item id>` opens that item; the shell router reads only the panel part of the address.
  useEffect(() => {
    const openAddressed = (): void => {
      const id = /^#\/inbox\/([^/?]+)/.exec(window.location.hash)?.[1]
      if (id !== undefined) setSelectedId(id)
    }
    openAddressed()
    window.addEventListener('hashchange', openAddressed)
    return () => { window.removeEventListener('hashchange', openAddressed) }
  }, [])
  const [now, setNow] = useState(clock)
  const [undoable, setUndoable] = useState<{ readonly text: string; readonly undo: readonly StoreUndo[] }>()
  useEffect(() => {
    const id = setInterval(() => { setNow(clock()) }, TICK_MS)
    return () => { clearInterval(id) }
  }, [clock])
  // A bulk command starts its actions in one synchronous pass; they share one Undo.
  const starting = useRef<Promise<StoreResult>[] | undefined>(undefined)
  const offerUndo = useCallback((text: string, result: Promise<StoreResult>): void => {
    if (starting.current !== undefined) {
      starting.current.push(result)
      return
    }
    const together = [result]
    starting.current = together
    // The notice on screen undoes the action before this one; the Host refuses that once this one is stored.
    setUndoable(undefined)
    queueMicrotask(() => {
      starting.current = undefined
      void Promise.all(together).then((results) => {
        const undo = results.flatMap(each => each.ok && each.undo !== undefined ? [each.undo] : [])
        if (undo.length > 0) setUndoable({ text, undo })
      })
    })
  }, [])
  const run = useCallback(async (name: string, input: InboxActionInput, done?: string): Promise<InboxOutcome> => {
    const pending = act(name, input)
    if (done !== undefined) offerUndo(done, pending)
    const reason = failureText(await pending, t, name)
    return reason === undefined ? { ok: true } : { ok: false, reason }
  }, [act, offerUndo, t])
  const [undoFailure, setUndoFailure] = useState<string>()
  const undo = useCallback((handles: readonly StoreUndo[]): void => {
    setUndoable(undefined)
    void Promise.all(handles.map(handle => handle.undo())).then((results) => {
      const failures = results.map(result => failureText(result, t)).filter(reason => reason !== undefined)
      setUndoFailure(handles.length === 1 || failures.length === 0
        ? failures[0]
        : t('undoPartly', { n: handles.length - failures.length, rest: failures.length }))
    })
  }, [t])
  return (
    <>
      <InboxPage t={t} locale={locale} viewer={viewer} status={status} items={items} people={people} now={now} selectedId={selectedId}
        onSelect={setSelectedId}
        onRetry={() => { void refetch() }} onOpenSource={onOpenSource} onOpenAgentSettings={onOpenAgentSettings}
        onOpenNotifications={onOpenNotifications} history={history} titleOf={titleOf} cards={cards}
        allowances={allowances} onRevokeAllowance={id => run('revokeAllowance', { id }, t('allowance.revokedDone'))}
        {...runAgain === undefined ? {} : {
          onRunAgain: async (item: InboxEntity & { readonly automation: string }) => {
            const result = await runAgain(item.automation)
            const reason = failureText(result, t, 'runNow')
            if (reason !== undefined) return { ok: false as const, reason }
            return run('dismissInbox', { id: item.id }, t('runAgainDone', { title: item.title }))
          },
        }}
        onAllow={(id, scope) => run('allowRequest', { id, scope }, t('toastAllowed'))}
        onDeny={id => run('denyRequest', { id }, t('toastDenied'))}
        onAnswer={(id, answer) => run('answerInbox', { id, ...answerFields(answer) })}
        onRead={(id, read) => run('markInboxRead', { id, read })}
        onSnooze={(id, until) => run('snoozeInbox', { id, until },
          until === null ? undefined : t('reminderSetFor', { time: reminderLabel(until, locale) }))}
        onDismiss={id => run('dismissInbox', { id }, t('toastDone'))}
        onRestore={(id, completion) => run('restoreInboxItem', completion === undefined ? { id } : { id, completion })} />
      {undoable !== undefined && (
        <Toast key={undoable.text} text={undoable.text} actions={[{ prefix: ' ', label: t('undo'), onClick: () => { undo(undoable.undo) } }]}
          onDone={() => { setUndoable(undefined) }} />
      )}
      {undoFailure !== undefined && <Toast text={undoFailure} onDone={() => { setUndoFailure(undefined) }} />}
    </>
  )
}
