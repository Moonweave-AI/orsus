import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { Button, EmptyState, type AgentAvatarState } from '@moonweaveai/dsh-client-ui-primitives'
import { resolveLongListThreshold } from './navigation.ts'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import { ConversationList, sectionRows } from './ConversationList.tsx'
import { NewMessage } from './NewMessage.tsx'
import { SearchDialog } from './SearchDialog.tsx'
import type { ChatRunTarget } from './NativeRun.tsx'
import { Thread, type ChatDraftItem } from './Thread.tsx'
import type { ChatActivityPort } from './AgentSteps.tsx'
import { ChatSkeleton } from './ChatPlaceholders.tsx'
import type {
  ChatChannelList, ChatChannelView, ChatDeliveryView, ChatMemberView, ChatMessageView,
} from './types.ts'
import css from './SpaceChat.module.css'

/** A quoted conversation for a work Session draft. */
export interface ChatWorkReference {
  /** The Host's model-facing frame, sent unchanged. */
  readonly prompt: string
  /** Called with the new Session's id once the Client has opened it, so the conversation can link it. */
  readonly onSession?: ((sessionId: string) => void) | undefined
  /** Localized text of the composer chip that stands for the frame. */
  readonly label: string
}

/** A pending request, from the command palette, to open the New message sheet. */
export interface NewMessageRequests {
  /** Set by the command; cleared by the page that opens the sheet. */
  pending: boolean
  /** Dispatches `new` each time the command runs. */
  readonly events: EventTarget
}

/** Port supplied by the registration owner. */
export interface SpaceChatInjected {
  /** The `chatPage` Remote namespace. */
  readonly port: SpaceChatPort
  /** Verified member access in a Space-aware Client. */
  readonly memberAccess?: Context['uiSpaceMemberAccess'] | undefined
  /** Space directory and the Space home, which tell a missing Space apart from a missing sign-in. */
  readonly spaces?: Context['uiSpaceMembers'] | undefined
  readonly setupSpace?: (() => void) | undefined
  /** Open a canonical link with the current member's source permissions. */
  readonly openReference?: Context['uiSpaceOpenReference'] | undefined
  /** Invalidate the independently mounted sidebar badge after a confirmed receipt. */
  readonly onRead?: (() => void) | undefined
  /** Requests to open the New message sheet. */
  readonly newMessage?: NewMessageRequests | undefined
  /** Open a new work Session whose unsent draft holds this quotation. Absent where the Client cannot open one. */
  readonly startWorkSession?: ((context: ChatWorkReference) => void) | undefined
  /** Open a Session in the main view; absent where the Client cannot. */
  readonly openSession?: ((sessionId: string) => void) | undefined
  /** Agent activity projection behind the working line. Absent where `residentProfile` is not mounted. */
  readonly activity?: ChatActivityPort | undefined
}

/** Props of the chat page: the injected port and translator. */
export interface SpaceChatProps extends SpaceChatInjected, Partial<PropsRenderSlots<'spaceChat.run' | 'spaceChat.approval' | 'spaceChat.states'>> {
  /** Translate in the chat namespace. */
  readonly t: SpaceChatTranslate
  /** Messages above which off-screen messages skip layout. Positive integer; defaults to 100. */
  readonly longListThreshold?: number
}

/** Delivery results of one posted message, kept by the page so they outlive the thread. */
interface KeptDeliveries {
  readonly channelId: string
  readonly deliveries: readonly ChatDeliveryView[]
}

/** The list with one conversation's unread count replaced. */
function withUnread(list: ChatChannelList, channelId: string, unreadCount: number): ChatChannelList {
  return { ...list, channels: list.channels.map(channel => channel.id === channelId ? { ...channel, unreadCount } : channel) }
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly notice: Notice; readonly refreshing: boolean }
  | { readonly status: 'ready'; readonly list: ChatChannelList; readonly refreshing: boolean; readonly failure?: Notice }

/**
 * List the member's channels and direct messages on one page and show the selected conversation's thread.
 * Where the viewport is narrow only one of the two
 * is visible and Back returns to the list. The first load centers a spinner; a later failure keeps the channels.
 * @param props - the Remote port and translator.
 * @returns the page, a centered spinner, or a failure with Retry.
 */
