/** Native Shorts song charts, with the published region, period, and ranking metric retained. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const CHARTS = 'https://charts.youtube.com'
const ENDPOINT = `${CHARTS}/youtubei/v1/browse?alt=json`
const VIDEO = /^[A-Za-z0-9_-]{11}$/
const SELECTOR = /^([A-Z]{2})\/(daily|weekly)$/

type Chart = { country: string; period: 'daily' | 'weekly' }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function request(chart: Chart): string {
  return JSON.stringify({
    context: { client: { clientName: 'WEB_MUSIC_ANALYTICS', clientVersion: '2.0', hl: 'en', gl: chart.country } },
    browseId: 'FEmusic_analytics_charts_home',
    query: new URLSearchParams({
      perspective: 'CHART_DETAILS', chart_params_country_code: chart.country,
      chart_params_chart_type: 'SHORTS_TRACKS_BY_USAGE', chart_params_period_type: chart.period.toUpperCase(),
    }).toString(),
  })
}

function parseChart(body: string, chart: Chart): readonly ParsedFeedItem[] {
  const sections = record(record(record(JSON.parse(body))?.contents)?.sectionListRenderer)?.contents
  if (!Array.isArray(sections)) throw new Error('YouTube Shorts chart data unavailable')
  const content = sections.map(value => record(record(record(value)?.musicAnalyticsSectionRenderer)?.content))
    .find(value => record(record(value?.perspectiveMetadata)?.requestParams)?.perspective === 'CHART_DETAILS')
  const params = record(record(record(content?.perspectiveMetadata)?.requestParams)?.chartParams)
  const period = `CHART_PERIOD_TYPE_${chart.period.toUpperCase()}`
  if (text(params?.countryCode).toUpperCase() !== chart.country
    || params?.chartType !== 'CHART_TYPE_SHORTS_TRACKS_BY_USAGE' || params.chartPeriodType !== period) {
    throw new Error('YouTube Shorts returned a different chart')
  }
  const lists = content?.trackTypes
  const list = Array.isArray(lists) ? lists.map(record).find(value => value?.listType === 'TOP_SHORTS_BY_USAGE'
    && value.chartPeriodType === period) : undefined
  const endDate = text(list?.endDate)
  if (!list || !Array.isArray(list.trackViews) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)
    || !Number.isFinite(Date.parse(endDate))) throw new Error('YouTube Shorts chart period unavailable')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of list.trackViews) {
    const track = record(value)
    const id = text(track?.encryptedVideoId)
    const title = text(track?.name)
    const position = record(track?.chartEntryMetadata)?.currentPosition
    if (track?.isVisible !== true || !VIDEO.test(id) || !title || typeof position !== 'number'
      || !Number.isSafeInteger(position) || position < 1 || !text(track.id)) continue
    const artists = Array.isArray(track.artists) ? track.artists.map(value => text(record(value)?.name)).filter(Boolean) : []
    const summary = `${chart.country} ${chart.period} Top Songs on Shorts; period ending ${endDate}; rank ${position}. Ranked by Shorts creations using the song.${artists.length ? ` Artists: ${artists.join(', ')}.` : ''}`
    items.set(id, { id, title, url: `https://www.youtube.com/watch?v=${id}`, summary,
      content: { text: `${title}\n\n${summary}`, format: 'text' } })
  }
  if (!items.size) throw new Error('YouTube Shorts chart contains no visible songs')
  return [...items.values()]
}

const dailyUs: Chart = { country: 'US', period: 'daily' }

/** Public US daily ranking of songs used to create Shorts; this is a song chart. */
export const nov7VideoGamesRoutes: readonly FeedRoute[] = [{
  sourceName: 'YouTube Shorts', flow: 'F4', url: ENDPOINT, postJson: request(dailyUs),
  parse: body => parseChart(body, dailyUs),
}]

/** Region and period selectors such as US/daily, or the matching official chart URL. */
export const nov7VideoGamesInputs: readonly (readonly [string, FeedInputAdapter])[] = [['YouTube Shorts', {
  input: 'community', flows: ['F4'], format: 'json', fixedOrigin: CHARTS, maxRequests: 1,
  resolve(input, flow) {
    if (flow !== 'F4') return undefined
    let selector = input
    const url = URL.parse(input)
    if (url) {
      if (url.origin !== CHARTS || url.username || url.password || url.search || url.hash
        || !url.pathname.startsWith('/charts/TopShortsSongs/')) return undefined
      selector = url.pathname.slice('/charts/TopShortsSongs/'.length)
    }
    return SELECTOR.test(selector) ? new URL(`/charts/TopShortsSongs/${selector}`, CHARTS) : undefined
  },
  async readFixed(url, fetcher) {
    const match = SELECTOR.exec(url.pathname.slice('/charts/TopShortsSongs/'.length))
    const country = match?.[1]
    const period = match?.[2]
    if (!country || (period !== 'daily' && period !== 'weekly')) throw new Error('Invalid YouTube Shorts chart selector')
    const chart: Chart = { country, period }
    const response = await fetcher(ENDPOINT, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: request(chart),
    })
    if (!response.ok) throw new Error(`YouTube Shorts chart returned HTTP ${response.status}`)
    return parseChart(await response.text(), chart)
  },
}]]
