/** Unified cross-source search bar, media-type filters, quick RSS subscriptions, and rich media feed stream. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ErrorBar, Button, EmptyState, Input, IconSearchOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { DesktopFeedBridge } from '@moonweaveai/orsus-feed-collector/desktop-types'
import type {
  FeedFlow, FeedMediaType, FeedReadResult, FeedSearchHit, FeedSearchRequest, FeedSearchResult, FeedSource, FeedSourceId,
  FeedSubscription, FeedSubscriptionRequest, ParsedFeedItem,
} from '@moonweaveai/orsus-feed-collector/types'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import { hostFeedAccess } from './feed-route.ts'
import { FeedItem, resolveFeedMediaType, type AskFeedAgent, type ReadFeedItem } from './FeedItems.tsx'
import type { SearchFeed } from './FeedSearch.tsx'
import { PublisherFeeds } from './PublisherFeeds.tsx'
import css from './FeedPage.module.css'

const PRESET_SOURCE_NAMES = [
  'Hacker News', 'GitHub', 'arXiv', 'TechCrunch', 'MIT Technology Review', 'BBC', 'Ars Technica', '少数派',
] as const

function presetFlow(source: FeedSource): FeedFlow | undefined {
  return source.available.find(flow => hostFeedAccess(source, flow, '') === 'public'
    && (source.fixedFlows?.includes(flow) || !source.inputFlows?.includes(flow)))
}

const RSS_SOURCE_NAME = 'RSS / Atom 任意网站'

type MediaFilter = 'all' | FeedMediaType

type DiscoveryBarProps = PropsLocale<'feed'> & {
  sources: readonly FeedSource[]
  subscriptions: readonly FeedSubscription[]
  searchItems?: SearchFeed | undefined
  desktop?: DesktopFeedBridge | undefined
  readItem?: ReadFeedItem | undefined
  askAgent?: AskFeedAgent | undefined
  read?: ((source: FeedSourceId, flow: FeedFlow) => Promise<FeedReadResult>) | undefined
  readInput?: ((source: FeedSourceId, flow: FeedFlow, input: string) => Promise<FeedReadResult>) | undefined
  upsertSubscription?: ((request: FeedSubscriptionRequest) => Promise<void>) | undefined
  resetSignal?: number | undefined
  onQueryChange?: ((query: string) => void) | undefined
  onSubscriptionsChanged?: (() => void) | undefined
}

interface StreamRow {
  readonly source: FeedSourceId
  readonly key: string
  readonly item: ParsedFeedItem
  readonly origin?: string | undefined
}

interface DiscoveryHitRow {
  readonly hit: FeedSearchHit
  readonly via: 'host' | 'desktop'
}

/**
 * Render the unified cross-source search bar, media filter pills, quick RSS subscription strip, and rich media card stream.
 * @param props - catalog sources, subscriptions, search/read callbacks, and localized labels.
 * @returns unified feed discovery and stream section.
 */
