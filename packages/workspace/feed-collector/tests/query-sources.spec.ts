import { describe, expect, it, vi } from 'vitest'
import { queryInputs } from '../src/routes/query-sources.ts'

describe('PubMed topic updates', () => {
  it('preserves search ordering and retrieves summaries only for returned PMIDs', async () => {
    const adapter = queryInputs.get('PubMed')!
    const url = adapter.resolve('asthma AND 2026[dp]', 'F5')!
    expect(url.searchParams.get('term')).toBe('asthma AND 2026[dp]')
    expect(url.searchParams.get('sort')).toBe('pub_date')
    const get = vi.fn<(url: URL) => Promise<string>>()
      .mockResolvedValueOnce(JSON.stringify({ esearchresult: { idlist: ['2', '1'] } }))
      .mockResolvedValueOnce(JSON.stringify({ result: {
        uids: ['1', '2'], '1': { title: 'Earlier', pubdate: '2026 Nov' }, '2': { title: 'Newest' },
      } }))
    expect(await adapter.read?.(url, get)).toEqual([
      { id: '2', title: 'Newest', url: 'https://pubmed.ncbi.nlm.nih.gov/2/' },
      { id: '1', title: 'Earlier', url: 'https://pubmed.ncbi.nlm.nih.gov/1/', publishedAt: '2026 Nov' },
    ])
    const summary = get.mock.calls[1]![0]
    expect(summary.origin).toBe(url.origin)
    expect(summary.searchParams.get('id')).toBe('2,1')
  })

  it('stops for failed or empty searches without fetching summaries', async () => {
    const adapter = queryInputs.get('PubMed')!
    const url = adapter.resolve('query', 'F5')!
    const invalid = vi.fn().mockResolvedValue(JSON.stringify({ esearchresult: { idlist: ['../private'] } }))
    await expect(adapter.read?.(url, invalid)).rejects.toThrow('identifiers')
    expect(invalid).toHaveBeenCalledTimes(1)
    const empty = vi.fn().mockResolvedValue(JSON.stringify({ esearchresult: { idlist: [] } }))
    expect(await adapter.read?.(url, empty)).toEqual([])
    expect(empty).toHaveBeenCalledTimes(1)
  })
})
