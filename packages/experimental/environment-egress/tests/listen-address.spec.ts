/** Per-attachment listen address of `ctx.egress.attach`: advertised settings, refusals, and bind failures. */

import { access } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import { EgressError } from '../src/errors.ts'
import { isLoopbackAddress, isUnspecifiedAddress } from '../src/policy.ts'
import { bootEgressHarness } from './support/harness.ts'

const ENV = EnvironmentId('env-listen')

describe('environment-egress per-attachment listen address', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  it('binds and advertises the listen host in place of the deployment settings and releases it on detach', async () => {
    const harness = await bootEgressHarness({
      config: {
        gatewayAdvertiseIp: '10.9.9.1',
        proxyAdvertiseHost: '10.9.9.2',
        dnsAdvertiseHost: '10.9.9.3',
      },
    })
    cleanups.push(() => harness.dispose())

    const attachment = await harness.ctx.egress.attach({
      environmentId: ENV,
      networkName: 'net-listen',
      policy: { posture: 'balanced' },
      listen: { host: '127.0.0.1' },
    })
    const proxy = harness.ctx.egress.getForwardProxyAddress(ENV)!
    const dns = harness.ctx.egress.getDnsForwarderAddress(ENV)!
    const gateway = harness.ctx.egress.getGatewayAddress(ENV)!

    expect(proxy.host).toBe('127.0.0.1')
    expect(dns.host).toBe('127.0.0.1')
    expect(gateway.tcpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u)
    expect(attachment.env.HTTP_PROXY).toBe(`http://127.0.0.1:${proxy.port}`)
    expect(attachment.env.https_proxy).toBe(`http://127.0.0.1:${proxy.port}`)
    expect(attachment.env.CANTILUNE_DNS_SERVER).toBe(`127.0.0.1:${dns.port}`)
    expect(attachment.extraHosts).toEqual(['gateway.cantilune.internal:127.0.0.1'])

    await attachment.release()
    expect(harness.ctx.egress.getForwardProxyAddress(ENV)).toBeUndefined()
    expect(harness.ctx.egress.getGatewayAddress(ENV)).toBeUndefined()
    await expect(access(gateway.socketPath)).rejects.toThrow()
  })

  it('keeps the deployment settings when no listen address is given', async () => {
    const harness = await bootEgressHarness({ config: { gatewayAdvertiseIp: '10.9.9.1', proxyAdvertiseHost: '10.9.9.2' } })
    cleanups.push(() => harness.dispose())

    const attachment = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: { posture: 'balanced' } })
    const proxy = harness.ctx.egress.getForwardProxyAddress(ENV)!

    expect(attachment.env.HTTP_PROXY).toBe(`http://10.9.9.2:${proxy.port}`)
    expect(attachment.extraHosts).toEqual(['gateway.cantilune.internal:10.9.9.1'])
  })

  it('leaves the TCP gateway disabled when the deployment disabled it', async () => {
    const harness = await bootEgressHarness({ config: { gatewayTcpHost: '' } })
    cleanups.push(() => harness.dispose())

    await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'n', policy: { posture: 'balanced' }, listen: { host: '127.0.0.1' } })

    expect(harness.ctx.egress.getGatewayAddress(ENV)!.tcpUrl).toBeUndefined()
  })

  it.each([
    ['a hostname', 'localhost'],
    ['an unspecified IPv4 address', '0.0.0.0'],
    ['an unspecified IPv6 address', '::'],
    ['an IPv4-mapped unspecified address', '::ffff:0.0.0.0'],
  ])('refuses %s before opening a listener', async (_label, host) => {
    const harness = await bootEgressHarness()
    cleanups.push(() => harness.dispose())

    const failure = await harness.ctx.egress
      .attach({ environmentId: ENV, networkName: 'n', policy: { posture: 'balanced' }, listen: { host } })
      .catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(EgressError)
    expect((failure as EgressError).code).toBe('EGRESS_INPUT_INVALID')
    expect(harness.ctx.egress.getForwardProxyAddress(ENV)).toBeUndefined()
  })

  it('refuses a loopback listen host when the deployment does not bind the proxy to loopback', async () => {
    const harness = await bootEgressHarness({ config: { proxyBindHost: '10.255.255.1' } })
    cleanups.push(() => harness.dispose())

    await expect(harness.ctx.egress.attach({
      environmentId: ENV,
      networkName: 'n',
      policy: { posture: 'balanced' },
      listen: { host: '127.0.0.1' },
    })).rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })
  })

  it('returns a typed error and releases every listener when the listen host cannot be bound', async () => {
    const harness = await bootEgressHarness()
    cleanups.push(() => harness.dispose())

    const failure = await harness.ctx.egress
      .attach({ environmentId: ENV, networkName: 'n', policy: { posture: 'balanced' }, listen: { host: '192.0.2.1' } })
      .catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(EgressError)
    expect((failure as EgressError).code).toBe('EGRESS_UPSTREAM_ERROR')
    expect(harness.ctx.egress.getGatewayAddress(ENV)).toBeUndefined()
    expect(harness.ctx.egress.getForwardProxyAddress(ENV)).toBeUndefined()
  })

  it('classifies loopback and unspecified address literals', () => {
    expect(isLoopbackAddress('127.9.9.9')).toBe(true)
    expect(isLoopbackAddress('::1')).toBe(true)
    expect(isLoopbackAddress('172.18.0.1')).toBe(false)
    expect(isLoopbackAddress('not-an-ip')).toBe(false)
    expect(isUnspecifiedAddress('0.0.0.0')).toBe(true)
    expect(isUnspecifiedAddress('::')).toBe(true)
    expect(isUnspecifiedAddress('127.0.0.1')).toBe(false)
    expect(isUnspecifiedAddress('not-an-ip')).toBe(false)
  })
})
