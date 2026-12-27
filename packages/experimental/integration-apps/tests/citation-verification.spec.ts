/** DOI citation checks use only a public identifier on the wire. */
import { createAppHttp } from '@moonweaveai/orsus-experimental-integrations/http'
import { expect, it } from 'vitest'
import { researchNewsApps } from '../src/apps/research-news.ts'
import { appContext, appServer, run, type Answer } from './support/app-server.ts'

const app = researchNewsApps.find(item => item.id === 'crossref')!
const record = {
  DOI: '10.9999/XX.21', title: ['La lumière', 'Light'], 'container-title': ['Optics'],
  author: [{ family: 'Du', given: 'Amy' }, { name: 'Lab Team' }], abstract: 'excluded',
}
const citation = { doi: 'https://doi.org/10.9999/xx.21', title: 'LIGHT', authors: ['Du, Amy', 'Lab Team'], source: 'Optics' }

async function fixture(answer?: Answer) {
  const server = await appServer(() => answer)
  const context = appContext(app, { baseUrl: server.url })
  return { server, context, verify: (input: object) => run(app, 'citations.verify', input, context) }
}

it('compares all three supplied fields locally and preserves the recorded evidence', async () => {
  const { server, verify } = await fixture({ json: { message: record } })
  const result = await verify(citation)
  expect(result).toMatchObject({ data: {
    doi: '10.9999/xx.21', registry: 'Crossref', found: true, verdict: 'match', url: 'https://api.crossref.org/works/10.9999/xx.21',
    checks: [
      { field: 'title', status: 'match', supplied: 'LIGHT', recorded: 'La lumière · Light' },
      { field: 'authors', status: 'match', recorded: 'Amy Du; Lab Team' },
      { field: 'source', status: 'match', recorded: 'Optics' },
    ],
  } })
  expect(JSON.stringify(result)).not.toContain('excluded')
  expect(server.received).toHaveLength(1)
  expect(server.received[0]).toMatchObject({ method: 'GET', path: '/works/10.9999/xx.21' })
  expect(server.received[0]?.query.size).toBe(0)
  expect(server.received[0]?.body.length).toBe(0)
  expect(server.received[0]?.headers['authorization']).toBeUndefined()
})

it('reports conflicts for reversed authors, a different title and venue', async () => {
  const { verify } = await fixture({ json: { message: record } })
  expect(await verify({ ...citation, title: 'Lights', authors: ['Lab Team', 'Amy Du'], source: 'Nature' })).toMatchObject({
    data: { verdict: 'conflict', checks: Array.from({ length: 3 }, () => ({ status: 'conflict' })) },
  })
})

it('keeps missing evidence distinct from contradiction, missing claims and failed reads', async () => {
  const { verify } = await fixture({ json: { message: { DOI: record.DOI, title: record.title, author: [{}] } } })
  expect(await verify(citation)).toMatchObject({ data: {
    verdict: 'insufficient', checks: [{ status: 'match' }, { status: 'insufficient' }, { status: 'insufficient' }],
  } })
  expect(await verify({ doi: record.DOI, title: 'Other' })).toMatchObject({ data: { verdict: 'conflict' } })
  expect(await verify({ doi: record.DOI })).toMatchObject({ data: { verdict: 'insufficient' } })
  expect(await (await fixture()).verify(citation)).toMatchObject({ data: { verdict: 'insufficient', found: false } })
  await expect((await fixture({ status: 500 })).verify(citation)).rejects.toMatchObject({ problem: 'server-error' })
})

it('rejects mismatched DOI responses and invalid inputs', async () => {
  const { server, verify } = await fixture({ json: { message: { DOI: '10.9999/other' } } })
  for (const doi of ['10.9999/../admin', 'https://other.test/10.9999/foo', '10.9999/a?b=1', '10.9999/']) {
    await expect(verify({ doi })).rejects.toThrow()
  }
  expect(server.received).toHaveLength(0)
  await expect(verify(citation)).rejects.toMatchObject({ problem: 'bad-answer' })
  await expect((await fixture({ json: { message: { DOI: record.DOI, author: 'bad' } } })).verify(citation))
    .rejects.toMatchObject({ problem: 'bad-answer' })
})

it('uses the recent-deposit listing on connection checks', async () => {
  const { server, context } = await fixture({ json: { message: { items: [record] } } })
  await app.check(context)
  expect(server.received[0]?.path).toBe('/works')
  expect(server.received[0]?.query.get('sort')).toBe('deposited')
})

it.skipIf(process.env['ORSUS_CROSSREF_LIVE'] !== '1')('checks a public Nature record through the HTTP client', async () => {
  if (app.server.kind !== 'fixed') throw new Error('Expected a fixed Crossref endpoint')
  const baseUrl = app.server.url
  const local = appContext(app, { baseUrl, maxItems: 1 })
  const http = createAppHttp({
    baseUrl, method: app.auth[0]!, values: async () => ({}), signal: local.signal,
    timeoutMs: 30_000, maxBytes: 4_000_000, maxRetries: 0, maxWaitMs: 0, sleep: async () => {},
  })
  const context = { ...local, http }
  expect(await run(app, 'citations.verify', {
    doi: '10.1038/nature12373', title: 'Nanometre-scale thermometry in a living cell', source: 'Nature',
  }, context)).toMatchObject({ data: {
    found: true, checks: [{ status: 'match' }, { status: 'insufficient' }, { status: 'match' }],
  } })
  await app.check(context)
}, 65_000)
