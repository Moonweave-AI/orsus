/** Selected read-only OpenCLI adapters for desktop feed collection. */
import type { IPage } from '@jackwener/opencli/types'
import type { CliCommand } from '@jackwener/opencli/registry'
import type { FeedFlow, FeedItemBody, FeedMediaType, ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { openCliFeedDescriptors } from './feed-sources/index.ts'
import { FeedAuthRequiredError, feedPageActorIdentity } from './feed-descriptor.ts'
import { prepareFeedActorStartup } from './feed-actor-startup.ts'
import type { FeedCommand, FeedDetailProjection, FeedFields, OpenCliFeedDescriptor } from './feed-descriptor.ts'
import { createSessionFetch } from './feed-session-fetch.ts'
import { feedInstanceOrigin } from './feed-instance-origin.ts'

export { openCliFeedDescriptors } from './feed-sources/index.ts'
export type { OpenCliFeedDescriptor } from './feed-descriptor.ts'

function isRows(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

function textField(row: Record<string, unknown>, key: string): string | undefined {
  const value = row[key]
  if (value == null) return undefined
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`Invalid feed field: ${key}`)
  return String(value).trim() || undefined
}

function optionalString(row: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = row[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) return trimmed
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value)
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>
      for (const nested of ['name', 'nickname', 'title', 'username', 'handle', 'screen_name', 'url', 'src']) {
        const candidate = record[nested]
        if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
      }
    }
  }
  return undefined
}

const HTTPS_UPGRADE_MEDIA_HOSTS = [
  'hdslb.com', 'sinaimg.cn', 'xhscdn.com', 'zhimg.com', 'doubanio.com', 'ytimg.com', 'bilibili.com',
] as const
const PLACEHOLDER_EXCERPT_RE = /^(?:[-—–_·•.…\s]+|null|undefined|n\/a|none|暂无简介|无简介|暂无描述|暂无内容)$/iu

function shouldUpgradeMediaHttps(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return HTTPS_UPGRADE_MEDIA_HOSTS.some(domain => lower === domain || lower.endsWith(`.${domain}`))
}

function safeHttpUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return undefined
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed
  try {
    const parsed = new URL(candidate)
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) return undefined
    if (parsed.protocol === 'http:' && shouldUpgradeMediaHttps(parsed.hostname)) parsed.protocol = 'https:'
    return parsed.href.length <= 2048 ? parsed.href : undefined
  } catch (error) {
    // Malformed media links from untrusted adapter rows are skipped.
    void error
    return undefined
  }
}

function optionalUrlList(row: Record<string, unknown>, keys: readonly string[]): string[] {
  const urls: string[] = []
  const seen = new Set<string>()
  const push = (raw: unknown) => {
    if (typeof raw === 'string') {
      const safe = safeHttpUrl(raw)
      if (safe && !seen.has(safe)) {
        seen.add(safe)
        urls.push(safe)
      }
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>
      for (const nested of ['url', 'src', 'info_url', 'origin_url', 'large', 'original']) {
        if (typeof record[nested] === 'string') {
          const safe = safeHttpUrl(record[nested])
          if (safe && !seen.has(safe)) {
            seen.add(safe)
            urls.push(safe)
            break
          }
        }
      }
    }
  }
  for (const key of keys) {
    const value = row[key]
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (urls.length >= 8) break
        push(entry)
      }
    } else if (typeof value === 'string') {
      push(value)
    }
  }
  return urls
}

function optionalTags(row: Record<string, unknown>): string[] {
  const tags: string[] = []
  const seen = new Set<string>()
  for (const key of ['tags', 'categories', 'topics']) {
    const value = row[key]
    if (!Array.isArray(value)) continue
    for (const entry of value) {
      if (tags.length >= 12) break
      const rawName = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).name : undefined
      const label = typeof entry === 'string'
        ? entry.trim()
        : typeof rawName === 'string'
          ? rawName.trim()
          : undefined
      if (label && !seen.has(label)) {
        seen.add(label)
        tags.push(label.slice(0, 64))
      }
    }
  }
  return tags
}

