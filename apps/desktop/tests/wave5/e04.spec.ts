import { describe, expect, it } from 'vitest'
import { wave5E04Feeds } from '../../src/feed-sources/wave5/e04.ts'
import { openCliFeedDescriptors } from '../../src/feed-sources/index.ts'

describe('wave 5 desktop batch e04', () => {
  it('adds no desktop reader beyond the verified host feeds', () => {
    expect(wave5E04Feeds).toEqual([])
  })

  it('imports the desktop registry', () => {
    expect(openCliFeedDescriptors.length).toBeGreaterThan(0)
  })
})
