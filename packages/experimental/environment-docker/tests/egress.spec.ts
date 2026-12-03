import { describe, expect, it } from 'vitest'
import { isEgressSeam, unreachableEgressAddress, type EgressAttachment } from '../src/index.ts'

function attachment(env: Record<string, string>, extraHosts: string[] = []): EgressAttachment {
  return { env, extraHosts, mounts: [], release: () => Promise.resolve() }
}

describe('unreachableEgressAddress', () => {
  it('accepts addresses of the environment network', () => {
    expect(unreachableEgressAddress(attachment(
      { HTTP_PROXY: 'http://172.20.0.1:3128', https_proxy: 'http://[fd00::1]:3128', CANTILUNE_DNS_SERVER: '172.20.0.1:5353', NO_PROXY: 'localhost,127.0.0.1' },
      ['gateway.cantilune.internal:172.20.0.1'],
    ))).toBeUndefined()
  })

  it.each([
    ['http://127.0.0.1:3128', 'HTTP_PROXY'],
    ['http://localhost:3128', 'HTTP_PROXY'],
    ['http://[::1]:3128', 'HTTP_PROXY'],
    ['http://0.0.0.0:3128', 'HTTP_PROXY'],
    ['http://[::]:3128', 'HTTP_PROXY'],
    ['http://[::ffff:127.0.0.1]:3128', 'HTTP_PROXY'],
    ['http://proxy.localhost:3128', 'HTTP_PROXY'],
  ])('refuses the proxy %s', (value, name) => {
    expect(unreachableEgressAddress(attachment({ [name]: value }))).toBe(`${name} advertises ${value}`)
  })

  it('refuses each proxy variable, the DNS server, and the hosts entries that name a loopback', () => {
    expect(unreachableEgressAddress(attachment({ https_proxy: 'http://127.0.0.1:1' }))).toContain('https_proxy')
    expect(unreachableEgressAddress(attachment({ CANTILUNE_DNS_SERVER: '127.0.0.1:5353' }))).toBe('CANTILUNE_DNS_SERVER advertises 127.0.0.1:5353')
    expect(unreachableEgressAddress(attachment({ CANTILUNE_DNS_SERVER: '::1:5353' }))).toContain('CANTILUNE_DNS_SERVER')
    expect(unreachableEgressAddress(attachment({}, ['gateway.cantilune.internal:127.0.0.1']))).toBe("the hosts entry 'gateway.cantilune.internal:127.0.0.1' maps to 127.0.0.1")
    expect(unreachableEgressAddress(attachment({}, ['gateway.cantilune.internal:::1']))).toContain('maps to ::1')
  })

  it('ignores a proxy value that is not a URL', () => {
    expect(unreachableEgressAddress(attachment({ HTTP_PROXY: 'not a url' }))).toBeUndefined()
  })
})

describe('isEgressSeam', () => {
  it('recognizes an object with an attach method only', () => {
    expect(isEgressSeam({ attach: () => Promise.resolve() })).toBe(true)
    expect(isEgressSeam({ attach: 1 })).toBe(false)
    expect(isEgressSeam({})).toBe(false)
    expect(isEgressSeam(undefined)).toBe(false)
    expect(isEgressSeam('attach')).toBe(false)
  })
})
