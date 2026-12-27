import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, FileTypeIcon } from '@moonweaveai/orsus-client-ui-primitives'
import { randomRequestId } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { MessageEntity } from './entities.ts'
import type { MessagesT } from './types.ts'
import css from './Messages.module.css'

/** Delay before an unanswered message says that it is still being sent. */
const SENDING_NOTE_MS = 1000
/** Longest a message waits for the Host to take it before it reads as not delivered. */
const SEND_LIMIT_MS = 20_000

/** A message the composer handed over, before the Host has answered for it. */
export interface OutgoingMessage {
  readonly conv: string
  /** Message whose thread it was written in; absent for the conversation itself. */
  readonly replyTo?: string | undefined
  /** Members and reply settings the message was written for. */
  readonly scope: string
  readonly body: string
  /** Names of attached files and references, shown with the message while it is on its way. */
  readonly attached: readonly string[]
}

/** Why a message was not sent, in the reader's language. */
export interface SendFailure {
  readonly reason: string
  /** The Host was not reached, so the message is posted again after a reconnect. */
  readonly lost?: boolean
}

/** One message of the outbox. */
export interface OutboxItem {
  readonly id: number
  /** Sent with every attempt, so the Host stores the message once. */
  readonly requestId: string
  readonly message: OutgoingMessage
  /** Ids of the conversation's messages at the time of sending; a later one with the same text is this one, stored. */
  readonly known: ReadonlySet<string>
  readonly since: number
  /** Why the last attempt failed; empty when the Host did not answer in time. */
  readonly failed?: string | undefined
  readonly lost?: boolean | undefined
  /** Post the message; resolves with the failure, or `undefined` once the Host has stored it. */
  readonly post: (requestId: string) => Promise<SendFailure | undefined>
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
 * Keep sent messages on screen until the Host has them. Each message is posted at once, so a slow one holds back
 * nothing; one that the Host does not take in time reads as not delivered, and one that did not reach the Host is posted
 * again, with the same request id, when the connection returns.
 * @param all - every cached message.
 * @param self - the signed-in member.
 * @param offline - whether the connection is lost.
 * @returns the outbox; `items` leaves out messages that already arrived.
 */
export function useOutbox(all: readonly MessageEntity[], self: string, offline = false): Outbox {
  const [held, setHeld] = useState<readonly OutboxItem[]>([])
  const cached = useRef(all)
  cached.current = all
  const nextId = useRef(0)
  const attempts = useRef(new Map<number, number>())
  const limits = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  /** Stored message each item turned out to be, so two equal messages never claim the same one. */
  const claims = useRef(new Map<number, string>())
  const settled = useCallback((id: number): void => {
    clearTimeout(limits.current.get(id))
    limits.current.delete(id)
  }, [])
  const post = useCallback((item: OutboxItem): void => {
    const attempt = (attempts.current.get(item.id) ?? 0) + 1
    attempts.current.set(item.id, attempt)
    const fail = (failure: SendFailure): void => {
      setHeld(items => items.map(other => other.id === item.id
        ? { ...other, failed: failure.reason, lost: failure.lost === true }
        : other))
    }
    settled(item.id)
    limits.current.set(item.id, setTimeout(() => { fail({ reason: '', lost: true }) }, SEND_LIMIT_MS))
    void item.post(item.requestId).then((failure) => {
      // Any attempt that got through settles the message; only the newest one may report a failure.
      if (failure === undefined) {
        settled(item.id)
        setHeld(items => items.filter(other => other.id !== item.id))
        return
      }
      if (attempts.current.get(item.id) !== attempt) return
      settled(item.id)
      fail(failure)
    })
  }, [settled])
  const add = useCallback<Outbox['add']>((message, send, restore) => {
    const item: OutboxItem = {
      id: ++nextId.current, requestId: randomRequestId(), message, post: send, restore, since: Date.now(),
      known: new Set(cached.current.filter(entry => entry.conv === message.conv).map(entry => entry.id)),
    }
    setHeld(items => [...items, item])
    post(item)
  }, [post])
  const remove = useCallback((id: number): void => {
    settled(id)
    setHeld(items => items.filter(item => item.id !== id))
  }, [settled])
  const again = useCallback((item: OutboxItem): void => {
    const next: OutboxItem = { ...item, failed: undefined, lost: false, since: Date.now() }
    setHeld(items => items.map(other => other.id === item.id ? next : other))
    post(next)
  }, [post])
  const retry = useCallback((id: number): void => {
    const item = held.find(entry => entry.id === id)
    if (item !== undefined) again(item)
  }, [held, again])
  const items = useMemo(() => {
    const claimed = new Set(claims.current.values())
    return held.filter((item) => {
      if (claims.current.has(item.id)) return false
      const match = all.find(entry => entry.conv === item.message.conv && entry.from === self
        && entry.replyTo === item.message.replyTo
        && entry.text === item.message.body && !item.known.has(entry.id) && !claimed.has(entry.id))
      if (match === undefined) return true
      claimed.add(match.id)
      claims.current.set(item.id, match.id)
      return false
    })
  }, [held, all, self])
  useEffect(() => {
    for (const id of claims.current.keys()) settled(id)
  }, [items, settled])
  const waiting = useRef(items)
  waiting.current = items
  const wasOffline = useRef(offline)
  useEffect(() => {
    const returned = wasOffline.current && !offline
    wasOffline.current = offline
    if (!returned) return
    for (const item of waiting.current) if (item.failed === undefined || item.lost === true) again(item)
  }, [offline, again])
  useEffect(() => () => {
    for (const timer of limits.current.values()) clearTimeout(timer)
  }, [])
  return useMemo(() => ({ items, add, retry, remove }), [items, add, retry, remove])
}

/** Props of {@link OutboxList}. */
export interface OutboxListProps {
  readonly t: MessagesT
  readonly outbox: Outbox
  readonly conv: string
  /** Show the messages of this thread instead of the conversation's own. */
  readonly replyTo?: string | undefined
  /** Members and reply settings now; a message written for others is not posted again. */
  readonly scope: string
  readonly disabled: boolean
}

/**
 * The own messages of one conversation that are on their way or failed, drawn like stored ones.
 * @param props - outbox and conversation.
 * @returns the bubbles.
 */
export function OutboxList({ t, outbox, conv, replyTo, scope, disabled }: OutboxListProps) {
  return outbox.items.filter(item => item.message.conv === conv && item.message.replyTo === replyTo).map(item => (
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
            <span className={css.caption}>{t('notDelivered')}</span>
            {(changed || item.failed !== '') && <span className={css.caption}>{changed ? t('retryChanged') : item.failed}</span>}
            <Button size="xs" variant="ghost" disabled={disabled || changed}
              onClick={() => { outbox.retry(item.id) }}>{t('retry')}</Button>
            {/* An unanswered message may still be stored; editing it again would send it twice. */}
            {item.failed !== '' && (
              <Button size="xs" variant="ghost" disabled={disabled}
                onClick={() => { item.restore(); outbox.remove(item.id) }}>{t('putBack')}</Button>
            )}
            <Button size="xs" variant="ghost" onClick={() => { outbox.remove(item.id) }}>{t('discardConfirm')}</Button>
          </div>
        )}
      </div>
    </div>
  )
}
