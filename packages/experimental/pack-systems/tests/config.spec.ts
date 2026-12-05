import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'

describe('pack-systems config', () => {
  it('resolves defaults cleanly and compiles patterns and sets', () => {
    const resolved = resolveConfig(Config({}))
    expect(resolved.maxPlanBytes).toBe(5_000_000)
    expect(resolved.requiredTags).toEqual(['owner', 'env'])
    expect(resolved.sensitiveResourceSet.has('aws_db_instance')).toBe(true)
    expect(resolved.wideOpenCidrSet.has('0.0.0.0/0')).toBe(true)
    expect(resolved.deployCommands.length).toBeGreaterThan(0)
    expect(resolved.publishCommands.length).toBeGreaterThan(0)
  })

  it('rejects invalid numeric bounds, ports, blank strings, and malformed regular expressions', () => {
    const base = Config({})
    const expectBad = (patch: Partial<Config>): void => {
      expect(() => resolveConfig(Object.assign({}, base, patch)))
        .toThrow(expect.objectContaining({ code: 'PACK_SYSTEMS_CONFIG' }))
    }
    expectBad({ maxPlanBytes: 0 })
    expectBad({ retryStormMinCount: 1 })
    expectBad({ cascadeMinDepth: 1 })
    expectBad({ latencyAnomalyMultiplier: 0.5 })
    expectBad({ wideOpenAllowedPorts: [70_000] })
    expectBad({ requiredTags: ['owner', '  '] })
    expectBad({ deployCommandPatterns: ['[unterminated'] })
    expectBad({ publishCommandPatterns: [''] })
  })
})
