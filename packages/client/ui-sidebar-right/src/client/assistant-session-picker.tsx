/** Explicit selection of an existing authorized conversation in the assistant. */
import { useState } from 'react'
import { Button, Input, Menu, MenuItemButton, IconCheckOutlineRegular, IconChevronRightOutlineRegular,
  IconNewChatOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { TranslateNS } from '@moonweaveai/cantilune-client-locale/client'
import type { SessionListState } from '@moonweaveai/cantilune-api-session-controller/client'
import type { SessionHierarchyState } from '@moonweaveai/cantilune-client-ui-workspace/client'
import css from './assistant.module.css'

/** An authorized catalog row; selecting it never creates or sends a conversation. */
export interface AssistantSessionChoice {
  readonly id: SessionId
  readonly title: string
}

/**
 * Offer the same authorized conversations as the ordinary workspace browser.
 * @param catalog - visible Host catalog without retaining any Session.
 * @param hierarchy - current domain authorization projection.
 * @returns recent authorized choices, or none while authorization is unresolved.
 */
export function assistantSessionChoices(catalog: Pick<SessionListState, 'ids' | 'byId'>,
  hierarchy: Pick<SessionHierarchyState, 'pending' | 'error' | 'hidden'>): readonly AssistantSessionChoice[] {
  if (hierarchy.pending || hierarchy.error !== null) return []
  return catalog.ids.filter(id => !hierarchy.hidden.has(id)).map(id => catalog.byId[id])
    .filter(item => item !== undefined).toSorted((a, b) => b.updatedAt - a.updatedAt)
    .map(item => ({ id: item.id, title: item.displayTitle }))
}

/**
 * Search and select existing conversations without replacing their drafts.
 * @param props - current identity, authorized catalog, and the assistant owner's selection action.
 * @returns a compact native menu above the ordinary conversation surface.
 */
export function AssistantSessionPicker({ sessionId, choices, pending, failed, onSelect, t }: {
  sessionId: SessionId
  choices: readonly AssistantSessionChoice[]
  pending: boolean
  failed: boolean
  onSelect: (sessionId: SessionId) => Promise<void>
  t: TranslateNS<'sidebarRight'>
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(20)
  const [selecting, setSelecting] = useState(false)
  const matches = choices.filter(item => item.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const close = (): void => { setOpen(false); setQuery(''); setLimit(20) }
  return <div className={css.selector}>
    <Menu open={open} portal onClose={close} listClassName={css.sessionMenu ?? ''} anchor={
      <Button size="sm" variant="ghost" aria-label={t('assistant.choose')} aria-haspopup="menu" aria-expanded={open}
        disabled={selecting} onClick={() => { setOpen(value => !value) }}>
        <IconNewChatOutlineRegular size={15} /><span>{choices.find(item => item.id === sessionId)?.title ?? t('assistant.choose')}</span>
        <IconChevronRightOutlineRegular size={12} />
      </Button>
    }>
      <div className={css.sessionSearch}><Input className={css.searchField ?? ''} autoFocus value={query}
        aria-label={t('assistant.search')} placeholder={t('assistant.search')}
        onChange={(event) => { setQuery(event.target.value); setLimit(20) }}
        onKeyDown={(event) => { if (event.key === 'Home' || event.key === 'End') event.stopPropagation() }} /></div>
      {pending || failed || matches.length === 0 ? <p className={css.sessionEmpty} role="status">
        {t(pending ? 'assistant.loading' : failed ? 'assistant.unavailable' : 'assistant.noMatches')}</p> : null}
      {matches.slice(0, limit).map(item => <MenuItemButton key={item.id}
        icon={item.id === sessionId ? <IconCheckOutlineRegular size={15} /> : <IconNewChatOutlineRegular size={15} />}
        onSelect={() => {
          close(); setSelecting(true)
          void onSelect(item.id).finally(() => { setSelecting(false) })
        }}>{item.title}</MenuItemButton>)}
      {matches.length <= limit ? null : <MenuItemButton onSelect={() => { setLimit(value => value + 20) }}>{t('assistant.more')}</MenuItemButton>}
    </Menu>
  </div>
}
