/** Bounded-response normalization for RSS, Atom, and JSON Feed with rich media metadata extraction. */
import { assertNever } from '@moonweaveai/cantilune-util-values'
import { SyntaxValidator } from 'fast-xml-validator'
import { parseFeed as parseDocument } from 'feedsmith'
import {
  buildExcerpt, detectMediaType, extractHtmlImages, extractYouTubeVideoId, formatDuration,
  isImageUrl, isVideoUrl, looksLikeHtml, safeMediaUrl, stripHtmlToText, youtubeThumbnailUrl,
} from './media-extract.ts'
import type { FeedItemBody, ParsedFeedItem } from './types.ts'
export type { ParsedFeedItem } from './types.ts'

interface MediaHints {
  author?: string | undefined
  sourceName?: string | undefined
  sourceIcon?: string | undefined
  coverUrl?: string | undefined
  images?: readonly string[] | undefined
  videoUrl?: string | undefined
  duration?: number | string | undefined
  tags?: readonly string[] | undefined
}

interface MediaContentLike {
  url?: string | undefined
  type?: string | undefined
  medium?: string | undefined
  duration?: number | undefined
}

interface MediaNamespaceLike {
  thumbnails?: readonly { url?: string | undefined }[] | undefined
  contents?: readonly MediaContentLike[] | undefined
  groups?: readonly {
    thumbnails?: readonly { url?: string | undefined }[] | undefined
    contents?: readonly MediaContentLike[] | undefined
    player?: { url?: string | undefined } | undefined
    credits?: readonly { value?: string | undefined }[] | undefined
    description?: { value?: string | undefined } | undefined
  }[] | undefined
  player?: { url?: string | undefined } | undefined
  credits?: readonly { value?: string | undefined }[] | undefined
  description?: { value?: string | undefined } | undefined
}

function collectMediaNamespace(media: MediaNamespaceLike | undefined, base: string): {
  coverUrl?: string
  images: string[]
  videoUrl?: string
  duration?: number
  author?: string
  description?: string
} {
  const images: string[] = []
  const seen = new Set<string>()
  const pushImage = (raw: string | undefined) => {
    const safe = safeMediaUrl(raw, base)
    if (!safe || seen.has(safe)) return
    seen.add(safe)
    images.push(safe)
  }
  let videoUrl: string | undefined
  let duration: number | undefined
  let author: string | undefined
  let description: string | undefined
  if (!media) return { images }

  const inspectContent = (entry: MediaContentLike) => {
    const url = safeMediaUrl(entry.url, base)
    const mime = entry.type?.toLowerCase() ?? ''
    const medium = entry.medium?.toLowerCase() ?? ''
    if (entry.duration !== undefined && entry.duration > 0 && duration === undefined) duration = entry.duration
    if (!url) return
    if (medium === 'video' || mime.startsWith('video/') || isVideoUrl(url)) {
      videoUrl ??= url
    } else if (medium === 'image' || mime.startsWith('image/') || isImageUrl(url)) {
      pushImage(url)
    }
  }

  for (const thumb of media.thumbnails ?? []) pushImage(thumb.url)
  for (const content of media.contents ?? []) inspectContent(content)
  if (!videoUrl && media.player?.url) videoUrl = safeMediaUrl(media.player.url, base)
  author ??= media.credits?.find(credit => credit.value?.trim())?.value?.trim()
  description ??= media.description?.value?.trim()

  for (const group of media.groups ?? []) {
    for (const thumb of group.thumbnails ?? []) pushImage(thumb.url)
    for (const content of group.contents ?? []) inspectContent(content)
    if (!videoUrl && group.player?.url) videoUrl = safeMediaUrl(group.player.url, base)
    author ??= group.credits?.find(credit => credit.value?.trim())?.value?.trim()
    description ??= group.description?.value?.trim()
  }

  return {
    ...(images[0] && { coverUrl: images[0] }),
    images,
    ...(videoUrl && { videoUrl }),
    ...(duration !== undefined && { duration }),
    ...(author && { author }),
    ...(description && { description }),
  }
}

