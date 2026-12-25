import { Context } from '@moonweaveai/cordis'
import { describe, expect, it } from 'vitest'
import ComputerUseRegistry from '../src/index.ts'
import { ComputerUseProviderName } from '../src/brand.ts'

const MCP = ComputerUseProviderName('cua-driver-mcp')
const NATIVE = ComputerUseProviderName('cua-driver-native')
const HOST_MACOS = ComputerUseProviderName('orsus-cua')
const ISOLATED_ENV = ComputerUseProviderName('orsus-computer-use-env')
const HOST_FALLBACK = ComputerUseProviderName('orsus-host-fallback')

describe('computer-use provider registration', () => {
  it('rejects a second provider and permits registration after disposal', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(ComputerUseRegistry)
      expect(ctx.computerUse.providerName).toBeUndefined()
      const dispose = ctx.computerUse.register(MCP)
      expect(ctx.computerUse.providerName).toBe(MCP)
      expect(() => ctx.computerUse.register(MCP)).toThrow('already registered')
      expect(() => ctx.computerUse.register(NATIVE)).toThrow('cua-driver-mcp')
      await dispose()
      expect(ctx.computerUse.providerName).toBeUndefined()
      const disposeNative = ctx.computerUse.register(NATIVE)
      await dispose()
      expect(ctx.computerUse.providerName).toBe(NATIVE)
      await disposeNative()
      expect(ctx.computerUse.providerName).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('releases a provider contribution when its plugin unloads', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(ComputerUseRegistry)
      const provider = ctx.plugin({
        name: 'test-computer-use-provider',
        inject: ['computerUse'],
        apply(ctx: Context) { ctx.computerUse.register(MCP) },
      })
      await provider
      expect(ctx.computerUse.providerName).toBe(MCP)
      await provider.dispose()
      expect(ctx.computerUse.providerName).toBeUndefined()
      ctx.computerUse.register(NATIVE)
      expect(ctx.computerUse.providerName).toBe(NATIVE)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('allows host and isolated providers to coexist and routes by isolation target', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(ComputerUseRegistry)
      expect(ctx.computerUse.hasHostProvider()).toBe(false)
      expect(ctx.computerUse.hasIsolatedProvider()).toBe(false)
      expect(ctx.computerUse.resolveFor('same-world')).toBeUndefined()
      expect(ctx.computerUse.resolveFor('isolated')).toBeUndefined()

      const hostExec = async () => ({ target: 'host' })
      const isolatedExec = async () => ({ target: 'isolated' })

      const disposeIsolated = ctx.computerUse.register(ISOLATED_ENV, { scope: 'isolated', execute: isolatedExec })
      expect(ctx.computerUse.hasIsolatedProvider()).toBe(true)
      expect(ctx.computerUse.hasHostProvider()).toBe(false)
      expect(ctx.computerUse.resolveFor('same-world')).toBeUndefined()
      expect(ctx.computerUse.resolveFor('isolated')?.name).toBe(ISOLATED_ENV)
      expect(ctx.computerUse.resolveFor('container')?.name).toBe(ISOLATED_ENV)
      expect(ctx.computerUse.resolveFor('vm')?.name).toBe(ISOLATED_ENV)
      expect(ctx.computerUse.resolveFor('remote')?.name).toBe(ISOLATED_ENV)

      // Host provider registers alongside isolated provider with zero duplicate-provider conflict.
      const disposeHost = ctx.computerUse.register(HOST_MACOS, { scope: 'host', execute: hostExec })
      expect(ctx.computerUse.hasHostProvider()).toBe(true)
      expect(ctx.computerUse.hasIsolatedProvider()).toBe(true)
      expect(ctx.computerUse.providers().map(p => p.name)).toEqual([ISOLATED_ENV, HOST_MACOS])
      expect(ctx.computerUse.resolveFor('same-world')?.name).toBe(HOST_MACOS)
      expect(ctx.computerUse.resolveFor(undefined)?.name).toBe(HOST_MACOS)
      expect(ctx.computerUse.resolveFor('isolated')?.name).toBe(ISOLATED_ENV)
      expect(ctx.computerUse.resolveFor('container')?.name).toBe(ISOLATED_ENV)
      expect(ctx.computerUse.resolveFor('same-world')?.execute).toBe(hostExec)
      expect(ctx.computerUse.resolveFor('isolated')?.execute).toBe(isolatedExec)

      // Equal-priority same-scope collision fails loud; higher-priority same-scope provider wins resolution.
      expect(() => ctx.computerUse.register(HOST_FALLBACK, { scope: 'host' })).toThrow('already registered')
      const disposeHigher = ctx.computerUse.register(HOST_FALLBACK, { scope: 'host', priority: 10 })
      expect(ctx.computerUse.resolveFor('same-world')?.name).toBe(HOST_FALLBACK)
      expect(ctx.computerUse.providerName).toBe(HOST_FALLBACK)
      await disposeHigher()
      expect(ctx.computerUse.resolveFor('same-world')?.name).toBe(HOST_MACOS)

      // A legacy `scope: 'any'` provider still conflicts with scoped providers.
      expect(() => ctx.computerUse.register(MCP)).toThrow('already registered')

      await disposeHost()
      expect(ctx.computerUse.hasHostProvider()).toBe(false)
      expect(ctx.computerUse.hasIsolatedProvider()).toBe(true)
      await disposeIsolated()
      expect(ctx.computerUse.hasIsolatedProvider()).toBe(false)
      expect(ctx.computerUse.providerName).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('hands off shared cua tool slot ownership cleanly when the active claimant unloads', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(ComputerUseRegistry)
      const events: string[] = []
      const releaseFirst = ctx.computerUse.claimToolSlot(() => {
        events.push('mount-1')
        return () => { events.push('unmount-1') }
      })
      const releaseSecond = ctx.computerUse.claimToolSlot(() => {
        events.push('mount-2')
        return () => { events.push('unmount-2') }
      })
      expect(events).toEqual(['mount-1'])
      await releaseFirst()
      expect(events).toEqual(['mount-1', 'unmount-1', 'mount-2'])
      await releaseSecond()
      expect(events).toEqual(['mount-1', 'unmount-1', 'mount-2', 'unmount-2'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('routes cross-platform host drivers and isolated container providers concurrently without conflict', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(ComputerUseRegistry)
      const winHost = ComputerUseProviderName('orsus-cua-windows')
      const linuxHost = ComputerUseProviderName('orsus-cua-linux')
      const disposeContainer = ctx.computerUse.register(ISOLATED_ENV, { scope: 'isolated', priority: 5 })
      const disposeWin = ctx.computerUse.register(winHost, { scope: 'host', priority: 10 })
      const disposeLinux = ctx.computerUse.register(linuxHost, { scope: 'host', priority: 20 })

      expect(ctx.computerUse.resolveFor('same-world')?.name).toBe(linuxHost)
      expect(ctx.computerUse.resolveFor('container')?.name).toBe(ISOLATED_ENV)
      expect(ctx.computerUse.resolveFor('remote')?.name).toBe(ISOLATED_ENV)

      await disposeLinux()
      expect(ctx.computerUse.resolveFor('same-world')?.name).toBe(winHost)
      await disposeWin()
      await disposeContainer()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
