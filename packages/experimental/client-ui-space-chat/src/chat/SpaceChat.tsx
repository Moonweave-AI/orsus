import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Button, IconNewChatOutlineRegular, IconRefreshOutlineRegular, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { channelTarget, resolveLongListThreshold } from './navigation.ts'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import { Thread } from './Thread.tsx'
import { ChatAvatar, ChatSkeleton } from './ChatPlaceholders.tsx'
import type { ChatChannelList, ChatChannelView, ChatDeliveryView, ChatMemberView, ChatMessageView } from './types.ts'
import css from './SpaceChat.module.css'

/** Port supplied by the registration owner. */
export interface SpaceChatInjected {
  /** The `chatPage` Remote namespace. */
  readonly port: SpaceChatPort
}

/** Props of the chat page: the injected port and translator. */
export interface SpaceChatProps extends SpaceChatInjected {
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

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly notice: Notice; readonly refreshing: boolean }
  | { readonly status: 'ready'; readonly list: ChatChannelList; readonly refreshing: boolean; readonly failure?: Notice }

/**
 * List the member's channels and show the selected channel's thread. Where the viewport is narrow only one of the two
 * is visible and Back returns to the list. The first load centers a spinner; a later failure keeps the channels.
 * @param props - the Remote port and translator.
 * @returns the page, a centered spinner, or a failure with Retry.
 */
export function SpaceChat({ port, t, longListThreshold }: SpaceChatProps): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [cursor, setCursor] = useState<string>()
  const channelButtons = useRef(new Map<string, HTMLButtonElement>())
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [selectedId, setSelectedId] = useState<string>()
  const [membersOpen, setMembersOpen] = useState(false)
  const [pane, setPane] = useState<'list' | 'thread'>('list')
  const [replies, setReplies] = useState<Readonly<Record<string, ChatMessageView | undefined>>>({})
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({})
  const [kept, setKept] = useState<Readonly<Record<string, KeptDeliveries>>>({})
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
  const keep = useCallback((channelId: string, messageId: string, deliveries: readonly ChatDeliveryView[]) => {
    setKept(current => ({ ...current, [messageId]: { channelId, deliveries } }))
  }, [])
  const dismiss = useCallback((messageId: string) => {
    setKept(({ [messageId]: _dismissed, ...rest }) => rest)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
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
    void port.listChannels(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) setLoad({ status: 'ready', list: result.value, refreshing: false })
      else fail(failureNotice(result.error))
    }, () => {
      if (controller.signal.aborted) return
      fail({ key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, attempt])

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
  const peer = (channel: ChatChannelView): ChatMemberView | undefined => channel.scopeKind === 'dm'
    ? channel.members.find(member => member.id !== list.viewerId) : undefined
  const groups = [
    { label: t('page.channels'), channels: list.channels.filter(channel => peer(channel) === undefined) },
    { label: t('page.agents'), channels: list.channels.filter(channel => peer(channel)?.kind === 'agent') },
    { label: t('page.people'), channels: list.channels.filter(channel => peer(channel)?.kind === 'human') },
  ]
  const ordered = groups.flatMap(group => group.channels)
  const selected = list.channels.find(channel => channel.id === selectedId) ?? list.channels[0]
  const keptFor = (channelId: string): Readonly<Record<string, readonly ChatDeliveryView[]>> => Object.fromEntries(
    Object.entries(kept).filter(([, entry]) => entry.channelId === channelId).map(([messageId, entry]) => [messageId, entry.deliveries]),
  )
  const failedIn = (channelId: string): boolean => Object.values(keptFor(channelId)).some(rows => rows.some(row => row.status === 'failed'))
  const tabbableId = (list.channels.some(channel => channel.id === cursor) ? cursor : undefined) ?? selected?.id
  const onChannelKeys = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = channelTarget(event.key, ordered.findIndex(channel => channel.id === tabbableId), ordered.length)
    const next = target === undefined ? undefined : ordered[target]
    if (next === undefined) return
    event.preventDefault()
    setCursor(next.id)
    channelButtons.current.get(next.id)?.focus()
  }
  const elsewhere = list.channels.filter(channel => channel.id !== selected?.id && failedIn(channel.id))
  return (
    <article className={css.page} data-pane={pane} data-members={membersOpen ? 'open' : undefined} aria-labelledby="space-chat-title">
      <PageHeader t={t} onRefresh={reload} busy={load.refreshing} />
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
      {selected === undefined ? <div className={css.emptyState}>
        <IconNewChatOutlineRegular size={20} />
        <p className={css.empty}>{t('page.empty')}</p>
        <Button variant="outline" size="sm" disabled={load.refreshing} onClick={reload}>{t('page.refresh')}</Button>
      </div> : (
        <div className={css.layout}>
          <nav className={css.channels} aria-label={t('page.channels')}>
            {groups.filter(group => group.channels.length > 0).map(group => (
              <section key={group.label}>
                <h2>{group.label}</h2>
                <ul className={css.channelList} onKeyDown={onChannelKeys}>
                  {group.channels.map(channel => <li key={channel.id}>
                    <ChannelRow channel={channel} peer={peer(channel)} current={channel.id === selected.id}
                      tabbable={channel.id === tabbableId} buttons={channelButtons.current} failed={failedIn(channel.id)}
                      t={t} onOpen={() => { setSelectedId(channel.id); setCursor(channel.id); setMembersOpen(false); setPane('thread') }} />
                  </li>)}
                </ul>
              </section>
            ))}
          </nav>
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
              onMembers={() => setMembersOpen(open => !open)}
              draft={drafts[selected.id] ?? ''}
              replyTo={replies[selected.id]}
              onReply={update => setReplies(current => ({ ...current, [selected.id]: update(current[selected.id]) }))}
              onDraft={(update) => { setDrafts(current => ({ ...current, [selected.id]: update(current[selected.id] ?? '') })) }}
              deliveries={keptFor(selected.id)}
              onDeliveries={(messageId, rows) => { keep(selected.id, messageId, rows) }}
              onDismiss={dismiss}
              longListThreshold={threshold}
            />
          </div>
          <aside id="space-chat-members" className={css.members} aria-label={t('channel.members', { count: selected.members.length })}>
            <h2>{t('channel.members', { count: selected.members.length })}</h2>
            <ul>
              {selected.members.map(member => (
                <li key={member.id}>
                  <ChatAvatar member={member} />
                  <div>{member.name}<span className={css.memberRole}>{t(member.kind === 'agent' ? 'member.agent' : 'member.person')}</span></div>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      )}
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
      title={`${t(`channel.scope.${channel.scopeKind}`)} · ${t('channel.members', { count: channel.members.length })}`}
      onClick={onOpen}
    >
      <span className={css.channelName}>
        {peer === undefined ? <span className={css.hash} aria-hidden="true">#</span> : <ChatAvatar member={peer} />}
        <span className={css.channelTitle}>{channel.name}</span>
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

function PageHeader({
  t, onRefresh, busy,
}: {
  readonly t: SpaceChatTranslate
  readonly onRefresh: () => void
  readonly busy: boolean
}): ReactNode {
  return (
    <header className={css.appBar}>
      <h1 id="space-chat-title" className={css.title}>{t('panel')}</h1>
      <Tooltip label={t('page.refresh')} side="bottom">
        <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={onRefresh} disabled={busy}>
          <IconRefreshOutlineRegular size={16} />
        </Button>
      </Tooltip>
    </header>
  )
}
