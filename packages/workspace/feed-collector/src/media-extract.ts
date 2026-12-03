/** Rich media metadata extraction, HTML cleaning, and media-type classification for feed items. */
import type { FeedMediaType, ParsedFeedItem } from './types.ts'

const VIDEO_URL_RE = new RegExp(
  '(?:youtube\\.com/(?:watch\\b|shorts/|embed/|live/)|youtu\\.be/|bilibili\\.com/video/|b23\\.tv/'
  + '|vimeo\\.com/\\d+|douyin\\.com/video/|tiktok\\.com/@[^/]+/video/|twitch\\.tv/videos/'
  + '|\\.(?:mp4|webm|m3u8|mov|ogv)(?:[?#]|$))',
  'i',
)
const IMAGE_URL_RE = /\.(?:jpe?g|png|webp|gif|avif|bmp)(?:[?#]|$)/i
const VIDEO_SOURCE_NAMES = new Set(['YouTube', 'YouTube频道Atom', 'Bilibili', '抖音', 'Vimeo', '微信视频号', '央视频', 'TikTok'])
const IMAGE_SOURCE_NAMES = new Set(['小红书', 'Instagram', 'Pinterest', 'Pixiv', 'DeviantArt', 'Dribbble', 'Behance', 'Unsplash', '500px'])
const HTML_TAG_RE = /<\/?[a-z][a-z0-9:-]*(?:\s[^>]*)?>/i
const PLACEHOLDER_EXCERPT_RE = /^(?:[-—–_·•.…\s]+|null|undefined|n\/a|none|暂无简介|无简介|暂无描述|暂无内容)$/iu
const HTTPS_UPGRADE_MEDIA_HOSTS = [
  'hdslb.com', 'sinaimg.cn', 'xhscdn.com', 'zhimg.com', 'doubanio.com', 'ytimg.com', 'bilibili.com',
] as const

function shouldUpgradeMediaHttps(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return HTTPS_UPGRADE_MEDIA_HOSTS.some(domain => lower === domain || lower.endsWith(`.${domain}`))
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
}

/**
 * Validate and resolve an HTTP(S) media URL without embedded credentials.
 * Normalizes protocol-relative URLs to HTTPS and upgrades known media CDN HTTP thumbnails to HTTPS.
 * @param raw - Candidate URL string, possibly protocol-relative or relative.
 * @param base - Optional base URL for resolving relative paths.
 * @returns Canonical bounded HTTP(S) URL, or undefined when invalid.
 */
export function safeMediaUrl(raw: string | undefined, base?: string): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return undefined
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
  try {
    const parsed = base && !trimmed.startsWith('//') ? new URL(candidate, base) : new URL(candidate)
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) return undefined
    if (parsed.protocol === 'http:' && shouldUpgradeMediaHttps(parsed.hostname)) parsed.protocol = 'https:'
    const href = parsed.href
    return href.length <= 2048 ? href : undefined
  } catch (error) {
    // Malformed media links are omitted rather than failing feed parsing.
    void error
    return undefined
  }
}

/**
 * Decode common HTML character entities into plain Unicode text.
 * @param text - Text containing HTML entities.
 * @returns Decoded text.
 */
export function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex) {
        const code = Number.parseInt(hex, 16)
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
      }
      if (dec) {
        const code = Number.parseInt(dec, 10)
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
      }
      if (named) return NAMED_ENTITIES[named.toLowerCase()] ?? match
      return match
    },
  )
}

/**
 * Strip HTML tags, scripts, styles, and entities into clean readable plain text.
 * @param input - Raw HTML or plain text string.
 * @returns Normalized readable text preserving paragraph boundaries.
 */
export function stripHtmlToText(input: string): string {
  const withoutScripts = input
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote|section|article|tr|pre)>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
  return decodeHtmlEntities(withoutScripts)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Test whether a string contains HTML markup tags.
 * @param value - Candidate text.
 * @returns True when HTML element tags are detected.
 */
