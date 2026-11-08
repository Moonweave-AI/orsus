/** Read selected product boards from the shared Taobao and Tmall desktop ranking channel. */
import { FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage, type Row } from './d06-capture.ts'

const boardOrigin = 'https://huodong.taobao.com'
const boardPath = '/wow/z/tbhome/tbpc-venue/rank'
const apiPath = '/h5/mtop.tmall.kangaroo.core.service.route.aldlampservice/1.0/'
const rankApp = '16361998'
const numeric = /^[1-9]\d{0,19}$/
const itemOrigins = ['https://item.taobao.com', 'https://detail.tmall.com']

/** Accept an official desktop product ranking URL. Tracking parameters are discarded before navigation. */
export const aliRankBoardPattern = 'https://huodong\\.taobao\\.com/wow/z/tbhome/tbpc-venue/rank\\?[A-Za-z0-9_.%=/&-]{1,200}'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function identifier(value: unknown): string | undefined {
  const id = typeof value === 'string' || typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''
  return numeric.test(id) ? id : undefined
}

/** Read the selected joint board’s first product page in publisher order.
 * @param context - Signed-in browser and the selected board URL.
 * @returns The ranked product cards and original positions.
 */
export const readAliRankBoard: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.board !== 'string') throw new Error('A Taobao and Tmall board URL is required')
  const input = URL.parse(args.board)
  const tagId = identifier(input?.searchParams.get('tagId'))
  const type = input?.searchParams.get('secondTab') ?? '18'
  if (!input || input.origin !== boardOrigin || input.pathname !== boardPath || input.username || input.password || input.hash
    || !tagId || !/^[1-9]\d{0,2}$/.test(type) || input.searchParams.getAll('tagId').length !== 1
    || input.searchParams.getAll('secondTab').length > 1) throw new Error('Invalid Taobao and Tmall product ranking selection')
  const pageUrl = boardOrigin + boardPath + '?' + new URLSearchParams({ tagId, secondTab: type }).toString()
  return capturePage(page, {
    pageUrl, apiOrigin: 'https://h5api.m.taobao.com', apiPath, jsonp: true,
    auth: true, authOrigin: 'https://login.taobao.com', label: 'Taobao and Tmall product ranking',
    matches(url, body) {
      const encoded = url.searchParams.get('data') ?? new URLSearchParams(body).get('data')
      if (!encoded) return false
      const request = record(JSON.parse(encoded))
      return request?.appId === rankApp && request.resId === rankApp && request.bizId === '1111'
        && request.tagId === tagId && String(request.rankType) === type && request.channel === '1'
        && request.curPageUrl === pageUrl
    },
    parse(value) {
      const response = record(value)
      const status = Array.isArray(response?.ret) && typeof response.ret[0] === 'string' ? response.ret[0].split('::')[0] : undefined
      if (status === 'FAIL_SYS_TOKEN_EMPTY' || status === 'FAIL_SYS_TOKEN_EXOIRED') return undefined
      if (status === 'FAIL_SYS_SESSION_EXPIRED' || status === 'FAIL_SYS_USER_NOT_LOGIN' || status === 'FAIL_SYS_NEED_LOGIN') throw new FeedAuthRequiredError()
      if (status !== 'SUCCESS') throw new Error('Taobao and Tmall did not return the requested product ranking')
      const app = record(record(record(response?.data)?.resultValue)?.[rankApp])
      if (app?.msgCode === '2201' || app?.msgInfo === 'SolutionNeedLogin') throw new FeedAuthRequiredError()
      const rank = Array.isArray(app?.data) ? record(app.data[0]) : undefined
      if (!Array.isArray(rank?.itemList) || !rank.itemList.length) throw new Error('Taobao and Tmall did not show the selected board’s ranked products')
      const rows: Row[] = []
      for (const [index, value] of rank.itemList.entries()) {
        const item = record(value)
        const id = identifier(item?.itemId)
        const title = typeof item?.title === 'string' ? item.title.trim() : ''
        const link = typeof item?.url === 'string' ? URL.parse(item.url, boardOrigin) : null
        if (!id || !title || !link || !itemOrigins.includes(link.origin) || link.username || link.password
          || link.pathname !== '/item.htm' || link.searchParams.get('id') !== id) continue
        rows.push({ id, title, url: link.origin + '/item.htm?id=' + id, summary: `天猫榜单 · 第 ${index + 1} 位` })
      }
      if (!rows.length) throw new Error('Taobao and Tmall ranked product cards did not match the expected fields')
      return { rows, more: false }
    },
  }, 20)
}
