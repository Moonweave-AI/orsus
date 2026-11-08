import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c12.ts'

describe('c12 public parsers', () => {
  it('does not present hot column authors as the article ranking', () => {
    expect(publicRoutes.some(route => route.sourceName === '格隆汇')).toBe(false)
    expect(inputSources.size).toBe(0)
  })
})
