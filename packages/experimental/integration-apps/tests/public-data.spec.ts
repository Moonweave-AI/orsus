import { createAppHttp } from '@moonweaveai/orsus-experimental-integrations/http'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { publicDataApps } from '../src/apps/public-data.ts'
import { appContext, run } from './support/app-server.ts'

function fixture(id: string, replies: unknown[], values: Record<string, string> = {}) {
  const app = publicDataApps.find(item => item.id === id)
  const method = app?.auth[0]
  if (!app || app.server.kind !== 'fixed' || !method) throw new Error(id)
  const baseUrl = app.server.url
  const seen: Request[] = []
  const context = appContext(app, { baseUrl, values, maxItems: 1 })
  const http = createAppHttp({
    baseUrl, method, values: async () => values, signal: context.signal, timeoutMs: 5000, maxBytes: 50000, maxRetries: 0,
    maxWaitMs: 0, sleep: async () => {}, resolveHost: () => ['192.0.2.1'],
    fetch: async (url, init) => {
      const request = new Request(url, init)
      seen.push(request)
      return Response.json(replies.shift())
    },
  })
  return { seen, read: (op: string, input: object = {}) => run(app, op, input, { ...context, http }) }
}

describe('public data readers', () => {
  it('offers only reads with fixed origins, display metadata and JSON schemas', () => {
    for (const app of publicDataApps) {
      expect(app.server).toMatchObject({ kind: 'fixed' })
      for (const op of app.operations) {
        expect(op.effect).toBe('read')
        expect(app.presentation?.results[op.id]).toBeDefined()
        expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      }
    }
  })

  it('sends a bounded World Bank year range and preserves missing observations', async () => {
    const { read, seen } = fixture('world-bank', [[{ total: 2 }, [{ indicator: { value: 'Population' }, date: '2024', value: null }]]])
    const input = { country: 'JPN', indicator: 'SP.POP.TOTL', from: 2023, to: 2024 }
    await expect(read('indicators.read', { ...input, from: 2025 })).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    expect(await read('indicators.read', input)).toMatchObject({ data: [{ value: null, year: '2024' }], more: true })
    expect(seen[0]?.url).toContain('/v2/country/JPN/indicator/SP.POP.TOTL?format=json&per_page=1&date=2023%3A2024')
  })

  it('filters IMF indicators and returns the latest annual value', async () => {
    const { read } = fixture('imf', [
      { indicators: { A: { label: 'Other' }, NGDP_RPCH: { label: 'Real GDP growth', unit: '%' } } },
      { values: { NGDP_RPCH: { USA: { 2020: -2, 2021: 5 } } } },
    ])
    expect(await read('indicators.search', { query: 'gdp' })).toMatchObject({ data: [{ id: 'NGDP_RPCH' }] })
    expect(await read('indicators.read', { country: 'USA', indicator: 'NGDP_RPCH' })).toMatchObject({
      data: [{ year: '2021', value: 5 }], more: true,
    })
  })

  it('signs FRED queries only at the configured API and retains decimal strings', async () => {
    const { read, seen } = fixture('fred', [
      { count: 1, seriess: [{ id: 'ABC', title: 'One', units: '%', frequency: 'Monthly' }] },
      { observations: [{ date: '2026-01-01', value: '1.200' }] },
      { observations: [{ date: '2026-02-01', value: '.' }] },
    ], { key: 'sample' })
    expect(await read('series.search', { query: 'employment' })).toMatchObject({ data: [{ id: 'ABC' }] })
    expect(await read('series.read', { series: 'ABC' })).toMatchObject({ data: [{ value: '1.200' }] })
    expect(await read('series.read', { series: 'ABC' })).toMatchObject({ data: [{ value: null }] })
    expect(seen.every(request => new URL(request.url).searchParams.get('api_key') === 'sample')).toBe(true)
    await expect(fixture('fred', []).read('rates.latest')).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
  })

  it('encodes the search phrase and page for the Federal Register', async () => {
    const { read, seen } = fixture('federal-register', [{ total_pages: 4, results: [{
      title: 'Notice', type: 'Notice', publication_date: '2026-12-01', document_number: 'a', html_url: 'https://example.org',
    }] }])
    expect(await read('documents.search', { query: 'a & b', page: 2 })).toMatchObject({ data: [{ number: 'a' }], more: true })
    expect(seen[0]?.url).toContain('conditions%5Bterm%5D=a+%26+b&order=newest&page=2')
  })

  it('requires SEC contact data, pads the issuer, checks arrays and throttles consecutive calls', async () => {
    const credentials = { cik: '12', organization: 'Example', email: 'contact@example.org' }
    const row = { form: ['10-K'], filingDate: ['2025-08-29'], accessionNumber: ['0000000012-25-000001'], primaryDocument: ['annual.htm'] }
    const reported = { name: 'Company', filings: { recent: row } }
    const { read, seen } = fixture('sec-edgar', [reported, { ...reported, filings: { recent: { ...row, form: [] } } }], credentials)
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10000)
    try {
      await expect(fixture('sec-edgar', [], { cik: '12' }).read('filings.latest'))
        .rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
      expect(await read('filings.search', { cik: '12', form: '10-K' })).toMatchObject({ data: [{ document: 'annual.htm' }] })
      expect(seen[0]?.url).toBe('https://data.sec.gov/submissions/CIK0000000012.json')
      expect(seen[0]?.headers.get('user-agent')).toBe('Example Orsus contact@example.org')
      await expect(read('filings.latest')).rejects.toMatchObject({ problem: 'rate-limited' })
      clock.mockReturnValue(10200)
      await expect(read('filings.latest')).rejects.toMatchObject({ problem: 'bad-answer' })
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps news links separate from coverage percentages', async () => {
    const { read, seen } = fixture('gdelt', [
      { articles: [{ title: 'News', url: 'https://example.org', language: 'French',
        sourcecountry: 'France', seendate: '20261201T000000Z' }] },
      { timeline: [{ data: [{ date: '20261201T000000Z', value: 1.2 }, { date: '20261202T000000Z', value: 3.4 }] }] },
    ])
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10000)
    try {
      expect(await read('articles.latest')).toMatchObject({ data: [{ country: 'France' }] })
      clock.mockReturnValue(15100)
      expect(await read('coverage.timeline', { query: 'elections', timespan: '7d' }))
        .toMatchObject({ data: [{ percent: 3.4 }], more: true })
      expect(seen[1]?.url).toContain('mode=TimelineVol')
    } finally {
      clock.mockRestore()
    }
  })
})
