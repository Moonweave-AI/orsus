/** Public Yelp collections and Qyer author publications with native follow verification. */
import {
  parseYelpCollectionDocument, parseYelpFeaturedCollections, resolveYelpCollection, resolveYelpDiscoverCity,
  qyerBiuActor, qyerBiuFollows, readQyerBiuCreator, resolveQyerBiuCreator,
} from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { defineFeedSource, FeedAuthRequiredError, FeedPublicVerificationRequiredError, FeedUnavailableError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.yelp.com'
const cityPattern = '(?:[a-z0-9]+(?:-[a-z0-9]+)*|https://www\\.yelp\\.com/collections/city/[a-z0-9]+(?:-[a-z0-9]+)*)'
const collectionPattern = 'https://www\\.yelp\\.com/collection/[A-Za-z0-9_-]{22}(?:/[A-Za-z0-9_.%~-]{1,240})?/?'
type Page = NonNullable<Parameters<LocalFeedReader>[0]['page']>

async function documentHtml(page: Page): Promise<string> {
  const result = await page.evaluate((origin) => {
    if (location.origin !== origin) throw new Error('Yelp opened another site')
    if (document.title.trim() === 'yelp.com' && document.querySelector('script[src*="captcha-delivery.com"],iframe[src*="captcha-delivery.com"]')) {
      return { kind: 'verification' } as const
    }
    return { kind: 'document', html: document.documentElement.outerHTML } as const
  }, ORIGIN)
  if (result.kind === 'verification') throw new FeedPublicVerificationRequiredError()
  return result.html
}

const recommendations: LocalFeedReader = async ({ page, args }) => {
  const city = typeof args.community === 'string' && resolveYelpDiscoverCity(args.community)
  if (!page || !city) throw new Error('Select a Yelp Discover city')
  await page.goto(city.href)
  return parseYelpFeaturedCollections(await documentHtml(page), city)
}

const collection: LocalFeedReader = async ({ page, args }) => {
  const selected = typeof args.url === 'string' && resolveYelpCollection(args.url)
  if (!page || !selected) throw new Error('Select a public Yelp collection URL')
  await page.goto(selected.url)
  let current = parseYelpCollectionDocument(await documentHtml(page), selected)
  // The native collection client requests pages of the initial rendered row count (normally 30).
  const pageSize = current.loadedCount
  while (!current.content) {
    const count = Math.min(current.expectedCount, current.loadedCount + pageSize)
    await page.evaluate(() => {
      const pane = document.querySelector('[data-testid="collection-left-pane"]')
      if (!(pane instanceof HTMLElement)) throw new Error('Yelp collection pagination unavailable')
      pane.scrollTo(0, pane.scrollHeight)
    })
    await page.wait({ selector: `[data-testid="collection-items-section"] li:nth-child(${count}) [data-testid="collection-item-row"]` })
    const next = parseYelpCollectionDocument(await documentHtml(page), selected)
    if (next.expectedCount !== current.expectedCount || next.loadedCount <= current.loadedCount) throw new Error('Yelp collection changed during pagination')
    current = next
  }
  return [{ ...current.item, content: current.content }]
}

const QYER = 'https://biu.qyer.com'
const creatorPattern = '(?:[1-9][0-9]{0,11}|https://biu\\.qyer\\.com/u/[1-9][0-9]{0,11}/?)'
const qyerActor: FeedPageActor = {
  url: `${QYER}/`,
  async verifyActor(page) {
    const state = await page.evaluate((origin) => {
      if (location.origin !== origin) throw new Error('Qyer opened another account site')
      const state: unknown = Reflect.get(window, '__INITIAL_STATE__')
      return state
    }, QYER)
    return qyerBiuActor(state)
  },
}
const creator: LocalFeedReader = async ({ args, fetch }) => {
  const uid = typeof args.account === 'string' && resolveQyerBiuCreator(args.account)
  if (!uid) throw new Error('Select a Qyer Biu author')
  return readQyerBiuCreator(uid, fetch)
}
const followedCreator: LocalFeedReader = async (context) => {
  const uid = typeof context.args.account === 'string' && resolveQyerBiuCreator(context.args.account)
  const { page, actor } = context
  if (!page || !actor) throw new FeedAuthRequiredError()
  if (!uid || uid === actor) throw new FeedUnavailableError('Select another Qyer Biu author followed by this account')
  const items = await readQyerBiuCreator(uid, context.fetch)
  const first = items[0]
  if (!first?.url) throw new FeedUnavailableError('Qyer returned no author publications')
  await page.goto(first.url)
  const state = await page.evaluate((origin) => {
    if (location.origin !== origin) throw new Error('Qyer opened another publication site')
    const state: unknown = Reflect.get(window, '__INITIAL_STATE__')
    return state
  }, QYER)
  if (qyerBiuActor(state) !== actor) throw new FeedAuthRequiredError()
  if (!qyerBiuFollows(state, uid, actor, { id: first.id, url: first.url })) {
    throw new FeedUnavailableError('Qyer did not confirm that this account follows the selected author')
  }
  return items
}

/** Public Yelp city recommendations and Qyer author pages; Qyer following requires native membership. */
export const travelSocialFeeds = [defineFeedSource('Yelp', ORIGIN, {
  F1: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'community', argument: 'community', pattern: cityPattern },
    parameters: [{ name: 'community', required: true }], read: recommendations,
  },
}, {
  detail: { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'url', argument: 'url', pattern: collectionPattern },
    parameters: [{ name: 'url', required: true }], fields: { content: 'content' }, read: collection,
  } },
  publicVerificationRoute: {
    target(operation, input) {
      if (input === undefined) return undefined
      if (operation === 'F1') return resolveYelpDiscoverCity(input)
      const collection = operation === 'detail' && resolveYelpCollection(input)
      return collection ? new URL(collection.url) : undefined
    },
    allowsNavigation(target, original) {
      if (target.origin !== ORIGIN || target.username || target.password || target.hash
        || [...target.searchParams.keys()].some(key => key !== 'dd_referrer')) return false
      const plain = new URL(target)
      plain.search = ''
      const collection = resolveYelpCollection(original.href)
      return collection ? resolveYelpCollection(plain.href)?.id === collection.id : plain.pathname === original.pathname
    },
  },
}), defineFeedSource('穷游', 'https://bbs.qyer.com', {
  F5: {
    driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: [QYER], maxRequests: 1,
    input: { kind: 'account', argument: 'account', pattern: creatorPattern }, parameters: [{ name: 'account', required: true }], read: creator,
  },
  F2: {
    driver: 'local', browser: true, authentication: 'required', authPage: qyerActor, origin: `${QYER}/`,
    networkOrigins: [QYER], maxRequests: 1, args: {},
    input: { kind: 'account', argument: 'account', pattern: creatorPattern }, parameters: [{ name: 'account', required: true }], read: followedCreator,
  },
}, { loginUrl: `${QYER}/` })]
