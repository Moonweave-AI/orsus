import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AvatarStack, Button, EmptyState, IconChevronLeftOutlineRegular, IconCloseOutlineRegular, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import type { ChatRunTarget, RunOwner } from './NativeRun.tsx'
import { Composer } from './Composer.tsx'
import { ChatAvatar, ChatSkeleton } from './ChatPlaceholders.tsx'
import { ReferencePicker, type ChatDraftReference } from './ReferencePicker.tsx'
import { Message, RunActions } from './Message.tsx'
import { failureNotice, mentionRuns, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import { CHAT_MAX_ATTACHMENTS, CHAT_MAX_ATTACHMENT_BYTES } from './types.ts'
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
  /** File and reference drafts retained across channel switches. */
  readonly draftItems: readonly ChatDraftItem[]
  /** Update the currently selected channel's retained items. */
  readonly onDraftItems: (update: (current: readonly ChatDraftItem[]) => readonly ChatDraftItem[]) => void
  /** Navigate a retained reference using the viewer's current authorization. */
  readonly openReference?: ((url: string, signal?: AbortSignal) => Promise<void>) | undefined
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
  /** Verified member access for pending timeline reads. */
  readonly accessSignal?: AbortSignal | undefined
  /** Apply the Host's current unread count after it acknowledges the visible timeline. */
  readonly onChannelRead: (channelId: string, unreadCount: number) => void
  /** Messages above which off-screen messages skip layout. */
  readonly longListThreshold: number
  /** Render an authorized native Session region. */
  readonly renderRun?: ((owner: RunOwner) => ReactNode) | undefined
  /** Elect the channel’s native approval while preserving the draft in the channel composer. */
  readonly renderApproval?: ((runs: readonly ChatRunTarget[], composerFallback: ReactNode) => ReactNode) | undefined
}

/** One unsent file or authorized reference selected for this channel. */
export type ChatDraftItem =
  | { readonly id: string; readonly name: string; readonly kind: 'file'; readonly file: File }
  | { readonly id: string; readonly name: string; readonly kind: 'reference'; readonly url: string }

async function encodeAttachment(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return { fileName: file.name, mediaType: file.type || 'application/octet-stream', data: btoa(binary) }
}

const calendarDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' })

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
  channel, viewerId, port, t, onBack, refresh, membersOpen, onMembers, draft, draftItems, onDraftItems, openReference, replyTo,
  onReply, onDraft, deliveries, onDeliveries, onDismiss, onChannelRead, accessSignal, longListThreshold, renderRun, renderApproval,
}: ThreadProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [pickingReference, setPickingReference] = useState(false)
  const [draftProblem, setDraftProblem] = useState<Notice>()
  const [openedRun, setOpenedRun] = useState<ChatRunTarget>()
  const log = useRef<HTMLDivElement>(null)
  const latest = useRef<HTMLDivElement>(null)
  const acknowledged = useRef<string>()
  const composer = useRef<HTMLDivElement>(null)
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])

  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    const fail = (notice: Notice): void => {
      setLoad(current => current.status === 'ready' ? { status: 'ready', timeline: current.timeline, failure: notice } : { status: 'failed', notice })
    }
    void port.getTimeline({ channelId: channel.id }, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setLoad({ status: 'ready', timeline: result.value })
      else fail(failureNotice(result.error))
    }, () => {
      if (signal.aborted) return
      fail({ key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, channel.id, attempt, refresh, accessSignal])

  const count = load.status === 'ready' ? load.timeline.messages.length : 0
  useLayoutEffect(() => {
    const node = log.current
    if (node !== null) node.scrollTop = node.scrollHeight
  }, [count])

  const send = useCallback(async (content: string): Promise<Notice | undefined> => {
    try {
      const files = draftItems.flatMap(item => item.kind === 'file' ? [item.file] : [])
      const references = draftItems.flatMap(item => item.kind === 'reference' ? [item.url] : [])
      const attachments = files.length === 0 ? [] : await Promise.all(files.map(encodeAttachment)).catch(() => undefined)
      if (attachments === undefined) return { key: 'composer.filesFailed' }
      accessSignal?.throwIfAborted()
      const request = {
        channelId: channel.id, content, ...(replyTo ? { replyTo: replyTo.id } : {}),
        ...(attachments.length === 0 ? {} : { attachments }), ...(references.length === 0 ? {} : { references }),
      }
      const result = await (accessSignal === undefined ? port.post(request) : port.post(request, accessSignal))
      if (!result.ok) return failureNotice(result.error)
      const posted = result.value
      if (posted.deliveries.length > 0) onDeliveries(posted.message.id, posted.deliveries)
      onDraft(current => current === content ? '' : current)
      if (draftItems.length > 0) {
        const sent = new Set(draftItems.map(item => item.id))
        onDraftItems(current => current.filter(item => !sent.has(item.id)))
      }
      if (replyTo !== undefined) onReply(current => current?.id === replyTo.id ? undefined : current)
      reload()
      return undefined
    } catch {
      return { key: 'error.generic' }
    }
  }, [port, channel.id, reload, draftItems, onDraftItems, onDeliveries, onDraft, replyTo, onReply, accessSignal])

  const selectFiles = (files: readonly File[], imagesOnly: boolean): void => {
    if (files.length === 0) return
    if (imagesOnly && files.some(file => !file.type.startsWith('image/'))) {
      setDraftProblem({ key: 'composer.imageType' })
      return
    }
    const prior = draftItems.flatMap(item => item.kind === 'file' ? [item.file] : [])
    const total = [...prior, ...files].reduce((sum, file) => sum + file.size, 0)
    if (prior.length + files.length > CHAT_MAX_ATTACHMENTS || total > CHAT_MAX_ATTACHMENT_BYTES) {
      setDraftProblem({ key: 'composer.fileLimit', params: {
        count: String(CHAT_MAX_ATTACHMENTS), size: new Intl.NumberFormat().format(CHAT_MAX_ATTACHMENT_BYTES / 1024),
      } })
      return
    }
    setDraftProblem(undefined)
    const added = files.map(file => ({ id: randomUUID(), name: file.name, kind: 'file' as const, file }))
    onDraftItems(items => [...items, ...added])
  }

  const selectReference = ({ label, url }: ChatDraftReference): void => {
    setPickingReference(false)
    const references = draftItems.filter(item => item.kind === 'reference')
    if (!references.some(item => item.url === url)) {
      if (references.length >= CHAT_MAX_ATTACHMENTS) {
        setDraftProblem({ key: 'composer.referenceLimit', params: { count: String(CHAT_MAX_ATTACHMENTS) } })
        return
      }
      onDraftItems(items => [...items, { id: url, name: label, kind: 'reference', url }])
    }
    setDraftProblem(undefined)
    composer.current?.querySelector('textarea')?.focus()
  }

  const residents = channel.members.filter(member => member.kind === 'agent')
  const timeline = load.status === 'ready' ? load.timeline.messages : []
  const throughMessageId = timeline.at(-1)?.id
  const hasUnread = load.status === 'ready' && load.timeline.channel.unreadCount > 0
  useEffect(() => {
    const end = latest.current
    if (!hasUnread || throughMessageId === undefined || acknowledged.current === throughMessageId
      || end === null || typeof IntersectionObserver === 'undefined') return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    const document = end.ownerDocument
    let visible = false
    let pending = false
    const markVisible = (): void => {
      if (!visible || pending || document.visibilityState === 'hidden' || signal.aborted
        || acknowledged.current === throughMessageId) return
      pending = true
      void port.markRead({ channelId: channel.id, throughMessageId }, signal).then((result) => {
        pending = false
        if (signal.aborted || !result.ok) return
        acknowledged.current = throughMessageId
        onChannelRead(channel.id, result.value.unreadCount)
      }, (_error: unknown) => {
        pending = false
      })
    }
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some(entry => entry.isIntersecting)
      markVisible()
    })
    observer.observe(end)
    document.addEventListener('visibilitychange', markVisible, { signal })
    return () => { observer.disconnect(); controller.abort() }
  }, [port, channel.id, hasUnread, throughMessageId, onChannelRead, attempt, refresh, accessSignal])
  const displayed = new Map(timeline.map(message => [message.id, message]))
  const activeRuns: ChatRunTarget[] = timeline.toReversed().flatMap(message =>
    (message.runs ?? []).filter(run => run.canApprove).map(run => ({ channelId: channel.id, messageId: message.id, run })))
  const channelComposer = <>
    {replyTo && <div className={css.replyPreview}>
      <div>
        <strong>{t('message.replyTo', { name: replyTo.author.name })}</strong>
        <p>{mentionRuns(replyTo.content, channel.members).map(run => run.text).join('')}</p>
      </div>
      <Button variant="ghost" size="sm" className={css.iconButton} title={t('message.replyCancel')}
        aria-label={t('message.replyCancel')} onClick={() => onReply(() => undefined)} icon={<IconCloseOutlineRegular size={16} />} />
    </div>}
    <Composer residents={residents} t={t} draft={draft}
      placeholder={t('composer.channelPlaceholder', { name: channel.scopeKind === 'group' ? `#${channel.name}` : channel.name })}
      onDraft={(text) => { onDraft(() => text) }} onSend={send}
      add={{ items: draftItems, onFiles: selectFiles, onReference: () => { setPickingReference(true) },
        onRemove: (id) => { setDraftProblem(undefined); onDraftItems(items => items.filter(item => item.id !== id)) },
        problem: draftProblem }} />
  </>
  return (
    <section className={css.thread} aria-label={channel.name}>
      <header className={css.threadHead}>
        <Button variant="ghost" size="sm" className={css.back} onClick={onBack} icon={<IconChevronLeftOutlineRegular size={16} />}>
          {t('thread.back')}
        </Button>
        <div className={css.threadIdentity}>
          <h2 className={css.threadTitle}>{channel.scopeKind === 'group' && <span aria-hidden="true">#</span>}{channel.name}</h2>
          <p className={css.channelTopic}>{channel.topic ?? t('thread.noTopic')}</p>
        </div>
        <Button variant="ghost" size="sm" className={css.memberToggle}
          aria-label={t('channel.members', { count: channel.members.length })} aria-expanded={membersOpen}
          aria-controls="space-chat-members" onClick={onMembers}>
          <span aria-hidden="true"><AvatarStack people={channel.members} size={24} /></span>
          <span className={css.memberCount}>{t('channel.members', { count: channel.members.length })}</span>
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
            {timeline.length === 0 ? <div className={css.emptyState}>
              <EmptyState illustration="people" compact title={t('thread.empty')}
                primary={<Button variant="outline" size="sm" onClick={() => composer.current?.querySelector('textarea')?.focus()}>
                  {t('thread.write')}
                </Button>} />
            </div> : (
              <ol className={css.messages} data-long={load.timeline.messages.length > longListThreshold ? 'true' : undefined}>
                {timeline.map((message, index) => {
                  const previous = timeline[index - 1]
                  const date = new Date(message.createdAt)
                  const showDay = previous === undefined || date.toDateString() !== new Date(previous.createdAt).toDateString()
                  return <Fragment key={message.id}>
                    {showDay && <li className={css.dayDivider} role="presentation">
                      <time dateTime={date.toISOString()}>{calendarDay.format(date)}</time>
                    </li>}
                    <Message
                      message={message}
                      channel={load.timeline.channel}
                      viewerId={viewerId}
                      generatedAt={load.timeline.generatedAt}
                      port={port}
                      t={t}
                      deliveries={deliveries[message.id]}
                      quoted={displayed.get(message.refs.find(ref => ref.kind === 'message')?.id ?? '')}
                      onChanged={reload}
                      openReference={openReference}
                      accessSignal={accessSignal}
                      onReply={() => {
                        onReply(() => message)
                        composer.current?.querySelector('textarea')?.focus()
                      }}
                      onDismissDeliveries={() => { onDismiss(message.id) }}
                      nativeRuns={renderRun === undefined ? undefined : message.runs?.map((run) => {
                        const target = { channelId: channel.id, messageId: message.id, run }
                        return <section className={css.channelRun} key={run.sessionId} aria-label={t('run.title', { name: run.resident.name })}>
                          <div className={css.runHeader}>
                            <ChatAvatar member={run.resident} />
                            <span>{run.resident.name}</span>
                            <Button size="sm" onClick={() => { setOpenedRun(target) }}>{t('run.open')}</Button>
                          </div>
                          {renderRun({ ...target, region: 'transcript' })}
                          {run.canManage || run.frozenReason !== undefined
                            ? <RunActions run={run} message={message} channel={channel} port={port} t={t}
                              onChanged={reload} accessSignal={accessSignal} /> : null}
                        </section>
                      })}
                    />
                  </Fragment>
                })}
              </ol>
            )}
            {throughMessageId !== undefined && <div ref={latest} className={css.readMarker} aria-hidden="true" />}
          </div>
        </>
      ) : null}
      <div className={css.composerArea} ref={composer}>
        {activeRuns.length === 0 ? channelComposer : renderApproval?.(activeRuns, channelComposer) ?? channelComposer}
      </div>
      {pickingReference && <ReferencePicker channelId={channel.id} port={port} t={t} accessSignal={accessSignal}
        onClose={() => { setPickingReference(false) }} onPick={selectReference} />}
      {openedRun !== undefined && renderRun !== undefined && <Sheet open
        title={t('run.title', { name: openedRun.run.resident.name })} closeLabel={t('run.close')}
        onClose={() => { setOpenedRun(undefined) }} contentClassName={css.runSheet ?? ''}>
        {renderRun({ ...openedRun, region: 'full' })}
      </Sheet>}
    </section>
  )
}