export function looksLikeHtml(value: string | undefined): boolean {
  return Boolean(value && (HTML_TAG_RE.test(value) || /<!DOCTYPE\s+html/i.test(value)))
}

/**
 * Test whether a summary or excerpt string is an empty placeholder such as `"-"`, `"N/A"`, or `"暂无简介"`.
 * @param value - Plain text candidate.
 * @returns True when the string carries no meaningful descriptive content.
 */
export function isPlaceholderExcerpt(value: string | undefined): boolean {
  if (!value) return true
  const trimmed = value.trim()
  return trimmed.length === 0 || PLACEHOLDER_EXCERPT_RE.test(trimmed)
}

/**
 * Build a clean 2-4 sentence plain-text excerpt suitable for feed cards.
 * @param input - Raw HTML or plain text summary/body.
 * @param maxChars - Target upper character bound (defaults to 320).
 * @returns Clean non-empty excerpt, or undefined when no readable text exists.
 */
export function buildExcerpt(input: string | undefined, maxChars = 320): string | undefined {
  if (!input) return undefined
  const clean = stripHtmlToText(input).replace(/\s+/g, ' ').trim()
  if (!clean || PLACEHOLDER_EXCERPT_RE.test(clean)) return undefined
  if (clean.length <= maxChars) return clean
  const slice = clean.slice(0, maxChars)
  const sentenceEnd = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '),
    slice.lastIndexOf('。'), slice.lastIndexOf('！'), slice.lastIndexOf('？'))
  if (sentenceEnd >= Math.floor(maxChars * 0.55)) {
    return slice.slice(0, sentenceEnd + 1).trim()
  }
  const wordEnd = slice.lastIndexOf(' ')
  if (wordEnd >= Math.floor(maxChars * 0.65)) return `${slice.slice(0, wordEnd).trim()}…`
  return `${slice.trim()}…`
}

/**
 * Extract distinct safe HTTP(S) image URLs embedded in HTML markup.
 * @param html - HTML content or description fragment.
 * @param base - Optional base URL for resolving relative image sources.
 * @param maxImages - Maximum number of image URLs to return.
 * @returns Deduplicated list of image URLs.
 */
export function extractHtmlImages(html: string | undefined, base?: string, maxImages = 8): string[] {
  if (!html) return []
  const urls: string[] = []
  const seen = new Set<string>()
  const imgTagRe = /<img\b([^>]+)>/gi
  for (const match of html.matchAll(imgTagRe)) {
    if (urls.length >= maxImages) break
    const attrs = match[1] ?? ''
    const widthMatch = /\bwidth\s*=\s*["']?(\d+)/i.exec(attrs)
    const heightMatch = /\bheight\s*=\s*["']?(\d+)/i.exec(attrs)
    if ((widthMatch && Number(widthMatch[1]) <= 2) || (heightMatch && Number(heightMatch[1]) <= 2)) continue
    const srcMatch = /\b(?:src|data-src|data-original)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
    const raw = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3]
    const resolved = safeMediaUrl(raw ? decodeHtmlEntities(raw) : undefined, base)
    if (!resolved || seen.has(resolved)) continue
    if (/(?:pixel|spacer|tracking|beacon|1x1)\.(?:gif|png)/i.test(resolved)) continue
    seen.add(resolved)
    urls.push(resolved)
  }
  return urls
}

/**
 * Extract a YouTube 11-character video identifier from a watch, share, embed, or shorts URL.
 * @param url - Candidate video URL.
 * @returns Video identifier when matched.
 */
export function extractYouTubeVideoId(url: string | undefined): string | undefined {
  if (!url) return undefined
  const parsed = URL.parse(url)
  if (!parsed) return undefined
  const host = parsed.hostname.toLowerCase()
  if (host === 'youtu.be') {
    const id = parsed.pathname.slice(1).split('/')[0]
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : undefined
  }
  if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
    const v = parsed.searchParams.get('v')
    if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v
    const pathMatch = /^\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})(?:[/?]|$)/.exec(parsed.pathname)
    return pathMatch?.[1]
  }
  return undefined
}

