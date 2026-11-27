import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { Button, EmptyState, IconCloseOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, Tag, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { channelTarget, resolveLongListThreshold } from './navigation.ts'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import { CreateChannel } from './CreateChannel.tsx'
import { Thread, type ChatDraftItem } from './Thread.tsx'
import { ChatAvatar, ChatSkeleton } from './ChatPlaceholders.tsx'
import type {
  ChatChannelList, ChatChannelView, ChatContactView, ChatDeliveryView, ChatMemberView, ChatMessageView,
} from './types.ts'
import css from './SpaceChat.module.css'

/** A quoted conversation for a work Session draft. */
export interface ChatWorkReference {
  /** The Host's model-facing frame, sent unchanged. */
  readonly prompt: string
  /** Localized text of the composer chip that stands for the frame. */
  readonly label: string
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
  /** Open a new work Session whose unsent draft holds this quotation. Absent where the Client cannot open one. */
  readonly startWorkSession?: ((context: ChatWorkReference) => void) | undefined
}

/** Props of the chat page: the injected port and translator. */
export interface SpaceChatProps extends SpaceChatInjected, Partial<PropsRenderSlots<'spaceChat.run' | 'spaceChat.approval'>> {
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

/** One focusable row of the conversation list: a stored conversation, or a contact with none yet. */
type Row =
  | { readonly key: string; readonly channel: ChatChannelView; readonly peer?: ChatMemberView | undefined }
  | { readonly key: string; readonly channel?: undefined; readonly contact: ChatContactView }

/**
 * The Direct messages rows: every contact in Host order, then conversations no contact points to, which are earlier
 * duplicates or conversations with someone who left the Space.
 * @param list - the Host's channel list.
 * @returns one row per contact and per remaining direct message.
 */
function directRows(list: ChatChannelList): readonly Row[] {
  const peerOf = (channel: ChatChannelView): ChatMemberView | undefined =>
    channel.members.find(member => member.id !== list.viewerId)
  const listed = new Set<string>()
  const contacts = list.contacts.map((contact): Row => {
    const channel = list.channels.find(entry => entry.id === contact.channelId)
    if (channel === undefined) return { key: `contact:${contact.member.kind}:${contact.member.id}`, contact }
    listed.add(channel.id)
    return { key: channel.id, channel, peer: contact.member }
  })
  const rest = list.channels.filter(channel => channel.kind === 'dm' && !listed.has(channel.id))
  return [...contacts, ...rest.map((channel): Row => ({ key: channel.id, channel, peer: peerOf(channel) }))]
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
  port, t, longListThreshold, renderSlot, onRead, openReference, startWorkSession, accessSignal,
}: SpaceChatProps & {
  readonly accessSignal?: AbortSignal
}): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [cursor, setCursor] = useState<string>()
  const channelButtons = useRef(new Map<string, HTMLButtonElement>())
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
  const keep = useCallback((channelId: string, messageId: string, deliveries: readonly ChatDeliveryView[]) => {
    setKept(current => ({ ...current, [messageId]: { channelId, deliveries } }))
  }, [])
  const recordRead = useCallback((channelId: string, unreadCount: number) => {
    setLoad(current => current.status === 'ready' ? {
      ...current,
      list: {
        ...current.list,
        channels: current.list.channels.map(channel => channel.id === channelId ? { ...channel, unreadCount } : channel),
      },
    } : current)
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
  const groups: readonly { readonly label: string; readonly rows: readonly Row[] }[] = [
    {
      label: t('page.channels'),
      rows: list.channels.filter(channel => channel.kind === 'channel').map(channel => ({ key: channel.id, channel })),
    },
    { label: t('page.direct'), rows: directRows(list) },
  ]
  const ordered = groups.flatMap(group => group.rows)
  const selected = list.channels.find(channel => channel.id === selectedId) ?? list.channels[0]
  const keptFor = (channelId: string): Readonly<Record<string, readonly ChatDeliveryView[]>> => Object.fromEntries(
    Object.entries(kept).filter(([, entry]) => entry.channelId === channelId).map(([messageId, entry]) => [messageId, entry.deliveries]),
  )
  const failedIn = (channelId: string): boolean => Object.values(keptFor(channelId)).some(rows => rows.some(row => row.status === 'failed'))
  const tabbableId = (ordered.some(row => row.key === cursor) ? cursor : undefined) ?? selected?.id ?? ordered[0]?.key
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
  const openDirect = ({ member }: ChatContactView): void => {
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
      addChannel(channel)
    }, () => {
      if (mounted.current && accessSignal?.aborted !== true) setOpenProblem({ key: 'error.generic' })
    }).finally(() => { openingDirect.current = false })
  }
  const onChannelKeys = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = channelTarget(event.key, ordered.findIndex(row => row.key === tabbableId), ordered.length)
    const next = target === undefined ? undefined : ordered[target]
    if (next === undefined) return
    event.preventDefault()
    setCursor(next.key)
    channelButtons.current.get(next.key)?.focus()
  }
  const elsewhere = list.channels.filter(channel => channel.id !== selected?.id && failedIn(channel.id))
  return (
    <article className={css.page} data-pane={pane} data-members={membersOpen ? 'open' : undefined} aria-labelledby="space-chat-title">
      <h1 id="space-chat-title" className={css.accessibleTitle}>{t('panel')}</h1>
      {creating && <CreateChannel list={list} port={port} t={t} onClose={() => { setCreating(false) }}
        onCreated={(channel) => {
          addChannel(channel)
          setCreating(false)
        }} />}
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
        <nav className={css.channels} aria-label={t('page.channels')}>
          <ChannelListHeader t={t} onRefresh={reload} busy={load.refreshing} onCreate={() => { setCreating(true) }} />
          {selected === undefined && <p className={css.empty}>{t('page.empty')}</p>}
          {groups.filter(group => group.rows.length > 0).map(group => (
            <section key={group.label}>
              {group.label !== t('page.channels') && <h2>{group.label}</h2>}
              <ul className={css.channelList} onKeyDown={onChannelKeys}>
                {group.rows.map(row => <li key={row.key}>
                  {row.channel === undefined
                    ? <ContactRow rowKey={row.key} contact={row.contact} tabbable={row.key === tabbableId}
                      buttons={channelButtons.current} t={t} onOpen={() => { setCursor(row.key); openDirect(row.contact) }} />
                    : <ChannelRow channel={row.channel} peer={row.peer} current={row.channel.id === selected?.id}
                      tabbable={row.key === tabbableId} buttons={channelButtons.current} failed={failedIn(row.channel.id)}
                      t={t} onOpen={() => { show(row.key) }} />}
                </li>)}
              </ul>
            </section>
          ))}
        </nav>
        {selected === undefined && <div className={css.threadPane}>
          <div className={css.emptyState}>
            <EmptyState illustration="people" compact title={t('thread.pick')} body={t('thread.pickBody')} />
          </div>
        </div>}
        {selected !== undefined && <>
          <div className={css.threadPane}>
            <Thread
              key={selected.id}
              channel={selected}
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
              draft={drafts[selected.id] ?? ''}
              draftItems={draftItems[selected.id] ?? []}
              onDraftItems={(update) => {
                setDraftItems(current => ({ ...current, [selected.id]: update(current[selected.id] ?? []) }))
              }}
              openReference={openReference}
              startWorkSession={startWorkSession}
              replyTo={replies[selected.id]}
              onReply={(update) => { setReplies(current => ({ ...current, [selected.id]: update(current[selected.id]) })) }}
              onDraft={(update) => { setDrafts(current => ({ ...current, [selected.id]: update(current[selected.id] ?? '') })) }}
              deliveries={keptFor(selected.id)}
              onDeliveries={(messageId, rows) => { keep(selected.id, messageId, rows) }}
              onDismiss={dismiss}
              onChannelRead={recordRead}
              accessSignal={accessSignal}
              longListThreshold={threshold}
              renderRun={renderSlot === undefined ? undefined : run => renderSlot('spaceChat.run', run)}
              renderApproval={renderSlot === undefined ? undefined : (runs, composerFallback) =>
                renderSlot('spaceChat.approval', { runs, composerFallback, renderRun: run => renderSlot('spaceChat.run', run) },
                  { fallback: composerFallback })}
            />
          </div>
          <aside id="space-chat-members" className={css.members} aria-label={t('channel.members', { count: selected.members.length })}>
            <div className={css.membersHead}>
              <h2>{t('channel.members', { count: selected.members.length })}</h2>
              <Tooltip label={t('member.close')}>
                <Button size="sm" className={css.iconButton} aria-label={t('member.close')}
                  icon={<IconCloseOutlineRegular size={14} />} onClick={() => { setMembersOpen(false) }} />
              </Tooltip>
            </div>
            <ul>
              {selected.members.map(member => (
                <li key={member.id}>
                  <ChatAvatar member={member} />
                  <div>{member.name}<span className={css.memberRole}>{t(member.kind === 'agent' ? 'member.agent' : 'member.person')}</span></div>
                </li>
              ))}
            </ul>
          </aside>
        </>}
      </div>
    </article>
  )
}

