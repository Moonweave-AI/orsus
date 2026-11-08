/** Dewu's signed-in native related-product recommendations in its ordinary responsive H5 page. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor } from '../../feed-descriptor.ts'
import { prepareFeedActorStartup } from '../../feed-actor-startup.ts'
import { capture, decimal, list, record, text } from '../wave4/d01-transport.ts'

const SITE = 'https://fast.dewu.com'
const API = 'https://app.dewu.com'
const PATH = '/page/productDetail'
const ACCOUNT = '/api/v1/h5/index/fire/user-info'
const RELATED = '/api/v1/h5/commodity/fire/relation-list'
const LOGIN = `${SITE}${PATH}?callLogin=1`
const SELECTOR = 'https:\\/\\/fast\\.dewu\\.com\\/page\\/productDetail\\?spuId=[1-9][0-9]{0,15}(?:&propertyValueId=[1-9][0-9]{0,15})?'

function signed(url: URL): boolean {
  return !url.username && !url.password && !url.hash && [...url.searchParams].length === 1
    && /^[a-f0-9]{32}$/u.test(url.searchParams.get('sign') ?? '')
}

function account(body: unknown): string | null {
  const payload = record(body)
  if (payload.code === 700 && payload.status === 700) return null
  const actor = decimal(record(record(payload.data).userInfo).userId)
  if (payload.code !== 200 || !actor) throw new FeedUnavailableError('Dewu did not confirm the current account')
  return actor
}

const viewer: FeedPageActor = {
  url: LOGIN,
  startup: {
    url: API + ACCOUNT, method: 'POST', verificationRequests: 1,
    matchesRequest: (url, body) => signed(url) && Object.keys(record(body)).length === 0
      && body !== null && typeof body === 'object' && !Array.isArray(body),
    actor: account,
  },
  async verifyActor(page, startupActor) {
    if (!await page.evaluate(({ site, path }) => location.origin === site && location.pathname === path, { site: SITE, path: PATH })) {
      throw new FeedUnavailableError('Dewu opened a different account page')
    }
    if (startupActor === null) return null
    if (!startupActor || decimal(startupActor) !== startupActor) throw new FeedUnavailableError('Dewu account response is unavailable')
    return startupActor
  },
}

async function currentActor(page: IPage): Promise<string> {
  const read = await prepareFeedActorStartup(page, viewer, new AbortController().signal)
  if (!read) throw new FeedUnavailableError('Dewu account capture is unavailable')
  await page.goto(LOGIN)
  const actor = await viewer.verifyActor(page, await read())
  if (!actor) throw new FeedAuthRequiredError()
  return actor
}

interface ProductSelection { spu: string; property?: string }

async function selectedProduct(page: IPage, input: URL): Promise<ProductSelection> {
  const value: unknown = await page.evaluate(({ site, path }) => {
    if (location.origin !== site || location.pathname !== path) throw new Error('Unexpected Dewu product page')
    const prefix = '__remixContext.r("routes/page.$pageName", "simpleDetail", '
    const scripts = [...document.scripts].map(node => node.textContent.trim()).filter(body => body.startsWith(prefix))
    const body = scripts[0]
    if (scripts.length !== 1 || !body) return null
    if (!body.endsWith(')')) throw new Error('Unexpected Dewu product document')
    const product: unknown = JSON.parse(body.slice(prefix.length, -1))
    return { url: location.href, product }
  }, { site: SITE, path: PATH })
  if (value !== null) {
    const result = record(value)
    const current = URL.parse(text(result.url))
    const model = record(result.product)
    const detail = record(model.detail)
    const spu = decimal(detail.spuId)
    const property = current?.searchParams.get('propertyValueId') ?? undefined
    const requestedProperty = input.searchParams.get('propertyValueId') ?? undefined
    const nativeQuery = record(record(model.dataFromNodeFetch).query)
    const properties = list(record(model.saleProperties).list, 'Dewu product properties')
    if (!current || current.origin !== SITE || current.pathname !== PATH || current.username || current.password
        || !spu || spu !== input.searchParams.get('spuId') || current.searchParams.get('spuId') !== spu
        || decimal(nativeQuery.spuId) !== spu || !text(detail.title) || detail.isShow !== 1
        || property !== requestedProperty || (property !== undefined && (!decimal(property)
          || decimal(nativeQuery.propertyValueId) !== property
          || !properties.some(value => decimal(record(value).propertyValueId) === property)))) {
      throw new FeedUnavailableError('Dewu did not identify the selected native product')
    }
    return { spu, ...(property && { property }) }
  }
  throw new FeedUnavailableError('Dewu did not return the native product document')
}

/** Related products from the selected native product page; the browser signs its own read-only requests. */
export const dewuRelatedRecommendations = defineFeedSource('得物', 'https://www.dewu.com', {
  F1: {
    driver: 'local', browser: true, authentication: 'required', origin: LOGIN, authPage: viewer,
    networkOrigins: [SITE, API], args: {}, parameters: [{ name: 'product', required: true }],
    input: { kind: 'url', argument: 'product', pattern: SELECTOR },
    async read({ page, args, actor }) {
      if (!page || !actor) throw new FeedAuthRequiredError()
      const input = typeof args.product === 'string' && new RegExp(`^${SELECTOR}$`, 'u').test(args.product) ? URL.parse(args.product) : null
      if (!input) throw new FeedUnavailableError('Select a canonical Dewu product URL')
      if (await currentActor(page) !== actor) throw new FeedAuthRequiredError()
      let selected: ProductSelection | undefined
      const body = await capture(page, {
        origin: API, path: RELATED, method: 'POST', matches: signed,
        matchesRequest: body => Boolean(selected && decimal(body.spuId) === selected.spu
          && (selected.property ? decimal(body.propertyValueId) === selected.property : body.propertyValueId === undefined)
          && body.limit === 20 && body.lastId === undefined && Array.isArray(body.abTests) && body.abTests.length === 1
          && record(body.abTests[0]).name === '515_yhj' && record(body.abTests[0]).value === '3'),
      }, async (browser) => {
        await browser.goto(input.href)
        selected = await selectedProduct(browser, input)
      })
      if (!selected) throw new FeedUnavailableError('Dewu product identity is unavailable')
      const selection = selected
      if (body.code === 700) throw new FeedAuthRequiredError()
      if (body.code !== 200) throw new FeedUnavailableError('Dewu did not return related-product recommendations')
      const products = list(record(body.data).list, 'Dewu related products')
      if (products.length > 20) throw new FeedUnavailableError('Dewu exceeded the native related-product page size')
      const seen = new Set<string>()
      const rows = products.map((value) => {
        const product = record(value)
        const id = decimal(product.spuId)
        const title = text(product.title)
        const image = URL.parse(text(product.logoUrl))
        if (!id || !title || !image || image.protocol !== 'https:' || image.username || image.password || seen.has(id)) {
          throw new FeedUnavailableError('Dewu returned an invalid related product')
        }
        seen.add(id)
        return { id, title, url: `${SITE}${PATH}?spuId=${id}`,
          summary: `得物 · 相关推荐 · 商品 ${selection.spu}` }
      })
      if (!rows.length) throw new FeedUnavailableError('Dewu returned no related-product recommendations')
      if (await currentActor(page) !== actor) throw new FeedAuthRequiredError()
      return rows
    },
  },
}, { browserViewport: { width: 400, height: 800 }, loginUrl: LOGIN })

/** Only the authenticated selected-product recommendation flow is supplied by this leaf. */
export const dewuXianyuDiscoveryFeeds = [dewuRelatedRecommendations]