export function FeedDiscoveryBar({
  sources, subscriptions, searchItems, desktop, readItem, askAgent, read, readInput, upsertSubscription,
  resetSignal, onQueryChange, onSubscriptionsChanged, t,
}: DiscoveryBarProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [query, setQuery] = useState('')
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all')
  const [sourceFilter, setSourceFilter] = useState<string>('')
  const [layout, setLayout] = useState<'board' | 'list'>('board')
  const [rssOpen, setRssOpen] = useState(false)
  const [rssUrl, setRssUrl] = useState('')
  const [rssStatus, setRssStatus] = useState<'idle' | 'busy' | 'ok' | 'invalid' | 'readError' | 'error'>('idle')
  const [quickItems, setQuickItems] = useState<StreamRow[]>([])
  const [searchState, setSearchState] = useState<
    | { status: 'idle' }
    | { status: 'loading'; query: string }
    | { status: 'error' }
    | { status: 'ok'; query: string; rows: readonly DiscoveryHitRow[]; partial: boolean; truncated: boolean }
  >({ status: 'idle' })
  const searchGeneration = useRef(0)
  const desktopReadItem = useMemo(() => desktop?.readItem?.bind(desktop), [desktop])

  // An answer still on its way belongs to the search that was cleared.
  const clearSearch = useCallback(() => {
    searchGeneration.current++
    setSearchState({ status: 'idle' })
  }, [])

  useEffect(() => () => { searchGeneration.current++ }, [])

  useEffect(() => {
    if (!resetSignal) return
    setQuery('')
    onQueryChange?.('')
    clearSearch()
  }, [resetSignal, onQueryChange, clearSearch])

  const runSearch = useCallback((rawQuery: string, nextMedia: MediaFilter = mediaFilter, nextSource: string = sourceFilter) => {
    const trimmed = rawQuery.trim()
    if (!trimmed) {
      clearSearch()
      return
    }
    if (!searchItems && !desktop?.search) {
      setSearchState({ status: 'error' })
      return
    }
    const gen = ++searchGeneration.current
    setSearchState({ status: 'loading', query: trimmed })
    const sourceId = nextSource ? nextSource as FeedSourceId : undefined
    const request: FeedSearchRequest = {
      query: trimmed,
      mode: 'all',
      limit: 50,
      live: true,
      ...(nextMedia !== 'all' && { mediaType: nextMedia }),
      ...(sourceId && { source: sourceId }),
    }
    const pending: { via: 'host' | 'desktop'; reply: Promise<FeedSearchResult> }[] = []
    if (searchItems) pending.push({ via: 'host', reply: searchItems(request) })
    if (desktop?.search) {
      pending.push({
        via: 'desktop',
        reply: desktop.search({ query: trimmed, mode: 'all', limit: 50, ...(sourceId && { source: sourceId }) }),
      })
    }
    void Promise.all(pending.map(({ via, reply }) => reply.then(
      result => ({ via, result }),
      () => ({ via, result: { status: 'failed' as const } }),
    ))).then((replies) => {
      if (searchGeneration.current !== gen) return
      const succeeded = replies.filter(({ result }) => result.status === 'ok').length
      if (!succeeded) {
        setSearchState({ status: 'error' })
        return
      }
      const seen = new Set<string>()
      const rows: DiscoveryHitRow[] = []
      for (const { via, result } of replies) {
        if (result.status !== 'ok') continue
        for (const hit of result.items) {
          const key = hit.item.url ?? hit.ref
          if (seen.has(key)) continue
          seen.add(key)
          rows.push({ hit, via })
        }
      }
      setSearchState({
        status: 'ok',
        query: trimmed,
        rows,
        partial: replies.some(({ result }) => result.status === 'failed' || (result.status === 'ok' && result.partial === true)),
        truncated: replies.some(({ result }) => result.status === 'ok' && result.truncated),
      })
    })
  }, [desktop, mediaFilter, searchItems, sourceFilter])

  const seededInitial = useRef(false)
  // Sync with Customize's top search bar without requiring coupling through PluginPage.
  useEffect(() => {
    if (!seededInitial.current) {
      seededInitial.current = true
      const initial = rootRef.current?.closest('[data-feed-query]')?.getAttribute('data-feed-query')
      if (initial) {
        setQuery(initial)
        onQueryChange?.(initial)
      }
    }
    const handler = (event: Event) => {
      const custom = event as CustomEvent<{ query?: string; submit?: boolean } | null | undefined>
      const detail = custom.detail
      if (!detail || typeof detail.query !== 'string') return
      const next = detail.query
      setQuery(next)
      onQueryChange?.(next)
      if (detail.submit && next.trim()) runSearch(next)
      else if (!next.trim()) clearSearch()
    }
    window.addEventListener('orsus:feed-query-sync', handler)
    return () => { window.removeEventListener('orsus:feed-query-sync', handler) }
  }, [clearSearch, onQueryChange, runSearch])

  const sourceNameById = useMemo(
    () => new Map(sources.map(src => [src.id, src.name])),
    [sources],
  )

  const presetSources = useMemo(
    () => PRESET_SOURCE_NAMES
      .map(name => sources.find(src => src.name === name && presetFlow(src) !== undefined))
      .filter((src): src is FeedSource => src !== undefined),
    [sources],
  )

  const rssSource = useMemo(
    () => sources.find(src => src.name === RSS_SOURCE_NAME && src.available.includes('F2')),
    [sources],
  )

  const collectedRows = useMemo<StreamRow[]>(() => {
    const rows: StreamRow[] = [...quickItems]
    const seen = new Set(rows.map(row => row.key))
    for (const sub of subscriptions) {
      if (!sub.snapshot) continue
      const sourceName = sourceNameById.get(sub.source) ?? sub.source
      for (const item of sub.snapshot.items) {
        const key = JSON.stringify([sub.source, sub.resource, item.ref ?? item.id])
        if (seen.has(key)) continue
        seen.add(key)
        rows.push({
          key,
          source: sub.source,
          item: item.sourceName ? item : { ...item, sourceName },
          origin: `${sourceName} · ${t(sub.flow)}`,
        })
      }
    }
    return rows
  }, [quickItems, sourceNameById, subscriptions, t])

  const filteredLocalRows = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    return collectedRows.filter(({ item, source }) => {
      if (mediaFilter !== 'all' && resolveFeedMediaType(item) !== mediaFilter) return false
      if (sourceFilter && source !== sourceFilter) return false
      if (!trimmed) return true
      const haystack = [item.title, item.excerpt, item.summary, item.author, item.sourceName, ...(item.tags ?? [])]
        .filter(Boolean).join(' ').toLowerCase()
      return haystack.includes(trimmed)
    })
  }, [collectedRows, mediaFilter, query, sourceFilter])

  const filteredSearchHits = useMemo(() => {
    if (searchState.status !== 'ok') return []
    return searchState.rows.filter(({ hit }) => {
      if (mediaFilter !== 'all' && resolveFeedMediaType(hit.item) !== mediaFilter) return false
      if (sourceFilter && hit.source !== sourceFilter) return false
      return true
    })
  }, [mediaFilter, searchState, sourceFilter])

  function publishItems(source: FeedSourceId, resource: string | undefined, name: string, items: ParsedFeedItem[]): void {
    const incoming = items.map(item => ({
      key: JSON.stringify([source, resource, item.ref ?? item.id]),
      source,
      item: item.sourceName ? item : { ...item, sourceName: name },
      origin: item.sourceName ?? name,
    }))
    const keys = new Set(incoming.map(row => row.key))
    setQuickItems(previous => [...incoming, ...previous.filter(row => !keys.has(row.key))])
  }

  async function subscribePreset(preset: FeedSource) {
    const chosenFlow = presetFlow(preset)
    if (!chosenFlow) return
    if (!upsertSubscription || !read) {
      setRssStatus('error')
      return
    }
    setRssStatus('busy')
    try {
      const res = await read(preset.id, chosenFlow)
      if (res.status !== 'ok') {
        setRssStatus('readError')
        return
      }
      await upsertSubscription({ source: preset.id, flow: chosenFlow, enabled: true })
      onSubscriptionsChanged?.()
      publishItems(preset.id, undefined, preset.name, res.items)
      setRssStatus('ok')
    } catch {
      setRssStatus('error')
    }
  }

  async function submitRssUrl() {
    const trimmed = rssUrl.trim()
    const parsed = URL.parse(trimmed)
    if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      setRssStatus('invalid')
      return
    }
    if (!rssSource || !upsertSubscription || !readInput) {
      setRssStatus('error')
      return
    }
    setRssStatus('busy')
    try {
      const res = await readInput(rssSource.id, 'F2', parsed.href)
      if (res.status !== 'ok') {
        setRssStatus('readError')
        return
      }
      await upsertSubscription({ source: rssSource.id, flow: 'F2', resource: parsed.href, enabled: true })
      onSubscriptionsChanged?.()
      const host = parsed.hostname.replace(/^www\./, '')
      publishItems(rssSource.id, parsed.href, host, res.items)
      setRssUrl('')
      setRssStatus('ok')
    } catch {
      setRssStatus('error')
    }
  }

  const mediaPills: readonly { readonly id: MediaFilter; readonly label: string }[] = [
    { id: 'all', label: t('mediaFilterAll') },
    { id: 'article', label: t('mediaFilterArticle') },
    { id: 'video', label: t('mediaFilterVideo') },
    { id: 'image', label: t('mediaFilterImage') },
  ]

  const selectableSources = useMemo(() => {
    const subscribedIds = new Set(subscriptions.map(sub => sub.source))
    return [...sources]
      .sort((a, b) => Number(subscribedIds.has(b.id)) - Number(subscribedIds.has(a.id)) || a.name.localeCompare(b.name))
  }, [sources, subscriptions])

  const showQuickRssButton = Boolean(rssSource || presetSources.length > 0)

  return (
    <div ref={rootRef} className={css.discoveryShell}>
      <section className={css.discoveryBar} aria-label={t('crossSearchLabel')}>
        <form
          className={css.discoverySearchRow}
          onSubmit={(event) => {
            event.preventDefault()
            runSearch(query)
          }}
        >
          <label className={css.discoverySearchField}>
            <span className={css.srOnly}>{t('crossSearchLabel')}</span>
            <Input
              type="search"
              maxLength={512}
              value={query}
              placeholder={t('crossSearchPlaceholder')}
              icon={<IconSearchOutlineRegular size={16} />}
              onChange={(event) => {
                const next = event.currentTarget.value
                setQuery(next)
                onQueryChange?.(next)
                if (!next.trim()) clearSearch()
              }}
            />
          </label>
          {(searchItems || desktop?.search) && (
            <Button size="sm" type="submit" variant="primary" disabled={!query.trim() || searchState.status === 'loading'}>
              {t('submitSearch')}
            </Button>
          )}
          {showQuickRssButton && (
            <Button size="sm"
              type="button"
              variant="secondary"
              disabled={rssStatus === 'busy'}
              aria-expanded={rssOpen}
              onClick={() => { setRssOpen(open => !open); setRssStatus('idle') }}
            >
              {t('quickRssToggle')}
            </Button>
          )}
        </form>

        <div className={css.discoveryFilters}>
          <div className={css.mediaPills} role="group" aria-label={t('mediaFilterGroup')}>
            {mediaPills.map(pill => (
              <Button
                key={pill.id}
                type="button"
                variant={mediaFilter === pill.id ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={mediaFilter === pill.id}
                onClick={() => {
                  setMediaFilter(pill.id)
                  if (searchState.status !== 'idle' && query.trim()) runSearch(query, pill.id, sourceFilter)
                }}
              >
                {pill.label}
              </Button>
            ))}
          </div>
          <div className={css.discoveryRightControls}>
            <div className={css.layoutToggle} role="group" aria-label={t('layoutToggleGroup')}>
              <Button
                type="button"
                variant={layout === 'board' ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={layout === 'board'}
                onClick={() => { setLayout('board') }}
              >
                {t('viewBoard')}
              </Button>
              <Button
                type="button"
                variant={layout === 'list' ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={layout === 'list'}
                onClick={() => { setLayout('list') }}
              >
                {t('viewCompactList')}
              </Button>
            </div>
            {selectableSources.length > 1 && (
              <div className={css.sourceSelectWrap}>
                <kit.SelectMenu
                  size="sm"
                  matchWidth={false}
                  ariaLabel={t('sourceFilterLabel')}
                  value={sourceFilter}
                  options={[{ id: '', label: t('allSourcesOption') }, ...selectableSources.map(src => ({ id: src.id, label: src.name }))]}
                  onChange={(next) => {
                    setSourceFilter(next)
                    if (searchState.status !== 'idle' && query.trim()) runSearch(query, mediaFilter, next)
                  }}
                />
              </div>
            )}
          </div>
        </div>

        {rssOpen && (
          <div className={css.quickRssPanel}>
            {rssSource && (
              <PublisherFeeds t={t} value={rssUrl} disabled={rssStatus === 'busy'}
                onSelect={(url) => { setRssUrl(url); setRssStatus('idle') }} />
            )}
            {rssSource && (
              <form
                className={css.quickRssForm}
                onSubmit={(event) => {
                  event.preventDefault()
                  void submitRssUrl()
                }}
              >
                <Input
                  type="url"
                  disabled={rssStatus === 'busy'}
                  value={rssUrl}
                  placeholder={t('quickRssPlaceholder')}
                  aria-label={t('quickRssHeading')}
                  onChange={(event) => { setRssUrl(event.currentTarget.value); setRssStatus('idle') }}
                />
                <Button size="sm" type="submit" variant="secondary" disabled={rssStatus === 'busy' || !rssUrl.trim()}>
                  {t('quickRssSubmit')}
                </Button>
              </form>
            )}
            {presetSources.length > 0 && (
              <div className={css.presetRow}>
                <span className={css.presetLabel}>{t('quickRssPresets')}</span>
                <div className={css.presetChips}>
                  {presetSources.map(preset => (
                    <Button
                      key={preset.id}
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={rssStatus === 'busy'}
                      onClick={() => { void subscribePreset(preset) }}
                    >
                      {`+ ${preset.name}`}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {rssStatus === 'ok' && <p role="status" className={css.itemNotice}>{t('quickRssSubscribed')}</p>}
            {rssStatus === 'invalid' && <ErrorBar onDismiss={() => { setRssStatus('idle') }}>{t('quickRssInvalidUrl')}</ErrorBar>}
            {rssStatus === 'readError' && <ErrorBar onDismiss={() => { setRssStatus('idle') }}>{t('failed')}</ErrorBar>}
            {rssStatus === 'error' && <ErrorBar onDismiss={() => { setRssStatus('idle') }}>{t('subscriptionError')}</ErrorBar>}
          </div>
        )}
      </section>

      {searchState.status === 'loading' && (
        <p role="status" className={css.itemNotice}>{t('searching')}</p>
      )}
      {searchState.status === 'error' && (
        <ErrorBar onDismiss={() => { setSearchState({ status: 'idle' }) }}>{t('searchFailed')}</ErrorBar>
      )}
      {searchState.status === 'ok' && (
        <section className={css.streamSection} aria-label={t('crossSearchResults')} data-feed-stream="search">
          <div className={css.streamHeader}>
            <h2>{`${t('crossSearchResults')} · ${searchState.query}`}</h2>
            <span className={css.resultCount}>{filteredSearchHits.length}</span>
          </div>
          {searchState.partial && <p role="status" className={css.itemNotice}>{t('partialSearch')}</p>}
          {filteredSearchHits.length === 0 ? (
            <EmptyState compact illustration="search-none" title={t('crossSearchEmpty')} body={t('crossSearchEmptyBody')} />
          ) : (
            <ul className={css.mediaGrid} data-layout={layout}>
              {filteredSearchHits.map(({ hit, via }) => {
                const sourceName = hit.item.sourceName ?? sourceNameById.get(hit.source) ?? hit.source
                const badge = hit.origin === 'discovery' || hit.origin === 'live'
                  ? `${sourceName} · ${t('liveDiscoveryBadge')}`
                  : hit.flow
                    ? `${sourceName} · ${t(hit.flow)}`
                    : sourceName
                return (
                  <li key={`${via}:${hit.source}:${hit.ref}`} className={css.mediaGridItem} data-media-type={resolveFeedMediaType(hit.item)}>
                    <FeedItem item={hit.item} itemRef={hit.ref} origin={badge} readItem={via === 'desktop' ? desktopReadItem : readItem} askAgent={askAgent} t={t} />
                  </li>
                )
              })}
            </ul>
          )}
          {searchState.truncated && <p role="status" className={css.itemNotice}>{t('searchTruncated')}</p>}
        </section>
      )}

      {searchState.status === 'idle' && filteredLocalRows.length > 0 && (
        <section className={css.streamSection} aria-label={t('recentStreamHeading')} data-feed-stream="collected">
          <div className={css.streamHeader}>
            <h2>{t('recentStreamHeading')}</h2>
            <span className={css.resultCount}>{filteredLocalRows.length}</span>
          </div>
          <ul className={css.mediaGrid} data-layout={layout}>
            {filteredLocalRows.map(row => (
              <li key={row.key} className={css.mediaGridItem} data-media-type={resolveFeedMediaType(row.item)}>
                <FeedItem item={row.item} itemRef={row.item.ref} origin={row.origin} readItem={readItem} askAgent={askAgent} t={t} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
