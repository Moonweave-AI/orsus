/** Media-distinct feed item cards (Video, Image with Lightbox, Article with Reader Drawer) and localized timestamp formatting. */
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { FeedItemRef, FeedItemResult, FeedMediaType, ParsedFeedItem } from '@moonweaveai/dsh-feed-collector/types'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import css from './FeedPage.module.css'

const ISO_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/
const VIDEO_URL_RE = new RegExp(
  '(?:youtube\\.com/(?:watch\\b|shorts/|embed/|live/)|youtu\\.be/|bilibili\\.com/video/|b23\\.tv/'
  + '|vimeo\\.com/\\d+|douyin\\.com/video/|\\.(?:mp4|webm|m3u8|mov)(?:[?#]|$))',
  'i',
)
const DIRECT_VIDEO_FILE_RE = /\.(?:mp4|webm|mov|ogv)(?:[?#]|$)/i
const PLACEHOLDER_EXCERPT_RE = /^(?:[-—–_·•.…\s]+|null|undefined|n\/a|none|暂无简介|无简介|暂无描述|暂无内容)$/iu
const HTTPS_UPGRADE_MEDIA_HOSTS = [
  'hdslb.com', 'sinaimg.cn', 'xhscdn.com', 'zhimg.com', 'doubanio.com', 'ytimg.com', 'bilibili.com',
] as const

function mediaImageLink(value: string | undefined): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return undefined
  const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
  try {
    const url = new URL(normalized)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined
    const host = url.hostname.toLowerCase()
    if (url.protocol === 'http:' && HTTPS_UPGRADE_MEDIA_HOSTS.some(domain => host === domain || host.endsWith(`.${domain}`))) {
      url.protocol = 'https:'
    }
    return url.href
  } catch {
    return undefined
  }
}

/**
 * Format an ISO timestamp or date string into a readable localized label.
 * @param value - ISO date or timestamp string supplied by a feed provider or snapshot.
 * @param locale - active UI locale (`'en'` or `'zh'`).
 * @returns human-readable date/time string, or `value` unchanged when not an ISO timestamp.
 */
export function formatFeedTime(value: string, locale: 'en' | 'zh' = 'en'): string {
  const trimmed = value.trim()
  if (!ISO_DATE_ONLY.test(trimmed) && !ISO_DATETIME.test(trimmed)) return value
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return value
  const tag = locale === 'zh' ? 'zh-CN' : 'en-US'
  const dateText = new Intl.DateTimeFormat(tag, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(parsed)
  if (ISO_DATE_ONLY.test(trimmed)) return dateText
  const timeText = new Intl.DateTimeFormat(tag, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(parsed)
  return `${dateText} · ${timeText}`
}

/**
 * Restrict navigation from feed content to web URLs.
 * @param value - destination supplied by the provider.
 * @returns a canonical web URL, if the destination is allowed.
 */
export function webLink(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : undefined
  } catch {
    return undefined
  }
}

/**
 * Determine the visual card layout for a feed item (`video`, `image`, or `article`).
 * @param item - Feed item metadata.
 * @returns Resolved media presentation category.
 */
export function resolveFeedMediaType(item: ParsedFeedItem): FeedMediaType {
  if (item.mediaType === 'video' || item.mediaType === 'image' || item.mediaType === 'article') return item.mediaType
  if (item.videoUrl || (item.url && VIDEO_URL_RE.test(item.url))) return 'video'
  const imageCount = item.images?.length ?? 0
  if (imageCount >= 2) return 'image'
  const textLen = (item.bodyText ?? item.excerpt ?? item.summary ?? '').length
  if (imageCount === 1 && textLen < 180) return 'image'
  return 'article'
}

function readableText(text: string, format: 'text' | 'html'): string {
  if (format === 'text') return text
  const template = document.createElement('template')
  template.innerHTML = text
  template.content.querySelectorAll('script,style,noscript,template').forEach((node) => { node.remove() })
  template.content.querySelectorAll('br,p,div,li,h1,h2,h3,h4,h5,h6,blockquote').forEach((node) => {
    const previous = node.previousSibling
    if (node.localName !== 'br' && previous?.nodeType === Node.TEXT_NODE && previous.textContent?.trim()) {
      node.before('\n')
    }
    node.after('\n')
  })
  return template.content.textContent.trim()
}

function cleanExcerptText(item: ParsedFeedItem): string | undefined {
  const pick = (candidate: string | undefined): string | undefined => {
    if (!candidate) return undefined
    const stripped = /<\/?[a-z][^>]*>/i.test(candidate)
      ? readableText(candidate, 'html').replace(/\s+/g, ' ').trim()
      : candidate.trim()
    if (!stripped || PLACEHOLDER_EXCERPT_RE.test(stripped)) return undefined
    return stripped
  }
  return pick(item.excerpt) ?? pick(item.summary)
}

function estimateReadingMinutes(item: ParsedFeedItem): number | undefined {
  const text = item.bodyText ?? item.excerpt ?? item.summary
  if (!text || text.length < 220) return undefined
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const words = text.replace(/[\u4e00-\u9fff]/g, ' ').trim().split(/\s+/).filter(Boolean).length
  const mins = Math.max(1, Math.round(cjk / 350 + words / 220))
  return mins
}

function sendItemToAgent(item: ParsedFeedItem, sourceLabel: string | undefined, onDone: () => void): void {
  const prompt = [
    `Analyze this ${resolveFeedMediaType(item)} item from ${sourceLabel ?? item.sourceName ?? 'Feeds'}:`,
    `Title: ${item.title}`,
    ...(item.author ? [`Author: ${item.author}`] : []),
    ...(item.url ? [`URL: ${item.url}`] : []),
    ...(item.excerpt ?? item.summary ? [`Summary: ${cleanExcerptText(item)}`] : []),
  ].join('\n')
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('dsh:feed-ask-agent', {
      detail: { title: item.title, url: item.url, prompt, source: sourceLabel ?? item.sourceName },
    }))
  }
  const clip = typeof navigator !== 'undefined' ? (navigator as { readonly clipboard?: Clipboard }).clipboard : undefined
  if (clip !== undefined) {
    void clip.writeText(prompt).then(onDone, onDone)
  } else {
    onDone()
  }
}

