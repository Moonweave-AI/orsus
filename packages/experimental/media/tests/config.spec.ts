import { describe, expect, it } from 'vitest'
import { Config, MAX_COUNT_LIMIT, validateConfig, type ConfigInput } from '../src/index.ts'

const plain: Config = { provider: 'x', models: {}, maxCount: 4, maxTextChars: 4000, maxJobCostUsd: 1, refuseNamedPersons: [] }

function withOverrides(overrides: Partial<Config>): Config {
  return Object.assign({}, plain, overrides)
}

describe('media config', () => {
  it('applies the documented defaults', () => {
    expect(Config({ provider: 'replay' })).toEqual({
      provider: 'replay', models: {}, maxCount: 4, maxTextChars: 4000, maxJobCostUsd: 1, refuseNamedPersons: [],
    })
  })

  it('refuses a load without a provider', () => {
    expect(() => { Config({} as ConfigInput) }).toThrow()
    expect(() => { validateConfig(withOverrides({ provider: '  ' })) }).toThrow('`provider` is required')
  })

  it('rejects out-of-range numbers', () => {
    expect(() => { Config({ provider: 'x', maxCount: 0 }) }).toThrow()
    expect(() => { Config({ provider: 'x', maxCount: MAX_COUNT_LIMIT + 1 }) }).toThrow()
    expect(() => { Config({ provider: 'x', maxJobCostUsd: 0 }) }).toThrow()
  })

  it('rejects keys and values the schema would keep silently', () => {
    expect(() => { validateConfig(Object.assign({}, plain, { extra: 1 })) }).toThrow('unknown config key "extra"')
    expect(() => { validateConfig(Object.assign({}, plain, { models: { bogus: 'm' } })) }).toThrow('unknown config key "models.bogus"')
    expect(() => { validateConfig(withOverrides({ models: { upscale: ' ' } })) }).toThrow('`models.upscale` is empty')
    expect(() => { validateConfig(withOverrides({ refuseNamedPersons: ['Ann', ' '] })) }).toThrow('empty name')
    expect(() => { validateConfig(withOverrides({ models: { upscale: 'm' }, refuseNamedPersons: ['Ann'] })) }).not.toThrow()
  })
})
