import { expect, it } from 'vitest'
import { developerApiRoutes } from '../src/routes/developer-api.ts'

it('normalizes recent crate updates and skips malformed entries', () => {
  const parse = developerApiRoutes.find(route => route.sourceName === 'Crates.io')!.parse!
  expect(parse(JSON.stringify({ crates: [{ name: 'serde', updated_at: '2026-01-01', description: ' Serialization ' }, { name: '../bad', updated_at: 'now' }, { name: 'missing' }] }))).toEqual([
    { id: 'serde:2026-01-01', title: 'serde', url: 'https://crates.io/crates/serde', publishedAt: '2026-01-01', summary: 'Serialization' },
  ])
  expect(() => parse('{}')).toThrow('Invalid crates.io feed')
})

it('normalizes marketplace updates and rejects invalid envelopes', () => {
  const parse = developerApiRoutes.find(route => route.sourceName === 'VS Code Marketplace')!.parse!
  expect(parse(JSON.stringify({ results: [{ extensions: [{ extensionId: 'abc', publisher: { publisherName: 'ms-python' }, extensionName: 'python', displayName: ' Python ', lastUpdated: '2026-01-01' }, { extensionId: 'bad', publisher: { publisherName: '../x' }, extensionName: 'python', lastUpdated: 'now' }] }] }))).toEqual([
    { id: 'abc:2026-01-01', title: 'Python', url: 'https://marketplace.visualstudio.com/items?itemName=ms-python.python', publishedAt: '2026-01-01' },
  ])
  expect(() => parse('{"results":[{}]}')).toThrow('Invalid VS Code Marketplace feed')
})
