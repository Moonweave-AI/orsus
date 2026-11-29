import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button, EmptyState, IconChevronLeftOutlineRegular, IconCloseOutlineRegular, IconInfoOutlineRegular, Sheet, Tooltip, type AgentAvatarState,
} from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import type { ChatRunTarget, RunOwner } from './NativeRun.tsx'
import { Composer } from './Composer.tsx'
import { ChatAvatar, ChatSkeleton } from './ChatPlaceholders.tsx'
import { Details } from './Details.tsx'
import { Handoffs } from './Handoffs.tsx'
import { ReferencePicker, type ChatDraftReference } from './ReferencePicker.tsx'
import { ChannelRun, Message } from './Message.tsx'
import { AgentSteps, type ChatActivityPort } from './AgentSteps.tsx'
import type { LinkedSession } from './Details.tsx'
import { SessionChip, sessionStateKey } from './SessionChip.tsx'
import { failureNotice, formatTime, mentionRuns, repliesTo, workingOn, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import { CHAT_MAX_ATTACHMENTS, CHAT_MAX_ATTACHMENT_BYTES } from './types.ts'
import type { ChatWorkReference } from './SpaceChat.tsx'
import type { ChatChannelList, ChatChannelView, ChatDeliveryView, ChatMemberView, ChatMessageView, ChatTimeline } from './types.ts'
import css from './SpaceChat.module.css'

/** Props of one open channel. */
export interface ThreadProps {
  /** The channel to show. */
  readonly channel: ChatChannelView
  /** The member's list, for the details panel's directory. */
  readonly list: ChatChannelList
  /** Replace the channel in the page's list after a group edit. */
  readonly onChannelChanged: (channel: ChatChannelView) => void
  /** Reload the conversation list after a group was left or deleted. */
  readonly onListChanged: () => void
  /** Report the live agent states of this conversation to the page's list. */
  readonly onStates: (states: Readonly<Record<string, AgentAvatarState>>) => void
  /** Render with the live agent states derived from Session status. Absent where Session status is unavailable. */
  readonly renderStates?: ((
    runs: readonly ChatRunTarget[], render: (states: Readonly<Record<string, AgentAvatarState>>) => ReactNode,
  ) => ReactNode) | undefined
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
  /** Open a new work Session with an unsent draft quoting this conversation. */
  readonly startWorkSession?: ((context: ChatWorkReference) => void) | undefined
  readonly openSession?: ((sessionId: string) => void) | undefined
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
  /** Open another conversation, such as the direct message with an agent that waits for a decision. */
  readonly onOpenChannel?: ((channelId: string) => void) | undefined
  /** Source of the current step shown beside each working agent. Absent where agent activity is not mounted. */
  readonly activity?: ChatActivityPort | undefined
  /** Milliseconds between reads of `activity` while an agent works. */
  readonly agentStepPollMs: number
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
  channel, list, onChannelChanged, onListChanged, onStates, renderStates, viewerId, port, t, onBack, refresh, membersOpen, onMembers,
  draft, draftItems,
  onDraftItems, openReference, replyTo,
  onReply, onDraft, deliveries, onDeliveries, onDismiss, onChannelRead, accessSignal, longListThreshold, renderRun, renderApproval,
  agentStepPollMs, startWorkSession, openSession, onOpenChannel, activity,
}: ThreadProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [pickingReference, setPickingReference] = useState(false)
  const [draftProblem, setDraftProblem] = useState<Notice>()
  const [openedRun, setOpenedRun] = useState<ChatRunTarget>()
  const [route, setRoute] = useState<string>()
  const [repliesOf, setRepliesOf] = useState<string>()
  const log = useRef<HTMLDivElement>(null)
  const latest = useRef<HTMLDivElement>(null)
  const acknowledged = useRef<string>()
  const composer = useRef<HTMLDivElement>(null)
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
  const [preparing, setPreparing] = useState(false)
  const [workProblem, setWorkProblem] = useState<Notice>()
  const work = useRef<AbortController>()
  useEffect(() => () => { work.current?.abort() }, [])
  const [stopNotice, setStopNotice] = useState<Notice>()
  const stop = useCallback((resident?: ChatMemberView): void => {
    setStopNotice(undefined)
    const request = { channelId: channel.id, ...(resident === undefined ? {} : { residentId: resident.id }) }
    void port.stopAgents(request, accessSignal).then((result) => {
      if (accessSignal?.aborted === true) return
      if (!result.ok) setStopNotice(failureNotice(result.error))
      else setStopNotice({ key: result.value.stopped.length === 0 ? 'stop.none' : 'stop.done', params: { count: String(result.value.stopped.length) } })
      reload()
    }, () => { if (accessSignal?.aborted !== true) setStopNotice({ key: 'error.generic' }) })
  }, [port, channel.id, accessSignal, reload])
  const stopHandoff = useCallback((threadId: string): void => {
    setStopNotice(undefined)
    void port.stopHandoff({ channelId: channel.id, threadId }, accessSignal).then((result) => {
      if (accessSignal?.aborted === true) return
      if (!result.ok) setStopNotice(failureNotice(result.error))
      reload()
    }, () => { if (accessSignal?.aborted !== true) setStopNotice({ key: 'error.generic' }) })
  }, [port, channel.id, accessSignal, reload])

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
        ...(route === undefined ? {} : { route: [route] }),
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
      setRoute(undefined)
      reload()
      return undefined
    } catch {
      return { key: 'error.generic' }
    }
  }, [port, channel.id, reload, draftItems, onDraftItems, onDeliveries, onDraft, replyTo, onReply, accessSignal, route])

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

  const startWork = startWorkSession === undefined ? undefined : (messageId?: string): void => {
    if (work.current !== undefined) return
    const controller = new AbortController()
    work.current = controller
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    setPreparing(true)
    setWorkProblem(undefined)
    void port.workContext({ channelId: channel.id, ...(messageId === undefined ? {} : { messageId }) }, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) {
        startWorkSession({
          prompt: result.value.prompt,
          label: t(messageId === undefined ? 'work.contextConversation' : 'work.contextMessage', { name: channel.name }),
          onSession: (sessionId) => {
            void port.linkSession({ channelId: channel.id, sessionId }, accessSignal).then((linked) => {
              if (accessSignal?.aborted === true) return
              if (linked.ok) reload()
              else setWorkProblem(failureNotice(linked.error))
            }, () => { if (accessSignal?.aborted !== true) setWorkProblem({ key: 'error.generic' }) })
          },
        })
      }
      else setWorkProblem(failureNotice(result.error))
    }, () => {
      if (!signal.aborted) setWorkProblem({ key: 'error.generic' })
    }).finally(() => {
      work.current = undefined
      if (!signal.aborted) setPreparing(false)
    })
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
  const channelLabel = channel.kind === 'dm' ? channel.name : `#${channel.name}`
  const activeRuns: ChatRunTarget[] = timeline.toReversed().flatMap(message =>
    (message.runs ?? []).filter(run => run.canApprove).map(run => ({ channelId: channel.id, messageId: message.id, run })))
  const channelComposer = <>
    {replyTo && <div className={css.replyPreview}>
      <div>
        <strong>{t('message.replyTo', { name: replyTo.author.name })}</strong>
        <p>{mentionRuns(replyTo.content, channel.members).map(run => run.text).join('')}</p>
      </div>
      <Button variant="ghost" size="sm" className={css.iconButton} title={t('message.replyCancel')}
        aria-label={t('message.replyCancel')} onClick={() => { onReply(() => undefined) }} icon={<IconCloseOutlineRegular size={16} />} />
    </div>}
    <Composer residents={residents} mentions={channel.kind !== 'dm'} t={t} draft={draft}
      {...(channel.group === undefined || channel.readOnly ? {} : { route: {
        options: residents, value: route, onChange: setRoute,
        autoLabel: residents.find(member => member.id === channel.group?.leadId)?.name ?? '',
      } })}
      placeholder={t('composer.channelPlaceholder', { name: channelLabel })}
      onDraft={(text) => { onDraft(() => text) }} onSend={send}
      add={{ items: draftItems, onFiles: selectFiles, onReference: () => { setPickingReference(true) },
        onRemove: (id) => { setDraftProblem(undefined); onDraftItems(items => items.filter(item => item.id !== id)) },
        problem: draftProblem }} />
  </>
  const allRuns: ChatRunTarget[] = timeline.toReversed().flatMap(message =>
    (message.runs ?? []).map(run => ({ channelId: channel.id, messageId: message.id, run })))
  const linked = new Map<string, LinkedSession>()
  for (const target of allRuns) {
    if (!linked.has(target.run.sessionId)) linked.set(target.run.sessionId, { run: target.run, messageId: target.messageId })
  }
  const handoffs = load.status === 'ready' ? load.timeline.handoffs : []
  const attention = load.status === 'ready' ? load.timeline.attention : []
  const sessionLinks = load.status === 'ready' ? load.timeline.sessions : []
  // A linked Session has no resident; its state is published under a `session:` key through the same status slot.
  const linkRuns: ChatRunTarget[] = sessionLinks.map(link => ({
    channelId: channel.id, messageId: '',
    run: { sessionId: link.sessionId, resident: { kind: 'agent', id: sessionStateKey(link.sessionId), name: link.by.name }, canApprove: false },
  }))
  const view = (states: Readonly<Record<string, AgentAvatarState>>): ReactNode => {
    const working = residents.filter(member => states[member.id] === 'thinking' || states[member.id] === 'working')
    const lead = channel.group === undefined ? undefined : residents.find(member => member.id === channel.group?.leadId)
    const face = channel.kind === 'dm' ? channel.members.find(member => member.id !== viewerId) : lead
    const faceState = face === undefined ? 'idle' : states[face.id] ?? 'idle'
    return (
      <div className={css.threadFrame} data-details={membersOpen ? 'open' : undefined}>
        <StatesSync states={states} onStates={onStates} />
        <section className={css.thread} aria-label={channel.name}>
          <header className={css.threadHead}>
            <Button variant="ghost" size="sm" className={css.back} onClick={onBack} icon={<IconChevronLeftOutlineRegular size={16} />}>
              {t('thread.back')}
            </Button>
            {face !== undefined && <ChatAvatar member={face} size={40} live state={faceState} stateLabel={t(`state.${faceState}`)} />}
            <div className={css.threadIdentity}>
              <h2 className={css.threadTitle}>{channel.kind === 'channel' && <span aria-hidden="true">#</span>}{channel.name}</h2>
              <p className={css.channelTopic}>{channel.group?.outcome ?? channel.topic ?? t('thread.noTopic')}</p>
            </div>
            {working.length > 0 && <Button variant="outline" size="sm" onClick={() => { stop() }}>{t('stop.all')}</Button>}
            {startWork !== undefined && <Button variant="outline" size="sm" className={css.startWork} disabled={preparing}
              onClick={() => { startWork() }}>{t('work.start')}</Button>}
            <Tooltip label={t(membersOpen ? 'details.hide' : 'details.show')}>
              <Button variant="ghost" size="sm" className={css.memberToggle}
                aria-label={t('channel.members', { count: channel.members.length })} aria-expanded={membersOpen}
                aria-controls="space-chat-members" onClick={onMembers}>
                <IconInfoOutlineRegular size={16} />
                <span className={css.memberCount}>{t('channel.members', { count: channel.members.length })}</span>
              </Button>
            </Tooltip>
          </header>
          {sessionLinks.length > 0 && <ul className={css.sessionChips} aria-label={t('details.sessions')}>
            {sessionLinks.map(link => <li key={link.sessionId}>
              <SessionChip link={link} state={states[sessionStateKey(link.sessionId)] ?? 'idle'} t={t} onOpen={openSession} />
            </li>)}
          </ul>}
          <Handoffs handoffs={handoffs} t={t} onStop={stopHandoff} />
          {attention.length > 0 && <ul className={css.attention} role="status" aria-label={t('attention.label')}>
            {attention.map(item => <li key={item.inboxItemId}>
              <ChatAvatar member={item.agent} size={20} />
              <span>{t('attention.waiting', { name: item.agent.name, title: item.title })}</span>
              {item.directChannelId !== undefined && onOpenChannel !== undefined && <Button variant="outline" size="sm"
                onClick={() => { onOpenChannel(item.directChannelId as string) }}>{t('attention.open', { name: item.agent.name })}</Button>}
            </li>)}
          </ul>}
          {stopNotice === undefined ? null : (
            <div className={css.notice}>
              <p className={stopNotice.key.startsWith('stop.') ? css.result : css.problem} role="status">{t(stopNotice.key, stopNotice.params)}</p>
            </div>
          )}
          {workProblem === undefined ? null : (
            <div className={css.notice}>
              <p className={css.problem} role="alert">{t(workProblem.key, workProblem.params)}</p>
            </div>
          )}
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
                          <time dateTime={date.toISOString()}>{new Intl.DateTimeFormat(t('locale.tag'), { weekday: 'long', month: 'long', day: 'numeric' }).format(date)}</time>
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
                          replyCount={repliesTo(timeline, message.id).length}
                          onOpenReplies={() => { setRepliesOf(message.id) }}
                          openReference={openReference}
                          accessSignal={accessSignal}
                          onStartWork={startWork === undefined ? undefined : () => { startWork(message.id) }}
                          onReply={() => {
                            onReply(() => message)
                            composer.current?.querySelector('textarea')?.focus()
                          }}
                          onDismissDeliveries={() => { onDismiss(message.id) }}
                          nativeRuns={renderRun === undefined ? undefined : message.runs?.map((run) => {
                            const target = { channelId: channel.id, messageId: message.id, run }
                            return <ChannelRun key={run.sessionId} run={run} message={message} channel={channel} port={port} t={t}
                              onChanged={reload} onOpen={() => { setOpenedRun(target) }} accessSignal={accessSignal}>
                              {renderRun({ ...target, region: 'transcript' })}
                            </ChannelRun>
                          })}
                        />
                      </Fragment>
                    })}
                  </ol>
                )}
                {working.length > 0 && <AgentSteps activity={activity} intervalMs={agentStepPollMs}
                  residentIds={working.map(member => member.id)}>
                  {steps => <ul className={css.typing} role="status">
                    {working.map((member) => {
                      const state = states[member.id] === 'thinking' ? 'thinking' : 'working'
                      const step = steps.get(member.id)
                      const on = workingOn(timeline, member.id)
                      return <li key={member.id}>
                        <ChatAvatar member={member} size={20} state={state} stateLabel={t(`state.${state}`)} />
                        <span>{t('typing.one', { name: member.name, state: t(`state.${state}`) })}</span>
                        {step !== undefined ? <span className={css.workingOn}>{t('typing.step', { title: step })}</span>
                          : on !== undefined && <span className={css.workingOn}>
                            {t('typing.on', { text: mentionRuns(on.content, channel.members).map(run => run.text).join('').slice(0, 60) })}
                          </span>}
                        <Button variant="ghost" size="sm" aria-label={t('details.stopAgent', { name: member.name })} onClick={() => { stop(member) }}>{t('action.stop')}</Button>
                      </li>
                    })}
                  </ul>}
                </AgentSteps>}
                {throughMessageId !== undefined && <div ref={latest} className={css.readMarker} aria-hidden="true" />}
              </div>
            </>
          ) : null}
          <div className={css.composerArea} ref={composer}>
            {activeRuns.length === 0 ? channelComposer : renderApproval?.(activeRuns, channelComposer) ?? channelComposer}
          </div>
          {pickingReference && <ReferencePicker channelId={channel.id} port={port} t={t} accessSignal={accessSignal}
            onClose={() => { setPickingReference(false) }} onPick={selectReference} />}
          {repliesOf !== undefined && displayed.get(repliesOf) !== undefined && <Sheet open
            title={t('replies.title', { name: displayed.get(repliesOf)?.author.name ?? '' })} closeLabel={t('replies.close')}
            onClose={() => { setRepliesOf(undefined) }}>
            <RepliesPanel root={displayed.get(repliesOf) as ChatMessageView} replies={repliesTo(timeline, repliesOf)}
              members={channel.members} generatedAt={load.status === 'ready' ? load.timeline.generatedAt : 0} t={t}
              onReply={channel.readOnly ? undefined : () => {
                onReply(() => displayed.get(repliesOf))
                setRepliesOf(undefined)
                composer.current?.querySelector('textarea')?.focus()
              }} />
          </Sheet>}
          {openedRun !== undefined && renderRun !== undefined && <Sheet open
            title={t('run.title', { name: openedRun.run.resident.name })} closeLabel={t('run.close')}
            onClose={() => { setOpenedRun(undefined) }} contentClassName={css.runSheet ?? ''}>
            {renderRun({ ...openedRun, region: 'full' })}
          </Sheet>}
        </section>
        {membersOpen && <Details channel={channel} messages={timeline} list={list} viewerId={viewerId}
          onListChanged={onListChanged} states={states}
          sessions={[...linked.values()]} links={sessionLinks}
          port={port} t={t}
          onOpenLink={openSession}
          accessSignal={accessSignal} onClose={onMembers} onChanged={onChannelChanged} onStop={stop}
          onOpenSession={(session) => { setOpenedRun({ channelId: channel.id, messageId: session.messageId, run: session.run }) }} />}
      </div>
    )
  }
  return renderStates === undefined ? view({}) : renderStates([...allRuns, ...linkRuns], view)
}