function normalize(
  id: string | undefined,
  title: string | undefined,
  link: string | undefined,
  publishedAt: string | undefined,
  summary: string | undefined,
  base: string,
  content?: FeedItemBody,
  hints?: MediaHints,
): ParsedFeedItem[] {
  const url = safeMediaUrl(link, base)
  id ||= url
  title ||= id
  if (!id || !title) return []

  const ytId = extractYouTubeVideoId(hints?.videoUrl ?? url)
  const videoUrl = safeMediaUrl(hints?.videoUrl, base) ?? (isVideoUrl(url) ? url : undefined)

  const htmlImages = [
    ...extractHtmlImages(content?.format === 'html' ? content.text : undefined, base),
    ...extractHtmlImages(looksLikeHtml(summary) ? summary : undefined, base),
  ]
  const images: string[] = []
  const seenImages = new Set<string>()
  const pushImage = (raw: string | undefined) => {
    const safe = safeMediaUrl(raw, base)
    if (!safe || seenImages.has(safe)) return
    seenImages.add(safe)
    images.push(safe)
  }
  pushImage(hints?.coverUrl)
  for (const candidate of hints?.images ?? []) pushImage(candidate)
  for (const candidate of htmlImages) pushImage(candidate)
  if (images.length === 0 && ytId) pushImage(youtubeThumbnailUrl(ytId))

  const coverUrl = safeMediaUrl(hints?.coverUrl, base) ?? images[0]
  const duration = formatDuration(hints?.duration)
  const author = hints?.author?.trim().slice(0, 200) || undefined
  const sourceName = hints?.sourceName?.trim().slice(0, 200) || undefined
  const sourceIcon = safeMediaUrl(hints?.sourceIcon, base)
  const tags = hints?.tags?.map(tag => tag.trim()).filter(Boolean).slice(0, 12)
  const cleanBody = content?.text
    ? (content.format === 'html' ? stripHtmlToText(content.text) : content.text.trim()) || undefined
    : undefined
  const hasRichSummary = Boolean(summary && (looksLikeHtml(summary) || summary.length > 240))
  const excerpt = hasRichSummary || cleanBody
    ? buildExcerpt(summary ?? cleanBody)
    : undefined

  const hasRichSignals = Boolean(
    author || sourceName || sourceIcon || coverUrl || images.length > 0 || videoUrl
    || duration.text || excerpt || cleanBody || (tags && tags.length > 0),
  )
  const mediaType = hasRichSignals
    ? detectMediaType({
      url,
      videoUrl,
      coverUrl,
      images,
      textLength: (cleanBody ?? excerpt ?? summary ?? '').length,
      hasBody: Boolean(cleanBody),
      sourceName,
    })
    : undefined

  return [{
    id,
    title,
    ...(url && { url }),
    ...(publishedAt && { publishedAt }),
    ...(summary && { summary }),
    ...(mediaType && { mediaType }),
    ...(author && { author }),
    ...(sourceName && { sourceName }),
    ...(sourceIcon && { sourceIcon }),
    ...(coverUrl && { coverUrl }),
    ...(images.length > 0 && { images: images.slice(0, 8) }),
    ...(videoUrl && { videoUrl }),
    ...(duration.seconds !== undefined && { durationSeconds: duration.seconds }),
    ...(duration.text && { durationText: duration.text }),
    ...(excerpt && { excerpt: excerpt.slice(0, 512) }),
    ...(cleanBody && { bodyText: cleanBody.slice(0, 32768) }),
    ...(tags && tags.length > 0 && { tags }),
    ...(content?.text && { content }),
  }]
}

/** Parse RSS 1.0, RSS 2.0, Atom, or JSON Feed items with rich media, author, and excerpt metadata.
 * @param body - Feed document.
 * @param sourceUrl - Feed URL used to resolve relative links.
 * @returns Normalized items with stable identifiers, titles, and extracted media fields.
 */
