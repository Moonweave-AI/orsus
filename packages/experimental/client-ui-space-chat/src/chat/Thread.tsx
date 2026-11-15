import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconChevronLeftOutlineRegular, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import { Composer } from './Composer.tsx'
import { Message } from './Message.tsx'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { ChatChannelView, ChatDeliveryView, ChatTimeline } from './types.ts'
import css from './SpaceChat.module.css'

/** Props of one open channel. */
export interface ThreadProps {
  /** The channel to show. */
  readonly channel: ChatChannelView
  /** Principal id of the signed-in member. */
  readonly viewerId: string
  /** Port that serves timelines, posting, and card actions. */
  readonly port: SpaceChatPort
  /** Translate in the chat namespace. */
  readonly t: SpaceChatTranslate
  /** Return to the channel list. Shown only where the list and the thread do not fit side by side. */
  readonly onBack: () => void
  /** Draft text of this channel, kept by the page so it survives a channel switch. */
  readonly draft: string
  /** Replace the draft with the result of an update function. */
  readonly onDraft: (update: (current: string) => string) => void
  /** Delivery results kept by the page for this channel, by message id. */
  readonly deliveries: Readonly<Record<string, readonly ChatDeliveryView[]>>
  /** Keep delivery results for a message. Called even after this thread unmounted, so a late result is not lost. */
  readonly onDeliveries: (messageId: string, deliveries: readonly ChatDeliveryView[]) => void
  /** Drop the kept delivery results of a message. */
  readonly onDismiss: (messageId: string) => void
  /** Messages above which off-screen messages skip layout. */
  readonly longListThreshold: number
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly notice: Notice }
  | { readonly status: 'ready'; readonly timeline: ChatTimeline; readonly failure?: Notice }

/**
 * Show one channel: its messages with bus cards, then the composer. The first load centers a spinner and a failure
 * offers Retry. A later reload failure keeps the messages and shows the reason above them. A failed delivery from
 * posting stays attached to its message until dismissed.
 * @param props - the channel, viewer, port, translator, and back callback.
 * @returns the thread surface.
 */
export function Thread({
  channel, viewerId, port, t, onBack, draft, onDraft, deliveries, onDeliveries, onDismiss, longListThreshold,
}: ThreadProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const log = useRef<HTMLDivElement>(null)
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])

  useEffect(() => {
    const controller = new AbortController()
    const fail = (notice: Notice): void => {
      setLoad(current => current.status === 'ready' ? { status: 'ready', timeline: current.timeline, failure: notice } : { status: 'failed', notice })
    }
    void port.getTimeline({ channelId: channel.id }, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) setLoad({ status: 'ready', timeline: result.value })
      else fail(failureNotice(result.error))
    }, () => {
      if (controller.signal.aborted) return
      fail({ key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, channel.id, attempt])

  const count = load.status === 'ready' ? load.timeline.messages.length : 0
  useLayoutEffect(() => {
    const node = log.current
    if (node !== null) node.scrollTop = node.scrollHeight
  }, [count])

  const send = useCallback(async (content: string): Promise<Notice | undefined> => {
    try {
      const result = await port.post({ channelId: channel.id, content })
      if (!result.ok) return failureNotice(result.error)
      const posted = result.value
      if (posted.deliveries.length > 0) onDeliveries(posted.message.id, posted.deliveries)
      onDraft(current => current === content ? '' : current)
      reload()
      return undefined
    } catch {
      return { key: 'error.generic' }
    }
  }, [port, channel.id, reload, onDeliveries, onDraft])

  const residents = channel.members.filter(member => member.kind === 'agent')
  return (
    <section className={css.thread} aria-label={channel.name}>
      <header className={css.threadHead}>
        <Button variant="ghost" size="sm" className={css.back} onClick={onBack} icon={<IconChevronLeftOutlineRegular size={16} />}>
          {t('thread.back')}
        </Button>
        <h2 className={css.threadTitle}>{channel.name}</h2>
      </header>
      {load.status === 'loading' ? (
        <div className={css.center} role="status" aria-label={t('thread.loading')}><StateDot state="ongoing" /></div>
      ) : null}
      {load.status === 'failed' ? (
        <div className={css.center}>
          <p className={css.problem} role="alert">{t(load.notice.key, load.notice.params)}</p>
          <Button variant="outline" size="sm" onClick={reload}>{t('page.retry')}</Button>
        </div>
      ) : null}
      {load.status === 'ready' ? (
        <>
          {load.failure === undefined ? null : (
            <div className={css.notice}>
              <p className={css.problem} role="alert">{t(load.failure.key, load.failure.params)}</p>
              <Button variant="outline" size="sm" onClick={reload}>{t('page.retry')}</Button>
            </div>
          )}
          {load.timeline.truncated ? <p className={css.hint}>{t('thread.truncated', { count: String(load.timeline.messages.length) })}</p> : null}
          <div ref={log} className={css.log} role="log" tabIndex={0} aria-label={t('thread.log', { name: channel.name })}>
            {load.timeline.messages.length === 0 ? <p className={css.empty}>{t('thread.empty')}</p> : (
              <ol className={css.messages} data-long={load.timeline.messages.length > longListThreshold ? 'true' : undefined}>
                {load.timeline.messages.map(message => (
                  <Message
                    key={message.id}
                    message={message}
                    channel={load.timeline.channel}
                    viewerId={viewerId}
                    generatedAt={load.timeline.generatedAt}
                    port={port}
                    t={t}
                    deliveries={deliveries[message.id]}
                    onChanged={reload}
                    onDismissDeliveries={() => { onDismiss(message.id) }}
                  />
                ))}
              </ol>
            )}
          </div>
        </>
      ) : null}
      <Composer residents={residents} t={t} draft={draft} onDraft={(text) => { onDraft(() => text) }} onSend={send} />
    </section>
  )
}
