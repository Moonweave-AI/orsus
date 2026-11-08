/** Feed item metadata and on-demand content, rendered as plain text. */
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { FeedItemRef, FeedItemResult, ParsedFeedItem } from '@moonweaveai/dsh-feed-collector/types'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import css from './FeedPage.module.css'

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

function readableText(text: string, format: 'text' | 'html') {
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

/** Look up text for a reference supplied by the Feed service. */
export type ReadFeedItem = (ref: FeedItemRef) => Promise<FeedItemResult>

type ItemProps = PropsLocale<'feed'> & {
  item: ParsedFeedItem
  itemRef?: FeedItemRef | undefined
  origin?: string | undefined
  readItem?: ReadFeedItem | undefined
}

/**
 * Render one item with its available metadata and reader.
 * @param props - item metadata, content lookup, and localized labels.
 * @returns item article.
 */
export function FeedItem({ item, itemRef = item.ref, origin, readItem, t }: ItemProps) {
  const titleId = useId()
  const [detail, setDetail] = useState<{ ref: FeedItemRef; value: FeedItemResult | 'loading' | 'failed' }>()
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [itemRef, readItem])
  const active = detail?.ref === itemRef ? detail : undefined
  const content = typeof active?.value === 'object' && active.value.status === 'ok' ? active.value.content : undefined
  const href = webLink(item.url)
  function toggleDetail() {
    if (!itemRef || !readItem) return
    const current = ++generation.current
    if (active && active.value !== 'failed') {
      setDetail(undefined)
      return
    }
    setDetail({ ref: itemRef, value: 'loading' })
    void readItem(itemRef).then(
      (value) => { if (generation.current === current) setDetail({ ref: itemRef, value }) },
      () => { if (generation.current === current) setDetail({ ref: itemRef, value: 'failed' }) },
    )
  }
  return <article>
    <h3 id={titleId}>{href ? <a href={href} target="_blank" rel="noreferrer">{item.title}</a> : item.title}</h3>
    {(origin || item.publishedAt) && <p className={css.metadata}>
      {origin}{origin && item.publishedAt && ' · '}{item.publishedAt && <time>{item.publishedAt}</time>}
    </p>}
    {item.summary && content?.kind !== 'summary' && <p>{item.summary}</p>}
    {itemRef && readItem && <Button size="sm" variant="outline" aria-expanded={Boolean(active)} aria-describedby={titleId} onClick={toggleDetail}>
      {t(active?.value === 'failed' ? 'retryItem' : active ? 'closeItem' : 'readItem')}
    </Button>}
    {active?.value === 'loading' && <p role="status">{t('reading')}</p>}
    {active?.value === 'failed' && <p role="alert">{t('detailFailed')}</p>}
    {(content?.kind === 'unavailable' || (typeof active?.value === 'object' && active.value.status === 'unavailable')) &&
      <p>{t(content?.kind === 'unavailable' && content.reason === 'account-access' ? 'detailAccountAccess' : 'detailUnavailable')}</p>}
    {content && content.kind !== 'unavailable' && <div className={css.detail}>
      <h4>{t(content.kind === 'full' ? 'fullText' : content.origin === 'native' ? 'platformSummary'
        : content.origin === 'public-article' ? 'publicArticleExcerpt' : content.origin === 'web-index' ? 'webSearchSnippet'
          : content.origin === 'crossref' ? 'crossrefAbstract' : 'savedSummary')}</h4>
      {content.origin === 'native' && <p className={css.metadata}>{t('fromPlatform')}</p>}
      <p>{readableText(content.text, content.format)}</p>
      {content.truncated && <p>{t('detailTruncated')}</p>}
    </div>}
  </article>
}
