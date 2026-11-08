/** Dailymotion's signed-in For You video recommendations. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor } from '../../feed-descriptor.ts'
import { record, text } from './d01-transport.ts'

const DAILYMOTION = 'https://www.dailymotion.com'
const GRAPHQL = 'https://api.dailymotion.com/v1/graphql'
const FOR_YOU = '/us#for-you'
const XID = /^x[a-z0-9]{3,20}$/
const QUERY = 'HOME_FOR_YOU_FEED_QUERY'

const actor: FeedPageActor = {
  url: DAILYMOTION + '/us#following',
  async verifyActor(page) {
    return page.evaluate(async (origin) => {
      for (let attempt = 0; attempt < 18; attempt++) {
        if (location.origin !== origin) throw new Error('Dailymotion account page changed')
        if (location.pathname.startsWith('/signin')) return null
        const links = document.querySelectorAll<HTMLAnchorElement>('a[data-testid="vertical-nav-item"][class*="VerticalNav__profileItem___"]')
        const accounts = new Set(Array.from(links, (link) => {
          const profile = URL.parse(link.href)
          return profile?.origin === origin && !profile.username && !profile.password && !profile.search && !profile.hash
            ? /^\/([a-z0-9][a-z0-9_.-]{2,79})\/?$/i.exec(profile.pathname)?.[1]?.toLowerCase() : undefined
        }).filter(Boolean))
        if (accounts.size > 1) throw new Error('Dailymotion account identity changed')
        const account = accounts.values().next().value
        if (account) return account
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      return null
    }, DAILYMOTION)
  },
}

function recommendationRows(value: unknown) {
  const response = record(value)
  if (Array.isArray(response.errors) && response.errors.length) throw new Error('Dailymotion For You query failed')
  const edges = record(record(response.data).conversations).edges
  if (!Array.isArray(edges)) throw new Error('Invalid Dailymotion For You response')
  const seen = new Set<string>()
  return edges.flatMap((edge) => {
    const video = record(record(record(edge).node).story)
    const id = text(video.xid)
    const title = text(video.title).slice(0, 512)
    if (video.__typename !== 'Video' || video.isPublished !== true || !XID.test(id) || !title || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url: `${DAILYMOTION}/video/${id}` }]
  }).slice(0, 4)
}

/** Read the initial native personalized batch selected by Dailymotion's For You tab. */
export const dailymotionRecommendations = defineFeedSource('Dailymotion', DAILYMOTION, {
  F1: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: DAILYMOTION, authPage: actor,
    async read({ page }) {
      if (!page) throw new Error('Missing Dailymotion recommendations page')
      const owner = await actor.verifyActor(page)
      if (!owner) throw new FeedAuthRequiredError()
      if (!page.readNetworkCapture || !await page.startNetworkCapture?.('/v1/graphql')) throw new Error('Dailymotion For You capture unavailable')
      const opened = await page.evaluate(({ origin, tab }) => {
        if (location.origin !== origin) return false
        const link = document.querySelector<HTMLAnchorElement>(`a[data-testid="vertical-nav-item"][href="${tab}"]`)
        if (link?.href !== origin + tab) return false
        link.click()
        return true
      }, { origin: DAILYMOTION, tab: FOR_YOU })
      if (!opened) throw new Error('Dailymotion For You navigation unavailable')
      for (let attempt = 0; attempt < 20; attempt++) {
        const selected = await page.evaluate(({ origin, tab }) => location.href === origin + tab
          && !!document.querySelector(`a[data-testid="vertical-nav-item"][href="${tab}"][aria-current="page"]`),
        { origin: DAILYMOTION, tab: FOR_YOU })
        if (selected) {
          for (const value of await page.readNetworkCapture({ retainIncomplete: true })) {
            const response = record(value)
            if (response.url !== GRAPHQL || response.method !== 'POST' || response.captureComplete !== true
              || response.requestBodyTruncated !== false || response.responseBodyTruncated !== false
              || typeof response.requestBodyPreview !== 'string' || !response.requestBodyPreview.includes(QUERY)
              || typeof response.responsePreview !== 'string') continue
            const request = record(JSON.parse(response.requestBodyPreview))
            const variables = record(request.variables)
            const query = text(request.query)
            if (request.operationName !== QUERY || variables.first !== 4 || variables.isSEO !== false
              || !Array.isArray(variables.watchedVideoIds) || variables.watchedVideoIds.length !== 0
              || !/algorithm\s*:\s*\{\s*eq\s*:\s*PERSONALIZED\s*\}/.test(query)) continue
            if (response.responseStatus === 401 || response.responseStatus === 403) throw new FeedAuthRequiredError()
            if (response.responseStatus !== 200) throw new Error('Dailymotion For You response unavailable')
            const body = response.responsePreview.startsWith('base64:')
              ? Buffer.from(response.responsePreview.slice(7), 'base64').toString('utf8') : response.responsePreview
            const items = recommendationRows(JSON.parse(body))
            if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
            return items
          }
        }
        await page.sleep(0.25)
      }
      if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
      throw new Error('Dailymotion did not open the For You feed')
    },
  },
})