/**
 * Derive the standard YouTube thumbnail URL for a video ID.
 * @param videoId - Eleven-character YouTube video ID.
 * @returns High-quality thumbnail URL on `i.ytimg.com`.
 */
export function youtubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
}

/**
 * Test whether a URL points to a known video platform or video media stream.
 * @param url - Candidate URL.
 * @returns True for video URLs.
 */
export function isVideoUrl(url: string | undefined): boolean {
  return Boolean(url && VIDEO_URL_RE.test(url))
}

/**
 * Test whether a URL path has a standard raster image extension.
 * @param url - Candidate URL.
 * @returns True for image URLs.
 */
export function isImageUrl(url: string | undefined): boolean {
  return Boolean(url && IMAGE_URL_RE.test(url))
}

/**
 * Parse and format a media duration from seconds, clock string (`MM:SS` / `H:MM:SS`), or ISO 8601 duration (`PT12M45S`).
 * @param value - Raw duration number or text.
 * @returns Normalized duration seconds and display text, when valid.
 */
export function formatDuration(value: number | string | undefined): { seconds?: number; text?: string } {
  if (value === undefined) return {}
  let totalSeconds: number | undefined
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value > 0) totalSeconds = Math.round(value)
  } else {
    const trimmed = value.trim()
    if (!trimmed) return {}
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsed = Math.round(Number(trimmed))
      if (parsed > 0) totalSeconds = parsed
    } else if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(trimmed)) {
      const parts = trimmed.split(':').map(Number)
      if (parts.length === 2 && parts[0] !== undefined && parts[1] !== undefined) {
        totalSeconds = parts[0] * 60 + parts[1]
      } else if (parts.length === 3 && parts[0] !== undefined && parts[1] !== undefined && parts[2] !== undefined) {
        totalSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2]
      }
    } else {
      const iso = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(trimmed)
      if (iso) {
        const parsed = Number(iso[1] ?? 0) * 3600 + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0)
        if (parsed > 0) totalSeconds = parsed
      }
    }
  }
  if (totalSeconds === undefined || totalSeconds <= 0) return {}
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const secs = totalSeconds % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  const text = hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`
  return { seconds: totalSeconds, text }
}

/**
 * Classify a feed item as `video`, `image`, or `article` from explicit metadata, URLs, media attachments, and source hints.
 * @param signals - Collected media cues for one item.
 * @returns Detected media category.
 */
export function detectMediaType(signals: {
  explicit?: FeedMediaType | undefined
  url?: string | undefined
  videoUrl?: string | undefined
  coverUrl?: string | undefined
  images?: readonly string[] | undefined
  textLength?: number | undefined
  hasBody?: boolean | undefined
  sourceName?: string | undefined
}): FeedMediaType {
  if (signals.explicit === 'video' || signals.explicit === 'image' || signals.explicit === 'article') return signals.explicit
  if (signals.videoUrl || isVideoUrl(signals.url)) return 'video'
  if (signals.sourceName && VIDEO_SOURCE_NAMES.has(signals.sourceName)) return 'video'
  const imageCount = signals.images?.length ?? 0
  const textLength = signals.textLength ?? 0
  if (imageCount >= 2) return 'image'
  if (isImageUrl(signals.url)) return 'image'
  if (signals.sourceName && IMAGE_SOURCE_NAMES.has(signals.sourceName) && (signals.coverUrl || imageCount > 0)) return 'image'
  if (imageCount >= 1 && !signals.hasBody && textLength < 140) return 'image'
  return 'article'
}

/**
 * Normalize and enrich a feed item with derived media metadata (mediaType, coverUrl, videoUrl, durationText, clean excerpt, bodyText).
 * @param item - Base feed item from a parser, route, or adapter.
 * @param defaults - Optional source display name, icon, and base URL.
 * @returns Enriched feed item with bounded optional fields.
 */
export function enrichFeedItem(
  item: ParsedFeedItem,
  defaults?: { sourceName?: string | undefined; sourceIcon?: string | undefined; baseUrl?: string | undefined },
): ParsedFeedItem {
  const base = defaults?.baseUrl ?? item.url
  const ytId = extractYouTubeVideoId(item.videoUrl ?? item.url)
  const videoUrl = safeMediaUrl(item.videoUrl, base)
    ?? (isVideoUrl(item.url) ? safeMediaUrl(item.url, base) : undefined)
  const htmlImages = [
    ...extractHtmlImages(item.content?.format === 'html' ? item.content.text : undefined, base),
    ...extractHtmlImages(looksLikeHtml(item.summary) ? item.summary : undefined, base),
  ]
  const combinedImages: string[] = []
  const seenImages = new Set<string>()
  const pushImage = (candidate: string | undefined) => {
    const safe = safeMediaUrl(candidate, base)
    if (!safe || seenImages.has(safe)) return
    seenImages.add(safe)
    combinedImages.push(safe)
  }
  pushImage(item.coverUrl)
  for (const image of item.images ?? []) pushImage(image)
  for (const image of htmlImages) pushImage(image)
  if (combinedImages.length === 0 && ytId) pushImage(youtubeThumbnailUrl(ytId))

  const coverUrl = safeMediaUrl(item.coverUrl, base) ?? combinedImages[0]
  const duration = formatDuration(item.durationSeconds ?? item.durationText)
  const rawBody = item.bodyText ?? (item.content?.text ? (item.content.format === 'html' ? stripHtmlToText(item.content.text) : item.content.text.trim()) : undefined)
  const trimmedBody = rawBody?.trim()
  const cleanBody = trimmedBody && !PLACEHOLDER_EXCERPT_RE.test(trimmedBody) ? trimmedBody : undefined
  const excerpt = buildExcerpt(item.excerpt) ?? buildExcerpt(item.summary ?? cleanBody)
  const sourceName = item.sourceName ?? defaults?.sourceName
  const sourceIcon = safeMediaUrl(item.sourceIcon ?? defaults?.sourceIcon, base)
  const mediaType = detectMediaType({
    explicit: item.mediaType,
    url: item.url,
    videoUrl,
    coverUrl,
    images: combinedImages,
    textLength: (cleanBody ?? excerpt ?? '').length,
    hasBody: Boolean(cleanBody),
    sourceName,
  })
  const tags = item.tags?.map(tag => tag.trim()).filter(Boolean).slice(0, 12)
  const cleanSummary = item.summary && !isPlaceholderExcerpt(item.summary) ? item.summary : undefined
  const { excerpt: _ignoredExcerpt, summary: _ignoredSummary, bodyText: _ignoredBody, ...baseItem } = item
  return {
    ...baseItem,
    mediaType,
    ...(cleanSummary && { summary: cleanSummary }),
    ...(item.author && { author: item.author.trim().slice(0, 200) }),
    ...(sourceName && { sourceName: sourceName.trim().slice(0, 200) }),
    ...(sourceIcon && { sourceIcon }),
    ...(coverUrl && { coverUrl }),
    ...(combinedImages.length > 0 && { images: combinedImages.slice(0, 8) }),
    ...(videoUrl && { videoUrl }),
    ...(duration.seconds !== undefined && { durationSeconds: duration.seconds }),
    ...(duration.text !== undefined && { durationText: duration.text }),
    ...(excerpt && { excerpt: excerpt.slice(0, 512) }),
    ...(cleanBody && { bodyText: cleanBody.slice(0, 32768) }),
    ...(tags && tags.length > 0 && { tags }),
  }
}
