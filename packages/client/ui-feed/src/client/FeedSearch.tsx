/** Explicit searches of saved items and the selected provider. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Input } from '@moonweaveai/dsh-client-ui-primitives'
import type { DesktopFeedBridge } from '@moonweaveai/dsh-feed-collector/desktop-types'
import type { FeedFlow, FeedSearchHit, FeedSearchRequest, FeedSearchResult, FeedSource, FeedSourceId } from '@moonweaveai/dsh-feed-collector/types'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import { FeedItem, type ReadFeedItem } from './FeedItems.tsx'
import css from './FeedPage.module.css'

/** Execute a search in the selected data source. */
export type SearchFeed = (request: FeedSearchRequest) => Promise<FeedSearchResult>

type SearchProps = PropsLocale<'feed'> & {
  search?: SearchFeed | undefined
  desktop?: DesktopFeedBridge | undefined
  readItem?: ReadFeedItem | undefined
  sources: readonly FeedSource[]
  mode: FeedSearchRequest['mode']
  selected?: FeedSourceId | undefined
  flow?: FeedFlow | undefined
  resource?: string | undefined
  selectWebSite?: boolean | undefined
}

type SearchState = { status: 'loading' } | Exclude<FeedSearchResult, { status: 'ok' }> | {
  status: 'ok'
  rows: { hit: FeedSearchHit; via: 'host' | 'desktop' }[]
  truncated: boolean
  partial: boolean
}
const resultLimit = 50

/**
 * Render a search form with a saved-content filter or a fixed provider.
 * @param props - search scope, host queries, and localized labels.
 * @returns search and results.
 */
