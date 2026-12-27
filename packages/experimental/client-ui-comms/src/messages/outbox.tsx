import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, FileTypeIcon } from '@moonweaveai/orsus-client-ui-primitives'
import type { MessageEntity } from './entities.ts'
import type { MessagesT } from './types.ts'
import css from './Messages.module.css'

/** Delay before an unanswered message says that it is still being sent. */
const SENDING_NOTE_MS = 1000

/** A message the composer handed over, before the Host has answered for it. */
export interface OutgoingMessage {
  readonly conv: string
  /** Members and reply settings the message was written for. */
  readonly scope: string
  readonly body: string
  /** Names of attached files and references, shown with the message while it is on its way. */
  readonly attached: readonly string[]
}

/** Why a message was not sent, in the reader's language. */
export interface SendFailure {
  readonly reason: string
}

/** One message of the outbox. */
export interface OutboxItem {
  readonly id: number
  readonly message: OutgoingMessage
  /** Ids of the conversation's messages at the time of sending; a later one with the same text is this one, stored. */
  readonly known: ReadonlySet<string>
  readonly since: number
  readonly failed?: string | undefined
  /** Post the message; resolves with the failure, or `undefined` once the Host has stored it. */
  readonly post: () => Promise<SendFailure | undefined>
  /** Put the draft back into the composer it came from. */
  readonly restore: () => void
}

/** Messages on their way in one Messages page, in the order they were written. */
export interface Outbox {
  readonly items: readonly OutboxItem[]
  readonly add: (message: OutgoingMessage, post: OutboxItem['post'], restore: OutboxItem['restore']) => void
  readonly retry: (id: number) => void
  readonly remove: (id: number) => void
}

/**
 * Keep sent messages on screen until the Host has them. Messages of one conversation are posted one after another, so
 * they arrive in the order they were written.
 * @param all - every cached message.
 * @param self - the signed-in member.
 * @returns the outbox; `items` leaves out messages that already arrived.
 */
export function useOutbox(all: readonly MessageEntity[], self: string): Outbox {
  const [held, setHeld] = useState<readonly OutboxItem[]>([])
  const cached = useRef(all)
  cached.current = all
  const nextId = useRef(0)
  const queues = useRef(new Map<string, Promise<void>>())
  // Lets the next message of a conversation go once the Host stored this one, while its delivery may still run.
  const stored = useRef(new Map<number, () => void>())
  const post = useCallback((item: OutboxItem): void => {
    const settle = (failure: SendFailure | undefined): void => {
      setHeld(items => failure === undefined
        ? items.filter(other => other.id !== item.id)
        : items.map(other => other.id === item.id ? { ...other, failed: failure.reason } : other))
    }
    const before = queues.current.get(item.message.conv)
    const run = (): Promise<void> => Promise.race([
      item.post().then(settle),
      new Promise<void>((resolve) => { stored.current.set(item.id, resolve) }),
    ]).finally(() => { stored.current.delete(item.id) })
    // The first message of an idle conversation posts in the same task as the key press.
    const next: Promise<void> = (before === undefined ? run() : before.then(run)).finally(() => {
      if (queues.current.get(item.message.conv) === next) queues.current.delete(item.message.conv)
    })
    queues.current.set(item.message.conv, next)
  }, [])
  const add = useCallback<Outbox['add']>((message, send, restore) => {
    const item: OutboxItem = {
      id: ++nextId.current, message, post: send, restore, since: Date.now(),
      known: new Set(cached.current.filter(entry => entry.conv === message.conv).map(entry => entry.id)),
    }
    setHeld(items => [...items, item])
    post(item)
  }, [post])
  const remove = useCallback((id: number): void => {
    setHeld(items => items.filter(item => item.id !== id))
  }, [])
  const retry = useCallback((id: number): void => {
    const item = held.find(entry => entry.id === id)
    if (item === undefined) return
    const again: OutboxItem = { ...item, failed: undefined, since: Date.now() }
    setHeld(items => [...items.filter(other => other.id !== id), again])
    post(again)
  }, [held, post])
  const { items, arrived } = useMemo(() => {
    const claimed = new Set<string>()
    const arrived: number[] = []
    const items = held.filter((item) => {
      const match = all.find(entry => entry.conv === item.message.conv && entry.from === self
        && entry.text === item.message.body && !item.known.has(entry.id) && !claimed.has(entry.id))
      if (match === undefined) return true
      claimed.add(match.id)
      arrived.push(item.id)
      return false
    })
    return { items, arrived }
  }, [held, all, self])
  useEffect(() => {
    for (const id of arrived) stored.current.get(id)?.()
  }, [arrived])
  return useMemo(() => ({ items, add, retry, remove }), [items, add, retry, remove])
}

/** Props of {@link OutboxList}. */
export interface OutboxListProps {
  readonly t: MessagesT
  readonly outbox: Outbox
  readonly conv: string
  /** Members and reply settings now; a message written for others is not posted again. */
  readonly scope: string
  readonly disabled: boolean
}

/**
 * The own messages of one conversation that are on their way or failed, drawn like stored ones.
 * @param props - outbox and conversation.
 * @returns the bubbles.
 */
export function OutboxList({ t, outbox, conv, scope, disabled }: OutboxListProps) {
  return outbox.items.filter(item => item.message.conv === conv).map(item => (
    <OutboxRow key={item.id} t={t} item={item} outbox={outbox} disabled={disabled} changed={item.message.scope !== scope} />
  ))
}

function OutboxRow({ t, item, outbox, disabled, changed }: {
  readonly t: MessagesT
  readonly item: OutboxItem
  readonly outbox: Outbox
  readonly disabled: boolean
  readonly changed: boolean
}) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    const timer = setTimeout(() => { setSlow(true) }, SENDING_NOTE_MS)
    return () => { clearTimeout(timer) }
  }, [item.since])
  const failed = item.failed !== undefined
  return (
    <div className={`${css.msg} ${css.msgUser}`} data-outbox={failed ? 'failed' : 'sending'}>
      <div className={css.userCol}>
        <div className={`${css.bubble} ${css.outboxText}`}>{item.message.body}</div>
        {item.message.attached.map((name, index) => (
          <span key={index} className={`${css.outboxFile} ${css.caption} ${css.c3}`}>
            <FileTypeIcon path={name} size={14} />
            {name}
          </span>
        ))}
        {!failed && slow && <span className={`${css.caption} ${css.c3}`} role="status">{t('sending')}</span>}
        {failed && (
          <div className={css.outboxFailed} role="alert">
            <span className={css.caption}>{changed ? t('retryChanged') : item.failed}</span>
            <Button size="xs" variant="ghost" disabled={disabled || changed}
              onClick={() => { outbox.retry(item.id) }}>{t('retry')}</Button>
            <Button size="xs" variant="ghost" disabled={disabled}
              onClick={() => { item.restore(); outbox.remove(item.id) }}>{t('putBack')}</Button>
            <Button size="xs" variant="ghost" onClick={() => { outbox.remove(item.id) }}>{t('discardConfirm')}</Button>
          </div>
        )}
      </div>
    </div>
  )
}