export function SpaceChat(props: SpaceChatProps): ReactNode {
  return props.memberAccess === undefined
    ? <ChatPanel {...props} />
    : <AuthorizedChatPanel {...props} memberAccess={props.memberAccess} />
}

function AuthorizedChatPanel(props: SpaceChatProps & { readonly memberAccess: Context['uiSpaceMemberAccess'] }) {
  const { memberAccess, spaces, setupSpace, t } = props
  const subscribeAccess = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
  const { revision, signal } = useSyncExternalStore(subscribeAccess, () => memberAccess.getSnapshot())
  const subscribeSpaces = useCallback((listener: () => void) => spaces?.subscribe(listener) ?? (() => {}), [spaces])
  const missingSpace = useSyncExternalStore(subscribeSpaces, () => {
    const directory = spaces?.getSnapshot()
    return directory !== undefined && directory.spaceId === null && directory.status !== 'loading'
  })
  const blocked = signal === undefined || signal.aborted
  // Read the Spaces once, so a Space that exists is not reported missing.
  useEffect(() => { if (blocked) void spaces?.refresh() }, [blocked, spaces])
  if (blocked) {
    if (missingSpace && setupSpace !== undefined) {
      return <EmptyState illustration="people" title={t('space.none')} body={t('space.noneBody')}
        primary={<Button variant="accent" onClick={setupSpace}>{t('space.setup')}</Button>} />
    }
    return <p className={css.notice} role="status">{t('error.unauthenticated')}</p>
  }
  return <ChatPanel {...props} accessSignal={signal} key={revision} />
}

