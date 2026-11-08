/** Exact publication, dataset version, and public project identity checks. */
import { expect, it, vi } from 'vitest'
import { academicNativeDetail, academicNativeSearch, openmlDatasetUpdates, openmlRanking } from '../../src/platform-batches/wave4/d10-academic.ts'

it('accepts only the requested OSF public preprint and its matching provider path', () => {
  const search = academicNativeSearch.find(route => route.sourceName === 'OSF' && route.flow === 'F4')!
  const detail = academicNativeDetail.find(route => route.sourceName === 'OSF')!
  expect(search.resolve('role & identity').searchParams.get('filter[title]')).toBe('role & identity')
  const record = {
    id: 'f83wc_v2', type: 'preprints',
    links: {
      html: 'https://osf.io/preprints/psyarxiv/f83wc_v2/',
      self: 'https://api.osf.io/v2/preprints/f83wc_v2/',
    },
    attributes: { title: 'Role &amp; identity', public: true, is_published: true, date_withdrawn: null, description: '<p>Preprint description</p>' },
  }
  const [item] = search.parse(JSON.stringify({ data: [record] }))
  expect(item).toMatchObject({ id: record.id, title: 'Role & identity', url: record.links.html })
  expect(detail.resolve(item!, 'F4')?.href).toBe(record.links.self)
  const body = JSON.stringify({ data: record })
  expect(detail.parse(body, item!)).toEqual({ format: 'text', text: 'Preprint description' })
  expect(detail.parse(body, { ...item!, url: 'https://osf.io/preprints/another-provider/f83wc_v2/' })).toBeUndefined()
  expect(detail.parse(JSON.stringify({ data: { ...record, attributes: { ...record.attributes, public: false } } }), item!)).toBeUndefined()
})

it('reads the exact retained OpenML dataset version from its public description', () => {
  const search = academicNativeSearch.find(route => route.sourceName === 'OpenML')!
  const detail = academicNativeDetail.find(route => route.sourceName === 'OpenML')!
  const hit = { _id: '61', _source: { data_id: '61', name: 'Iris', status: 'active', visibility: 'public', version: 1 } }
  const response = { timed_out: false, _shards: { failed: 0 }, hits: { hits: [hit, { ...hit, _id: '62' }] } }
  const items = search.parse(JSON.stringify(response))
  expect(items).toEqual([{ id: '61:1', title: 'Iris', url: 'https://www.openml.org/d/61' }])
  const item = items[0]!
  expect(detail.resolve(item, 'F5')?.href).toBe('https://www.openml.org/api/v1/json/data/61')
  expect(detail.resolve({ ...item, url: 'https://www.openml.org/s/61' }, 'F5')).toBeUndefined()
  const description = { id: '61', version: '1', description: 'Dataset description', status: 'active', visibility: 'public' }
  expect(detail.parse(JSON.stringify({ data_set_description: description }), item))
    .toEqual({ format: 'text', text: 'Dataset description' })
  expect(detail.parse(JSON.stringify({ data_set_description: { ...description, version: '2' } }), item)).toBeUndefined()
})

it('keeps the provider run-count order for public active OpenML datasets', () => {
  const first = { _id: '31', _source: { data_id: '31', name: 'Credit', status: 'active', visibility: 'public', version: 1, runs: 2900 } }
  const second = { _id: '61', _source: { ...first._source, data_id: '61', name: 'Iris', runs: 2100 } }
  const response = { timed_out: false, _shards: { failed: 0 }, hits: { hits: [first, second] } }
  expect(openmlRanking.parse!(JSON.stringify(response)).map(row => row.summary)).toEqual([
    'OpenML · #1 · 2,900 runs', 'OpenML · #2 · 2,100 runs',
  ])
  expect(() => openmlRanking.parse!(JSON.stringify({ ...response, hits: { hits: [second, first] } })))
    .toThrow('Invalid OpenML run-count ranking')
})

it('reads newer public versions of the selected OpenML dataset from its exact-name history', async () => {
  const selected = openmlDatasetUpdates.resolve('https://www.openml.org/d/61', 'F5')!
  expect(selected.href).toBe('https://www.openml.org/api/v1/json/data/61')
  expect(openmlDatasetUpdates.resolve('https://example.test/d/61', 'F5')).toBeUndefined()
  expect(openmlDatasetUpdates.resolve('https://www.openml.org/s/61', 'F5')).toBeUndefined()
  const dataset = { id: '61', name: 'iris', visibility: 'public' }
  const source = { data_id: '62', name: 'iris', version: 2, status: 'active', visibility: 'public', date: '2026-06-01 00:00:00' }
  const response = (record = source) => Response.json({
    timed_out: false, _shards: { failed: 0 }, hits: { hits: [{ _id: '62', _source: record }] },
  })
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data_set_description: dataset }))
    .mockResolvedValueOnce(response())
  await expect(openmlDatasetUpdates.readFixed!(selected, fetcher)).resolves.toEqual([{
    id: '62:2', title: 'iris', url: 'https://www.openml.org/d/62',
    summary: 'OpenML · version 2 · active', publishedAt: '2026-06-01 00:00:00',
  }])
  expect(fetcher.mock.calls[1]?.[1]?.body).toContain('"exact_name":"iris"')

  const unrelated = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data_set_description: dataset }))
    .mockResolvedValueOnce(response({ ...source, name: 'Another dataset' }))
  await expect(openmlDatasetUpdates.readFixed!(selected, unrelated)).rejects.toThrow('Invalid OpenML dataset version history')

  const wrongRecord = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data_set_description: { ...dataset, id: '62' } }))
  await expect(openmlDatasetUpdates.readFixed!(selected, wrongRecord)).rejects.toThrow('OpenML did not return the selected public dataset')
  expect(wrongRecord).toHaveBeenCalledTimes(1)
})

it('reads the retained preprint version and rejects another server or a different retained DOI', () => {
  const detail = academicNativeDetail.find(route => route.sourceName === 'bioRxiv')!
  const doi = '10.64898/2026.11.04.764295'
  const url = `https://www.biorxiv.org/content/${doi}v1?rss=1`
  const item = { id: url, url, title: 'Preprint' }
  expect(detail.resolve(item, 'F5')?.href).toBe(`https://api.biorxiv.org/details/biorxiv/${doi}`)
  expect(detail.resolve({ ...item, id: '10.64898/2026.11.04.764294v1' }, 'F5')).toBeUndefined()
  const older = { server: 'bioRxiv', doi, version: '1', abstract: 'A &amp; B' }
  const newer = { ...older, version: '2', abstract: 'Updated version' }
  const response = { messages: [{ status: 'ok' }], collection: [newer, older] }
  expect(detail.parse(JSON.stringify(response), item)).toEqual({ format: 'text', text: 'A & B' })
  expect(detail.parse(JSON.stringify({ ...response, collection: [newer, { ...older, server: 'medRxiv' }] }), item)).toBeUndefined()
})
