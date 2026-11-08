/** Meituan's public Black Pearl Restaurant Guide with native city and cuisine filters. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const guide = 'https://blackpearl.meituan.com'
const api = 'https://apimeishi.meituan.com'
const apiPath = '/blackpearl/pc/rank/'
const pageSize = 16
const language = 'zh'
const labelPattern = '[\\p{L}\\p{N} ·（）()\\-]{1,40}'
const selectorPattern = new RegExp(`^blackpearl(?:/(${labelPattern})(?:/(${labelPattern}))?)?$`, 'u')

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

async function readPage(fetcher: typeof fetch, operation: 'filterList' | 'getSelectorList', params: object) {
  const response = await fetcher(api + apiPath + operation, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ ...params, commonRequest: { language } }),
  })
  if (!response.ok) throw new Error(`Meituan Black Pearl Guide returned HTTP ${response.status}`)
  const envelope = record(await response.json())
  const data = record(envelope?.data)
  if (envelope?.code !== 200 || !data) throw new Error('Meituan rejected the Black Pearl Guide request')
  return data
}

async function selectFilters(fetcher: typeof fetch, city: string, cuisine: string | null) {
  const selectors = await readPage(fetcher, 'getSelectorList', {
    pcSelectorRequest: { cityId: 0, diamondLevel: 0, selfCatId: 0, newRankShop: 0 },
  })
  if (selectors.language !== language || !Array.isArray(selectors.countryCityInfoList) || !Array.isArray(selectors.cateList)) {
    throw new Error('Meituan did not show the Black Pearl Guide filters')
  }
  const cities = selectors.countryCityInfoList.flatMap((value) => {
    const country = record(value)
    const countryName = text(country?.countryName)
    if (!countryName || !Array.isArray(country?.cityList)) return []
    return country.cityList.flatMap((value) => {
      const item = record(value)
      const cityId = positiveInteger(item?.cityId)
      return item?.cityName === city && cityId ? [{ cityId, location: `${countryName} ${city}` }] : []
    })
  })
  if (cities.length !== 1 || !cities[0]) throw new Error('Select a city listed in the Meituan Black Pearl Guide')
  const { cityId, location } = cities[0]
  if (!cuisine) return { cityId, location, selfCatId: 0 }
  const categories = selectors.cateList.flatMap((value) => {
    const category = record(value)
    const selfCatId = positiveInteger(category?.selfCatId)
    return category?.cateName === cuisine && selfCatId ? [selfCatId] : []
  })
  if (categories.length !== 1 || !categories[0]) throw new Error('Select a cuisine listed in the Meituan Black Pearl Guide')
  return { cityId, location, selfCatId: categories[0] }
}

async function readGuide(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const city = url.searchParams.get('city')
  const cuisine = url.searchParams.get('cuisine')
  const { cityId, location, selfCatId } = city ? await selectFilters(fetcher, city, cuisine) : { cityId: 0,
    location: undefined, selfCatId: 0 }
  const data = await readPage(fetcher, 'filterList', {
    pcRankListRequest: { cityId, selfCatId, sortType: 1, lng: 0, lat: 0, newRankShop: 0, diamondLevel: 0, pageNum: 1, pageSize },
  })
  if (!Array.isArray(data.shopList) || typeof data.totalCount !== 'number' || !Number.isSafeInteger(data.totalCount)
    || data.totalCount < 0 || data.shopList.length !== Math.min(pageSize, data.totalCount)) {
    throw new Error('Meituan did not return the first Black Pearl Guide page')
  }
  const seen = new Set<string>()
  return data.shopList.map((value) => {
    const row = record(value)
    const id = text(row?.shopId)
    const title = text(row?.shopName)
    const cityName = text(row?.shopCountryCityName)
    const cuisineName = text(row?.cateName)
    const diamond = row?.diamondLevel
    if (!id || !/^[1-9]\d{0,15}$/.test(id) || seen.has(id) || !title || !cityName || row?.language !== language
      || (diamond !== 1 && diamond !== 2 && diamond !== 3) || (location && cityName !== location)
      || (selfCatId && (row.cateId !== selfCatId || cuisineName !== cuisine))) {
      throw new Error('Meituan returned a restaurant outside the selected Black Pearl Guide')
    }
    seen.add(id)
    const summary = ['黑珍珠餐厅指南', `${diamond}钻`, cityName, cuisineName, text(row.avgPriceDisplay)].filter(Boolean).join(' · ')
    return { id, title, url: `${guide}/home/${language}/restaurant-detail?shopId=${id}`, summary }
  })
}

/** The first displayed page of Meituan's public restaurant guide with optional city and cuisine filters. */
export const meituanBlackPearlInputs: readonly (readonly [string, FeedInputAdapter])[] = [['美团', {
  input: 'query', flows: ['F4'], format: 'json', fixedOrigin: api, maxRequests: 2,
  resolve(input, flow) {
    if (flow !== 'F4') return undefined
    const selection = selectorPattern.exec(input.trim())
    if (!selection) return undefined
    const url = new URL(apiPath + 'filterList', api)
    if (selection[1]) url.searchParams.set('city', selection[1])
    if (selection[2]) url.searchParams.set('cuisine', selection[2])
    return url
  },
  readFixed: readGuide,
}]]
