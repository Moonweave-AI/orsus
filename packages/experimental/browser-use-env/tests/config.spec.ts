/** Settings validation and resolution. */
import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'

describe('resolveConfig', () => {
  it('freezes the defaults of the image layout', () => {
    const config = resolveConfig(Config({}))
    expect(config).toMatchObject({
      chromiumCommand: 'chromium', profileDir: '/workspace/.chromium-profile', policyDir: '/etc/chromium/policies/managed',
      cdpPort: 9222, chromiumSandbox: false, listenPort: 0,
    })
    expect(Object.isFrozen(config)).toBe(true)
  })

  it('accepts a headed display', () => {
    expect(resolveConfig(Config({ display: ':99' })).display).toBe(':99')
    expect(resolveConfig(Config({ display: ':1.0' })).display).toBe(':1.0')
  })

  it('rejects an absolute policy directory outside the Chromium managed directory', () => {
    expect(() => resolveConfig(Config({ policyDir: '/workspace/policies/managed' }))).toThrow(
      expect.objectContaining({ code: 'BROWSER_ENV_POLICY' }),
    )
  })

  it.each([
    [{ useAgentTabForHost: true }, 'allowHostWorld'],
    [{ profileDir: 'relative/profile' }, 'profileDir'],
    [{ policyDir: '/' }, 'policyDir'],
    [{ policyDir: 'policies' }, 'policyDir'],
    [{ policyFileName: '../escape.json' }, 'policyFileName'],
    [{ policyFileName: 'policy.txt' }, 'policyFileName'],
    [{ display: '99' }, 'display'],
  ])('fails loudly for %j', (input, field) => {
    expect(() => resolveConfig(Config(input))).toThrow(field)
  })

  it('rejects values the schema bounds', () => {
    expect(() => Config({ cdpPort: 70000 })).toThrow()
    expect(() => Config({ maxConnections: 0 })).toThrow()
    expect(() => Config({ chromiumCommand: ' ' })).toThrow()
  })
})
