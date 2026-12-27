/** The open conversation, newest at the bottom, with older pages loaded above without moving the reader. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type UIEvent } from 'react'
import {
  Button, EmptyState, ErrorState, IconButton, IconChevronLeftOutlineRegular, IconMicrophoneOutlineRegular,
  IconPanelRightOutlineRegular, IconPaperclipOutlineRegular, SkeletonRows,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { WechatAttachment, WechatMessage } from '@moonweaveai/orsus-experimental-messages/capture-types'
import type { OpenConversation } from './controller.ts'
import { groupByDay } from './model.ts'
import { attachmentState, attachmentWord, clockTime, dayLabel, type WechatT } from './format.ts'
import css from './WeChat.module.css'

/** Props of {@link Conversation}. */
export interface ConversationProps {
  readonly t: WechatT
  readonly now: number
  readonly open: OpenConversation
  readonly name: string
  /** Sender names are written beside messages of others. */
  readonly group: boolean
  readonly details: boolean
  readonly images: Readonly<Record<string, string | null>>
  readonly onBack: () => void
  readonly onDetails: () => void
  readonly onOlder: () => void
  readonly onRetry: () => void
  readonly onAtBottom: (atBottom: boolean) => void
  readonly onImage: (mediaId: string) => void
}

/** Distances from the ends of the scrolled conversation that count as reaching them. */
const NEAR_BOTTOM = 32
const NEAR_TOP = 60

function Attachment({ t, attachment, url, onImage, onShown }: {
  t: WechatT
  attachment: WechatAttachment
  url: string | null | undefined
  onImage: (mediaId: string) => void
  onShown: () => void
}): ReactNode {
  const picture = attachment.kind === 'image' && attachment.state === 'available'
  useEffect(() => { if (picture && url === undefined) onImage(attachment.mediaId) }, [picture, url, attachment.mediaId, onImage])
  const word = attachmentWord(attachment, t)
  if (picture && url) {
    const alt = attachment.name === null ? word : t('imageNamed', { name: attachment.name })
    return <img className={css.picture} src={url} alt={alt} onLoad={onShown} />
  }
  const Icon = attachment.kind === 'audio' ? IconMicrophoneOutlineRegular : IconPaperclipOutlineRegular
  return (
    <span className={css.attachment}>
      <Icon aria-hidden="true" />
      <span className={css.attachmentName}>{attachment.name ?? word}</span>
      <span className={css.attachmentState}>
        {picture ? url === null ? t('imageFailed') : t('imageLoading') : attachmentState(attachment.state, t)}
      </span>
    </span>
  )
}

/**
 * Render one conversation.
 * @param props - messages, paging state and commands.
 * @returns the middle column.
 */
export function Conversation(props: ConversationProps) {
  const { t, now, open, name, group, images, onAtBottom, onImage } = props
  const box = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const before = useRef<{ conversation: string; first: string | undefined; height: number }>()
  const [away, setAway] = useState(false)
  const first = open.messages[0]?.messageId
  const stick = (): void => {
    const element = box.current
    if (element && pinned.current) element.scrollTop = element.scrollHeight
  }
  // Older messages arrive above the reader, so the scroll offset grows by the added height.
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const last = before.current
    if (last?.conversation !== open.conversationId) {
      pinned.current = true
      setAway(false)
    } else if (!pinned.current && last.first !== first) {
      element.scrollTop += element.scrollHeight - last.height
    }
    stick()
    before.current = { conversation: open.conversationId, first, height: element.scrollHeight }
  }, [open.conversationId, open.messages, first])
  const scrolled = (event: UIEvent<HTMLDivElement>): void => {
    const element = event.currentTarget
    const bottom = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM
    pinned.current = bottom
    setAway(!bottom)
    onAtBottom(bottom)
    if (before.current) before.current.height = element.scrollHeight
    if (element.scrollTop < NEAR_TOP && open.older !== 'failed') props.onOlder()
  }
  const jump = (): void => {
    pinned.current = true
    stick()
    setAway(false)
    onAtBottom(true)
  }
  const message = (item: WechatMessage) => (
    <li key={item.messageId} className={css.message} data-self={item.fromSelf || undefined}>
      {group && !item.fromSelf && <span className={css.sender}>{item.senderName ?? item.senderId}</span>}
      <div className={css.bubble}>
        {/* Captured text is untrusted and rendered only as text. */}
        {item.text !== '' && <p className={css.text}>{item.text}</p>}
        {item.attachments.map(attachment => (
          <Attachment key={attachment.mediaId} t={t} attachment={attachment} url={images[attachment.mediaId]}
            onImage={onImage} onShown={stick} />
        ))}
      </div>
      <time className={css.time} dateTime={item.occurredAt}>
        {item.fromSelf && <span className={css.srOnly}>{t('you')} </span>}{clockTime(item.occurredAt, t)}
      </time>
    </li>
  )
  return (
    <section className={css.conversation} aria-label={t('messagesLabel', { name })}>
      <header className={css.conversationHead}>
        <span className={css.backButton}><IconButton icon={IconChevronLeftOutlineRegular} label={t('back')} onClick={props.onBack} /></span>
        <h2 className={css.conversationName}>{name}</h2>
        <IconButton icon={IconPanelRightOutlineRegular} label={props.details ? t('hideDetails') : t('showDetails')} pressed={props.details} onClick={props.onDetails} />
      </header>
      <div ref={box} className={css.messages} role="log" aria-label={t('messagesLabel', { name })} tabIndex={0} onScroll={scrolled}>
        {open.status === 'loading' && <SkeletonRows rows={5} label={t('loading')} />}
        {open.status === 'failed' && (
          <ErrorState compact centered title={t('conversationFailedTitle')} desc={t('conversationFailed')} retryLabel={t('retry')} onRetry={props.onRetry} />
        )}
        {open.status === 'ready' && open.messages.length === 0 && (
          <EmptyState compact centered illustration="messages" title={t('emptyConversationTitle')} body={t('emptyConversation')} />
        )}
        {open.status === 'ready' && open.cursor !== null && (
          <div className={css.more}>
            {open.older === 'failed' && <span role="alert">{t('olderFailed')}</span>}
            <Button variant="ghost" size="sm" loading={open.older === 'loading'} onClick={props.onOlder}>{t('loadOlder')}</Button>
          </div>
        )}
        {groupByDay(open.messages).map(day => (
          <section key={day.day} aria-label={dayLabel(day.day, now, t)}>
            <h3 className={css.day}>{dayLabel(day.day, now, t)}</h3>
            <ul className={css.dayMessages}>{day.messages.map(message)}</ul>
          </section>
        ))}
      </div>
      {away && open.unseen > 0 && (
        <div className={css.newPill}>
          <Button variant="primary" size="sm" onClick={jump}>{open.unseen === 1 ? t('newOne') : t('newMany', { count: open.unseen })}</Button>
        </div>
      )}
      <p className={css.readOnly}>{t('readOnly')}</p>
    </section>
  )
}
