import { describe, expect, it } from 'vitest'
import { nov7VideoGamesInputs, nov7VideoGamesRoutes } from '../../src/platform-batches/wave6/nov7-video-games.ts'

function chart(country = 'us', period = 'DAILY', tracks: unknown[] = [{
  id: 'G:song', name: 'Song', encryptedVideoId: 'abcdefghijk', isVisible: true,
  chartEntryMetadata: { currentPosition: 1 }, artists: [{ name: 'Artist' }],
}]) {
  return JSON.stringify({ contents: { sectionListRenderer: { contents: [{ musicAnalyticsSectionRenderer: { content: {
    perspectiveMetadata: { requestParams: { perspective: 'CHART_DETAILS', chartParams: {
      countryCode: country, chartType: 'CHART_TYPE_SHORTS_TRACKS_BY_USAGE', chartPeriodType: `CHART_PERIOD_TYPE_${period}`,
    } } },
    trackTypes: [{ listType: 'TOP_SHORTS_BY_USAGE', chartPeriodType: `CHART_PERIOD_TYPE_${period}`,
      endDate: '2026-11-05', trackViews: tracks }],
  } } }] } } })
}

const route = nov7VideoGamesRoutes[0]!
const input = nov7VideoGamesInputs[0]![1]

describe('native YouTube Shorts song charts', () => {
  it('retains the published metric, region, period, and rank beside the song identity', () => {
    expect(route.sourceName).toBe('YouTube Shorts')
    expect(route.flow).toBe('F4')
    expect(route.parse?.(chart())).toEqual([{
      id: 'abcdefghijk', title: 'Song', url: 'https://www.youtube.com/watch?v=abcdefghijk',
      summary: 'US daily Top Songs on Shorts; period ending 2026-11-05; rank 1. Ranked by Shorts creations using the song. Artists: Artist.',
      content: { text: 'Song\n\nUS daily Top Songs on Shorts; period ending 2026-11-05; rank 1. Ranked by Shorts creations using the song. Artists: Artist.', format: 'text' },
    }])
    expect(JSON.parse(route.postJson!)).toMatchObject({
      browseId: 'FEmusic_analytics_charts_home',
      query: 'perspective=CHART_DETAILS&chart_params_country_code=US&chart_params_chart_type=SHORTS_TRACKS_BY_USAGE&chart_params_period_type=DAILY',
    })
  })

  it('rejects another region, period, and chart type', () => {
    expect(() => route.parse?.(chart('gb'))).toThrow('different chart')
    expect(() => route.parse?.(chart('us', 'WEEKLY'))).toThrow('different chart')
    expect(() => route.parse?.(chart().replace('CHART_TYPE_SHORTS_TRACKS_BY_USAGE', 'CHART_TYPE_TRACKS'))).toThrow('different chart')
  })

  it('rejects shells, missing periods, empty lists, and lists containing only hidden songs', () => {
    expect(() => route.parse?.('{}')).toThrow('data unavailable')
    expect(() => route.parse?.(chart().replace('2026-11-05', 'unknown'))).toThrow('period unavailable')
    expect(() => route.parse?.(chart('us', 'DAILY', []))).toThrow('no visible songs')
    expect(() => route.parse?.(chart('us', 'DAILY', [{ id: 'G:private', name: 'Hidden', encryptedVideoId: 'abcdefghijk', isVisible: false }]))).toThrow('no visible songs')
  })

  it('accepts only explicit chart selectors and the matching official page', () => {
    expect(input.resolve('GB/weekly', 'F4')?.href).toBe('https://charts.youtube.com/charts/TopShortsSongs/GB/weekly')
    expect(input.resolve('https://charts.youtube.com/charts/TopShortsSongs/US/daily', 'F4')?.href)
      .toBe('https://charts.youtube.com/charts/TopShortsSongs/US/daily')
    for (const value of ['GB/weekly', 'US/daily']) expect(input.resolve(value, 'F5')).toBeUndefined()
    for (const value of ['US/hourly', 'GB/weekly?x=1', 'https://evil.example/charts/TopShortsSongs/US/daily',
      'https://charts.youtube.com/charts/TopShortsSongs/US/daily#x', 'https://name@charts.youtube.com/charts/TopShortsSongs/US/daily']) {
      expect(input.resolve(value, 'F4')).toBeUndefined()
    }
  })

  it('posts the selected region and validates the upstream response against it', async () => {
    const url = input.resolve('GB/weekly', 'F4')!
    const calls: { url: string; body: string | null | undefined }[] = []
    const fetcher: typeof fetch = async (url, init) => {
      calls.push({ url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
        body: typeof init?.body === 'string' ? init.body : undefined })
      return new Response(chart('gb', 'WEEKLY'))
    }
    const items = await input.readFixed?.(url, fetcher)
    expect(items?.[0]?.summary).toContain('GB weekly')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://charts.youtube.com/youtubei/v1/browse?alt=json')
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({
      query: 'perspective=CHART_DETAILS&chart_params_country_code=GB&chart_params_chart_type=SHORTS_TRACKS_BY_USAGE&chart_params_period_type=WEEKLY',
    })
    const wrong: typeof fetch = async () => new Response(chart())
    await expect(input.readFixed?.(url, wrong)).rejects.toThrow('different chart')
    const denied: typeof fetch = async () => new Response('', { status: 403 })
    await expect(input.readFixed?.(url, denied)).rejects.toThrow('HTTP 403')
  })
})
