import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, StateDot, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import { Thread } from './Thread.tsx'
import type { ChatChannelList, ChatChannelView, ChatDeliveryView } from './types.ts'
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
export function SpaceChat({ port, t }: SpaceChatProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [selectedId, setSelectedId] = useState<string>()
  const [pane, setPane] = useState<'list' | 'thread'>('list')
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
        <div className={`${css.center} ${css.inset}`} role="status" aria-label={t('page.loading')}><StateDot state="ongoing" /></div>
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
  const selected = list.channels.find(channel => channel.id === selectedId) ?? list.channels[0]
  const keptFor = (channelId: string): Readonly<Record<string, readonly ChatDeliveryView[]>> => Object.fromEntries(
    Object.entries(kept).filter(([, entry]) => entry.channelId === channelId).map(([messageId, entry]) => [messageId, entry.deliveries]),
  )
  const failedIn = (channelId: string): boolean => Object.values(keptFor(channelId)).some(rows => rows.some(row => row.status === 'failed'))
  const elsewhere = list.channels.filter(channel => channel.id !== selected?.id && failedIn(channel.id))
  return (
    <article className={css.page} data-pane={pane} aria-labelledby="space-chat-title">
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
      {selected === undefined ? <p className={css.empty}>{t('page.empty')}</p> : (
        <div className={css.layout}>
          <nav className={css.channels} aria-label={t('page.channels')}>
            <ul className={css.channelList}>
              {list.channels.map(channel => (
                <li key={channel.id}>
                  <ChannelRow
                    channel={channel}
                    current={channel.id === selected.id}
                    failed={failedIn(channel.id)}
                    t={t}
                    onOpen={() => { setSelectedId(channel.id); setPane('thread') }}
                  />
                </li>
              ))}
            </ul>
          </nav>
          <div className={css.threadPane}>
            <Thread
              key={selected.id}
              channel={selected}
              viewerId={list.viewerId}
              port={port}
              t={t}
              onBack={() => { setPane('list') }}
              draft={drafts[selected.id] ?? ''}
              onDraft={(update) => { setDrafts(current => ({ ...current, [selected.id]: update(current[selected.id] ?? '') })) }}
              deliveries={keptFor(selected.id)}
              onDeliveries={(messageId, rows) => { keep(selected.id, messageId, rows) }}
              onDismiss={dismiss}
            />
          </div>
        </div>
      )}
    </article>
  )
}

function ChannelRow({
  channel, current, failed, t, onOpen,
}: {
  readonly channel: ChatChannelView
  readonly current: boolean
  readonly failed: boolean
  readonly t: SpaceChatTranslate
  readonly onOpen: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className={css.channel}
      aria-current={current ? 'true' : undefined}
      aria-label={t('channel.open', { name: channel.name })}
      onClick={onOpen}
    >
      <span className={css.channelName}>{channel.name}</span>
      <span className={css.channelMeta}>
        <span>{t(`channel.scope.${channel.scopeKind}`)}</span>
        <span>{t('channel.members', { count: String(channel.members.length) })}</span>
        {channel.projection ? <span>{t('channel.projection')}</span> : null}
        {failed ? <span className={css.badge}>{t('channel.deliveryBadge')}</span> : null}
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
    <header className={`${css.heading} ${css.inset}`}>
      <h1 id="space-chat-title" className={css.title}>{t('panel')}</h1>
      <Tooltip label={t('page.refresh')} side="bottom">
        <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={onRefresh} disabled={busy}>
          <IconRefreshOutlineRegular size={16} />
        </Button>
      </Tooltip>
    </header>
  )
}
