import { describe, expect, it } from 'vitest'
import { CapabilityError, describeSourceFailure, failureOf, type CapabilitySourceFailureCode } from '../src/index.ts'

const CODES: CapabilitySourceFailureCode[] = [
  'CAPABILITY_SOURCE_UNREACHABLE',
  'CAPABILITY_SOURCE_TIMEOUT',
  'CAPABILITY_SOURCE_INVALID',
  'CAPABILITY_SOURCE_INCOMPLETE',
  'CAPABILITY_SOURCE_FAILED',
]

describe('describeSourceFailure', () => {
  it.each(CODES)('names the source and the next step in English and Chinese for %s', (code) => {
    const message = describeSourceFailure(code, 'mcp-registry')
    expect(message.en).toContain('"mcp-registry"')
    expect(message.en).toContain('last good entries')
    expect(message.zh).toContain('“mcp-registry”')
    expect(message.zh).toContain('上一次成功')
  })

  it('refuses a code outside the closed set', () => {
    expect(() => describeSourceFailure('CAPABILITY_NOPE' as never, 's')).toThrow('Unhandled capability source failure code: CAPABILITY_NOPE')
  })
})

describe('failureOf', () => {
  it('keeps the code of a source failure and maps everything else to the generic failure', () => {
    expect(failureOf('s', new CapabilityError('x', 'CAPABILITY_SOURCE_TIMEOUT')).code).toBe('CAPABILITY_SOURCE_TIMEOUT')
    expect(failureOf('s', new CapabilityError('x', 'CAPABILITY_CLOSED')).code).toBe('CAPABILITY_SOURCE_FAILED')
    expect(failureOf('s', new Error('x')).code).toBe('CAPABILITY_SOURCE_FAILED')
    expect(failureOf('s', 'text').code).toBe('CAPABILITY_SOURCE_FAILED')
  })
})
