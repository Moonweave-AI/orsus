/** Exact public caption reads from Instagram's logged-out post document. */
import type { FeedSourceOptions, LocalFeedReader } from '../../feed-descriptor.ts'
import { date, record, text } from './d01-transport.ts'
import { publicRelayDocument } from './d08-public-relay.ts'

const INSTAGRAM = 'https://www.instagram.com'
const CODE = '[A-Za-z0-9_-]{4,30}'
const POST_PATH = new RegExp(`^/(p|reel)/(${CODE})/?$`)
const OPERATION = 'PolarisLoggedOutDesktopWWWPostRootContentQuery'

function instagramPost(onlyReels: boolean): LocalFeedReader {
  return async ({ page, args }) => {
    const url = typeof args.url === 'string' && URL.parse(args.url)
    const code = url && POST_PATH.exec(url.pathname)?.[2]
    if (!page || !url || !code || url.origin !== INSTAGRAM || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid Instagram post URL')
    }
    const target = new URL(url.pathname.replace(/\/?$/, '/'), INSTAGRAM)
    await page.goto(target.href)
    const payload = await page.evaluate(({ origin, prefix }) => {
      if (location.origin !== origin) return undefined
      const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href
      const scripts = [...document.querySelectorAll('script[type="application/json"][data-sjs]')]
        .map(script => script.textContent).filter(body => body.includes(prefix))
      return { path: location.pathname, canonical, scripts }
    }, { origin: INSTAGRAM, prefix: `adp_${OPERATION}RelayPreloader_` })
    const canonical = payload?.canonical && URL.parse(payload.canonical)
    const path = canonical && POST_PATH.exec(canonical.pathname)
    if (!payload || POST_PATH.exec(payload.path)?.[2] !== code || !canonical || canonical.origin !== INSTAGRAM
      || canonical.username || canonical.password || canonical.search || canonical.hash || path?.[2] !== code || (onlyReels && path[1] !== 'reel')) {
      throw new Error('Instagram did not open the selected post')
    }

    const { preloads, roots } = publicRelayDocument(payload.scripts, OPERATION)
    const guests = preloads.filter(preload => preload.actorID === '0')
    const [guest] = guests
    const key = guest?.preloaderID
    const mediaId = record(guest?.variables).media_id
    const root = typeof key === 'string' ? roots.get(key) : undefined
    const media = record(root?.xig_polaris_media)
    const visible = record(media.if_not_gated_logged_out)
    const reel = visible.product_type === 'clips' && visible.media_type === 2
    if (guests.length !== 1 || typeof mediaId !== 'string' || !/^[1-9][0-9]{0,29}$/.test(mediaId)
      || media.gating_ruling !== null || media.pk !== mediaId || visible.pk !== mediaId || media.code !== code
      || visible.code !== code || (path[1] === 'reel') !== reel) throw new Error('Instagram public post unavailable')

    const author = text(record(visible.user).username)
    const body = text(record(visible.caption).text)
    if (!body || !/^[A-Za-z0-9._]{1,30}$/.test(author)) throw new Error('Instagram public caption unavailable')
    const title = body.split(/\r?\n/, 1)[0]?.slice(0, 512) || '@' + author
    const publishedAt = date(visible.taken_at, 1000)
    const content = { text: body.slice(0, 8000), format: 'text', ...(body.length > 8000 && { truncated: true }) }
    return [{ id: code, title, url: canonical.href, ...(publishedAt && { publishedAt }), content }]
  }
}

/** Read the exact public Instagram caption when a retained link can be opened as a guest.
 * @param onlyReels - Restrict the request and canonical detail to Reels.
 * @returns The source's native item detail command.
 */
export function instagramPostDetail(onlyReels: boolean): NonNullable<FeedSourceOptions['detail']> {
  const kind = onlyReels ? 'reel' : '(?:p|reel)'
  return { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'url', argument: 'url', pattern: `https://www\\.instagram\\.com/${kind}/${CODE}/?` },
    parameters: [{ name: 'url', required: true }], read: instagramPost(onlyReels),
  } }
}
