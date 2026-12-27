import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { publicStatisticsApps } from '../src/apps/public-statistics.ts'
import { appContext, appServer, run } from './support/app-server.ts'

function provider(id: string) {
  const app = publicStatisticsApps.find(candidate => candidate.id === id)
  if (!app) throw new Error(id)
  return app
}

describe('statistical and government sources', () => {
  it('exposes fixed-origin reads with valid input schemas and result views', () => {
    for (const app of publicStatisticsApps) {
      expect(app.server).toMatchObject({ kind: 'fixed' })
      for (const op of app.operations) {
        expect(op.effect).toBe('read')
        expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
        expect(app.presentation?.results[op.id]).toBeDefined()
      }
    }
  })

  it('decodes SDMX positions, distinguishes units and rejects dangling references', async () => {
    const app = provider('oecd')
    const fields = (id: string, value: string) => ({ id, values: [{ id: value }] })
    const server = await appServer(({ path, query, headers }) => {
      if (headers['accept'] !== '*/*') return { status: 406 }
      if (path === '/dataflow/OECD.SDD.NAD') return { json: { data: {
        dataflows: [{ id: 'GDP', version: '2.0', agencyID: 'OECD.SDD.NAD', name: 'Annual GDP' }],
      } } }
      if (!path.endsWith('/A.USA...B1GQ.......') || query.get('dimensionAtObservation') !== 'AllDimensions') return undefined
      const period = query.get('startPeriod') ?? ''
      return { json: { data: {
        structure: {
          dimensions: { observation: [fields('REF_AREA', 'USA'), fields('TIME_PERIOD', period), fields('TRANSACTION', 'B1GQ')] },
          attributes: { observation: [fields('UNIT_MULT', '6')] },
        },
        dataSets: [{ observations: { '0:0:0': [12.3, period === '2023' ? 0 : 1] } }],
      } } }
    })
    const context = appContext(app, { baseUrl: server.url })
    await app.check(context)
    expect(await run(app, 'datasets.search', { query: 'gdp' }, context)).toMatchObject({ data: [{ id: 'GDP' }] })
    expect(await run(app, 'gdp.read', { economy: 'USA', year: 2023 }, context)).toMatchObject({
      data: [{ REF_AREA: 'USA', TIME_PERIOD: '2023', value: 12.3, UNIT_MULT: '6' }],
    })
    await expect(run(app, 'gdp.read', { economy: 'USA', year: 2024 }, context)).rejects.toMatchObject({ problem: 'bad-answer' })
  })

  it('keeps the longest release title and excludes unrelated page links', async () => {
    const app = provider('china-nbs')
    const html = '<a href="./202612/t20261225_1234.html">公告</a>'
      + '<a href="/sj/zxfb/202612/t20261225_1234.html"><span>棉花产量公告</span></a>'
      + '<a href="https://example.org/sj/zxfb/202612/t20261225_1234.html">外链</a>'
    const server = await appServer(() => ({ body: html }))
    const context = appContext(app, { baseUrl: server.url })
    await app.check(context)
    expect(await run(app, 'releases.search', { query: '棉花' }, context)).toMatchObject({
      data: [{ title: '棉花产量公告', date: '2026-12-25', url: 'https://www.stats.gov.cn/sj/zxfb/202612/t20261225_1234.html' }],
    })
    const unavailable = await appServer(() => ({ body: 'temporarily unavailable' }))
    await expect(app.check(appContext(app, { baseUrl: unavailable.url }))).rejects.toMatchObject({ problem: 'bad-answer' })
  })

  it('submits policy search terms and page and keeps only government links', async () => {
    const app = provider('china-gov')
    const server = await appServer(({ query }) => {
      const url = query.get('p') === '3' ? 'https://example.org' : 'https://www.gov.cn/zhengce/content/202601/content_1234.htm'
      const item = { title: '<em>养老</em>服务', url }
      return { json: { searchVO: { catMap: { policies: { listVO: [item, item] } } } } }
    })
    const context = appContext(app, { baseUrl: server.url })
    await app.check(context)
    expect(await run(app, 'policies.search', { query: '养老', page: 2 }, context)).toMatchObject({ data: [{ title: '养老服务' }] })
    expect(server.received[1]?.query.get('q')).toBe('养老')
    expect(server.received[1]?.query.get('t')).toBe('zhengcelibrary')
    await expect(run(app, 'policies.search', { query: '养老', page: 3 }, context)).rejects.toMatchObject({ problem: 'bad-answer' })
  })

  it('looks up an exact CELEX number without accepting arbitrary SPARQL', async () => {
    const app = provider('eur-lex')
    const server = await appServer(({ query, headers }) => headers['accept'] === '*/*' && query.get('query')?.includes('32016R0679') ? {
      json: { results: { bindings: [{
        title: { value: 'Data protection' }, date: { value: '2016-04-27' }, celex: { value: '32016R0679' }, work: { value: 'cellar' },
      }] } },
    } : undefined)
    const context = appContext(app, { baseUrl: server.url })
    await app.check(context)
    await expect(run(app, 'documents.read', { celex: 'invalid query' }, context)).rejects.toThrow()
    expect(await run(app, 'documents.read', { celex: '32016R0679' }, context)).toMatchObject({
      data: [{ url: 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R0679' }],
    })
    expect(server.received).toHaveLength(2)
  })

  it('preserves SDG dimensions and paging alongside the measured value', async () => {
    const app = provider('un-sdg')
    const server = await appServer(({ path, query }) => {
      if (path === '/Goal/List') return { json: [{ code: '1', title: 'End poverty' }] }
      if (path === '/Indicator/List') return { json: [{ code: '1.1.1', description: 'Poverty' }] }
      if (query.get('areaCode') !== '1' || query.get('indicator') !== '1.1.1') return undefined
      return { json: { totalPages: 2, pageNumber: 1, data: [{
        series: 'SI_POV_DAY1', seriesDescription: 'Poverty', geoAreaName: 'World', geoAreaCode: '1', timePeriodStart: 1981,
        value: '47.1', source: 'World Bank', dimensions: { Age: 'ALLAGE' }, attributes: { Units: 'PERCENT' },
      }] } }
    })
    const context = appContext(app, { baseUrl: server.url })
    await app.check(context)
    expect(await run(app, 'indicators.search', { query: 'poverty' }, context)).toMatchObject({ data: [{ code: '1.1.1' }] })
    expect(await run(app, 'indicators.read', { indicator: '1.1.1', areaCode: 1 }, context)).toMatchObject({
      data: [{ value: '47.1', dimensions: '{"Age":"ALLAGE"}', attributes: '{"Units":"PERCENT"}' }], more: true,
    })
  })

  it('authenticates the Data Commons read and retains competing datasets as distinct estimates', async () => {
    const app = provider('data-commons')
    const server = await appServer(({ headers, method, body }) => {
      if (headers['x-api-key'] !== 'sample') return { status: 401 }
      if (method !== 'POST') return undefined
      const target = body.toString().includes('country/CAN') ? 'country/CAN' : 'Earth'
      const orderedFacets = ['a', 'b'].map(facetId => ({ facetId, observations: [{ date: '2020', value: 100 }] }))
      return { json: { byVariable: { Count_Person: { byEntity: { [target]: { orderedFacets } } } }, facets: { a: { importName: 'A' } } } }
    })
    await expect(app.check(appContext(app, { baseUrl: server.url }))).rejects.toMatchObject({ problem: 'signed-out' })
    const context = appContext(app, { baseUrl: server.url, values: { token: 'sample' }, maxItems: 1 })
    await app.check(context)
    expect(await run(app, 'observations.read', { entity: 'country/CAN', variable: 'Count_Person', date: '2020' }, context))
      .toMatchObject({ data: [{ dataset: 'A', facetId: 'a', entity: 'country/CAN' }], more: true })
    expect(server.received[2]?.body.toString()).not.toContain('sample')
  })
})
