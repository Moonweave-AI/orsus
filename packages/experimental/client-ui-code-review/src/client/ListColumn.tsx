/** The list column: search or a pasted link, the filter menu, and the grouped reviews. */
import { useState } from 'react'
import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import { ChevronDown, ChevronRight, ListFilter } from 'lucide-react'
import { Button, EmptyState, IconButton, SearchField, SkeletonRows } from '@moonweaveai/orsus-client-ui-primitives'
import type { MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type { ReviewGroup, ReviewItem, ReviewKey } from '@moonweaveai/orsus-experimental-code-review/types'
import type { CodeReviewModel, ListState } from './controller.ts'
import { keyId } from './route.ts'
import { ago, Dropdown, FailureNote, FailureState, hostText, StateIcon, type Translate } from './shared.tsx'
import css from './CodeReview.module.css'

const GROUPS: readonly ReviewGroup[] = ['needs-you', 'yours', 'team']
const STATES: readonly ListState[] = ['open', 'merged', 'closed']
const GROUP_KEY = { 'needs-you': 'group.needs-you', 'yours': 'group.yours', 'team': 'group.team' } as const

/** Callbacks of the list column. */
export interface ListActions {
  readonly setQuery: (query: string) => void
  readonly openLink: (url: string) => void
  readonly setFilter: (filter: { state?: ListState; provider?: string | undefined }) => void
  readonly open: (key: ReviewKey) => void
  readonly more: (cursor: string) => void
  readonly retry: () => void
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-review-row]')]
  const at = rows.indexOf(event.target as HTMLButtonElement)
  if (at < 0) return
  event.preventDefault()
  rows[at + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
}

function Row({ item, selected, now, open, t }: {
  item: ReviewItem
  selected: boolean
  now: number
  open: (key: ReviewKey) => void
  t: Translate
}): ReactNode {
  return (
    <li>
      <button type="button" className={css.row} data-review-row aria-current={selected || undefined}
        onClick={() => { open(item.key) }}>
        <span className={css.rowTitle}>{item.title}</span>
        <span className={css.rowMeta}>
          <StateIcon state={item.state} />
          {[`${item.repository} ${item.reference}`, item.author, ago(item.updatedAt, now, t)].join(' · ')}
        </span>
      </button>
    </li>
  )
}

/**
 * Render the list column.
 * @param props - page state, the search field's ref for the `/` key, the current time, and callbacks.
 * @returns the column.
 */
export function ListColumn({ model, now, actions, searchRef, t }: {
  model: CodeReviewModel
  now: number
  actions: ListActions
  searchRef: RefObject<HTMLDivElement>
  t: Translate
}): ReactNode {
  const { list, query, state, provider } = model
  const [teamOpen, setTeamOpen] = useState<boolean | undefined>(undefined)
  const data = list.data
  const selected = model.selected === undefined ? undefined : keyId(model.selected)
  const items = data?.items ?? []
  const others = items.some(item => item.group !== 'team')
  const filtered = query.trim() !== '' || state !== 'open' || provider !== undefined

  const menu: MenuEntry[] = [
    { type: 'label', id: 'state', text: t('filter.state') },
    ...STATES.map(value => ({ id: `state:${value}`, label: t(`filter.${value}`), role: 'menuitemradio' as const })),
    { type: 'separator', id: 'sep' },
    { type: 'label', id: 'source', text: t('filter.source') },
    { id: 'provider:', label: t('filter.allSources'), role: 'menuitemradio' },
    ...(data?.providers ?? []).map(source => ({ id: `provider:${source.id}`, label: source.source, role: 'menuitemradio' as const })),
  ]

  return (
    <div className={css.list}>
      <div className={css.listTools} ref={searchRef}
        onKeyDown={(event) => { if (event.key === 'Enter' && /^https?:\/\//i.test(query.trim())) actions.openLink(query) }}
        onPaste={(event) => {
          const text = event.clipboardData.getData('text').trim()
          if (/^https?:\/\/\S+$/i.test(text)) actions.openLink(text)
        }}>
        <SearchField className={css.search} value={query} onChange={actions.setQuery}
          ariaLabel={t('search.label')} clearLabel={t('search.clear')} />
        <Dropdown items={menu} selectedIds={[`state:${state}`, `provider:${provider ?? ''}`]}
          anchor={(toggle, open) => <IconButton icon={ListFilter} label={t('filter')} onClick={toggle} aria-expanded={open} />}
          onSelect={(id) => {
            const value = id.slice(id.indexOf(':') + 1)
            if (id.startsWith('state:')) actions.setFilter({ state: value as ListState })
            else actions.setFilter({ provider: value === '' ? undefined : value })
          }} />
      </div>
      {model.unmatched && <p className={css.hint} role="status">{t('search.noMatch')}</p>}
      <div className={css.listScroll} role="region" aria-label={t('list')} aria-busy={list.loading} onKeyDown={moveFocus}>
        {list.failure !== undefined && (data === undefined
          ? <FailureState failure={list.failure} title={t('list.error')} onRetry={actions.retry} t={t} />
          : <FailureNote failure={list.failure} title={t('list.error')} onRetry={actions.retry} t={t} />)}
        {data?.notices.map(notice => (
          <div key={notice.provider} className={css.notice} role="status" data-tone="warn">
            <span>{notice.source}: {hostText(notice.message, t)}</span>
            <Button size="xs" variant="secondary" onClick={actions.retry}>{t('notice.retry')}</Button>
          </div>
        ))}
        {data === undefined && list.loading && <SkeletonRows className={css.listSkeleton ?? ''} label={t('list.loading')} />}
        {data !== undefined && items.length === 0 && (
          filtered
            ? (
              <EmptyState compact illustration="search-none" title={t('empty.none.other')} body={t('empty.none.other.body')}
                action={(
                  <Button variant="primary" size="md" onClick={() => {
                    actions.setQuery('')
                    actions.setFilter({ state: 'open', provider: undefined })
                  }}>{t('empty.none.clear')}</Button>
                )} />
            )
            : <EmptyState compact illustration="code" title={t('empty.none.open')} body={t('empty.none.open.body')} />
        )}
        {GROUPS.map((group) => {
          const rows = items.filter(item => item.group === group)
          if (rows.length === 0) return null
          const expanded = group !== 'team' || (teamOpen ?? (!others || query.trim() !== ''))
          return (
            <section key={group} className={css.group}>
              <h2 className={css.groupTitle}>
                {group === 'team'
                  ? (
                    <button type="button" className={css.groupToggle} aria-expanded={expanded}
                      onClick={() => { setTeamOpen(!expanded) }}>
                      {t(GROUP_KEY[group])}
                      {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                    </button>
                  )
                  : <>{t(GROUP_KEY[group])} <span className={css.count}>{data?.totals[group]}</span></>}
              </h2>
              {expanded && (
                <ul className={css.rows}>
                  {rows.map(item => (
                    <Row key={keyId(item.key)} item={item} selected={keyId(item.key) === selected} now={now} open={actions.open} t={t} />
                  ))}
                </ul>
              )}
            </section>
          )
        })}
        {data?.cursor !== undefined && (
          <Button size="sm" className={css.more} loading={list.loading}
            onClick={() => { actions.more(data.cursor as string) }}>{t('list.more')}</Button>
        )}
      </div>
    </div>
  )
}
