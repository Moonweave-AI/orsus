import { useCallback, useEffect, useState } from 'react'
import { Toast } from '@moonweaveai/cantilune-client-ui-primitives'
import type { KindView, StoreResult, StoreUndo } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { InboxEntity, PersonEntity } from '../kinds.ts'
import type { InboxActionInput } from './container.ts'
import { InboxPage } from './InboxPage.tsx'
import type { InboxLoadState, InboxOutcome, InboxTranslate } from './model.ts'

/** Props of {@link InboxHost}: the container's hook sources as bound selector hooks, plus its actions. */
export interface InboxHostProps {
  readonly t: InboxTranslate
  /** Bound `hooks.inbox`. */
  readonly useInbox: <T>(select: (view: KindView<InboxEntity>) => T) => T
  /** Bound `hooks.items`. */
  readonly useItems: <T>(select: (items: readonly InboxEntity[]) => T) => T
  /** Bound `hooks.people`. */
  readonly usePeople: <T>(select: (people: readonly PersonEntity[]) => T) => T
  /** The container's action runner. */
  readonly act: (name: string, input: InboxActionInput) => Promise<StoreResult>
  /** The container's reload. */
  readonly refetch: () => Promise<void>
  /** Open the work session of a failed run. */
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  /** Open the page of agent allowances. */
  readonly onOpenAllowances?: (() => void) | undefined
  /** Open the notification settings. */
  readonly onOpenNotifications?: (() => void) | undefined
  /** Subscribe to an external request to focus a specific Inbox item id. */
  readonly onFocusItem?: ((listener: (id: string) => void) => () => void) | undefined
  /** Clock source in epoch milliseconds; defaults to `Date.now`. */
  readonly clock?: (() => number) | undefined
}

/** Actions whose result the member can take back from a toast, and the toast text key of each. */
const UNDOABLE = {
  allowRequest: 'toastAllowed', denyRequest: 'toastDenied', dismissInbox: 'toastDone', snoozeInbox: 'toastLater',
} as const

/** Interval at which the clock advances, so Later items return close to their wake time. */
const TICK_MS = 30_000

/**
 * Localized reason of a failed action.
 * @param result - the store result.
 * @param t - Inbox translate.
 * @returns the reason text for a failure, or undefined when the action applied.
 */
export function failureText(result: StoreResult, t: InboxTranslate): string | undefined {
  if (result.ok) return undefined
  if (result.status === 'unavailable') return t('couldNotReachTheWorkspace')
  switch (result.reason.key) {
    case 'inbox.not-open': return t('thisItemWasAlreadyHandled')
    case 'inbox.scope-not-offered': return t('thisRequestCannotBeAllowed')
    case 'inbox.agent-decides': return t('anAgentCannotDecide')
    case 'inbox.answer-empty': return t('writeAnAnswerOrPick')
    default: return t('couldNotCompleteThisAction')
  }
}

/**
 * Connect the Inbox page to the container's bound hooks and actions. Holds only view state: the open item and the clock.
 * @param props - bound hooks, translate, and the container's actions.
 * @returns the page.
 */
export function InboxHost({
  t, useInbox, useItems, usePeople, act, refetch, onOpenSession, onOpenAllowances, onOpenNotifications, onFocusItem, clock = Date.now,
}: InboxHostProps) {
  const status = useInbox((view): InboxLoadState => view.status === 'error' ? 'error' : view.status === 'ready' ? 'ready' : 'loading')
  const items = useItems(all => all)
  const people = usePeople(all => all)
  const [selectedId, setSelectedId] = useState<string>()
  useEffect(() => onFocusItem?.((id) => { setSelectedId(id) }), [onFocusItem])
  const [now, setNow] = useState(clock)
  const [undoable, setUndoable] = useState<{ readonly text: string; readonly undo: StoreUndo }>()
  useEffect(() => {
    const id = setInterval(() => { setNow(clock()) }, TICK_MS)
    return () => { clearInterval(id) }
  }, [clock])
  const run = useCallback(async (name: string, input: InboxActionInput, takeBack = true): Promise<InboxOutcome> => {
    const result = await act(name, input)
    const reason = failureText(result, t)
    if (result.ok && result.undo !== undefined && name in UNDOABLE && takeBack) {
      setUndoable({ text: t(UNDOABLE[name as keyof typeof UNDOABLE]), undo: result.undo })
    }
    return reason === undefined ? { ok: true } : { ok: false, reason }
  }, [act, t])
  const undo = useCallback((handle: StoreUndo): void => {
    setUndoable(undefined)
    void handle.undo()
  }, [])
  return (
    <>
      <InboxPage t={t} status={status} items={items} people={people} now={now} selectedId={selectedId} onSelect={setSelectedId}
        onRetry={() => { void refetch() }} onOpenSession={onOpenSession}
        onOpenAllowances={onOpenAllowances} onOpenNotifications={onOpenNotifications}
        onAllow={(id, scope) => run('allowRequest', { id, scope })}
        onDeny={id => run('denyRequest', { id })}
        onAnswer={(id, answer) => run('answerInbox', {
          id, ...(answer.text === undefined ? {} : { text: answer.text }),
          ...(answer.choice === undefined ? {} : { choice: answer.choice }),
        })}
        onRead={(id, read) => run('markInboxRead', { id, read })}
        onSnooze={(id, until) => run('snoozeInbox', { id, until }, until !== null)}
        onDismiss={id => run('dismissInbox', { id })}
        onRestore={(id, completion) => run('restoreInboxItem', completion === undefined ? { id } : { id, completion })} />
      {undoable !== undefined && (
        <Toast key={undoable.text} text={undoable.text} actions={[{ prefix: ' ', label: t('undo'), onClick: () => { undo(undoable.undo) } }]}
          onDone={() => { setUndoable(undefined) }} />
      )}
    </>
  )
}
