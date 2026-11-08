/** Current native following-page video templates, preserving provider item identities. */
import { FeedAccountError } from './account-errors.ts'
import { decodeYangshipinJce, yangshipinJceStruct, type YangshipinJceStruct, type YangshipinJceValue } from './yangshipin-native-jce.ts'
import type { ParsedFeedItem } from './types.ts'

function fail(): never { throw new FeedAccountError('protocol') }
function text(value: YangshipinJceValue | undefined): string { return typeof value === 'string' ? value.trim() : '' }
function line(value: YangshipinJceValue | undefined): string { return value === undefined ? '' : text(yangshipinJceStruct(value)[0]) }

function posterItem(value: YangshipinJceValue | undefined, suppliedId?: string): ParsedFeedItem {
  const poster = yangshipinJceStruct(value)
  const title = line(poster[1])
  const action = poster[5] === undefined ? '' : text(yangshipinJceStruct(poster[5])[0])
  let actionId = ''
  if (action) {
    let url: URL
    try { url = new URL(action) } catch (error) { void error; return fail() }
    if (url.protocol !== 'cctvvideo:' || url.hostname !== 'cctv.com' || url.pathname !== '/VideoDetailActivity') fail()
    actionId = url.searchParams.get('vid') ?? ''
  }
  const id = suppliedId ?? actionId
  if (!/^[A-Za-z0-9]{4,30}$/.test(id) || actionId && actionId !== id || !title) fail()
  const summary = [line(poster[2]), line(poster[3]), line(poster[4])].filter(Boolean).join('\n')
  return { id, title: title.slice(0, 256), url: `https://www.yangshipin.cn/video/home?vid=${encodeURIComponent(id)}`,
    ...(summary && { summary: summary.slice(0, 1600), content: { text: summary.slice(0, 16_000), format: 'text', truncated: true } }) }
}

/** Parse one native following channel page after exact response-actor validation.
 * @param page - Publisher FeedListResponse numeric field tags.
 * @param maxItems - Existing Feed item bound.
 * @returns Ordered video summaries from supported poster/video templates. Rosters, login prompts, unsupported templates,
 * advertisements, and empty pages never masquerade as updates.
 */
export function parseYangshipinNativePage(page: YangshipinJceStruct, maxItems: number): ParsedFeedItem[] {
  if (!Number.isSafeInteger(maxItems) || maxItems <= 0) throw new FeedAccountError('invalid-input')
  if (page[0] !== 0) throw new FeedAccountError('reconnect-required')
  const rows = page[4]
  if (!Array.isArray(rows) || !rows.length) fail()
  const result = new Map<string, ParsedFeedItem>()
  for (const row of rows as readonly YangshipinJceValue[]) {
    const template = yangshipinJceStruct(row)
    if (text(template[0])) continue
    const encoded = template[4]
    if (!(encoded instanceof Uint8Array)) fail()
    const data = decodeYangshipinJce(encoded)
    let items: ParsedFeedItem[]
    switch (template[3]) {
      case 1: items = [posterItem(data[0])]; break
      case 2: items = [posterItem(data[0]), posterItem(data[1])]; break
      case 15: items = [posterItem(yangshipinJceStruct(data[0])[0], text(yangshipinJceStruct(data[1])[0]))]; break
      case 48:
        if (data[3] === undefined || !text(yangshipinJceStruct(data[3])[0])) continue
        items = [posterItem({ 1: data[0] ?? fail(), ...(data[1] !== undefined && { 2: data[1] }), 5: data[3] })]
        break
      case 57:
        items = [posterItem(yangshipinJceStruct(data[0])[0], text(data[3])),
          posterItem(yangshipinJceStruct(data[1])[0], text(data[4]))]
        break
      case 20: {
        const action = yangshipinJceStruct(yangshipinJceStruct(data[4])[1])
        if (text(action[0]) === 'cctvvideo://cctv.com/LoginActivity') throw new FeedAccountError('reconnect-required')
        continue
      }
      // These native templates contain accounts or follow notifications, not video updates.
      case 21: case 26: case 34: case 74: continue
      // Line and rich-title templates decorate the same following page.
      case 4: case 12: continue
      default: throw new FeedAccountError('unavailable')
    }
    for (const item of items) if (!result.has(item.id)) result.set(item.id, item)
  }
  if (!result.size) fail()
  return [...result.values()].slice(0, maxItems)
}
