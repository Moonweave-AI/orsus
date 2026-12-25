import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSubnettedNetwork, EngineClient, formatIpv4Block, freeSubnet, parseIpv4Block, type Ipv4Block } from '../src/index.ts'
import { FakeEngine } from './support/fake-engine.ts'
import { ENV_ID } from './support/fixtures.ts'

function block(text: string): Ipv4Block {
  const parsed = parseIpv4Block(text)
  if (parsed === undefined) throw new Error(`not a block: ${text}`)
  return parsed
}

describe('IPv4 blocks', () => {
  it('reads CIDR notation, dropping address bits below the prefix', () => {
    expect(formatIpv4Block(block('10.213.0.17/28'))).toBe('10.213.0.16/28')
    expect(formatIpv4Block(block('255.255.255.255/32'))).toBe('255.255.255.255/32')
    expect(formatIpv4Block(block('10.1.2.3/0'))).toBe('0.0.0.0/0')
  })

  it.each(['', '10.0.0.0', 'fd00::/64', '10.0.0.256/8', '10.0.0.0/33'])('refuses "%s"', (text) => {
    expect(parseIpv4Block(text)).toBeUndefined()
  })

  it('takes the lowest subnet that no used block touches, in any order of the used blocks', () => {
    const range = block('10.213.0.0/24')
    const used = ['10.213.0.64/26', '10.0.0.0/16', '10.213.0.0/28', '10.213.0.20/32', '192.168.0.0/16'].map(block)
    expect(freeSubnet(range, 28, used)).toEqual(block('10.213.0.32/28'))
    expect(freeSubnet(range, 26, used)).toEqual(block('10.213.0.128/26'))
  })

  it('finds nothing in a full range', () => {
    expect(freeSubnet(block('10.213.0.0/24'), 28, [block('10.213.0.0/24')])).toBeUndefined()
    expect(freeSubnet(block('10.213.0.0/28'), 28, [block('10.213.0.8/29')])).toBeUndefined()
  })

  it('holds several thousand subnets in the default range', () => {
    const range = block('10.213.0.0/16')
    const used = Array.from({ length: 4095 }, (_unused, index): Ipv4Block => ({
      first: range.first + index * 16,
      last: range.first + index * 16 + 15,
      prefix: 28,
    }))
    expect(freeSubnet(range, 28, used)).toEqual(block('10.213.255.240/28'))
  })
})

describe('createSubnettedNetwork', () => {
  let engine: FakeEngine
  let client: EngineClient

  beforeEach(async () => {
    engine = await FakeEngine.start()
    client = new EngineClient({ socketPath: engine.socketPath, apiVersion: '1.41', requestTimeoutMs: 1000 })
  })

  afterEach(async () => {
    await engine.close()
  })

  it('skips a subnet another creation is requesting and releases its own reservation', async () => {
    const other = block('10.213.0.0/28')
    const reserved = new Set([other])
    await createSubnettedNetwork(client, {
      docker: { networkSubnetRange: '10.213.0.0/16', networkSubnetPrefix: 28, networkSubnetAttempts: 1 },
      id: ENV_ID,
      name: 'net-a',
      labels: {},
      reserved,
      mayExist: () => { throw new Error('the engine answered') },
    })
    expect(engine.networks.get('net-a')?.body).toMatchObject({ IPAM: { Config: [{ Subnet: '10.213.0.16/28' }] } })
    expect([...reserved]).toEqual([other])
  })
})
