/** Native selected-seller publications after checking the current account's actual follow relationship. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { wave4D06Feeds } from '../wave4/d06.ts'

const origin = 'https://www.goofish.com'
const identifier = /^[1-9][0-9]{0,19}$/u
const sellerCommand = wave4D06Feeds.find(source => source.sourceName === '闲鱼')?.commands.F5
if (sellerCommand?.driver !== 'local') throw new Error('Xianyu followed sellers require the native seller publication reader')

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : undefined
}

function id(value: unknown): string | undefined {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof text === 'string' && identifier.test(text) ? text : undefined
}

async function nativeRead(page: Pick<IPage, 'evaluate'>, api: 'mtop.idle.user.simple' | 'mtop.idle.web.user.page.head', data: Readonly<Record<string, unknown>>) {
  const value: unknown = await page.evaluate(async (request) => {
    if (location.origin !== 'https://www.goofish.com') throw new Error('Unexpected Xianyu native reader origin')
    const lib: unknown = Reflect.get(window, 'lib')
    const mtop: unknown = lib && typeof lib === 'object' ? Reflect.get(lib, 'mtop') : undefined
    const send: unknown = mtop && (typeof mtop === 'object' || typeof mtop === 'function') ? Reflect.get(mtop, 'request') : undefined
    if (typeof send !== 'function') throw new Error('Xianyu native browser client is not available')
    try {
      const response: unknown = await Reflect.apply(send, mtop, [{ api: request.api, v: '1.0', data: request.data,
        appKey: '34839810', type: 'POST', dataType: 'json', H5Request: true, ecode: 0, sessionOption: 'AutoLoginOnly' }])
      return response
    } catch (error) {
      const ret: unknown = error && typeof error === 'object' ? Reflect.get(error, 'ret') : undefined
      if (Array.isArray(ret) && ret.every(value => typeof value === 'string')) return { ret }
      throw error
    }
  }, { api, data })
  const response = record(value)
  const status = Array.isArray(response?.ret) && typeof response.ret[0] === 'string' ? response.ret[0].split('::')[0] : undefined
  if (status === 'FAIL_SYS_SESSION_EXPIRED' || status === 'FAIL_SYS_USER_NOT_LOGIN' || status === 'FAIL_SYS_NEED_LOGIN') return undefined
  if (status !== 'SUCCESS') throw new FeedUnavailableError('Xianyu did not accept its native account or relationship read')
  const result = record(response?.data)
  if (!result) throw new FeedUnavailableError('Xianyu returned no native account or relationship data')
  return result
}

/** Server-confirmed current userNumId, checked against the same browser's native account cookie. */
export const xianyuFollowActor: FeedPageActor = {
  url: `${origin}/personal`,
  async verifyActor(page) {
    const data = await nativeRead(page, 'mtop.idle.user.simple', {})
    if (!data) return null
    const actor = id(data.userNumId)
    const cookie: unknown = await page.evaluate(() => {
      const unb = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('unb='))
      return unb ? decodeURIComponent(unb.slice(4)) : null
    })
    if (!actor || cookie !== actor) throw new FeedAuthRequiredError()
    return actor
  },
}

const readFollowedSeller: LocalFeedReader = async (context) => {
  const { page, args, actor } = context
  const seller = id(args.user)
  if (!page || !actor) throw new FeedAuthRequiredError()
  if (!seller || seller === actor) throw new FeedUnavailableError('Select another Xianyu seller that this account follows')
  await page.goto(`${origin}/personal?userId=${seller}`)
  if (await xianyuFollowActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  const head = await nativeRead(page, 'mtop.idle.web.user.page.head', { self: false, userId: seller })
  if (!head) throw new FeedAuthRequiredError()
  const status = record(record(head.module)?.social)?.followStatus
  if (record(head.baseInfo)?.self !== false || (status !== 2 && status !== 3)) {
    throw new FeedUnavailableError('Xianyu did not confirm that the selected seller is followed')
  }
  const values: unknown = await sellerCommand.read(context)
  if (!Array.isArray(values) || values.length === 0) throw new FeedUnavailableError('Xianyu returned no followed-seller publications')
  return values.map((value) => {
    const row = record(value)
    if (!row) throw new FeedUnavailableError('Xianyu returned an invalid followed-seller publication')
    return { ...row, summary: `闲鱼 · 已关注卖家 ${seller} · 在售商品` }
  })
}

/** The selected followed seller's native public item page, preserving seller grouping and item order. */
export const xianyuFollowedSellerPublications = {
  driver: 'local', browser: true, authentication: 'required', authPage: xianyuFollowActor, origin: xianyuFollowActor.url,
  args: { limit: 20 }, parameters: [{ name: 'user', required: true }, { name: 'limit' }],
  input: { kind: 'account', argument: 'user', pattern: '[1-9][0-9]{0,19}' }, read: readFollowedSeller,
} satisfies FeedCommand

/** Normal-browser following publications require no Android process or native-app signing service. */
export const xianyuFollowedSellerFeeds = [defineFeedSource('闲鱼', origin, { F2: xianyuFollowedSellerPublications })]
