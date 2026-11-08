/** Flow-specific readers retain their parser and transport when a source has several selectors. */
import { describe, expect, it } from 'vitest'
import { createFeedInputRegistry } from '../src/input-routes.ts'
import type { FeedInputAdapter } from '../src/input-routes.ts'

describe('flow-specific resource readers', () => {
  it('keeps account and topic readers while a later entry replaces only its declared flow', () => {
    const author: FeedInputAdapter = { input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://authors.example', resolve: name => new URL(`https://authors.example/${name}`) }
    const topic: FeedInputAdapter = { input: 'query', flows: ['F3'], nativeSearch: ['F3'], format: 'json', fixedOrigin: 'https://topics.example', resolve: query => new URL(`https://topics.example/?q=${encodeURIComponent(query)}`), parse: () => [] }
    const replacement: FeedInputAdapter = { ...topic, fixedOrigin: 'https://new-topics.example', resolve: () => new URL('https://new-topics.example/') }
    const registry = createFeedInputRegistry([['Source', author], ['Source', topic], ['Source', replacement]])
    expect(registry.get('Source', 'F5')).toBe(author)
    expect(registry.get('Source', 'F3')).toBe(replacement)
    expect(registry.get('Source', 'F4')).toBeUndefined()
    expect(registry.sources.get('Source')).toMatchObject({ flows: ['F5', 'F3'], inputByFlow: { F5: 'account', F3: 'query' }, nativeSearch: ['F3'] })
    expect(registry.sources.get('Source')?.resolve('topic', 'F3')?.origin).toBe(replacement.fixedOrigin)
    expect(registry.sources.get('Source')?.resolve('name', 'F5')?.origin).toBe(author.fixedOrigin)
  })
})