function ChannelRow({
  channel, peer, current, tabbable, buttons, failed, t, onOpen,
}: {
  readonly channel: ChatChannelView
  readonly peer: ChatMemberView | undefined
  readonly current: boolean
  readonly tabbable: boolean
  readonly buttons: Map<string, HTMLButtonElement>
  readonly failed: boolean
  readonly t: SpaceChatTranslate
  readonly onOpen: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className={css.channel}
      aria-current={current ? 'true' : undefined}
      tabIndex={tabbable ? 0 : -1}
      ref={(node) => { if (node === null) buttons.delete(channel.id); else buttons.set(channel.id, node) }}
      aria-label={t('channel.open', { name: channel.name })}
      title={`${t(`channel.scope.${channel.scopeKind}`)} · ${t('channel.members', { count: channel.members.length })}${channel.unreadCount > 0
        ? ` · ${t('channel.unread', { count: channel.unreadCount })}` : ''}`}
      onClick={onOpen}
    >
      <span className={css.channelName}>
        {peer === undefined ? <span className={css.hash} aria-hidden="true">#</span> : <ChatAvatar member={peer} />}
        <span className={css.channelTitle}>{channel.name}</span>
        {peer?.kind === 'agent' && <Tag tone="outline">{t('member.agent')}</Tag>}
        {channel.unreadCount > 0 && <span className={css.unreadBadge} aria-label={t('channel.unread', { count: channel.unreadCount })}>
          {new Intl.NumberFormat().format(channel.unreadCount)}
        </span>}
        {failed && <span className={css.badge} aria-label={t('channel.deliveryBadge')}>!</span>}
      </span>
      <span className={css.channelMeta}>
        <span>{t(`channel.scope.${channel.scopeKind}`)}</span>
        <span>{t('channel.members', { count: String(channel.members.length) })}</span>
        {channel.projection ? <span>{t('channel.projection')}</span> : null}
        {failed && <span>{t('channel.deliveryBadge')}</span>}
      </span>
    </button>
  )
}

function ContactRow({
  rowKey, contact, tabbable, buttons, t, onOpen,
}: {
  readonly rowKey: string
  readonly contact: ChatContactView
  readonly tabbable: boolean
  readonly buttons: Map<string, HTMLButtonElement>
  readonly t: SpaceChatTranslate
  readonly onOpen: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className={css.channel}
      tabIndex={tabbable ? 0 : -1}
      ref={(node) => { if (node === null) buttons.delete(rowKey); else buttons.set(rowKey, node) }}
      aria-label={t('contact.open', { name: contact.member.name })}
      onClick={onOpen}
    >
      <span className={css.channelName}>
        <ChatAvatar member={contact.member} />
        <span className={css.channelTitle}>{contact.member.name}</span>
        {contact.member.kind === 'agent' && <Tag tone="outline">{t('member.agent')}</Tag>}
      </span>
    </button>
  )
}

function ChannelListHeader({
  t, onRefresh, onCreate, busy,
}: {
  readonly t: SpaceChatTranslate
  readonly onRefresh: () => void
  readonly onCreate: () => void
  readonly busy: boolean
}): ReactNode {
  return (
    <div className={css.channelListHead}>
      <h2>{t('page.channels')}</h2>
      <div className={css.headerActions}>
        <Tooltip label={t('page.refresh')} side="bottom">
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={onRefresh} disabled={busy}>
            <IconRefreshOutlineRegular size={14} />
          </Button>
        </Tooltip>
        <Tooltip label={t('create.title')} side="bottom">
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('create.title')} onClick={onCreate} disabled={busy}>
            <IconPlusOutlineRegular size={14} />
          </Button>
        </Tooltip>
      </div>
    </div>
  )
}
