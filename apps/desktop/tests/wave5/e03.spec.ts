/** Tests for wave 5 batch e03 Desktop feeds. */
import { describe, expect, it } from 'vitest'
import { wave5E03Feeds } from '../../src/feed-sources/wave5/e03.ts'

describe('wave 5 batch e03 desktop feeds', () => {
  it('does not register signed-in readers that were not readable', () => {
    expect([...wave5E03Feeds]).toEqual([])
  })
})
