/**
 * Third-party embed URL normalizers and security validation for Notion-grade Embed blocks:
 * PDF, Google Drive/Docs/Sheets/Slides, Microsoft OneDrive/Office, Figma, Miro, Excalidraw,
 * GitHub (Gist / Repo preview), CodePen, Typeform / Google Forms, Google Maps, YouTube / Vimeo / Bilibili,
 * Loom, and generic HTTPS iframes.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/embed-providers
 */

/** Recognized third-party embed provider identifiers. */
export type EmbedProviderId =
  | 'pdf'
  | 'google-drive'
  | 'google-docs'
  | 'google-sheets'
  | 'google-slides'
  | 'google-forms'
  | 'google-maps'
  | 'onedrive-office'
  | 'figma'
  | 'miro'
  | 'excalidraw'
  | 'whimsical'
  | 'canva'
  | 'jira'
  | 'trello'
  | 'spotify'
  | 'soundcloud'
  | 'github-gist'
  | 'github-repo'
  | 'codepen'
  | 'typeform'
  | 'youtube'
  | 'vimeo'
  | 'bilibili'
  | 'loom'
  | 'twitter'
  | 'generic'

/** Normalized render descriptor returned by {@link normalizeEmbedUrl}. */
export interface NormalizedEmbed {
  readonly provider: EmbedProviderId
  /** Safe normalized URL for iframe/preview rendering. */
  readonly embedUrl: string
  /** Original normalized external link for "Open original". */
  readonly originalUrl: string
  /** Preferred container aspect ratio CSS value (`16 / 9`, `16 / 10`, `4 / 3`, `4 / 5`). */
  readonly aspectRatio: string
  /** Render strategy: live iframe, PDF object/iframe viewer, or structured GitHub card when framing is blocked. */
  readonly renderMode: 'iframe' | 'pdf' | 'github-card'
  /** Optional metadata extracted for GitHub Repo/PR/Issue or Gist cards. */
  readonly githubMeta?: {
    readonly owner: string
    readonly repo?: string
    readonly detail?: string
    readonly gistId?: string
    readonly kind?: 'repo' | 'pr' | 'issue' | 'gist'
    readonly number?: string
  }
}

