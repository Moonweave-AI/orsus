/** Chat channel navigation targets and long-timeline threshold validation. */
import { describe, expect, it } from 'vitest'
import { DEFAULT_LONG_LIST_THRESHOLD, SpaceChatConfigError, channelTarget, resolveLongListThreshold } from '../src/chat/navigation.ts'

describe('resolveLongListThreshold', () => {
  it('defaults and accepts positive integers', () => {
    expect(resolveLongListThreshold(undefined)).toBe(DEFAULT_LONG_LIST_THRESHOLD)
    expect(resolveLongListThreshold(5)).toBe(5)
  })

  it.each([0, -1, 2.5, Number.NaN])('rejects %s', (value) => {
    expect(() => resolveLongListThreshold(value)).toThrow(SpaceChatConfigError)
  })

  it('names the error class', () => {
    expect(new SpaceChatConfigError('x').name).toBe('SpaceChatConfigError')
  })
})

describe('channelTarget', () => {
  it('moves, clamps, and jumps', () => {
    expect(channelTarget('ArrowDown', 0, 3)).toBe(1)
    expect(channelTarget('ArrowDown', 2, 3)).toBe(2)
    expect(channelTarget('ArrowUp', 1, 3)).toBe(0)
    expect(channelTarget('ArrowUp', 0, 3)).toBe(0)
    expect(channelTarget('Home', 2, 3)).toBe(0)
    expect(channelTarget('End', 0, 3)).toBe(2)
  })

  it('ignores other keys and empty lists', () => {
    expect(channelTarget('Enter', 0, 3)).toBeUndefined()
    expect(channelTarget('ArrowDown', 0, 0)).toBeUndefined()
  })
})