export function FeedSearch({ search, desktop, readItem, sources, mode, selected, flow, resource, selectWebSite, t }: SearchProps) {
  const [query, setQuery] = useState('')
  const [site, setSite] = useState('')
  const [filter, setFilter] = useState(false)
  const [result, setResult] = useState<{ request: FeedSearchRequest; state: SearchState }>()
  const desktopReadItem = useMemo(() => desktop?.readItem?.bind(desktop), [desktop])
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [search, desktop])
  const native = mode === 'native'
  const web = mode === 'web'
  const indexed = mode === 'index'
  const collected = mode === 'collected'
  const label = t(web ? 'webSearch' : indexed ? 'crossrefSearch' : native ? 'nativeSearch' : 'collectedSearch')
  const source = !collected || filter ? selected : undefined
  const scopedFlow = native || filter && source ? flow : undefined
  const selector = native ? resource : web && selectWebSite ? site : undefined
  const instance = selector?.trim() || undefined
  const needsResource = selector !== undefined && !instance
  const matrixRoom = native && sources.some(item => item.id === source && item.name === 'Matrix公开房间公告')

  function submit() {
    const value = query.trim()
    if (!value || (!collected && !source) || needsResource) return
    const current = ++generation.current
    const request: FeedSearchRequest = {
      query: value, mode, limit: resultLimit, ...(source && { source }), ...(scopedFlow && { flow: scopedFlow }),
      ...(instance && { resource: instance }),
    }
    const pending: { via: 'host' | 'desktop'; reply: Promise<FeedSearchResult> }[] = []
    if (search) pending.push({ via: 'host', reply: search(request) })
    if (desktop?.search && (collected || (native && !search))) pending.push({ via: 'desktop', reply: desktop.search(request) })
    setResult({ request, state: { status: 'loading' } })
    void Promise.all(pending.map(({ via, reply }) => reply.then(
      result => ({ via, result }),
      () => ({ via, result: { status: 'failed' as const } }),
    ))).then((replies) => {
      if (generation.current !== current) return
      const rows = replies.flatMap(({ via, result }) => result.status === 'ok' ? result.items.map(hit => ({ hit, via })) : [])
      const succeeded = replies.filter(({ result }) => result.status === 'ok').length
      if (!succeeded) {
        const outcomes = replies.map(({ result }) => result)
        const failed = outcomes.find(result => result.status === 'failed')
        const unavailable = outcomes.find(result => result.status === 'unavailable')
        setResult({ request, state: failed ?? unavailable ?? { status: 'unavailable' } })
        return
      }
      if (replies.length > 1) {
        rows.sort(({ hit: left }, { hit: right }) =>
          (right.item.publishedAt ?? right.fetchedAt).localeCompare(left.item.publishedAt ?? left.fetchedAt))
      }
      setResult({ request, state: {
        status: 'ok', rows: rows.slice(0, resultLimit),
        truncated: rows.length > resultLimit || replies.some(({ result }) => result.status === 'ok' && result.truncated),
        partial: succeeded < replies.length || replies.some(({ result }) => result.status === 'ok' && result.partial === true),
      } })
    })
  }

  const currentResult = result?.request.source === source && result?.request.flow === scopedFlow && result?.request.resource === instance
    ? result : undefined
  const state = currentResult?.state
  const requested = currentResult?.request
  return <section className={css.search} aria-label={label}>
    <form className={css.form} onSubmit={(event) => { event.preventDefault(); submit() }}>
      {web && selectWebSite && <label className={css.field}>
        {t('webSite')}
        <Input type="url" maxLength={2048} value={site} onChange={(event) => { setSite(event.currentTarget.value) }} />
      </label>}
      <label className={css.field}>
        {label}
        <Input type="search" maxLength={512} value={query} onChange={(event) => { setQuery(event.currentTarget.value) }} />
      </label>
      <Button type="submit" variant="outline" disabled={!query.trim() || needsResource || state?.status === 'loading'}>{t('submitSearch')}</Button>
      {collected && selected && <label className={css.filter}>
        <input type="checkbox" checked={filter} onChange={(event) => { setFilter(event.currentTarget.checked) }} />
        {t('searchSelected')}
      </label>}
    </form>
    {matrixRoom && <p className={css.metadata}>{t('matrixSearchHint')}</p>}
    {needsResource && <p>{t(web ? 'webSiteRequired' : 'nativeResourceRequired')}</p>}
    {web && <p className={css.metadata}>{t('webSearchHint')}</p>}
    {indexed && <p className={css.metadata}>{t('crossrefSearchHint')}</p>}
    {state?.status === 'loading' && <p role="status">{t('searching')}</p>}
    {state?.status === 'failed' && <p role="alert">{t(state.reason === 'web-upstream' ? 'webSearchFailed' : 'searchFailed')}</p>}
    {state?.status === 'unavailable' && <p>{t(web ? state.reason === 'web-site' ? 'webSiteRequired' : 'webSearchUnavailable'
      : indexed ? 'crossrefSearchUnavailable' : native ? 'nativeUnavailable' : 'collectedUnavailable')}</p>}
    {state?.status === 'ok' && requested && <>
      <p>{t('matchesFor')} {requested.query}{requested.source && ` · ${sources.find(item => item.id === requested.source)?.name ?? requested.source}`}{requested.flow && ` · ${t(requested.flow)}`}{requested.resource && ` · ${requested.resource}`}</p>
      {state.partial && <p role="alert">{t(web ? 'webSearchPartial' : 'partialSearch')}</p>}
      {state.rows.length === 0 ? <p>{t('noMatches')}</p> : <ul className={css.items}>
        {state.rows.map(({ hit, via }) => <li key={`${via}:${hit.ref}`}><FeedItem item={hit.item} itemRef={hit.ref}
          readItem={via === 'desktop' ? desktopReadItem : readItem}
          origin={`${sources.find(source => source.id === hit.source)?.name ?? hit.source} · ${t(hit.origin === 'crossref' ? 'crossrefIndex' : hit.flow ?? 'webSearch')}`} t={t} /></li>)}
      </ul>}
      {state.truncated && <p>{t('searchTruncated')}</p>}
    </>}
  </section>
}
