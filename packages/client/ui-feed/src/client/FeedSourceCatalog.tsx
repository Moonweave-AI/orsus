/** Searchable source catalog with connection evidence kept separate from public access, aligned with Customize. */
import { useEffect, useId, useRef, useState } from 'react'
import { Button, EmptyState, Input, LinkIconMedium, IconSearchOutlineRegular, IconChevronRightOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { FeedSource, FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { FeedKey } from './locales.ts'
import css from './FeedPage.module.css'

/** Current connection evidence; public access never implies a saved account. */
export type CatalogConnection = 'connected' | 'disconnected' | 'checking' | 'unknown' | 'public' | 'saved-session'

const groupKeys = ['catalogSocial', 'catalogMedia', 'catalogDevelopment', 'catalogBusiness', 'catalogOther'] as const
type Group = typeof groupKeys[number]
const sourceIdSites: Readonly<Record<string, string>> = { 'feed-d077d0b18e19cd2e': 'https://www.douyin.com' }
const featuredNames = ['RSS / Atom 任意网站', 'Bilibili', '知乎', 'GitHub']
const sourceSites: Readonly<Record<string, string>> = {
  Bilibili: 'https://www.bilibili.com', 小红书: 'https://www.xiaohongshu.com', 知乎: 'https://www.zhihu.com',
  微博: 'https://weibo.com',
  微信公众号文章: 'https://mp.weixin.qq.com', 微信公众号订阅: 'https://mp.weixin.qq.com', 微信视频号: 'https://weixin.qq.com',
  'X Twitter': 'https://x.com', GitHub: 'https://github.com', Gmail: 'https://mail.google.com',
  YouTube: 'https://www.youtube.com', Reddit: 'https://www.reddit.com', Spotify: 'https://open.spotify.com',
  Telegram: 'https://telegram.org', Discord: 'https://discord.com', Notion: 'https://www.notion.so',
}

function groupOf(source: FeedSource): Group {
  const category = Number.parseInt(source.category, 10)
  if ([1, 3, 11, 13, 21].includes(category)) return 'catalogSocial'
  if ([2, 4, 5, 9, 10, 12, 14, 17, 20].includes(category)) return 'catalogMedia'
  if ([6, 15, 16, 22, 24].includes(category)) return 'catalogDevelopment'
  if ([7, 8, 18, 19, 23].includes(category)) return 'catalogBusiness'
  return 'catalogOther'
}

/**
 * Render an existing platform mark or the source's own initial without fetching remote images.
 * @param props - Catalog identity and optional larger detail presentation.
 * @returns Decorative source identity.
 */
export function FeedSourceMark({ source, large = false }: { source: FeedSource; large?: boolean }) {
  const site = sourceIdSites[source.id] ?? sourceSites[source.name]
  const size = source.name === '小红书' ? large ? 52 : 42 : large ? 40 : 28
  return <span className={large ? css.sourceMarkLarge : css.sourceMark} aria-hidden="true">
    {site ? <LinkIconMedium kind="url" href={site} brandColors size={size} /> : source.name.slice(0, 1)}
  </span>
}

type CatalogProps = PropsLocale<'feed'> & {
  sources: readonly FeedSource[]
  publicSources: ReadonlySet<FeedSourceId>
  connections: Readonly<Record<string, CatalogConnection>>
  connectionScopes?: Readonly<Record<string, string>>
  externalQuery?: string | undefined
  onResetExternalQuery?: (() => void) | undefined
  active: boolean
  onSelect: (source: FeedSourceId) => void
}

const connectionLabels: Record<CatalogConnection, FeedKey> = {
  connected: 'catalogConnected', disconnected: 'catalogSignIn', checking: 'catalogChecking',
  unknown: 'catalogNotChecked', public: 'catalogPublic', 'saved-session': 'savedSession',
}

/**
 * Browse sources by their registry category, name and actual saved-account evidence.
 * @param props - Current catalog, connection evidence, optional synced query, navigation callback and locale.
 * @returns Filterable source cards; selecting a card opens its reader.
 */
export function FeedSourceCatalog({
  sources, publicSources, connections, connectionScopes, externalQuery, onResetExternalQuery, active, onSelect, t,
}: CatalogProps) {
  const catalogId = useId()
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState<Group | 'all'>('all')
  const [status, setStatus] = useState<'all' | 'public' | 'connected' | 'disconnected'>('all')
  const returnTarget = useRef<HTMLButtonElement | null>(null)
  useEffect(() => { if (active) returnTarget.current?.focus() }, [active])
  const effectiveQuery = externalQuery !== undefined ? externalQuery.trim() : query.trim()
  const matching = sources.filter(source => (group === 'all' || groupOf(source) === group)
    && (status === 'public' ? publicSources.has(source.id)
      : status === 'all' || connections[source.id] === status || status === 'connected' && connections[source.id] === 'saved-session')
    && `${source.name} ${source.category}`.toLocaleLowerCase().includes(effectiveQuery.toLocaleLowerCase()))
  const featured = status === 'all' && group === 'all' && !effectiveQuery
    ? featuredNames.flatMap(name => matching.filter(source => source.name === name)).slice(0, 3) : []
  const remaining = matching.filter(source => !featured.includes(source))
  const groups = groupKeys.filter(key => sources.some(source => groupOf(source) === key))
  const totals = {
    all: sources.length,
    public: sources.filter(source => publicSources.has(source.id)).length,
    connected: sources.filter(source => ['connected', 'saved-session'].includes(connections[source.id] ?? '')).length,
    disconnected: sources.filter(source => connections[source.id] === 'disconnected').length,
  }
  const statuses = [['all', 'catalogAll'], ['public', 'catalogPublic'], ['connected', 'catalogConnected'], ['disconnected', 'catalogSignIn']] as const
  const showPublic = status === 'public' || totals.public > 0 && totals.public < totals.all
  function card(source: FeedSource) {
    const connection = connections[source.id] ?? 'unknown'
    return <Button className={css.sourceCard} variant="ghost" key={source.id} aria-label={source.name} data-featured={featured.includes(source)}
      aria-describedby={`${catalogId}-${source.id}-status`} onClick={(event) => {
        returnTarget.current = event.currentTarget
        onSelect(source.id)
      }}>
      <FeedSourceMark source={source} />
      <span className={css.sourceCardContent}>
        <span className={css.sourceName}>{source.name}</span>
        <span className={css.sourceCategory}>{source.category.replace(/^\d+\s*/, '')}</span>
        <span className={css.cardMeta}>
          <span id={`${catalogId}-${source.id}-status`} className={css.connectionBadge} data-state={connection} title={connection === 'saved-session' ? t('catalogBrowserScope') : undefined}>
            {t(connectionLabels[connection])}{connectionScopes?.[source.id] ? ` · ${connectionScopes[source.id]}` : ''}</span>
          <span>{source.flows.length} {t('catalogFlowOptions')}</span>
        </span>
      </span>
      <IconChevronRightOutlineRegular size={14} className={css.cardArrow} />
    </Button>
  }
  return <section aria-label={t('catalogAll')} className={css.catalog}>
    <div className={css.catalogToolbar}>
      <div className={css.statusTabs} role="group" aria-label={t('catalogConnectionFilter')}>
        {statuses.filter(([value]) => value !== 'public' || showPublic).map(([value, key]) => <Button size="sm" variant={status === value ? 'secondary' : 'ghost'} key={value} aria-pressed={status === value}
          onClick={() => { setStatus(value) }}>{t(key)} <span className={css.count}>{totals[value]}</span></Button>)}
      </div>
      {externalQuery === undefined && <label className={css.catalogSearch}><span className={css.srOnly}>{t('search')}</span>
        <Input className={css.catalogSearchInput ?? ''} type="search" value={query} placeholder={t('search')} icon={<IconSearchOutlineRegular size={16} />}
          onChange={(event) => { setQuery(event.currentTarget.value) }} />
      </label>}
    </div>
    <div className={css.categoryChips} role="group" aria-label={t('catalogCategoryFilter')}>
      <Button size="sm" variant={group === 'all' ? 'secondary' : 'ghost'} aria-pressed={group === 'all'} onClick={() => { setGroup('all') }}>{t('catalogAllCategories')}</Button>
      {groups.map(key => <Button size="sm" key={key} variant={group === key ? 'secondary' : 'ghost'} aria-pressed={group === key}
        onClick={() => { setGroup(key) }}>{t(key)}</Button>)}
    </div>
    {featured.length > 0 && <section className={css.catalogSection} aria-label={t('catalogQuickStart')}>
      <h2>{t('catalogQuickStart')}</h2><div className={css.sourceGrid}>{featured.map(card)}</div>
    </section>}
    {remaining.length > 0 && <section className={css.catalogSection} aria-label={t('catalogBrowse')}>
      <h2>{t('catalogBrowse')} <span className={css.resultCount}>{matching.length}</span></h2>
      <div className={css.sourceGrid}>{remaining.map(card)}</div>
    </section>}
    {matching.length === 0 && <div role="status">
      <EmptyState illustration="search-none" title={t('catalogNoMatches')} body={t('catalogFilterHint')}
        action={<Button variant="secondary" size="md" onClick={() => { setQuery(''); setGroup('all'); setStatus('all'); onResetExternalQuery?.() }}>{t('catalogReset')}</Button>} />
    </div>}
  </section>
}
