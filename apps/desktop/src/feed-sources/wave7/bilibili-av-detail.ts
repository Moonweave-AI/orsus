/** Native Bilibili video descriptions for retained AV and BV identities. */
import { FeedUnavailableError, type FeedSourceOptions, type LocalFeedReader } from '../../feed-descriptor.ts'

const video = /^https:\/\/(?:www\.)?bilibili\.com\/video\/(BV[A-Za-z0-9]{10}|av[1-9][0-9]{0,15})\/?$/
const alphabet = 'FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

// Current 51-bit encoding: bilibili-api-collect/docs/misc/bvid_desc.md.
function bvid(aid: number): string {
  let encoded = ((1n << 51n) | BigInt(aid)) ^ 23442827791579n
  let suffix = ''
  while (encoded > 0n) {
    suffix = alphabet.charAt(Number(encoded % 58n)) + suffix
    encoded /= 58n
  }
  const chars = `BV1${suffix}`.split('')
  const swapped = chars.map((char, index) => chars[index === 3 ? 9 : index === 9 ? 3 : index === 4 ? 7 : index === 7 ? 4 : index] ?? char)
  return swapped.join('')
}

const read: LocalFeedReader = async ({ args, fetch, sessionFetch }) => {
  const url = typeof args.url === 'string' ? args.url : ''
  const id = video.exec(url)?.[1]
  if (!id) throw new FeedUnavailableError('Invalid Bilibili video URL')
  const requestedAid = id.startsWith('av') ? Number(id.slice(2)) : undefined
  if (requestedAid !== undefined && (!Number.isSafeInteger(requestedAid) || requestedAid >= 2 ** 51)) {
    throw new FeedUnavailableError('Invalid Bilibili AV identity')
  }
  const query = requestedAid === undefined ? `bvid=${id}` : `aid=${requestedAid}`
  const response = await (sessionFetch ?? fetch)(`https://api.bilibili.com/x/web-interface/view?${query}`, {
    headers: { accept: 'application/json' },
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new FeedUnavailableError(`Bilibili view returned HTTP ${response.status}`)
  }
  const payload = record(await response.json())
  const data = record(payload?.data)
  const aid = data?.aid
  if (payload?.code !== 0 || typeof aid !== 'number' || !Number.isSafeInteger(aid) || aid <= 0 || aid >= 2 ** 51
    || data?.bvid !== bvid(aid) || (requestedAid === undefined ? data.bvid !== id : aid !== requestedAid)
    || typeof data.title !== 'string' || !data.title.trim() || typeof data.desc !== 'string') {
    throw new FeedUnavailableError('Bilibili view identity or metadata mismatch')
  }
  const publishedAt = typeof data.pubdate === 'number' && Number.isSafeInteger(data.pubdate) && data.pubdate > 0
    && Number.isFinite(new Date(data.pubdate * 1000).getTime()) ? new Date(data.pubdate * 1000).toISOString() : undefined
  return [{ id, title: data.title, url, ...(data.desc.trim() && { summary: data.desc }), ...(publishedAt && { publishedAt }) }]
}

/** One native view request verifies both equivalent IDs and returns a description, never a transcript or media body. */
export const bilibiliVideoDetail: NonNullable<FeedSourceOptions['detail']> = {
  input: 'url',
  legacyId({ id, url }) {
    return id === url && url ? video.exec(url)?.[1] : undefined
  },
  command: {
    driver: 'local', browser: true, authentication: 'anonymous', origin: 'https://www.bilibili.com', args: {}, networkOrigins: ['https://api.bilibili.com'], maxRequests: 1,
    input: { kind: 'url', argument: 'url', pattern: video.source }, parameters: [{ name: 'url', required: true }], read,
  },
}