const OFFICE_EXT_RE = /\.(?:docx?|xlsx?|pptx?)(?:[?#]|$)/i
const PDF_EXT_RE = /\.pdf(?:[?#]|$)/i

function parseHttpUrl(raw: string): URL | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  if (/^(?:javascript|vbscript|file):/i.test(trimmed)) return null
  if (/^data:/i.test(trimmed)) return null
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:[/:?#]|$)/.test(trimmed)
      ? `https://${trimmed}`
      : null
  if (candidate === null) return null
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed
  } catch (err) {
    void err
    return null
  }
}

const LOCAL_NAME_RE = /(?:^|\.)(?:localhost|local|internal)$/u
const PRIVATE_IPV4_RE = /^(?:0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u
const PRIVATE_IPV6_RE = /^\[(?:::|f[cd]|fe[89ab])/u

/** Whether a page may not be framed: this computer, its own network, or the address Orsus itself is served from. */
function refusedAddress(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/u, '')
  return url.origin === globalThis.location.origin && url.origin !== 'null'
    || LOCAL_NAME_RE.test(host)
    || /^[\d.]+$/u.test(host) && PRIVATE_IPV4_RE.test(host)
    || PRIVATE_IPV6_RE.test(host)
}

/**
 * Normalize a user-supplied URL into a safe, provider-aware embed descriptor with iframe embed URL and aspect ratio.
 * Rejects unsafe schemes (`javascript:`, `data:text/html`, `file:`, `vbscript:`), local and private network addresses, and
 * the address Orsus itself is served from, since a framed page of that origin would run with its rights.
 * @param rawUrl - user-entered URL or `orsus://doc_asset/<id>` / `data:application/pdf` URI.
 * @returns normalized embed descriptor, or `null` when the URL is empty or unsafe.
 */
export function normalizeEmbedUrl(rawUrl: string): NormalizedEmbed | null {
  const trimmed = rawUrl.trim()
  if (trimmed === '') return null

  // Direct PDF data URL or doc asset URI
  if (/^data:application\/pdf/i.test(trimmed) || /^(?:orsus|cantilune|dsh):\/\/(?:workspace\/)?doc_asset\/[^\s?#]+/iu.test(trimmed)) {
    return { provider: 'pdf', embedUrl: trimmed, originalUrl: trimmed, aspectRatio: '4 / 5', renderMode: 'pdf' }
  }

  const parsed = parseHttpUrl(trimmed)
  if (parsed === null || refusedAddress(parsed)) return null
  const originalUrl = parsed.toString()
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
  const path = parsed.pathname

  // PDF URL
  if (PDF_EXT_RE.test(path)) {
    return { provider: 'pdf', embedUrl: originalUrl, originalUrl, aspectRatio: '4 / 5', renderMode: 'pdf' }
  }

  // YouTube
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com') {
    const ytMatch = /(?:youtube(?:-nocookie)?\.com\/(?:watch\?.*v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(originalUrl)
    if (ytMatch?.[1]) {
      return {
        provider: 'youtube',
        embedUrl: `https://www.youtube.com/embed/${ytMatch[1]}`,
        originalUrl,
        aspectRatio: '16 / 9',
        renderMode: 'iframe',
      }
    }
  }

  // Vimeo
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const vimeoMatch = /vimeo\.com\/(?:video\/)?(\d+)/.exec(originalUrl)
    if (vimeoMatch?.[1]) {
      return {
        provider: 'vimeo',
        embedUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
        originalUrl,
        aspectRatio: '16 / 9',
        renderMode: 'iframe',
      }
    }
  }

  // Bilibili
  if (host === 'bilibili.com' || host === 'm.bilibili.com' || host === 'player.bilibili.com') {
    const bvid = /(?:\/video\/|[?&]bvid=)(BV[A-Za-z0-9]+)/.exec(originalUrl)
    if (bvid?.[1]) {
      return {
        provider: 'bilibili',
        embedUrl: `https://player.bilibili.com/player.html?bvid=${bvid[1]}&high_quality=1&autoplay=0`,
        originalUrl,
        aspectRatio: '16 / 9',
        renderMode: 'iframe',
      }
    }
    const aid = /(?:\/video\/av|[?&]aid=)(\d+)/i.exec(originalUrl)
    if (aid?.[1]) {
      return {
        provider: 'bilibili',
        embedUrl: `https://player.bilibili.com/player.html?aid=${aid[1]}&high_quality=1&autoplay=0`,
        originalUrl,
        aspectRatio: '16 / 9',
        renderMode: 'iframe',
      }
    }
  }

  // X (Twitter) tweet embed
  if (host === 'x.com' || host === 'twitter.com' || host === 'mobile.twitter.com') {
    const tweetMatch = /\/(?:[^/]+|i\/web)\/status\/(\d+)/.exec(path)
    if (tweetMatch?.[1]) {
      return {
        provider: 'twitter',
        embedUrl: `https://platform.twitter.com/embed/Tweet.html?id=${tweetMatch[1]}&dnt=true`,
        originalUrl,
        aspectRatio: '16 / 10',
        renderMode: 'iframe',
      }
    }
  }

  // Loom
  if (host === 'loom.com') {
    const loom = /loom\.com\/(?:share|embed)\/([a-zA-Z0-9]+)/.exec(originalUrl)
    if (loom?.[1]) {
      return {
        provider: 'loom',
        embedUrl: `https://www.loom.com/embed/${loom[1]}`,
        originalUrl,
        aspectRatio: '16 / 9',
        renderMode: 'iframe',
      }
    }
  }

  // Figma
  if (host === 'figma.com') {
    const embedUrl = path.startsWith('/embed')
      ? originalUrl
      : `https://www.figma.com/embed?embed_host=orsus&url=${encodeURIComponent(originalUrl)}`
    return { provider: 'figma', embedUrl, originalUrl, aspectRatio: '16 / 10', renderMode: 'iframe' }
  }

  // Miro
  if (host === 'miro.com') {
    const miro = /miro\.com\/app\/(?:board|live-embed)\/([^/?#]+)/.exec(originalUrl)
    if (miro?.[1]) {
      return {
        provider: 'miro',
        embedUrl: `https://miro.com/app/live-embed/${miro[1]}/?embedAutoplay=true`,
        originalUrl,
        aspectRatio: '16 / 10',
        renderMode: 'iframe',
      }
    }
  }

  // Excalidraw
  if (host === 'excalidraw.com' || host.endsWith('.excalidraw.com')) {
    return { provider: 'excalidraw', embedUrl: originalUrl, originalUrl, aspectRatio: '16 / 10', renderMode: 'iframe' }
  }

  // Whimsical
  if (host === 'whimsical.com' || host.endsWith('.whimsical.com')) {
    const embedUrl = path.startsWith('/embed/')
      ? originalUrl
      : `https://whimsical.com/embed/${path.replace(/^\//, '')}`
    return { provider: 'whimsical', embedUrl, originalUrl, aspectRatio: '16 / 10', renderMode: 'iframe' }
  }

  // Canva
  if (host === 'canva.com' || host.endsWith('.canva.com')) {
    const canvaUrl = new URL(originalUrl)
    if (!canvaUrl.searchParams.has('embed')) canvaUrl.searchParams.set('embed', '')
    return { provider: 'canva', embedUrl: canvaUrl.toString(), originalUrl, aspectRatio: '16 / 9', renderMode: 'iframe' }
  }

  // Jira
  if (host.endsWith('.atlassian.net') && path.includes('/browse/')) {
    return { provider: 'jira', embedUrl: originalUrl, originalUrl, aspectRatio: '16 / 10', renderMode: 'iframe' }
  }

  // Trello
  if (host === 'trello.com' && (path.startsWith('/b/') || path.startsWith('/c/'))) {
    const cleanPath = path.replace(/\/$/, '')
    const embedUrl = cleanPath.endsWith('.html') ? originalUrl : `https://trello.com${cleanPath}.html`
    return { provider: 'trello', embedUrl, originalUrl, aspectRatio: '16 / 10', renderMode: 'iframe' }
  }

  // Spotify
  if (host === 'open.spotify.com' || host === 'spotify.com') {
    const spotifyMatch = /\/(track|album|playlist|episode|show)\/([A-Za-z0-9]+)/.exec(path)
    if (spotifyMatch?.[1] && spotifyMatch[2]) {
      return {
        provider: 'spotify',
        embedUrl: `https://open.spotify.com/embed/${spotifyMatch[1]}/${spotifyMatch[2]}?utm_source=generator`,
        originalUrl,
        aspectRatio: spotifyMatch[1] === 'track' ? '16 / 4' : '16 / 9',
        renderMode: 'iframe',
      }
    }
  }

  // SoundCloud
  if (host === 'soundcloud.com' || host === 'm.soundcloud.com' || host === 'w.soundcloud.com') {
    const embedUrl = host === 'w.soundcloud.com'
      ? originalUrl
      : `https://w.soundcloud.com/player/?url=${encodeURIComponent(originalUrl)}&color=%23ff5500&auto_play=false&show_teaser=true`
    return { provider: 'soundcloud', embedUrl, originalUrl, aspectRatio: '16 / 5', renderMode: 'iframe' }
  }

  // Google Drive / Docs / Sheets / Slides / Forms
  if (host === 'drive.google.com') {
    const fileMatch = /\/file\/d\/([^/?#]+)/.exec(path)
    const embedUrl = fileMatch?.[1]
      ? `https://drive.google.com/file/d/${fileMatch[1]}/preview`
      : originalUrl
    return { provider: 'google-drive', embedUrl, originalUrl, aspectRatio: '16 / 10', renderMode: 'iframe' }
  }
  if (host === 'docs.google.com') {
    const docMatch = /\/(document|spreadsheets|presentation|forms)\/d\/(?:e\/)?([^/?#]+)/.exec(path)
    if (docMatch?.[1] === 'document' && docMatch[2]) {
      return {
        provider: 'google-docs',
        embedUrl: `https://docs.google.com/document/d/${docMatch[2]}/preview`,
        originalUrl,
        aspectRatio: '16 / 10',
        renderMode: 'iframe',
      }
    }
    if (docMatch?.[1] === 'spreadsheets' && docMatch[2]) {
      return {
        provider: 'google-sheets',
        embedUrl: `https://docs.google.com/spreadsheets/d/${docMatch[2]}/preview`,
        originalUrl,
        aspectRatio: '16 / 10',
        renderMode: 'iframe',
      }
    }
    if (docMatch?.[1] === 'presentation' && docMatch[2]) {
      return {
        provider: 'google-slides',
        embedUrl: `https://docs.google.com/presentation/d/${docMatch[2]}/embed?start=false&loop=false`,
        originalUrl,
        aspectRatio: '16 / 9',
        renderMode: 'iframe',
      }
    }
    if (docMatch?.[1] === 'forms' && docMatch[2]) {
      const formUrl = new URL(originalUrl)
      if (!formUrl.pathname.endsWith('/viewform')) {
        formUrl.pathname = formUrl.pathname.replace(/\/edit$/, '/viewform')
      }
      formUrl.searchParams.set('embedded', 'true')
      return {
        provider: 'google-forms',
        embedUrl: formUrl.toString(),
        originalUrl,
        aspectRatio: '4 / 3',
        renderMode: 'iframe',
      }
    }
  }

  // Typeform
  if (host === 'typeform.com' || host.endsWith('.typeform.com')) {
    return { provider: 'typeform', embedUrl: originalUrl, originalUrl, aspectRatio: '4 / 3', renderMode: 'iframe' }
  }

  // Microsoft OneDrive / SharePoint / Office online files
  if (
    host === 'onedrive.live.com'
    || host === '1drv.ms'
    || host.endsWith('.sharepoint.com')
    || host.endsWith('.officeapps.live.com')
    || host === 'office.com'
    || OFFICE_EXT_RE.test(path)
  ) {
    const embedUrl = host.endsWith('.officeapps.live.com')
      ? originalUrl
      : host === 'onedrive.live.com' && path.includes('/embed')
        ? originalUrl
        : `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(originalUrl)}`
    return { provider: 'onedrive-office', embedUrl, originalUrl, aspectRatio: '16 / 10', renderMode: 'iframe' }
  }

  // CodePen
  if (host === 'codepen.io') {
    const pen = /\/([^/]+)\/(?:pen|details|full|embed)\/([A-Za-z0-9]+)/.exec(path)
    if (pen?.[1] && pen[2]) {
      return {
        provider: 'codepen',
        embedUrl: `https://codepen.io/${pen[1]}/embed/${pen[2]}?default-tab=result`,
        originalUrl,
        aspectRatio: '16 / 10',
        renderMode: 'iframe',
      }
    }
  }

  // Google Maps
  if ((host === 'google.com' || host.startsWith('google.') || host === 'maps.google.com') && (path.startsWith('/maps') || host === 'maps.google.com')) {
    if (path.includes('/maps/embed') || parsed.searchParams.get('output') === 'embed') {
      return { provider: 'google-maps', embedUrl: originalUrl, originalUrl, aspectRatio: '16 / 10', renderMode: 'iframe' }
    }
    const qParam = parsed.searchParams.get('q')
    const placeMatch = /\/maps\/place\/([^/@]+)/.exec(path)
    const coordMatch = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(originalUrl)
    const query = qParam
      ?? (placeMatch?.[1] ? decodeURIComponent(placeMatch[1].replaceAll('+', ' ')) : undefined)
      ?? (coordMatch?.[1] && coordMatch[2] ? `${coordMatch[1]},${coordMatch[2]}` : 'World')
    return {
      provider: 'google-maps',
      embedUrl: `https://maps.google.com/maps?q=${encodeURIComponent(query)}&output=embed`,
      originalUrl,
      aspectRatio: '16 / 10',
      renderMode: 'iframe',
    }
  }

  // GitHub Gist
  if (host === 'gist.github.com') {
    const parts = path.split('/').filter(Boolean)
    const owner = parts[0] ?? 'gist'
    const gistId = parts[1]
    return {
      provider: 'github-gist',
      embedUrl: originalUrl,
      originalUrl,
      aspectRatio: '16 / 10',
      renderMode: 'github-card',
      githubMeta: { owner, kind: 'gist', ...(gistId === undefined ? {} : { gistId }) },
    }
  }

  // GitHub Repository / Issue / Pull Request
  if (host === 'github.com') {
    const parts = path.split('/').filter(Boolean)
    const owner = parts[0] ?? 'github'
    const repo = parts[1]
    const detail = parts.length > 2 ? parts.slice(2).join('/') : undefined
    const kind: 'repo' | 'pr' | 'issue' = parts[2] === 'pull' ? 'pr' : parts[2] === 'issues' ? 'issue' : 'repo'
    const number = (kind === 'pr' || kind === 'issue') && parts[3] && /^\d+$/.test(parts[3]) ? parts[3] : undefined
    return {
      provider: 'github-repo',
      embedUrl: originalUrl,
      originalUrl,
      aspectRatio: '16 / 10',
      renderMode: 'github-card',
      githubMeta: {
        owner,
        kind,
        ...(repo === undefined ? {} : { repo }),
        ...(detail === undefined ? {} : { detail }),
        ...(number === undefined ? {} : { number }),
      },
    }
  }

  // Generic safe HTTP(S) iframe
  return {
    provider: 'generic',
    embedUrl: originalUrl,
    originalUrl,
    aspectRatio: '16 / 10',
    renderMode: 'iframe',
  }
}
