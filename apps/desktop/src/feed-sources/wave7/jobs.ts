/** Openings from the exact BOSS employer already subscribed to in the connected native account. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedCommand, type FeedPageActor, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { bossEmployerOpenings } from '../wave4/d04-boss.ts'
import { record } from '../wave4/d01-transport.ts'

const ORIGIN = 'https://www.zhipin.com'
const BRAND = '[A-Za-z0-9_-]{8,128}~{0,2}'
const EMPLOYER = `(?:${BRAND}|https://www\\.zhipin\\.com/companys/${BRAND}\\.html)`
const employerPattern = new RegExp(`^${EMPLOYER}$`)
const STATUS_PATH = '/wapi/zpitem/web/geekVip/getSubscribeYellow'

const actor: FeedPageActor = {
  url: `${ORIGIN}/`,
  async verifyActor(page) {
    const result = await page.evaluate((origin) => {
      if (location.origin !== origin) return undefined
      const value: unknown = Reflect.get(globalThis, '_PAGE')
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
      if (!('isLogin' in value) || value.isLogin !== true) return null
      const id = 'uid' in value && value.uid != null ? value.uid : 'userId' in value ? value.userId : undefined
      return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? String(id) : typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : undefined
    }, ORIGIN)
    if (result === null) return null
    if (typeof result !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(result)) throw new Error('BOSS subscribed-job account unavailable')
    return result
  },
}

function employer(value: unknown): string | undefined {
  if (typeof value !== 'string' || !employerPattern.test(value)) return undefined
  return value.startsWith('https://') ? /^\/companys\/([^/]+)\.html$/.exec(new URL(value).pathname)?.[1] : value
}

async function requireSubscription(fetcher: typeof fetch, brand: string): Promise<void> {
  const response = await fetcher(new URL(STATUS_PATH, ORIGIN), {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ encryptBrandId: brand }).toString(),
  })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new FeedUnavailableError(`BOSS company subscription returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (payload.code === 7 || payload.code === 1011) throw new FeedAuthRequiredError()
  const state = record(payload.zpData)
  if (payload.code !== 0 || typeof state.hasVip !== 'boolean' || typeof state.subscribe !== 'boolean') {
    throw new FeedUnavailableError('BOSS company subscription status unavailable')
  }
  if (!state.hasVip || !state.subscribe) throw new FeedUnavailableError('Select a company whose job updates are already subscribed to in the BOSS account')
}

async function requireActor(page: IPage, expected: string): Promise<void> {
  if (await actor.verifyActor(page) !== expected) throw new FeedAuthRequiredError()
}

const subscriptions: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: `${ORIGIN}/`, authPage: actor,
  args: { limit: 20 }, networkOrigins: [ORIGIN], maxRequests: 2,
  input: { kind: 'account', argument: 'employer', pattern: EMPLOYER },
  parameters: [{ name: 'employer', required: true }, { name: 'limit' }],
  async read(context) {
    const { page, sessionFetch, actor: account, args } = context
    const brand = employer(args.employer)
    if (!page || !sessionFetch || !account) throw new FeedAuthRequiredError()
    if (!brand) throw new Error('Invalid BOSS subscribed company')
    await requireActor(page, account)
    await requireSubscription(sessionFetch, brand)
    if (bossEmployerOpenings.driver !== 'local') throw new Error('BOSS company-opening reader unavailable')
    const rows = await bossEmployerOpenings.read(context)
    const matchingCompany = await page.evaluate(expected => document.querySelector<HTMLInputElement>('input#encryptBrandId')?.value === expected, brand)
    if (!matchingCompany) throw new FeedUnavailableError('BOSS returned a different subscribed company')
    if (!Array.isArray(rows) || !rows.length) throw new FeedUnavailableError('BOSS subscribed company returned no current openings')
    await requireSubscription(sessionFetch, brand)
    await requireActor(page, account)
    const openings: unknown[] = rows
    return openings
  },
}

/** Selected-company native subscription updates; interest bookmarks are not used as membership evidence. */
export const wave7JobsFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('BOSS直聘职位流', ORIGIN, { F2: subscriptions }, { loginUrl: 'https://login.zhipin.com/' }),
]
