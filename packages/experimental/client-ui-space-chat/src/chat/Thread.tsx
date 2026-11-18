import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconChevronLeftOutlineRegular, IconNewChatOutlineRegular, IconUsersOutlineRegular, IconCloseOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { Composer } from './Composer.tsx'
import { ChatAvatar, ChatSkeleton } from './ChatPlaceholders.tsx'
import { Message } from './Message.tsx'
import { failureNotice, mentionRuns, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { ChatChannelView, ChatDeliveryView, ChatMessageView, ChatTimeline } from './types.ts'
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
  /** Refresh version shared with the app bar. */
  readonly refresh: number
  /** Whether the members panel is expanded. */
  readonly membersOpen: boolean
  /** Toggle the members panel. */
  readonly onMembers: () => void
  /** Draft text of this channel, kept by the page so it survives a channel switch. */
  readonly draft: string
  /** Message selected for a reply in this channel. */
  readonly replyTo: ChatMessageView | undefined
  /** Apply a reply selection to the channel. */
  readonly onReply: (update: (current: ChatMessageView | undefined) => ChatMessageView | undefined) => void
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
  channel, viewerId, port, t, onBack, refresh, membersOpen, onMembers, draft, replyTo,
  onReply, onDraft, deliveries, onDeliveries, onDismiss, longListThreshold,
}: ThreadProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const log = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLDivElement>(null)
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
  }, [port, channel.id, attempt, refresh])

  const count = load.status === 'ready' ? load.timeline.messages.length : 0
  useLayoutEffect(() => {
    const node = log.current
    if (node !== null) node.scrollTop = node.scrollHeight
  }, [count])

  const send = useCallback(async (content: string): Promise<Notice | undefined> => {
    try {
      const result = await port.post({ channelId: channel.id, content, ...(replyTo ? { replyTo: replyTo.id } : {}) })
      if (!result.ok) return failureNotice(result.error)
      const posted = result.value
      if (posted.deliveries.length > 0) onDeliveries(posted.message.id, posted.deliveries)
      onDraft(current => current === content ? '' : current)
      if (replyTo !== undefined) onReply(current => current?.id === replyTo.id ? undefined : current)
      reload()
      return undefined
    } catch {
      return { key: 'error.generic' }
    }
  }, [port, channel.id, reload, onDeliveries, onDraft, replyTo, onReply])

  const residents = channel.members.filter(member => member.kind === 'agent')
  const timeline = load.status === 'ready' ? load.timeline.messages : []
  const displayed = new Map(timeline.map(message => [message.id, message]))
  return (
    <section className={css.thread} aria-label={channel.name}>
      <header className={css.threadHead}>
        <Button variant="ghost" size="sm" className={css.back} onClick={onBack} icon={<IconChevronLeftOutlineRegular size={16} />}>
          {t('thread.back')}
        </Button>
        <div className={css.threadIdentity}>
          <h2 className={css.threadTitle}>{channel.name}</h2>
          <p>{t(`channel.scope.${channel.scopeKind}`)}{channel.projection && <> · {t('channel.projection')}</>}</p>
        </div>
        <Button variant="ghost" size="sm" className={css.memberToggle}
          aria-label={t('channel.members', { count: channel.members.length })} aria-expanded={membersOpen}
          aria-controls="space-chat-members" onClick={onMembers}
          icon={<IconUsersOutlineRegular size={16} />}>
          <span className={css.avatarStack}>
            {channel.members.slice(0, 3).map(member => <ChatAvatar key={member.id} member={member} />)}
          </span>
        </Button>
      </header>
      {load.status === 'loading' ? (
        <div className={css.center} role="status" aria-label={t('thread.loading')}><ChatSkeleton /></div>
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
            {load.timeline.messages.length === 0 ? <div className={css.emptyState}>
              <IconNewChatOutlineRegular size={20} />
              <p className={css.empty}>{t('thread.empty')}</p>
              <Button variant="outline" size="sm" onClick={() => composer.current?.querySelector('textarea')?.focus()}>
                {t('thread.write')}
              </Button>
            </div> : (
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
                    quoted={displayed.get(message.refs.find(ref => ref.kind === 'message')?.id ?? '')}
                    onChanged={reload}
                    onReply={() => {
                      onReply(() => message)
                      composer.current?.querySelector('textarea')?.focus()
                    }}
                    onDismissDeliveries={() => { onDismiss(message.id) }}
                  />
                ))}
              </ol>
            )}
          </div>
        </>
      ) : null}
      <div className={css.composerArea} ref={composer}>
        {replyTo && <div className={css.replyPreview}>
          <div>
            <strong>{t('message.replyTo', { name: replyTo.author.name })}</strong>
            <p>{mentionRuns(replyTo.content, channel.members).map(run => run.text).join('')}</p>
          </div>
          <Button variant="ghost" size="sm" className={css.iconButton} title={t('message.replyCancel')}
            aria-label={t('message.replyCancel')} onClick={() => onReply(() => undefined)} icon={<IconCloseOutlineRegular size={16} />} />
        </div>}
        <Composer residents={residents} t={t} draft={draft} onDraft={(text) => { onDraft(() => text) }} onSend={send} />
      </div>
    </section>
  )
}
