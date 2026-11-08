import { describe, expect, it } from 'vitest'
import { researchInputs } from '../src/routes/research-inputs.ts'
import { parseFeed } from '../src/parse.ts'

describe('research queries', () => {
  it('encodes a selected arXiv query and parses Atom records', () => {
    const route = researchInputs.get('arXiv')!
    const url = route.resolve('quantum & fields', 'F5')!
    expect(url.origin).toBe('https://export.arxiv.org')
    expect(url.searchParams.get('search_query')).toBe('all:quantum & fields')
    expect(route.resolve(' ', 'F5')).toBeUndefined()
    expect(parseFeed('<feed><entry><id>https://arxiv.org/abs/123</id><title>Paper</title></entry></feed>', url.href)).toEqual([{ id: 'https://arxiv.org/abs/123', title: 'Paper' }])
  })
  it('uses the Crossref parser for selected searches', () => {
    const route = researchInputs.get('Crossref')!
    expect(route.resolve('quantum', 'F5')!.searchParams.get('query')).toBe('quantum')
    expect(route.parse!(JSON.stringify({ message: { items: [{ DOI: '10.1234/test', title: ['Paper'] }] } }))[0]?.title).toBe('Paper')
  })
})
