/** Request validation, source selection, error mapping, arXiv archives, and teardown. */

import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { ScholarError, applyCutoff, type ScholarPaper, type ScholarTransport } from '../src/index.ts'
import { CONTACT, bootScholar, recorded, rejectedWith, reply, scripted, type BootedScholar } from './support/harness.ts'

let booted: BootedScholar | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

/** Transport that never answers and fails with `SCHOLAR_ABORTED` as soon as its signal is, or already was, aborted. */
const untilAborted: ScholarTransport = (_request, signal) => new Promise((_resolve, reject) => {
  const abort = (): void =>{  reject(new ScholarError('request aborted by the caller', 'SCHOLAR_ABORTED')) }
  if (signal?.aborted === true) abort()
  else signal?.addEventListener('abort', () => { abort() })
})

describe('validation', () => {
  it('refuses empty queries and ids', async () => {
    booted = await bootScholar()
    await rejectedWith(booted.scholar.search({ source: 'openalex', query: '   ' }), 'SCHOLAR_INPUT_INVALID')
    await rejectedWith(booted.scholar.lookup({ source: 'openalex', id: ' ' }), 'SCHOLAR_INPUT_INVALID')
  })

  it('bounds the limit by maxLimit and applies defaultLimit when absent', async () => {
    const script = scripted(() => recorded('openalex-search.json'))
    booted = await bootScholar({ transport: script.transport, config: { contact: CONTACT, defaultLimit: 7, maxLimit: 20 } })

    await booted.scholar.search({ source: 'openalex', query: 'x' })
    expect(script.seen[0]!.url.searchParams.get('per-page')).toBe('7')
    for (const limit of [0, 21, 1.5, -1]) {
      await rejectedWith(booted.scholar.search({ source: 'openalex', query: 'x', limit }), 'SCHOLAR_INPUT_INVALID')
    }
    await rejectedWith(booted.scholar.dailyPapers({ limit: 21 }), 'SCHOLAR_INPUT_INVALID')
  })

  it('accepts only real calendar days as publishedBefore', async () => {
    booted = await bootScholar()
    for (const publishedBefore of ['2020-1-1', '2020-02-31', '20200101', 'today']) {
      await rejectedWith(booted.scholar.search({ source: 'openalex', query: 'x', publishedBefore }), 'SCHOLAR_INPUT_INVALID')
      await rejectedWith(booted.scholar.lookup({ source: 'openalex', id: 'W1', publishedBefore }), 'SCHOLAR_INPUT_INVALID')
    }
  })

  it('refuses arXiv ids that are not arXiv ids', async () => {
    booted = await bootScholar()
    for (const id of ['', 'attention', '../../etc/passwd', '1706.03762/../x']) {
      await rejectedWith(booted.scholar.arxivSource({ id }), 'SCHOLAR_INPUT_INVALID')
    }
  })
})

describe('source selection', () => {
  it('refuses a disabled source for every operation and lists only the enabled ones', async () => {
    booted = await bootScholar({ config: { contact: CONTACT, enabledSources: ['openalex', 'crossref'] } })

    expect(booted.scholar.sources).toEqual(['openalex', 'crossref'])
    await rejectedWith(booted.scholar.search({ source: 'arxiv', query: 'x' }), 'SCHOLAR_SOURCE_DISABLED')
    await rejectedWith(booted.scholar.lookup({ source: 'arxiv', id: '1706.03762' }), 'SCHOLAR_SOURCE_DISABLED')
    await rejectedWith(booted.scholar.openAccess({ doi: '10.1/x' }), 'SCHOLAR_SOURCE_DISABLED')
    await rejectedWith(booted.scholar.dailyPapers({}), 'SCHOLAR_SOURCE_DISABLED')
    await rejectedWith(booted.scholar.arxivSource({ id: '1706.03762' }), 'SCHOLAR_SOURCE_DISABLED')
  })
})

