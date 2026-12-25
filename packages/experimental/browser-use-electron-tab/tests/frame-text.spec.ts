import { describe, expect, it } from 'vitest'
import { frameText } from '../src/frame-text.ts'

describe('frameText', () => {
  it('decodes every payload representation ws delivers as the same UTF-8 text', () => {
    const bytes = Buffer.from('héllo', 'utf8')
    expect(frameText(bytes)).toBe('héllo')
    expect(frameText([bytes.subarray(0, 2), bytes.subarray(2)])).toBe('héllo')
    expect(frameText(Uint8Array.from(bytes).buffer)).toBe('héllo')
  })
})