function parseAdapterDuration(raw: unknown): { seconds?: number; text?: string } {
  let seconds: number | undefined
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    seconds = Math.round(raw)
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      seconds = Math.round(Number(trimmed))
    } else if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(trimmed)) {
      const parts = trimmed.split(':').map(Number)
      if (parts.length === 2 && parts[0] !== undefined && parts[1] !== undefined) seconds = parts[0] * 60 + parts[1]
      else if (parts.length === 3 && parts[0] !== undefined && parts[1] !== undefined && parts[2] !== undefined) {
        seconds = parts[0] * 3600 + parts[1] * 60 + parts[2]
      }
    }
  }
  if (!seconds || seconds <= 0) return {}
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return { seconds, text: h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}` }
}

const ADAPTER_VIDEO_RE = new RegExp(
  '(?:youtube\\.com/(?:watch\\b|shorts/|embed/)|youtu\\.be/|bilibili\\.com/video/|b23\\.tv/'
  + '|vimeo\\.com/\\d+|douyin\\.com/video/|\\.(?:mp4|webm|m3u8|mov)(?:[?#]|$))',
  'i',
)

function youtubeThumb(url: string | undefined): string | undefined {
  if (!url) return undefined
  const parsed = URL.parse(url)
  if (!parsed) return undefined
  const host = parsed.hostname.toLowerCase()
  const id = host === 'youtu.be'
    ? parsed.pathname.slice(1).split('/')[0]
    : (host === 'youtube.com' || host.endsWith('.youtube.com'))
      ? parsed.searchParams.get('v') ?? /^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/.exec(parsed.pathname)?.[1]
      : undefined
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined
}

function cleanAdapterExcerpt(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const plain = raw
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain || PLACEHOLDER_EXCERPT_RE.test(plain)) return undefined
  return plain.length <= 320 ? plain : `${plain.slice(0, 319).trimEnd()}…`
}

/** Normalize and bound rows returned by an adapter.
 * @param value - Untrusted adapter result.
 * @param maxItems - Maximum number of normalized items.
 * @param maxBytes - Maximum UTF-8 size of the serialized normalized array.
 * @param fields - Optional field names and identity extraction.
 * @returns The bounded feed items.
 */
export function normalizeOpenCliRows(
  value: unknown, maxItems: number, maxBytes: number, fields: FeedFields = {},
): readonly ParsedFeedItem[] {
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 2) throw new Error('Invalid feed limits')
  if (!isRows(value)) throw new Error('Invalid feed adapter result')
  const items: ParsedFeedItem[] = []
  let bytes = 2
  for (const entry of value) {
    if (items.length >= maxItems) break
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid feed adapter row')
    const row: Record<string, unknown> = Object.fromEntries(Object.entries(entry))
    const url = textField(row, fields.url ?? 'url')
    const rawId = (fields.id ? textField(row, fields.id) : textField(row, 'id') ?? textField(row, 'postId')) ?? url
    if (!rawId) throw new Error('Feed adapter row is missing identity')
    const match = fields.idCapture && rawId.match(fields.idCapture)
    const id = fields.idCapture ? (match?.[0] === rawId ? match[1] : undefined) : rawId
    if (!id) throw new Error('Feed adapter row has an invalid identity')
    if (url) {
      const parsed = new URL(url)
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Invalid feed item URL')
    }
    const publishedAt = fields.publishedAt ? textField(row, fields.publishedAt) : textField(row, 'publishedAt') ?? textField(row, 'time')
    const rawSummary = textField(row, fields.summary ?? 'summary')
    const summary = rawSummary && !PLACEHOLDER_EXCERPT_RE.test(rawSummary) ? rawSummary : undefined
    const body = row[fields.content ?? 'content']
    const format = fields.contentFormat ?? 'text'
    const content: FeedItemBody | undefined = typeof body === 'string' ? { text: body.trim(), format }
      : body && typeof body === 'object' && 'text' in body && typeof body.text === 'string'
      && 'format' in body && (body.format === 'text' || body.format === 'html') ? {
          text: body.text.trim(), format: body.format,
          ...('truncated' in body && body.truncated === true && { truncated: true as const }),
        } : undefined
    const title = fields.title === fields.content && fields.title !== undefined && content
      ? content.text
      : fields.title ? textField(row, fields.title) : textField(row, 'title') ?? textField(row, 'text')

    const author = optionalString(row, ['author', 'creator', 'owner', 'channel', 'up', 'user', 'authorName', 'by'])?.slice(0, 200)
    const sourceName = optionalString(row, ['sourceName', 'source', 'siteName', 'channelName'])?.slice(0, 200)
    const explicitCover = safeHttpUrl(optionalString(row, ['coverUrl', 'cover', 'thumbnail', 'thumbnailUrl', 'pic', 'image', 'poster', 'banner']))
    const gallery = optionalUrlList(row, ['images', 'pics', 'photos', 'gallery', 'imageUrls'])
    const explicitVideo = safeHttpUrl(optionalString(row, ['videoUrl', 'video', 'embedUrl', 'playUrl']))
    const videoUrl = explicitVideo ?? (url && ADAPTER_VIDEO_RE.test(url) ? url : undefined)
    const coverUrl = explicitCover ?? gallery[0] ?? youtubeThumb(videoUrl ?? url)
    const images = [...new Set([...(coverUrl ? [coverUrl] : []), ...gallery])].slice(0, 8)
    const duration = parseAdapterDuration(row.durationSeconds ?? row.duration ?? row.durationText ?? row.length)
    const explicitExcerpt = optionalString(row, ['excerpt', 'description', 'desc'])
    const excerpt = explicitExcerpt ? cleanAdapterExcerpt(explicitExcerpt) : undefined
    const tags = optionalTags(row)
    const rawMediaType = typeof row.mediaType === 'string' ? row.mediaType : undefined
    const explicitMediaType: FeedMediaType | undefined = rawMediaType === 'video' || rawMediaType === 'image' || rawMediaType === 'article'
      ? rawMediaType : undefined
    const hasRichMeta = Boolean(
      explicitMediaType || author || sourceName || coverUrl || images.length > 0 || videoUrl
      || duration.text || excerpt || tags.length > 0,
    )
    const mediaType: FeedMediaType | undefined = hasRichMeta
      ? explicitMediaType
        ?? (videoUrl ? 'video' : images.length >= 2 || (images.length === 1 && !(content?.text && content.text.length >= 180) && !(summary && summary.length >= 180)) ? 'image' : 'article')
      : undefined

    const item: ParsedFeedItem = {
      id: id.slice(0, 2048),
      title: (title ?? id).slice(0, 512),
      ...(url && url.length <= 2048 && { url }),
      ...(publishedAt && { publishedAt: publishedAt.slice(0, 64) }),
      ...(summary && { summary: summary.slice(0, 4096) }),
      ...(mediaType && { mediaType }),
      ...(author && { author }),
      ...(sourceName && { sourceName }),
      ...(coverUrl && { coverUrl }),
      ...(images.length > 0 && { images }),
      ...(videoUrl && { videoUrl }),
      ...(duration.seconds !== undefined && { durationSeconds: duration.seconds }),
      ...(duration.text && { durationText: duration.text }),
      ...(excerpt && { excerpt: excerpt.slice(0, 512) }),
      ...(tags.length > 0 && { tags }),
      ...(content?.text && { content }),
    }
    const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + Number(items.length > 0)
    if (bytes + itemBytes > maxBytes) {
      if (!item.content) break
      delete item.content
      const metadataBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + Number(items.length > 0)
      if (bytes + metadataBytes > maxBytes) break
      items.push(item)
      bytes += metadataBytes
      continue
    }
    items.push(item)
    bytes += itemBytes
  }
  return items
}

/** Run an allowlisted read-only adapter against the supplied browser page.
 * @param descriptor - A descriptor from openCliFeedDescriptors.
 * @param flow - Requested feed flow.
 * @param page - Browser page for the adapter.
 * @param maxItems - Maximum normalized items.
 * @param maxBytes - Maximum serialized UTF-8 output size.
 * @param input - Resource required by the selected command, when declared.
 * @returns Bounded normalized feed items.
 */
export async function readOpenCliFeed(
  descriptor: OpenCliFeedDescriptor, flow: FeedFlow, page: IPage | null, maxItems: number, maxBytes: number, input?: string,
): Promise<readonly ParsedFeedItem[]> {
  if (!openCliFeedDescriptors.includes(descriptor)) throw new Error('Unknown feed adapter')
  const selected = descriptor.commands[flow]
  if (!selected) throw new Error('Unsupported feed flow')
  return runFeedCommand(descriptor, selected, page, maxItems, maxBytes, input)
}

/** Run a declared flow, search, or detail command.
 * @param descriptor - Static source descriptor.
 * @param selected - Command attached to the descriptor.
 * @param page - Authenticated browser page, or null for browser-free commands.
 * @param maxItems - Maximum returned items.
 * @param maxBytes - Maximum serialized UTF-8 array size.
 * @param input - Validated by the command's resource selector when present.
 * @param timing - Collection deadline and optional expected page actor for the worker. Omit for direct adapter fixtures.
 * @param instance - Exact selected origin for a declared instance adapter.
 * @returns Normalized rows bounded by the given limits.
 */
export async function runFeedCommand(
  descriptor: OpenCliFeedDescriptor, selected: FeedCommand, page: IPage | null, maxItems: number, maxBytes: number, input?: string,
  timing?: { signal: AbortSignal; timeoutMs: number; accountKey?: string }, instance?: string,
): Promise<readonly ParsedFeedItem[]> {
  if (!openCliFeedDescriptors.includes(descriptor) || !commandsOf(descriptor).includes(selected)) throw new Error('Unknown feed adapter command')
  if (selected.instance ? !instance || feedInstanceOrigin(instance) !== instance : instance !== undefined) throw new Error('Invalid feed instance')
  const command = await loadOpenCliCommand(selected)
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 2) throw new Error('Invalid feed limits')
  const args: Record<string, unknown> = Object.fromEntries(
    command.args.filter(arg => arg.default !== undefined).map(arg => [arg.name, arg.default]),
  )
  Object.assign(args, selected.args)
  if (selected.inputChoices) {
    const values = selected.inputChoices.values
    const whatsappUpdates = descriptor.sourceName === 'WhatsApp Channels' && descriptor.commands.F2 === selected
      && input === 'followedUpdates'
    const choice = input === undefined ? values[0] : values.find((value, index) => (index > 0 || whatsappUpdates) && value === input)
    if (!choice) throw new Error('Invalid feed view')
    args[selected.inputChoices.argument] = choice
  } else if (selected.input) {
    if (input !== undefined || !selected.input.optional) {
      if (!input || input.length > 2048 || new RegExp(`^(?:${selected.input.pattern})$`).exec(input)?.[0] !== input) {
        throw new Error('Invalid feed resource')
      }
      const declared = command.args.find(arg => arg.name === selected.input?.argument)
      args[selected.input.argument] = declared && 'type' in declared && declared.type === 'int' ? Number(input) : input
    }
  } else if (input !== undefined) {
    throw new Error('Unexpected feed resource')
  }
  if (command.args.some(arg => arg.name === 'limit')) {
    const limit = typeof selected.args.limit === 'number' ? selected.args.limit : maxItems
    const selectsOneRow = selected.driver !== 'local' && selected.detailProjection?.kind === 'matching-row'
    args.limit = selectsOneRow ? limit : Math.min(maxItems, limit)
  }
  if (!('localRead' in command) && typeof command.validateArgs === 'function') command.validateArgs(args)
  const navigation = instance ?? (timing && selected.authPage?.url) ?? selected.origin
    ?? ('navigateBefore' in command && typeof command.navigateBefore === 'string' ? command.navigateBefore : undefined)
  const startup = page && selected.authPage && timing
    ? await prepareFeedActorStartup(page, selected.authPage, timing.signal) : undefined
  if (page && navigation) await page.goto(navigation)
  const startupActor = await startup?.()
  const origins = instance ? [instance] : selected.networkOrigins ?? [descriptor.origin]
  const documentOrigin = instance ?? (selected.authPage?.startup ? new URL(selected.authPage.url).origin : undefined)
  const sessionFetch = page && timing && 'localRead' in command ? createSessionFetch(page, origins, selected.maxRequests ?? 1, maxBytes,
    timing.timeoutMs, timing.signal, documentOrigin) : null
  const verifyPage = async () => {
    if (!selected.authPage || !timing) return
    const actor = page && await feedPageActorIdentity(descriptor.id, selected.authPage, page, startupActor, sessionFetch ?? undefined)
    if (!actor || !timing.accountKey || timing.accountKey !== actor.key) {
      throw new FeedAuthRequiredError()
    }
    timing.signal.throwIfAborted()
    return actor.id
  }
  const actor = await verifyPage()
  let result: unknown
  if ('localRead' in command) {
    if (command.browser && !page) throw new Error('Feed adapter requires a browser page')
    result = await command.localRead({ page, args, fetch: globalThis.fetch, sessionFetch, ...(instance && { instance }),
      ...(actor && { actor }) })
  } else if (command.browser === false) {
    result = command.func ? await command.func(args) : await (await import('@jackwener/opencli/pipeline')).executePipeline(null, command.pipeline ?? [], { args })
  } else {
    if (!page) throw new Error('Feed adapter requires a browser page')
    result = command.func ? await command.func(page, args) : await (await import('@jackwener/opencli/pipeline')).executePipeline(page, command.pipeline ?? [], { args })
  }
  if (selected.driver !== 'local' && selected.detailProjection) {
    result = projectOpenCliDetail(result, selected.detailProjection, input, selected.fields)
  }
  await verifyPage()
  return normalizeOpenCliRows(result, maxItems, maxBytes, selected.fields)
}

function projectOpenCliDetail(
  value: unknown, projection: FeedDetailProjection,
  input: string | undefined, fields: FeedFields | undefined,
): Record<string, unknown>[] {
  if (!input || !Array.isArray(value)) throw new Error('Invalid feed detail response')
  const id = projection.requestId ? projection.requestId.exec(input)?.[1] : input
  if (!id) throw new Error('Invalid feed detail resource')
  let rows = value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid feed detail row')
    return Object.fromEntries(Object.entries(entry as Record<string, unknown>))
  })
  if (projection.kind === 'field-values') {
    const table = new Map<string, unknown>()
    for (const row of rows) {
      if (typeof row.field !== 'string' || !row.field || table.has(row.field) || !Object.hasOwn(row, 'value')) {
        throw new Error('Invalid feed detail field')
      }
      table.set(row.field, row.value)
    }
    rows = [Object.fromEntries(table)]
  }
  const matching = rows.filter(row => projection.identity.some((key) => {
    const field = textField(row, key)
    return field !== undefined && (projection.resultId ? projection.resultId.exec(field)?.[1] : field) === id
  }))
  const row = matching[0]
  if (matching.length !== 1 || !row) throw new Error('Feed detail identity did not match')
  if (projection.retainMatchedId) row[fields?.id ?? 'id'] = id
  const contentKey = fields?.content ?? 'content'
  const body = row[contentKey]
  if (projection.truncated && typeof body === 'string') {
    row[contentKey] = { text: body, format: fields?.contentFormat ?? 'text', truncated: true }
  }
  return [row]
}

/** Enumerate the commands contributed by a source.
 * @param source - Source definition.
 * @returns Its declared flow and native operation commands.
 */
export function commandsOf(source: OpenCliFeedDescriptor): FeedCommand[] {
  return [...Object.values(source.commands), source.search?.command, source.detail?.command].filter(command => command !== undefined)
}

/** Load and validate one statically declared read-only command.
 * @param selected - Command declaration from an allowlisted descriptor.
 * @returns The registered upstream command.
 */
export async function loadOpenCliCommand(selected: FeedCommand): Promise<CliCommand | { browser: boolean; args: NonNullable<Extract<FeedCommand, { driver: 'local' }>['parameters']>; access: 'read'; localRead: Extract<FeedCommand, { driver: 'local' }>['read'] }> {
  if (!openCliFeedDescriptors.some(source => commandsOf(source).includes(selected))) throw new Error('Unknown feed adapter command')
  const inputArgument = selected.input?.argument ?? selected.inputChoices?.argument
  if (selected.driver === 'local') {
    const args = selected.parameters ?? []
    for (const arg of args) {
      if (arg.required && arg.default === undefined && selected.args[arg.name] === undefined && arg.name !== inputArgument && arg.name !== 'limit') {
        throw new Error(`Missing feed adapter argument: ${arg.name}`)
      }
    }
    if (inputArgument && !args.some(arg => arg.name === inputArgument)) throw new Error('Unknown feed resource argument')
    return { browser: selected.browser, args, access: 'read', localRead: selected.read }
  }
  const module = selected.module ?? `${selected.site}/${selected.name}.js`
  if (!/^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*\.js$/.test(module)) throw new Error('Invalid feed adapter module')
  const registryUrl = import.meta.resolve('@jackwener/opencli/registry')
  const { getRegistry } = await import('@jackwener/opencli/registry')
  await import(new URL(`../../clis/${module}`, registryUrl).href)
  const command = getRegistry().get(`${selected.site}/${selected.name}`)
  if (!command || command.site !== selected.site || command.name !== selected.name || command.access !== 'read'
    || (!command.func && !command.pipeline)) throw new Error('Invalid feed adapter command')
  if (inputArgument && !command.args.some(arg => arg.name === inputArgument)) {
    throw new Error(`Unknown feed resource argument: ${inputArgument}`)
  }
  for (const arg of command.args) {
    if (arg.required && arg.default === undefined && selected.args[arg.name] === undefined && arg.name !== 'limit' && arg.name !== inputArgument) {
      throw new Error(`Missing feed adapter argument: ${selected.site}/${selected.name}/${arg.name}`)
    }
  }
  return command
}