describe('error mapping', () => {
  it('maps 404 to SCHOLAR_NOT_FOUND and other statuses to SCHOLAR_HTTP_ERROR without echoing the URL', async () => {
    let status = 404
    const script = scripted(() => reply(status))
    booted = await bootScholar({ transport: script.transport })

    const missing = await rejectedWith(booted.scholar.lookup({ source: 'openalex', id: 'W1' }), 'SCHOLAR_NOT_FOUND')
    status = 403
    const forbidden = await rejectedWith(booted.scholar.lookup({ source: 'openalex', id: 'W2' }), 'SCHOLAR_HTTP_ERROR')

    expect(missing.status).toBe(404)
    expect(forbidden).toMatchObject({ status: 403, source: 'openalex' })
    for (const error of [missing, forbidden]) {
      expect(error.message).not.toContain('openalex.org')
      expect(error.message).not.toContain(CONTACT)
    }
  })

  it('passes transport failures through unchanged', async () => {
    const failing: ScholarTransport = () => Promise.reject(new ScholarError('request failed before a response arrived', 'SCHOLAR_TRANSPORT_FAILED', { source: 'openalex' }))
    booted = await bootScholar({ transport: failing })
    await rejectedWith(booted.scholar.search({ source: 'openalex', query: 'x' }), 'SCHOLAR_TRANSPORT_FAILED')
  })
})

describe('arXiv source archives', () => {
  it('downloads an archive with its digest and never caches it', async () => {
    const archive = new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2, 3])
    const script = scripted(() => reply(200, archive, { 'content-type': 'application/gzip' }))
    booted = await bootScholar({ transport: script.transport, config: { contact: CONTACT, maxArchiveBytes: 1234 } })

    const first = await booted.scholar.arxivSource({ id: ' 1706.03762v7 ' })
    await booted.scholar.arxivSource({ id: '1706.03762v7' })

    expect(first).toEqual({ id: '1706.03762v7', bytes: archive, contentType: 'application/gzip', sha256: createHash('sha256').update(archive).digest('hex'), retrievedAt: expect.any(String) as string })
    expect(script.seen).toHaveLength(2)
    expect(script.seen[0]!.request.url).toBe('https://arxiv.org/e-print/1706.03762v7')
    expect(script.seen[0]!.request.maxBytes).toBe(1234)
    expect(script.seen[0]!.request.allowedHosts).toEqual(['export.arxiv.org', 'arxiv.org'])
  })

  it('reports an unknown paper as not found', async () => {
    const script = scripted(() => reply(404))
    booted = await bootScholar({ transport: script.transport })
    await rejectedWith(booted.scholar.arxivSource({ id: '1706.00000' }), 'SCHOLAR_NOT_FOUND')
  })
})

describe('teardown', () => {
  it('aborts a request in flight and refuses later calls once the plugin is disposed', async () => {
    const pending = untilAborted
    booted = await bootScholar({ transport: pending })
    const { scholar } = booted
    const inFlight = rejectedWith(scholar.search({ source: 'openalex', query: 'x' }), 'SCHOLAR_ABORTED')
    await Promise.resolve()

    await booted.dispose()
    await inFlight

    await rejectedWith(scholar.search({ source: 'openalex', query: 'y' }), 'SCHOLAR_CLOSED')
    booted = undefined
  })

  it('aborts when the caller aborts', async () => {
    const pending = untilAborted
    booted = await bootScholar({ transport: pending })
    const controller = new AbortController()
    const inFlight = rejectedWith(booted.scholar.lookup({ source: 'openalex', id: 'W1' }, controller.signal), 'SCHOLAR_ABORTED')
    await Promise.resolve()

    controller.abort()

    await inFlight
  })
})

describe('applyCutoff', () => {
  const dated = (publishedAt: string | undefined): ScholarPaper => ({ source: 'openalex', id: 'W', title: 't', authors: [], publishedAt })

  it('keeps everything without a cutoff and drops undated records with one', () => {
    const papers = [dated('2020-01-01'), dated(undefined)]
    expect(applyCutoff(papers, undefined)).toEqual({ papers, excluded: 0 })
    expect(applyCutoff(papers, '2020-01-01')).toEqual({ papers: [papers[0]], excluded: 1 })
  })

  it('compares the last day of a month', () => {
    expect(applyCutoff([dated('2020-02')], '2020-02-28').excluded).toBe(1)
    expect(applyCutoff([dated('2020-02')], '2020-02-29').excluded).toBe(0)
  })
})