/** Look up text for a reference supplied by the Feed service. */
export type ReadFeedItem = (ref: FeedItemRef) => Promise<FeedItemResult>

type ItemProps = PropsLocale<'feed'> & {
  item: ParsedFeedItem
  itemRef?: FeedItemRef | undefined
  origin?: string | undefined
  readItem?: ReadFeedItem | undefined
}

function PlayIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5.14v13.72a1 1 0 0 0 1.53.85l11.14-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14Z" />
    </svg>
  )
}

function FilmWaveIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
      <line x1="4" y1="10" x2="4" y2="14" />
      <line x1="8" y1="6" x2="8" y2="18" />
      <line x1="12" y1="4" x2="12" y2="20" />
      <line x1="16" y1="8" x2="16" y2="16" />
      <line x1="20" y1="10" x2="20" y2="14" />
    </svg>
  )
}

/**
 * Render one media-distinct feed card (`video`, `image`, or `article`) with Lightbox and Reader Drawer.
 * @param props - item metadata, content lookup, optional origin attribution, and localized labels.
 * @returns styled media card article.
 */
export function FeedItem({ item, itemRef = item.ref, origin, readItem, t }: ItemProps) {
  const titleId = useId()
  const [detail, setDetail] = useState<{ ref?: FeedItemRef; open: boolean; value: FeedItemResult | 'loading' | 'failed' | 'local' }>()
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const [coverFailed, setCoverFailed] = useState(false)
  const [askedAi, setAskedAi] = useState(false)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [itemRef, readItem])

  const mediaType = resolveFeedMediaType(item)
  const href = webLink(item.url)
  const videoHref = webLink(item.videoUrl) ?? (mediaType === 'video' ? href : undefined)
  const coverHref = !coverFailed ? mediaImageLink(item.coverUrl) : undefined
  const gallery = (item.images ?? [])
    .map(url => mediaImageLink(url))
    .filter((url): url is string => url !== undefined)
  const mediaImages = gallery.length > 0 ? gallery : (coverHref ? [coverHref] : [])
  const locale = t('localeCode') === 'zh' ? 'zh' : 'en'
  const excerpt = cleanExcerptText(item)
  const sourceLabel = origin ?? item.sourceName
  const readingMins = mediaType === 'article' ? estimateReadingMinutes(item) : undefined

  const active = detail && (!itemRef || detail.ref === itemRef) && detail.open ? detail : undefined
  const content = active && typeof active.value === 'object' && active.value.status === 'ok' ? active.value.content : undefined

  useEffect(() => {
    if (lightboxIndex === null && !active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (lightboxIndex !== null) setLightboxIndex(null)
        else setDetail(undefined)
      } else if (lightboxIndex !== null && mediaImages.length > 1) {
        if (event.key === 'ArrowRight') setLightboxIndex(idx => idx === null ? null : (idx + 1) % mediaImages.length)
        else if (event.key === 'ArrowLeft') setLightboxIndex(idx => idx === null ? null : (idx - 1 + mediaImages.length) % mediaImages.length)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [lightboxIndex, active, mediaImages.length])

  function toggleReader() {
    if (active && active.value !== 'failed') {
      setDetail(undefined)
      return
    }
    if (itemRef && readItem) {
      const current = ++generation.current
      setDetail({ ref: itemRef, open: true, value: 'loading' })
      void readItem(itemRef).then(
        (value) => { if (generation.current === current) setDetail({ ref: itemRef, open: true, value }) },
        () => { if (generation.current === current) setDetail({ ref: itemRef, open: true, value: 'failed' }) },
      )
      return
    }
    setDetail({ open: true, value: 'local' })
  }

  const canOpenReader = Boolean((itemRef && readItem) || item.bodyText || excerpt || videoHref)
  const readButtonLabel = active?.value === 'failed'
    ? t('retryItem')
    : active
      ? t('closeItem')
      : mediaType === 'video' && !(itemRef && readItem)
        ? t('previewVideo')
        : t('readItem')

  const renderMetadata = () => (
    <p className={css.metadata}>
      <span className={css.mediaBadge} data-media-badge={mediaType}>
        {t(mediaType === 'video' ? 'mediaBadgeVideo' : mediaType === 'image' ? 'mediaBadgeImage' : 'mediaBadgeArticle')}
      </span>
      {sourceLabel && <span className={css.originBadge}>{sourceLabel}</span>}
      {item.author && <span className={css.authorLabel}>{item.author}</span>}
      {item.publishedAt && <time className={css.itemTime} dateTime={item.publishedAt}>{formatFeedTime(item.publishedAt, locale)}</time>}
      {readingMins !== undefined && <span className={css.readingTime}>{readingMins} {t('readingTimeUnit')}</span>}
    </p>
  )

  const renderFooter = () => (
    <div className={css.itemFooter}>
      {canOpenReader && (
        <Button
          size="sm"
          variant="outline"
          className={css.itemReadButton}
          aria-expanded={Boolean(active)}
          aria-describedby={titleId}
          onClick={toggleReader}
        >
          {readButtonLabel}
        </Button>
      )}
      {href && (
        <a className={css.itemActionLink} href={href} target="_blank" rel="noreferrer">
          {mediaType === 'video' ? t('watchVideo') : t('openOriginal')}
        </a>
      )}
      <Button
        size="sm"
        variant="ghost"
        className={css.itemAskButton}
        onClick={() => { sendItemToAgent(item, sourceLabel, () => { setAskedAi(true) }) }}
      >
        {askedAi ? t('askAgentCopied') : t('askAgent')}
      </Button>
    </div>
  )

  const renderReaderDrawer = () => {
    if (!active) return null
    const localBody = item.bodyText ?? excerpt
    const isDirectVideo = Boolean(videoHref && DIRECT_VIDEO_FILE_RE.test(videoHref))
    return (
      <div className={css.detail} data-drawer="true" role="dialog" aria-label={mediaType === 'video' ? t('videoDrawerTitle') : t('readerDrawerTitle')}>
        <div className={css.drawerHead}>
          <span className={css.drawerKicker}>{mediaType === 'video' ? t('videoDrawerTitle') : t('readerDrawerTitle')}</span>
          <Button size="sm" variant="ghost" className={css.drawerClose} onClick={() => { setDetail(undefined) }}>
            {t('closeDrawer')}
          </Button>
        </div>
        {mediaType === 'video' && (
          <div className={css.drawerVideoFrame}>
            {isDirectVideo && videoHref ? (
              <video className={css.drawerVideoPlayer} controls src={videoHref} poster={coverHref} />
            ) : coverHref ? (
              <div className={css.videoThumb}>
                <img className={css.videoThumbImg} src={coverHref} alt={item.title} loading="lazy" referrerPolicy="no-referrer" onError={() => { setCoverFailed(true) }} />
                {videoHref && (
                  <a className={css.videoPlayOverlay} href={videoHref} target="_blank" rel="noreferrer" aria-label={t('watchVideo')}>
                    <PlayIcon />
                  </a>
                )}
                {item.durationText && <span className={css.durationPill}>{item.durationText}</span>}
              </div>
            ) : (
              <div className={css.videoBanner} data-fallback="true">
                <div className={css.videoBannerLeft}>
                  <span className={css.videoBannerMotif} aria-hidden="true"><FilmWaveIcon /></span>
                  <div className={css.videoBannerMeta}>
                    {sourceLabel && <span className={css.videoBannerSource}>{sourceLabel}</span>}
                    {item.author && <span className={css.videoBannerAuthor}>{item.author}</span>}
                  </div>
                </div>
                <div className={css.videoBannerRight}>
                  {item.durationText && <span className={css.durationInline}>{item.durationText}</span>}
                  {videoHref && (
                    <a className={css.videoBannerPlay} href={videoHref} target="_blank" rel="noreferrer" aria-label={t('watchVideo')}>
                      <PlayIcon />
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
        {active.value === 'loading' && <p role="status" className={css.itemNotice}>{t('reading')}</p>}
        {active.value === 'failed' && <p role="alert" className={css.itemError}>{t('detailFailed')}</p>}
        {(content?.kind === 'unavailable' || (typeof active.value === 'object' && active.value.status === 'unavailable')) && (
          <p className={css.itemNotice}>
            {t(content?.kind === 'unavailable' && content.reason === 'account-access' ? 'detailAccountAccess' : 'detailUnavailable')}
          </p>
        )}
        {content && content.kind !== 'unavailable' && (
          <>
            <h4>
              {t(content.kind === 'full' ? 'fullText' : content.origin === 'native' ? 'platformSummary'
                : content.origin === 'public-article' ? 'publicArticleExcerpt' : content.origin === 'web-index' ? 'webSearchSnippet'
                  : content.origin === 'crossref' ? 'crossrefAbstract' : 'savedSummary')}
            </h4>
            {content.origin === 'native' && <p className={css.metadata}>{t('fromPlatform')}</p>}
            <p className={css.detailBody}>{readableText(content.text, content.format)}</p>
            {content.truncated && <p className={css.itemNotice}>{t('detailTruncated')}</p>}
          </>
        )}
        {active.value === 'local' && localBody && (
          <>
            <h4>{t(item.bodyText ? 'fullText' : 'savedSummary')}</h4>
            <p className={css.detailBody}>{localBody}</p>
          </>
        )}
      </div>
    )
  }

  const renderLightbox = () => {
    if (lightboxIndex === null) return null
    const currentUrl = mediaImages[lightboxIndex]
    if (!currentUrl) return null
    return (
      <div
        className={css.lightboxBackdrop}
        role="dialog"
        aria-modal="true"
        aria-label={t('lightboxTitle')}
        onClick={(event) => { if (event.target === event.currentTarget) setLightboxIndex(null) }}
      >
        <div className={css.lightboxCard}>
          <div className={css.lightboxBar}>
            <span className={css.lightboxCount}>{`${lightboxIndex + 1} / ${mediaImages.length}`}</span>
            <Button size="sm" variant="ghost" onClick={() => { setLightboxIndex(null) }}>{t('closeDrawer')}</Button>
          </div>
          <div className={css.lightboxStage}>
            {mediaImages.length > 1 && (
              <Button
                size="sm"
                variant="outline"
                aria-label={t('lightboxPrev')}
                onClick={() => { setLightboxIndex((lightboxIndex - 1 + mediaImages.length) % mediaImages.length) }}
              >‹</Button>
            )}
            <img className={css.lightboxImg} src={currentUrl} alt={item.title} loading="lazy" referrerPolicy="no-referrer" />
            {mediaImages.length > 1 && (
              <Button
                size="sm"
                variant="outline"
                aria-label={t('lightboxNext')}
                onClick={() => { setLightboxIndex((lightboxIndex + 1) % mediaImages.length) }}
              >›</Button>
            )}
          </div>
          <div className={css.lightboxCaption}>
            <strong>{item.title}</strong>
            {href && <a href={href} target="_blank" rel="noreferrer">{t('openOriginal')}</a>}
          </div>
        </div>
      </div>
    )
  }

  if (mediaType === 'video') {
    return (
      <article className={`${css.itemCard} ${css.videoCard}`} data-media-type="video">
        <button
          type="button"
          className={css.videoThumbButton}
          aria-label={item.title}
          onClick={toggleReader}
        >
          {coverHref ? (
            <span className={css.videoThumb}>
              <img className={css.videoThumbImg} src={coverHref} alt={item.title} loading="lazy" referrerPolicy="no-referrer" onError={() => { setCoverFailed(true) }} />
              <span className={css.videoPlayBadge} aria-hidden="true"><PlayIcon /></span>
              {item.durationText && <span className={css.durationPill}>{item.durationText}</span>}
            </span>
          ) : (
            <span className={css.videoBanner} data-fallback="true">
              <span className={css.videoBannerLeft}>
                <span className={css.videoBannerMotif} aria-hidden="true"><FilmWaveIcon /></span>
                <span className={css.videoBannerMeta}>
                  <span className={css.videoBannerSource}>{sourceLabel ?? t('mediaBadgeVideo')}</span>
                  {item.author && <span className={css.videoBannerAuthor}>{item.author}</span>}
                </span>
              </span>
              <span className={css.videoBannerRight}>
                {item.durationText && <span className={css.durationInline}>{item.durationText}</span>}
                <span className={css.videoBannerPlay} aria-hidden="true"><PlayIcon /></span>
              </span>
            </span>
          )}
        </button>
        <div className={css.cardBody}>
          <h3 id={titleId} className={css.itemTitle}>
            {href ? <a className={css.itemLink} href={href} target="_blank" rel="noreferrer">{item.title}</a> : item.title}
          </h3>
          {renderMetadata()}
          {excerpt && content?.kind !== 'summary' && <p className={`${css.itemSummary} ${css.clamp2}`}>{excerpt}</p>}
          {renderFooter()}
          {renderReaderDrawer()}
        </div>
      </article>
    )
  }

  if (mediaType === 'image') {
    const visibleImages = mediaImages.slice(0, 3)
    const overflow = Math.max(0, mediaImages.length - 3)
    return (
      <article className={`${css.itemCard} ${css.imageCard}`} data-media-type="image">
        {visibleImages.length > 0 && (
          <div className={css.imageGrid} data-count={visibleImages.length}>
            {visibleImages.map((src, index) => (
              <button
                key={src}
                type="button"
                className={css.imageTile}
                aria-label={`${item.title} (${index + 1})`}
                onClick={() => { setLightboxIndex(index) }}
              >
                <img className={css.imageTileImg} src={src} alt={item.title} loading="lazy" referrerPolicy="no-referrer" />
                {index === 2 && overflow > 0 && <span className={css.imageOverflow}>{`+${overflow}`}</span>}
              </button>
            ))}
          </div>
        )}
        <div className={css.cardBody}>
          <h3 id={titleId} className={css.itemTitle}>
            {href ? <a className={css.itemLink} href={href} target="_blank" rel="noreferrer">{item.title}</a> : item.title}
          </h3>
          {renderMetadata()}
          {excerpt && content?.kind !== 'summary' && <p className={`${css.itemSummary} ${css.clamp2}`}>{excerpt}</p>}
          {renderFooter()}
          {renderReaderDrawer()}
        </div>
        {renderLightbox()}
      </article>
    )
  }

  return (
    <article className={`${css.itemCard} ${css.articleCard}`} data-media-type="article">
      <div className={css.articleRow}>
        <div className={css.articleMain}>
          <h3 id={titleId} className={css.itemTitle}>
            {href ? <a className={css.itemLink} href={href} target="_blank" rel="noreferrer">{item.title}</a> : item.title}
          </h3>
          {renderMetadata()}
          {excerpt && content?.kind !== 'summary' && <p className={`${css.itemSummary} ${css.clamp3}`}>{excerpt}</p>}
          {item.tags && item.tags.length > 0 && (
            <div className={css.tagRow}>
              {item.tags.slice(0, 4).map(tag => <span key={tag} className={css.tagChip}>{tag}</span>)}
            </div>
          )}
        </div>
        {coverHref && (
          <button
            type="button"
            className={css.articleThumbBtn}
            aria-label={item.title}
            onClick={() => { setLightboxIndex(0) }}
          >
            <img className={css.articleThumb} src={coverHref} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => { setCoverFailed(true) }} />
          </button>
        )}
      </div>
      {renderFooter()}
      {renderReaderDrawer()}
      {renderLightbox()}
    </article>
  )
}