function ChatPanel({
  port, t, longListThreshold, renderSlot, onRead, openReference, startWorkSession, openSession, activity, accessSignal, newMessage,
}: SpaceChatProps & {
  readonly accessSignal?: AbortSignal
}): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [cursor, setCursor] = useState<string>()
  const channelButtons = useRef(new Map<string, HTMLButtonElement>())
  const [searching, setSearching] = useState(false)
  const [states, setStates] = useState<Readonly<Record<string, AgentAvatarState>>>({})
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [selectedId, setSelectedId] = useState<string>()
  const [creating, setCreating] = useState(false)
  const [membersOpen, setMembersOpen] = useState(false)
  const [pane, setPane] = useState<'list' | 'thread'>('list')
  const [replies, setReplies] = useState<Readonly<Record<string, ChatMessageView | undefined>>>({})
  const [draftItems, setDraftItems] = useState<Readonly<Record<string, readonly ChatDraftItem[]>>>({})
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({})
  const [kept, setKept] = useState<Readonly<Record<string, KeptDeliveries>>>({})
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
  const [openProblem, setOpenProblem] = useState<Notice>()
  const openingDirect = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (newMessage === undefined) return
    const open = (): void => {
      if (!newMessage.pending) return
      newMessage.pending = false
      setCreating(true)
    }
    open()
    newMessage.events.addEventListener('new', open)
    return () => { newMessage.events.removeEventListener('new', open) }
  }, [newMessage])
  const keep = useCallback((channelId: string, messageId: string, deliveries: readonly ChatDeliveryView[]) => {
    setKept(current => ({ ...current, [messageId]: { channelId, deliveries } }))
  }, [])
  const recordRead = useCallback((channelId: string, unreadCount: number) => {
    /* v8 ignore next -- A thread is open only while the list is loaded. */
    setLoad(current => current.status === 'ready' ? { ...current, list: withUnread(current.list, channelId, unreadCount) } : current)
    onRead?.()
  }, [onRead])
  const dismiss = useCallback((messageId: string) => {
    setKept(({ [messageId]: _dismissed, ...rest }) => rest)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    setLoad((current) => {
      if (current.status === 'ready') return { ...current, refreshing: true }
      if (current.status === 'failed') return { ...current, refreshing: true }
      return current
    })
    const fail = (notice: Notice): void => {
      setLoad(current => current.status === 'ready'
        ? { status: 'ready', list: current.list, refreshing: false, failure: notice }
        : { status: 'failed', notice, refreshing: false })
    }
    void port.listChannels(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setLoad({ status: 'ready', list: result.value, refreshing: false })
      else fail(failureNotice(result.error))
    }, () => {
      if (signal.aborted) return
      fail({ key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, attempt, accessSignal])

  if (load.status === 'loading') {
    return (
      <div className={css.page}>
        <div className={`${css.center} ${css.inset}`} role="status" aria-label={t('page.loading')}><ChatSkeleton /></div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.page}>
        <div className={`${css.center} ${css.inset}`}>
          <p className={css.problem} role="alert">{t(load.notice.key, load.notice.params)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
        </div>
      </article>
    )
  }
  const { list } = load
  const first = sectionRows(list)
  const firstVisible = [...first.needs, ...first.pinned, ...first.groups, ...first.channels, ...first.direct]
    .find(row => row.channel !== undefined)
  const selected = list.channels.find(channel => channel.id === selectedId) ?? firstVisible?.channel ?? list.channels[0]
  const keptFor = (channelId: string): Readonly<Record<string, readonly ChatDeliveryView[]>> => Object.fromEntries(
    Object.entries(kept).filter(([, entry]) => entry.channelId === channelId).map(([messageId, entry]) => [messageId, entry.deliveries]),
  )
  const failedIn = (channelId: string): boolean => Object.values(keptFor(channelId)).some(rows => rows.some(row => row.status === 'failed'))
  const show = (channelId: string): void => {
    setSelectedId(channelId)
    setCursor(channelId)
    setMembersOpen(false)
    setPane('thread')
  }
  const updateList = (change: (current: ChatChannelList) => ChatChannelList): void => {
    /* v8 ignore next -- Only a loaded list offers conversations to open or create. */
    setLoad(current => current.status === 'ready' ? { ...current, list: change(current.list) } : current)
  }
  const addChannel = (channel: ChatChannelView): void => {
    updateList(current => ({ ...current, channels: [...current.channels.filter(entry => entry.id !== channel.id), channel] }))
    show(channel.id)
  }
  const replaceChannel = (channel: ChatChannelView): void => {
    updateList(current => ({ ...current, channels: current.channels.map(entry => entry.id === channel.id ? channel : entry) }))
  }
  const openDirect = (member: ChatMemberView): void => {
    if (openingDirect.current) return
    openingDirect.current = true
    setOpenProblem(undefined)
    const request = { peerKind: member.kind, peerId: member.id }
    void port.openDirect(request, accessSignal).then((result) => {
      if (!mounted.current || accessSignal?.aborted === true) return
      if (!result.ok) {
        setOpenProblem(failureNotice(result.error))
        return
      }
      const channel = result.value
      updateList(current => ({
        ...current, contacts: current.contacts.map(contact => contact.member.kind === member.kind && contact.member.id === member.id
          ? { ...contact, channelId: channel.id } : contact),
      }))
      setCreating(false)
      addChannel(channel)
    }, () => {
      if (mounted.current && accessSignal?.aborted !== true) setOpenProblem({ key: 'error.generic' })
    }).finally(() => { openingDirect.current = false })
  }
  const setPreference = (
    before: ChatChannelView, patch: { readonly pinned?: boolean; readonly hidden?: boolean; readonly muted?: boolean },
  ): void => {
    replaceChannel({ ...before, ...patch })
    void port.setPreference({ channelId: before.id, ...patch }, accessSignal).then((result) => {
      if (!mounted.current || accessSignal?.aborted === true || result.ok) return
      replaceChannel(before)
      setOpenProblem(failureNotice(result.error))
    }, () => {
      if (!mounted.current || accessSignal?.aborted === true) return
      replaceChannel(before)
      setOpenProblem({ key: 'error.generic' })
    })
  }
  const openForSearch = (channelId: string): void => {
    setSearching(false)
    show(channelId)
  }
  const elsewhere = list.channels.filter(channel => channel.id !== selected?.id && failedIn(channel.id))
  return (
    <article className={css.page} data-pane={pane} data-members={membersOpen ? 'open' : undefined} aria-labelledby="space-chat-title"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
          event.preventDefault()
          setSearching(true)
        }
      }}>
      <h1 id="space-chat-title" className={css.accessibleTitle}>{t('panel')}</h1>
      {creating && <NewMessage list={list} port={port} t={t} onClose={() => { setCreating(false) }}
        onOpenDirect={openDirect} onCreated={(channel) => { addChannel(channel); setCreating(false) }} />}
      {searching && <SearchDialog channels={list.channels} current={selected} port={port} t={t} accessSignal={accessSignal}
        onOpen={openForSearch} onClose={() => { setSearching(false) }} />}
      {openProblem === undefined ? null : (
        <div className={css.notice}>
          <p className={css.problem} role="alert">{t(openProblem.key, openProblem.params)}</p>
        </div>
      )}
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.problem} role="alert">{t(load.failure.key, load.failure.params)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
        </div>
      )}
      {elsewhere.map(channel => (
        <div key={channel.id} className={css.notice}>
          <p className={css.problem} role="alert">{t('notice.deliveryFailed', { name: channel.name })}</p>
          <Button variant="outline" size="sm" onClick={() => { setSelectedId(channel.id); setPane('thread') }}>
            {t('notice.view', { name: channel.name })}
          </Button>
        </div>
      ))}
      <div className={css.layout}>
        <ConversationList list={list} selectedId={selected?.id} cursor={cursor} buttons={channelButtons.current} t={t}
          states={selected === undefined ? {} : states}
          failedIds={new Set(list.channels.filter(channel => failedIn(channel.id)).map(channel => channel.id))}
          busy={load.refreshing} onRefresh={reload} onNew={() => { setCreating(true) }} onSearch={() => { setSearching(true) }}
          onOpen={show} onOpenContact={(contact) => { openDirect(contact.member) }} onPreference={setPreference} onCursor={setCursor}
          onRestore={(channelId) => {
            void port.restoreGroup({ channelId }, accessSignal).then((result) => {
              if (!mounted.current || accessSignal?.aborted === true) return
              if (result.ok) reload()
              else setOpenProblem(failureNotice(result.error))
            }, () => { if (mounted.current && accessSignal?.aborted !== true) setOpenProblem({ key: 'error.generic' }) })
          }} />
        {selected === undefined && <div className={css.threadPane}>
          <div className={css.emptyState}>
            <EmptyState illustration="people" compact title={t('list.emptyTitle')} body={t('list.emptyBody')}
              primary={<Button variant="primary" size="sm" onClick={() => { setCreating(true) }}>{t('list.new')}</Button>} />
          </div>
        </div>}
        {selected !== undefined && <div className={css.threadPane}>
          <Thread
            key={selected.id}
            channel={selected}
            list={list}
            viewerId={list.viewerId}
            port={port}
            t={t}
            onBack={() => {
              setPane('list')
              requestAnimationFrame(() => channelButtons.current.get(selected.id)?.focus())
            }}
            refresh={attempt}
            membersOpen={membersOpen}
            onMembers={() => { setMembersOpen(open => !open) }}
            onChannelChanged={replaceChannel}
            onListChanged={reload}
            onStates={setStates}
            draft={drafts[selected.id] ?? ''}
            draftItems={draftItems[selected.id] ?? []}
            onDraftItems={(update) => {
              setDraftItems(current => ({ ...current, [selected.id]: update(current[selected.id] ?? []) }))
            }}
            openReference={openReference}
            startWorkSession={startWorkSession}
            openSession={openSession}
            activity={activity}
            agentStepPollMs={list.agentStepPollMs}
            onOpenChannel={openForSearch}
            replyTo={replies[selected.id]}
            onReply={(update) => { setReplies(current => ({ ...current, [selected.id]: update(current[selected.id]) })) }}
            onDraft={(update) => { setDrafts(current => ({ ...current, [selected.id]: update(current[selected.id] ?? '') })) }}
            deliveries={keptFor(selected.id)}
            onDeliveries={(messageId, rows) => { keep(selected.id, messageId, rows) }}
            onDismiss={dismiss}
            onChannelRead={recordRead}
            accessSignal={accessSignal}
            longListThreshold={threshold}
            renderStates={renderSlot === undefined ? undefined : (runs: readonly ChatRunTarget[], render) =>
              renderSlot('spaceChat.states', { runs, render }, { fallback: render({}) })}
            renderRun={renderSlot === undefined ? undefined : run => renderSlot('spaceChat.run', run)}
            renderApproval={renderSlot === undefined ? undefined : (runs, composerFallback) =>
              renderSlot('spaceChat.approval', { runs, composerFallback, renderRun: run => renderSlot('spaceChat.run', run) },
                { fallback: composerFallback })}
          />
        </div>}
      </div>
    </article>
  )
}