/** Publish the conversation's agent states to the page, once per change. */
function StatesSync({ states, onStates }: {
  readonly states: Readonly<Record<string, AgentAvatarState>>
  readonly onStates: (states: Readonly<Record<string, AgentAvatarState>>) => void
}): ReactNode {
  const key = Object.entries(states).map(([id, state]) => `${id}=${state}`).sort().join('|')
  useEffect(() => { onStates(states) }, [key])
  return null
}

/** The replies to one message: the original, then each reply with its author and time. */
function RepliesPanel({ root, replies, members, generatedAt, t, onReply }: {
  readonly root: ChatMessageView
  readonly replies: readonly ChatMessageView[]
  readonly members: readonly ChatMemberView[]
  readonly generatedAt: number
  readonly t: SpaceChatTranslate
  readonly onReply: (() => void) | undefined
}): ReactNode {
  const row = (message: ChatMessageView): ReactNode => <li key={message.id} className={css.replyRow}>
    <ChatAvatar member={message.author} size={24} />
    <div>
      <strong>{message.author.name}</strong>{' '}
      <time dateTime={new Date(message.createdAt).toISOString()}>{formatTime(message.createdAt, generatedAt, t('locale.tag'))}</time>
      <p>{message.deleted === undefined ? mentionRuns(message.content, members).map(run => run.text).join('') : t('message.deleted')}</p>
    </div>
  </li>
  return <div className={css.replies}>
    <ol>{[root, ...replies].map(row)}</ol>
    {replies.length === 0 && <p className={css.hint}>{t('replies.none')}</p>}
    {onReply !== undefined && <Button variant="outline" size="sm" onClick={onReply}>{t('message.reply')}</Button>}
  </div>
}
