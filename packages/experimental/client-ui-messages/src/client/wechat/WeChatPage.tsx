/** The WeChat main panel: read-only chats, groups and friends of the connected account. */
import { useCallback, useEffect } from 'react'
import { AppMark, Button, EmptyState, ErrorState, Select, SkeletonRows } from '@moonweaveai/orsus-client-ui-primitives'
import type { WechatController, WechatState } from './controller.ts'
import { contactOf } from './model.ts'
import { clockTime, type WechatT } from './format.ts'
import { ListColumn } from './ListColumn.tsx'
import { Conversation } from './Conversation.tsx'
import { Details } from './Details.tsx'
import { ConnectView } from './ConnectView.tsx'
import css from './WeChat.module.css'

/** Commands of the page. */
export type WechatCommands = Pick<WechatController,
  'start' | 'stop' | 'loadAccounts' | 'selectAccount' | 'selectTab' | 'select' | 'setSearch' | 'loadList' | 'loadMore' | 'loadOlder'
  | 'retryConversation' | 'setAtBottom' | 'toggleDetails' | 'retryGroup' | 'loadMoreMembers' | 'loadImage' | 'openSetup' | 'recheck'
  | 'chooseCandidate' | 'connect'>

/** Props of {@link WeChatPage}. */
export interface WeChatPageProps {
  readonly t: WechatT
  readonly useWechat: <T>(select: (state: WechatState) => T) => T
  readonly commands: WechatCommands
  readonly openSettings: () => void
}

/**
 * Render the page and keep its observation running while it is mounted.
 * @param props - state hook, commands and the settings link.
 * @returns the page.
 */
export function WeChatPage({ t, useWechat, commands, openSettings }: WeChatPageProps) {
  const state = useWechat(value => value)
  useEffect(() => {
    commands.start()
    return () => { commands.stop() }
  }, [commands])
  // Stable, so attachment effects do not run on every render.
  const loadImage = useCallback((mediaId: string) => { void commands.loadImage(mediaId) }, [commands])
  const now = Date.now()
  const open = state.open
  const chat = state.chats.items.find(item => item.conversationId === open?.conversationId)
  const contact = open === undefined ? undefined
    : contactOf(state.groups.items, open.conversationId) ?? contactOf(state.friends.items, open.conversationId) ?? state.friend
  const facts = state.group?.group ?? undefined
  const isGroup = facts !== undefined || chat?.kind === 'group' || contact?.kind === 'group'
  const name = open === undefined ? ''
    : facts?.name ?? chat?.name ?? contact?.name ?? open.messages.find(message => !message.fromSelf)?.senderName ?? open.conversationId
  const locked = (state.accounts.find(row => row.accountId === state.account)?.health.lockedDatabases ?? 0) > 0
  const status = state.live === 'live' ? t('liveLive') : state.live === 'checking' ? t('liveChecking') : t('liveProblem')
  return (
    <div className={css.page} data-view={open ? 'conversation' : 'list'} data-details={state.details || undefined}>
      <header className={css.head}>
        <AppMark name={t('title')} mark="wechat" size={20} />
        <h1>{t('title')}</h1>
        {state.phase === 'ready' && state.accounts.length > 1 && (
          <Select ariaLabel={t('account')} placeholder={t('account')} value={state.account}
            options={state.accounts.map(row => ({ id: row.accountId, label: row.accountId }))}
            onChange={(id) => { commands.selectAccount(id) }} />
        )}
        {state.phase === 'ready' && (
          <span className={css.status} data-live={state.live} role="status">
            <span className={css.dot} aria-hidden="true" />
            {status}
            {state.updatedAt !== undefined && <span className={css.updated}>{t('updated', { time: clockTime(state.updatedAt, t) })}</span>}
          </span>
        )}
        {state.phase !== 'connect' && <Button className={css.settings} variant="ghost" size="sm" onClick={openSettings}>{t('settings')}</Button>}
      </header>
      {state.phase === 'ready' && locked && (
        <p className={css.notice}>{t('locked')}<Button variant="ghost" size="sm" onClick={openSettings}>{t('settings')}</Button></p>
      )}
      {state.phase === 'loading' && <SkeletonRows rows={6} label={t('loading')} />}
      {state.phase === 'failed' && (
        <ErrorState title={t('failedTitle')} desc={t('failed')} retryLabel={t('retry')} onRetry={() => { void commands.loadAccounts() }}
          secondary={<Button variant="secondary" onClick={() => { void commands.openSetup() }}>{t('openSetup')}</Button>} />
      )}
      {state.phase === 'connect' && (
        <ConnectView t={t} setup={state.setup} onSettings={openSettings} onCheck={() => { void commands.recheck() }}
          onChoose={(id) => { commands.chooseCandidate(id) }} onConnect={() => { void commands.connect() }} />
      )}
      {state.phase === 'ready' && (
        <div className={css.body}>
          <ListColumn t={t} now={now} tab={state.tab} search={state.search} chats={state.chats} groups={state.groups}
            friends={state.friends} counts={state.counts} selected={open?.conversationId ?? ''}
            onTab={(tab) => { commands.selectTab(tab) }} onSearch={(text) => { commands.setSearch(text) }}
            onSelect={(id) => { commands.select(id) }} onMore={() => { void commands.loadMore() }}
            onRetry={(tab) => { void commands.loadList(tab) }} />
          {open
            ? (
              <Conversation t={t} now={now} open={open} name={name} group={isGroup} details={state.details} images={state.images}
                onBack={() => { commands.select('') }} onDetails={() => { commands.toggleDetails() }}
                onOlder={() => { void commands.loadOlder() }} onRetry={() => { commands.retryConversation() }}
                onAtBottom={(atBottom) => { commands.setAtBottom(atBottom) }} onImage={loadImage} />
            )
            : <div className={css.pick}><EmptyState centered illustration="messages" title={t('pickTitle')} body={t('pick')} /></div>}
          {open && state.details && (
            <Details t={t} group={state.group} friend={state.friend ?? (contact?.kind === 'friend' ? contact : undefined)}
              onMoreMembers={() => { void commands.loadMoreMembers() }} onRetry={() => { commands.retryGroup() }}
              onClose={() => { if (state.details) commands.toggleDetails() }} />
          )}
        </div>
      )}
    </div>
  )
}
