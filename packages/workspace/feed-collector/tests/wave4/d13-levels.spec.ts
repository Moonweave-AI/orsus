import { expect, it, vi } from 'vitest'
import { wave4D13DetailRoutes, wave4D13Inputs, wave4D13Routes, wave4D13SearchRoutes } from '../../src/platform-batches/wave4/d13.ts'

function requestBody(value: RequestInit['body']): string {
  if (typeof value !== 'string') throw new Error('Expected a JSON text request body')
  return value
}

const source = 'Levels.fyi'
const rank = wave4D13Routes.find(route => route.sourceName === source)!
const search = wave4D13SearchRoutes.find(route => route.sourceName === source)!
const detail = wave4D13DetailRoutes.find(route => route.sourceName === source)!
const endpoint = 'https://mcp.levels.fyi/'
const id = '0uv8fialgtaki'
const url = `https://www.levels.fyi/jobs?jobId=${id}`

function envelope(data: object, rpcId = 1): string {
  const result = { content: [{ type: 'text', text: JSON.stringify(data) }] }
  return `event: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpcId, result })}\r\n\r\n`
}

const dataset = { jobFamilySlug: 'software-engineer', countrySlug: 'united-states', percentile: 50, currency: 'USD' }

it('reads the publisher’s US software-engineering pay rank in its original order', async () => {
  const request = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(envelope({
    ...dataset, companies: [
      { slug: 'example-a', name: 'Example A', totalCompensation: 305000 },
      { slug: 'example-b', name: 'Example B', totalCompensation: 205000 },
      { slug: 'example-c', name: 'Example C', totalCompensation: 205000 },
    ],
  })))
  expect(rank.read?.maxRequests).toBe(1)
  expect(await rank.read?.collect(request)).toEqual([
    { id: 'example-a', title: '#1 Example A', url: 'https://www.levels.fyi/companies/example-a', summary: 'Levels.fyi · US software engineers · Median annual total compensation: USD 305,000' },
    { id: 'example-b', title: '#2 Example B', url: 'https://www.levels.fyi/companies/example-b', summary: 'Levels.fyi · US software engineers · Median annual total compensation: USD 205,000' },
    { id: 'example-c', title: '#3 Example C', url: 'https://www.levels.fyi/companies/example-c', summary: 'Levels.fyi · US software engineers · Median annual total compensation: USD 205,000' },
  ])
  const [target, init] = request.mock.calls[0]!
  expect(target).toBe(endpoint)
  expect(new Headers(init?.headers).get('accept')).toBe('application/json, text/event-stream')
  expect(JSON.parse(requestBody(init?.body))).toEqual({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'search-top-companies', arguments: { jobFamilySlug: 'software-engineer', countrySlug: 'united-states' } },
  })
})

it('rejects the wrong compensation scope, non-ranked rows, and unexpected RPC results', async () => {
  const rows = [
    { slug: 'example-a', name: 'Example A', totalCompensation: 105000 },
    { slug: 'example-b', name: 'Example B', totalCompensation: 205000 },
  ]
  const read = (body: string) => rank.read!.collect(async () => new Response(body))
  await expect(read(envelope({ ...dataset, countrySlug: 'india', companies: [] }))).rejects.toThrow('Invalid Levels.fyi compensation ranking')
  await expect(read(envelope({ ...dataset, companies: rows }))).rejects.toThrow('Invalid Levels.fyi compensation row')
  await expect(read(envelope({ ...dataset, companies: [] }, 2))).rejects.toThrow('Public MCP tool call failed')
  await expect(read(envelope({ ...dataset, companies: [] }).repeat(2))).rejects.toThrow('Invalid public MCP response')
})

it('searches the job board and reads only the retained posting’s verified body', () => {
  const row = { jobId: id, url: `${url}&utm_source=levels_mcp`, title: 'Engineer', company: 'Example', postedAt: '2026-10-14T00:00:00.000Z' }
  const item = { id, url, title: 'Engineer', summary: 'Example', publishedAt: row.postedAt }
  expect(search.resolve('backend engineer').href).toBe(endpoint)
  expect(JSON.parse(search.postJson!('backend engineer'))).toHaveProperty('params', { name: 'search-jobs', arguments: { query: 'backend engineer', limit: 10 } })
  expect(search.parse(envelope({ jobs: [row, row] }))).toEqual([item])
  expect(search.parse(envelope({ jobs: [] }))).toEqual([])
  expect(() => search.parse(envelope({ jobs: [{ ...row, url: `${url}&jobId=wrong` }] }))).toThrow('Invalid Levels.fyi job result')
  expect(detail.resolve(item, 'F5')?.href).toBe(endpoint)
  expect(detail.resolve({ ...item, url: 'https://elsewhere.example/jobs?jobId=0uv8fialgtaki' }, 'F5')).toBeUndefined()
  expect(detail.resolve(item, 'F4')).toBeUndefined()
  const request = detail.postJson?.(item)
  if (request === undefined) throw new Error('Missing Levels.fyi detail request')
  expect(JSON.parse(request)).toHaveProperty('params', { name: 'get-job', arguments: { jobId: id } })
  expect(detail.parse(envelope({ ...row, description: 'Full job description' }), item)).toEqual({ format: 'text', text: 'Full job description' })
  expect(detail.parse(envelope({ ...row, jobId: 'wrong', description: 'Unrelated description' }), item)).toBeUndefined()
})

it('reads two latest pages of the selected company’s jobs using an explicit keyword', async () => {
  const reader = wave4D13Inputs.get(source)
  if (!reader?.readFixed) throw new Error('Missing company job reader')
  const selector = reader.resolve('example/backend engineer', 'F5')
  if (!selector) throw new Error('Missing company keyword selector')
  const row = { jobId: id, url, title: 'Backend Engineer', company: 'Example', companySlug: 'example', postedAt: '2026-10-14T00:00:00.000Z' }
  const secondId = '0uv8fialgtakj'
  const older = { ...row, jobId: secondId, url: `https://www.levels.fyi/jobs?jobId=${secondId}`, postedAt: '2026-10-10T00:00:00.000Z' }
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(envelope({ jobs: [row], nextOffset: 10 })))
    .mockResolvedValueOnce(new Response(envelope({ jobs: [row, older], nextOffset: 20 })))
    .mockResolvedValueOnce(new Response(envelope({ jobs: [{ ...row, companySlug: 'wrong' }] })))
  expect(reader.resolve('example/', 'F5')).toBeUndefined()
  const items = await reader.readFixed(selector, fetch)
  expect(items.map(item => item.id)).toEqual([id, secondId])
  expect(fetch.mock.calls.slice(0, 2).map(([target]) => target)).toEqual([endpoint, endpoint])
  expect(JSON.parse(requestBody(fetch.mock.calls[1]?.[1]?.body))).toHaveProperty('params', { name: 'search-jobs', arguments: {
    query: 'backend engineer', companySlugs: ['example'], sortBy: 'date_published', limit: 10, offset: 10,
  } })
  await expect(reader.readFixed(selector, fetch)).rejects.toThrow('Invalid Levels.fyi company job order or identity')
})