export function parseFeed(body: string, sourceUrl: string): readonly ParsedFeedItem[] {
  if (!body.trimStart().startsWith('{')) {
    // RSS descriptions can contain an HTML document as literal CDATA.
    for (const token of body.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!\s*(\w+)/g)) {
      if (token[1] && /^(?:DOCTYPE|ENTITY)$/i.test(token[1])) throw new Error('XML declarations with entities are not supported')
    }
    SyntaxValidator.validate(body)
  }
  const result = parseDocument(body)
  switch (result.format) {
    case 'rss': {
      const feedName = result.feed.title?.trim() || undefined
      const feedIcon = result.feed.image?.url ?? result.feed.itunes?.image
      return (result.feed.items ?? []).flatMap((item) => {
        const ns = collectMediaNamespace(item.media, sourceUrl)
        const enclosureImages: string[] = []
        let enclosureVideo: string | undefined
        for (const enc of item.enclosures ?? []) {
          if (!enc.url) continue
          const mime = enc.type?.toLowerCase() ?? ''
          if (mime.startsWith('video/') || isVideoUrl(enc.url)) enclosureVideo ??= enc.url
          else if (mime.startsWith('image/') || isImageUrl(enc.url)) enclosureImages.push(enc.url)
        }
        const author = item.dc?.creators?.find(Boolean)
          ?? item.authors?.find(person => person.name || person.email)?.name
          ?? item.authors?.find(person => person.email)?.email
          ?? item.itunes?.author
          ?? ns.author
        const tags = item.categories?.map(category => category.name).filter((value): value is string => Boolean(value))
        const description = item.description ?? ns.description
        return normalize(
          item.guid?.value,
          item.title,
          item.link,
          item.pubDate,
          description,
          sourceUrl,
          item.content?.encoded ? { text: item.content.encoded, format: 'html' } : undefined,
          {
            author,
            sourceName: item.source?.title ?? feedName,
            sourceIcon: feedIcon,
            coverUrl: ns.coverUrl ?? item.itunes?.image ?? enclosureImages[0],
            images: [...ns.images, ...enclosureImages],
            videoUrl: ns.videoUrl ?? enclosureVideo,
            duration: item.itunes?.duration ?? ns.duration,
            tags,
          },
        )
      })
    }
    case 'rdf': {
      const feedName = result.feed.title?.trim() || undefined
      const feedIcon = result.feed.image?.url
      return (result.feed.items ?? []).flatMap(item =>
        normalize(
          item.rdf?.about,
          item.title,
          item.link,
          item.dc?.dates?.[0],
          item.description,
          sourceUrl,
          item.content?.encoded ? { text: item.content.encoded, format: 'html' } : undefined,
          {
            author: item.dc?.creators?.find(Boolean),
            sourceName: feedName,
            sourceIcon: feedIcon,
            tags: item.dc?.subjects?.filter(Boolean),
          },
        ))
    }
    case 'atom': {
      const feedName = result.feed.title?.value.trim() || undefined
      const feedIcon = result.feed.icon ?? result.feed.logo
      const feedAuthor = result.feed.authors?.find(person => person.name)?.name
      return (result.feed.entries ?? []).flatMap((item) => {
        const ns = collectMediaNamespace(item.media, sourceUrl)
        const link = item.links?.find(entry => !entry.rel || entry.rel === 'alternate')?.href
        const enclosureImages: string[] = []
        let enclosureVideo: string | undefined
        for (const entry of item.links ?? []) {
          if (entry.rel !== 'enclosure' || !entry.href) continue
          const mime = entry.type?.toLowerCase() ?? ''
          if (mime.startsWith('video/') || isVideoUrl(entry.href)) enclosureVideo ??= entry.href
          else if (mime.startsWith('image/') || isImageUrl(entry.href)) enclosureImages.push(entry.href)
        }
        const ytVideoId = item.yt?.videoId
        const ytWatchUrl = ytVideoId ? `https://www.youtube.com/watch?v=${ytVideoId}` : undefined
        const author = item.authors?.find(person => person.name)?.name
          ?? item.dc?.creators?.find(Boolean)
          ?? item.itunes?.author
          ?? ns.author
          ?? feedAuthor
        const tags = item.categories?.map(category => category.label ?? category.term).filter((value): value is string => Boolean(value))
        const summary = item.summary?.value ?? ns.description
        return normalize(
          item.id,
          item.title?.value,
          link ?? ytWatchUrl,
          item.published ?? item.updated,
          summary,
          sourceUrl,
          item.content?.value ? {
            text: item.content.value,
            format: item.content.type === 'html' || item.content.type === 'xhtml' ? 'html' : 'text',
          } : undefined,
          {
            author,
            sourceName: item.source?.title?.value ?? feedName,
            sourceIcon: feedIcon,
            coverUrl: ns.coverUrl ?? item.itunes?.image ?? enclosureImages[0] ?? (ytVideoId ? youtubeThumbnailUrl(ytVideoId) : undefined),
            images: [...ns.images, ...enclosureImages],
            videoUrl: ns.videoUrl ?? enclosureVideo ?? ytWatchUrl,
            duration: item.itunes?.duration ?? ns.duration,
            tags,
          },
        )
      })
    }
    case 'json': {
      const feedName = result.feed.title?.trim() || undefined
      const feedIcon = result.feed.icon ?? result.feed.favicon
      const feedAuthor = result.feed.authors?.find(person => person.name)?.name
      return (result.feed.items ?? []).flatMap((item) => {
        const attachmentImages: string[] = []
        let attachmentVideo: string | undefined
        let duration: number | undefined
        for (const att of item.attachments ?? []) {
          const mime = att.mime_type?.toLowerCase() ?? ''
          if (att.duration_in_seconds && att.duration_in_seconds > 0 && duration === undefined) duration = att.duration_in_seconds
          if (!att.url) continue
          if (mime.startsWith('video/') || isVideoUrl(att.url)) attachmentVideo ??= att.url
          else if (mime.startsWith('image/') || isImageUrl(att.url)) attachmentImages.push(att.url)
        }
        const author = item.authors?.find(person => person.name)?.name ?? feedAuthor
        return normalize(
          item.id,
          item.title,
          item.url ?? item.external_url,
          item.date_published ?? item.date_modified,
          item.summary ?? item.content_text,
          sourceUrl,
          item.content_text ? { text: item.content_text, format: 'text' }
            : item.content_html ? { text: item.content_html, format: 'html' } : undefined,
          {
            author,
            sourceName: feedName,
            sourceIcon: feedIcon,
            coverUrl: item.banner_image ?? item.image ?? attachmentImages[0],
            images: [...(item.banner_image ? [item.banner_image] : []), ...(item.image ? [item.image] : []), ...attachmentImages],
            videoUrl: attachmentVideo,
            duration,
            tags: item.tags,
          },
        )
      })
    }
    default: return assertNever(result)
  }
}
