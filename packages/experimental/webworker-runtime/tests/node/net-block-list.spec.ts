/** The worker's `BlockList` answers as Node's does for the rules and addresses the egress policy uses. */
import * as real from 'node:net'
import { describe, expect, it } from 'vitest'
import { BlockList } from '../../src/node/builtin_modules/mock/net.ts'

interface Rules {
  addSubnet(network: string, prefix: number, type?: 'ipv4' | 'ipv6'): void
  addAddress(address: string): void
  addRange(start: string, end: string): void
  check(address: string, type?: 'ipv4' | 'ipv6'): boolean
}

const fill = (list: Rules): Rules => {
  list.addSubnet('10.0.0.0', 8, 'ipv4')
  list.addSubnet('100.64.0.0', 10)
  list.addSubnet('fc00::', 7, 'ipv6')
  list.addSubnet('64:ff9b::', 96, 'ipv6')
  list.addAddress('192.0.2.1')
  list.addRange('203.0.113.5', '203.0.113.9')
  return list
}

describe('node:net BlockList', () => {
  it.each([
    ['10.1.2.3', 'ipv4'], ['11.0.0.1', 'ipv4'], ['100.127.255.255', 'ipv4'], ['100.128.0.0', 'ipv4'],
    ['192.0.2.1', 'ipv4'], ['192.0.2.2', 'ipv4'], ['203.0.113.7', 'ipv4'], ['203.0.113.10', 'ipv4'],
    ['fd12::1', 'ipv6'], ['fe80::1', 'ipv6'], ['64:ff9b::1.2.3.4', 'ipv6'], ['::ffff:10.0.0.1', 'ipv6'],
    ['::ffff:11.0.0.1', 'ipv6'], ['not an address', 'ipv4'],
  ] as const)('%s', (address, type) => {
    expect(fill(new BlockList()).check(address, type)).toBe(fill(new real.BlockList()).check(address, type))
  })

  it('refuses a rule Node refuses', () => {
    const list = new BlockList()
    expect(() => { list.addSubnet('10.0.0.0', 33) }).toThrow(RangeError)
    expect(() => { list.addAddress('::1', 'ipv4') }).toThrow(TypeError)
    expect(() => { list.addRange('10.0.0.2', '10.0.0.1') }).toThrow(TypeError)
  })
})
