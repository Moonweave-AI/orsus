import { describe, expect, it } from 'vitest'
import { scholarApiRoutes } from '../src/routes/scholar-api.ts'

describe('scholarly API routes', () => {
  it('normalizes Crossref works and rejects malformed responses', () => {
    const parse = scholarApiRoutes[0]!.parse!
    expect(parse(JSON.stringify({ message: { items: [
      { DOI: '10.1234/example', title: [' A paper '] },
      { DOI: '10.1234/no-title', title: [] },
    ] } }))).toEqual([{ id: '10.1234/example', title: 'A paper', url: 'https://doi.org/10.1234%2Fexample' }])
    expect(() => parse('{}')).toThrow('Invalid Crossref works response')
  })
})

it('shows the most recent proceedings volumes before older volumes', () => {
  const route = scholarApiRoutes.find(route => route.sourceName === 'PMLR')!
  const body = '<feed><entry><id>v1</id><title>Volume 1</title></entry><entry><id>v2</id><title>Volume 2</title></entry></feed>'
  expect(route.parse?.(body).map(item => item.id)).toEqual(['v2', 'v1'])
})
