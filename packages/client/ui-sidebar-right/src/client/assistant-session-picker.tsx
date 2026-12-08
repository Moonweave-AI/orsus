/** Explicit selection of an existing authorized conversation in the assistant. */
import { useState, type CSSProperties } from 'react'
import { Button, Input, Menu, MenuItemButton, IconCheckOutlineRegular, IconChevronRightOutlineRegular,
  IconNewChatOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TranslateNS } from '@moonweaveai/orsus-client-locale/client'
import type { SessionListState, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionHierarchyState } from '@moonweaveai/orsus-client-ui-workspace/client'
import css from './assistant.module.css'

const OPAQUE_TITLE_RE = new RegExp(
  '^(?:'
  + '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  + '|[0-9a-f]{32}'
  + '|(?:resident|session|ses|sess|local-owner|account)-.+'
  + '|chat:.+'
  + '|default-workspace|default|workspace'
  + ')$',
  'iu',
)

function sanitizeChoiceTitle(raw: string | undefined): string {
  if (raw === undefined) return ''
  const trimmed = raw.trim()
  return trimmed === '' || OPAQUE_TITLE_RE.test(trimmed) ? '' : trimmed
}

/** An authorized catalog row; selecting it never creates or sends a conversation. */
export interface AssistantSessionChoice {
  readonly id: SessionId
  /** Sanitized human-readable title, or empty string for UI localization. */
  readonly title: string
  /** True when the active placeholder choice is still blank. */
  readonly blank?: boolean
  /** Hierarchy depth when nested under an admitted parent session; omitted for top-level rows. */
  readonly depth?: number
}

/** Optional scoping and current-session hints for {@link assistantSessionChoices}. */
export interface AssistantSessionChoicesOptions {
  /** Active assistant session id kept visible even while still blank. */
  readonly currentSessionId?: SessionId | undefined
  /** Optional Space admission predicate; omitted admits all non-internal rows. */
  readonly isAdmitted?: (sessionId: SessionId) => boolean
}

/**
 * Offer authorized user conversations matching the active Space, excluding
 * internal `resident-*` sessions, subagent children, and non-current blank stubs.
 * @param catalog - visible Host catalog without retaining any Session.
 * @param hierarchy - current domain authorization projection.
 * @param options - optional current session id and Space admission predicate.
 * @returns recent authorized choices with parent/child ordering, or none while authorization is unresolved.
 */
export function assistantSessionChoices(
  catalog: Pick<SessionListState, 'ids' | 'byId'>,
  hierarchy: Pick<SessionHierarchyState, 'pending' | 'error' | 'hidden'>,
  options?: AssistantSessionChoicesOptions,
): readonly AssistantSessionChoice[] {
  if (hierarchy.pending || hierarchy.error !== null) return []
  const currentSessionId = options?.currentSessionId
  const isAdmitted = options?.isAdmitted
  const eligible = new Map<SessionId, SessionSummary>()
  for (const id of catalog.ids) {
    if (hierarchy.hidden.has(id) || id.startsWith('resident-')) continue
    const item = catalog.byId[id]
    if (item === undefined || item.origin === 'subagent') continue
    if (item.blank && id !== currentSessionId) continue
    if (isAdmitted !== undefined && !isAdmitted(id)) continue
    eligible.set(id, item)
  }
  const childrenByParent = new Map<SessionId, SessionSummary[]>()
  const roots: SessionSummary[] = []
  for (const item of eligible.values()) {
    const parentId = item.parentId
    if (parentId !== undefined && parentId !== item.id && eligible.has(parentId)) {
      const siblings = childrenByParent.get(parentId)
      if (siblings === undefined) childrenByParent.set(parentId, [item])
      else siblings.push(item)
    } else {
      roots.push(item)
    }
  }
  const byUpdatedDesc = (a: SessionSummary, b: SessionSummary): number => b.updatedAt - a.updatedAt
  roots.sort(byUpdatedDesc)
  const visited = new Set<SessionId>()
  const result: AssistantSessionChoice[] = []
  const append = (item: SessionSummary, depth: number): void => {
    if (visited.has(item.id)) return
    visited.add(item.id)
    const title = sanitizeChoiceTitle(item.displayTitle) || sanitizeChoiceTitle(item.title)
    result.push({
      id: item.id,
      title,
      ...(item.blank ? { blank: true } : {}),
      ...(depth > 0 ? { depth } : {}),
    })
    const children = childrenByParent.get(item.id)
    if (children !== undefined) {
      children.sort(byUpdatedDesc)
      for (const child of children) append(child, depth + 1)
    }
  }
  for (const root of roots) append(root, 0)
  for (const item of [...eligible.values()].sort(byUpdatedDesc)) append(item, 0)
  return result
}

function choiceLabel(item: AssistantSessionChoice, t: TranslateNS<'sidebarRight'>): string {
  const clean = sanitizeChoiceTitle(item.title)
  if (clean !== '') return clean
  return t(item.blank ? 'assistant.new' : 'assistant.untitled')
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
  const normalizedQuery = query.toLocaleLowerCase()
  const matches = choices.filter(item => choiceLabel(item, t).toLocaleLowerCase().includes(normalizedQuery))
  const activeChoice = choices.find(item => item.id === sessionId)
  const triggerLabel = activeChoice === undefined ? t('assistant.choose') : choiceLabel(activeChoice, t)
  const close = (): void => { setOpen(false); setQuery(''); setLimit(20) }
  return <div className={css.selector}>
    <Menu open={open} portal onClose={close} listClassName={css.sessionMenu ?? ''} anchor={
      <Button size="sm" variant="ghost" aria-label={t('assistant.choose')} aria-haspopup="menu" aria-expanded={open}
        disabled={selecting} onClick={() => { setOpen(value => !value) }}>
        <IconNewChatOutlineRegular size={15} /><span>{triggerLabel}</span>
        <IconChevronRightOutlineRegular size={12} />
      </Button>
    }>
      <div className={css.sessionSearch}><Input className={css.searchField ?? ''} autoFocus value={query}
        aria-label={t('assistant.search')} placeholder={t('assistant.search')}
        onChange={(event) => { setQuery(event.target.value); setLimit(20) }}
        onKeyDown={(event) => { if (event.key === 'Home' || event.key === 'End') event.stopPropagation() }} /></div>
      {pending || failed || matches.length === 0 ? <p className={css.sessionEmpty} role="status">
        {t(pending ? 'assistant.loading' : failed ? 'assistant.unavailable' : 'assistant.noMatches')}</p> : null}
      {matches.slice(0, limit).map((item) => {
        const label = choiceLabel(item, t)
        const depth = item.depth ?? 0
        const indentStyle = depth > 0
          ? ({ '--choice-depth': String(Math.min(depth, 4)) } as CSSProperties)
          : undefined
        return <MenuItemButton key={item.id}
          icon={item.id === sessionId ? <IconCheckOutlineRegular size={15} /> : <IconNewChatOutlineRegular size={15} />}
          onSelect={() => {
            close(); setSelecting(true)
            void onSelect(item.id).finally(() => { setSelecting(false) })
          }}>
          {depth > 0 ? <span className={css.sessionChoiceChild} data-depth={depth} style={indentStyle}>{label}</span> : label}
        </MenuItemButton>
      })}
      {matches.length <= limit ? null : <MenuItemButton onSelect={() => { setLimit(value => value + 20) }}>{t('assistant.more')}</MenuItemButton>}
    </Menu>
  </div>
}
