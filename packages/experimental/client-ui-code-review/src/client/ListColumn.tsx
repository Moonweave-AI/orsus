/** The list column: search or a pasted link, the filter menu, and the grouped reviews. */
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import { ChevronDown, ChevronRight, CircleAlert, ListFilter, Plug, RefreshCw, X } from 'lucide-react'
import { Button, EmptyState, IconButton, SearchField, SkeletonRows, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type { ReviewGroup, ReviewItem, ReviewKey } from '@moonweaveai/orsus-experimental-code-review/types'
import type { CodeReviewModel, ListState } from './controller.ts'
import { McpAccounts } from './McpAccounts.tsx'
import type { CodeProduct } from './mcp-accounts.ts'
import { keyId } from './route.ts'
import { ago, Dropdown, FailureNote, FailureState, hostText, StateIcon, type Translate } from './shared.tsx'
import issues from './SourceIssues.module.css'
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
  readonly more: (cursor: string | null) => void
  readonly connect: (app?: CodeProduct) => void
  readonly retry: (provider?: string) => void
  readonly dismissSources: (dismissed: boolean) => void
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
  const issuesId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const [expanded, setExpanded] = useState(false)
  const count = data?.notices.length ?? 0
  const label = t('notice.title', { n: String(count) })
  useLayoutEffect(() => {
    if (count === 0) setExpanded(false)
    if (restoreFocus.current) toggle.current?.focus()
    restoreFocus.current = false
  }, [count, list.dismissed])
  const showIssues = (show: boolean): void => {
    restoreFocus.current = true
    setExpanded(show)
    actions.dismissSources(!show)
  }
  const selected = model.selected === undefined ? undefined : keyId(model.selected)
  const items = data?.items ?? []
  const others = items.some(item => item.group !== 'team')
  // With nothing to list, the source problem is the page: it is shown in full with its repair action.
  const blocked = data !== undefined && items.length === 0 ? data.notices[0] : undefined
  const filtered = query.trim() !== '' || state !== 'open' || provider !== undefined

  const sources = new Map(data?.providers.map(source => [
    source.id, source.kind === 'local' || !source.account ? source.source : `${source.source} · ${source.account}`,
  ]))
  const menu: MenuEntry[] = [
    { type: 'label', id: 'state', text: t('filter.state') },
    ...STATES.map(value => ({ id: `state:${value}`, label: t(`filter.${value}`), role: 'menuitemradio' as const })),
    { type: 'separator', id: 'sep' },
    { type: 'label', id: 'source', text: t('filter.source') },
    { id: 'provider:', label: t('filter.allSources'), role: 'menuitemradio' },
    ...[...sources].map(([id, label]) => ({ id: `provider:${id}`, label, role: 'menuitemradio' as const })),
  ]

  return (
    <div className={css.list}>
      <div className={css.listTools} ref={searchRef}
        onKeyDown={(event) => { if (!isComposingKey(event) && event.key === 'Enter' && /^https?:\/\//i.test(query.trim())) actions.openLink(query) }}
        onPaste={(event) => {
          const text = event.clipboardData.getData('text').trim()
          if (/^https?:\/\/\S+$/i.test(text)) actions.openLink(text)
        }}>
        <SearchField className={css.search} value={query} onChange={actions.setQuery}
          ariaLabel={t('search.label')} clearLabel={t('search.clear')} />
        {blocked === undefined && count > 0 && list.dismissed && (
          <IconButton ref={toggle} icon={CircleAlert} label={label} aria-expanded={false} onClick={() => { showIssues(true) }} />
        )}
        {data !== undefined && <IconButton icon={Plug} label={t('empty.connect')} onClick={() => { actions.connect() }} />}
        <Dropdown items={menu} selectedIds={[`state:${state}`, `provider:${provider ?? ''}`]}
          anchor={(toggle, open) => <IconButton icon={ListFilter} label={t('filter')} onClick={toggle} aria-expanded={open} />}
          onSelect={(id) => {
            const value = id.slice(id.indexOf(':') + 1)
            if (id.startsWith('state:')) actions.setFilter({ state: value as ListState })
            else actions.setFilter({ provider: value === '' ? undefined : value })
          }} />
      </div>
      {data !== undefined && blocked === undefined && count > 0 && !list.dismissed && (
        <div className={issues.panel} onKeyDown={(event) => {
          if (!isComposingKey(event) && event.key === 'Escape' && expanded) {
            event.preventDefault()
            setExpanded(false)
            toggle.current?.focus()
          }
        }}>
          <div className={issues.line}>
            <button type="button" className={issues.toggle} ref={toggle} aria-label={label} aria-expanded={expanded}
              aria-controls={expanded ? issuesId : undefined} onClick={() => { setExpanded(!expanded) }}>
              <CircleAlert size={14} aria-hidden="true" />
              <span role="status">{label}</span>
              {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
            </button>
            <IconButton icon={X} size="xs" label={t('notice.dismiss')} onClick={() => { showIssues(false) }} />
          </div>
          {expanded && (
            <div id={issuesId} className={issues.details}>
              <div className={issues.actions}>
                <Button variant="secondary" size="xs" loading={list.loading} onClick={() => { actions.retry() }}>{t('notice.retryAll')}</Button>
                <Button size="xs" onClick={() => { actions.connect() }}>{t('notice.manage')}</Button>
              </div>
              {items.length > 0 && <p>{t('notice.partial')}</p>}
              {data.notices.map((notice) => {
                const name = sources.get(notice.provider) ?? notice.source
                return (
                  <section key={notice.provider} className={issues.source}>
                    <div className={issues.line}>
                      <h2>{name}</h2>
                      <IconButton icon={RefreshCw} size="xs" label={t('notice.retry', { name })} disabled={list.loading}
                        onClick={() => { actions.retry(notice.provider) }} />
                    </div>
                    {notice.details !== undefined && notice.details.length > 0
                      ? notice.details.map(detail => (
                        <p key={JSON.stringify([detail.step, detail.repository])}>{hostText(detail.message, t)}</p>
                      ))
                      : <p>{hostText(notice.message, t)}</p>}
                  </section>
                )
              })}
            </div>
          )}
        </div>
      )}
      {data !== undefined && (
        <McpAccounts accounts={model.linked ?? []} sourced={data.providers.map(source => source.kind)} t={t} add={actions.connect} />
      )}
      {model.unmatched && <p className={css.hint} role="status">{t('search.noMatch')}</p>}
      <div className={css.listScroll} role="region" aria-label={t('list')} aria-busy={list.loading} onKeyDown={moveFocus}>
        {list.failure !== undefined && (data === undefined
          ? <FailureState failure={list.failure} title={t('list.error')} onRetry={() => { actions.retry() }} t={t} />
          : <FailureNote failure={list.failure} title={t('list.error')} onRetry={() => { actions.retry() }} t={t} />)}
        {data === undefined && list.loading && <SkeletonRows className={css.listSkeleton ?? ''} label={t('list.loading')} />}
        {blocked !== undefined && list.failure === undefined && (
          <EmptyState compact illustration="code" title={sources.get(blocked.provider) ?? blocked.source}
            body={hostText(blocked.details?.[0]?.message ?? blocked.message, t)}
            action={(
              <>
                <Button variant="primary" size="md" onClick={() => { actions.connect() }}>{t('notice.manage')}</Button>
                <Button size="md" loading={list.loading} onClick={() => { actions.retry() }}>{t('notice.retryAll')}</Button>
              </>
            )} />
        )}
        {data !== undefined && data.notices.length === 0 && list.failure === undefined && items.length === 0 && (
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
        {(data?.cursor !== undefined || list.restartPages) && (
          <Button size="sm" className={css.more} loading={list.loading}
            onClick={() => { actions.more(list.restartPages ? null : data?.cursor ?? null) }}>{t('list.more')}</Button>
        )}
      </div>
    </div>
  )
}
