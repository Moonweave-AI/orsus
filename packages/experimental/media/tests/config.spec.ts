import { describe, expect, it } from 'vitest'
import { Config, MAX_COUNT_LIMIT, validateConfig, type ConfigInput } from '../src/index.ts'

describe('media config', () => {
  it('applies the documented defaults', () => {
    expect(Config({ provider: 'replay' })).toEqual({
      provider: 'replay', models: {}, maxCount: 4, maxTextChars: 4000, maxJobCostUsd: 1, refuseNamedPersons: [],
    })
  })

  it('refuses a load without a provider', () => {
    expect(() => Config({} as ConfigInput)).toThrow()
    expect(() => validateConfig({ ...Config({ provider: 'x' }), provider: '  ' })).toThrow('`provider` is required')
  })

  it('rejects out-of-range numbers', () => {
    expect(() => Config({ provider: 'x', maxCount: 0 })).toThrow()
    expect(() => Config({ provider: 'x', maxCount: MAX_COUNT_LIMIT + 1 })).toThrow()
    expect(() => Config({ provider: 'x', maxJobCostUsd: 0 })).toThrow()
  })

  it('rejects keys and values the schema would keep silently', () => {
    const base = Config({ provider: 'x' })
    expect(() => validateConfig({ ...base, extra: 1 } as typeof base)).toThrow('unknown config key "extra"')
    expect(() => validateConfig({ ...base, models: { bogus: 'm' } } as typeof base)).toThrow('unknown config key "models.bogus"')
    expect(() => validateConfig({ ...base, models: { upscale: ' ' } })).toThrow('`models.upscale` is empty')
    expect(() => validateConfig({ ...base, refuseNamedPersons: ['Ann', ' '] })).toThrow('empty name')
    expect(() => validateConfig({ ...base, models: { upscale: 'm' }, refuseNamedPersons: ['Ann'] })).not.toThrow()
  })
})
