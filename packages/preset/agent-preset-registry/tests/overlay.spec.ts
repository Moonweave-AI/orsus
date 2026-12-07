import { Context } from '@moonweaveai/cordis'
import { createScope } from '@moonweaveai/cantilune-scope'
import { afterEach, describe, expect, it } from 'vitest'
import { contribution, declare, harness, liveRegistries, plugin } from './harness.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

const SERVICE = 'fixtureService' as string & keyof Context
const row = (label: string) => ({ id: `overlay-${label}`, name: plugin('global-service'), config: { service: 'fixtureService', label } })

async function mounted() {
  const ctx = await harness()
  contexts.push(ctx)
  await declare(ctx, contribution('standard'))
  const scope = createScope(ctx, {})
  await ctx.agentPresets.mount(scope.ctx)
  return { ctx, scope }
}

describe('per-Agent overlay rows', () => {
  it('mounts overlay rows in isolated realms for one Agent and clears them', async () => {
    const { ctx, scope } = await mounted()
    const other = createScope(ctx, {})
    await ctx.agentPresets.mount(other.ctx)
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [row('first')] })
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toEqual({ label: 'first' })
    expect(ctx.agentPresets.serviceFor({ ctx: other.ctx }, SERVICE)).toBeUndefined()
    expect(ctx.agentPresets.composedPreset(scope.ctx)).toBe('standard')

    await ctx.agentPresets.overlay(scope.ctx, undefined)
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toBeUndefined()
    expect(ctx.agentPresets.composedPreset(scope.ctx)).toBe('standard')
  })

  it('keeps the live composition for an equal overlay and replaces it for a changed one', async () => {
    const { ctx, scope } = await mounted()
    const overlay = { isolate: ['fixtureService'], rows: [row('first')] }
    await ctx.agentPresets.overlay(scope.ctx, overlay)
    const first = ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)
    await ctx.agentPresets.overlay(scope.ctx, structuredClone(overlay))
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toBe(first)
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [row('second')] })
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toEqual({ label: 'second' })
  })

  it('keeps the previous overlay when a new one fails to mount', async () => {
    const { ctx, scope } = await mounted()
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [row('first')] })
    const failing = { id: 'overlay-throws', name: plugin('throws'), config: { message: 'refused' } }
    await expect(ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [failing] })).rejects.toMatchObject({ code: 'agent-preset/invalid' })
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toEqual({ label: 'first' })

    const fresh = createScope(ctx, {})
    await ctx.agentPresets.mount(fresh.ctx)
    await expect(ctx.agentPresets.overlay(fresh.ctx, { isolate: ['fixtureService'], rows: [failing] })).rejects.toMatchObject({ code: 'agent-preset/invalid' })
    expect(ctx.agentPresets.serviceFor({ ctx: fresh.ctx }, SERVICE)).toBeUndefined()
  })

  it('composes independent layers and clears one without touching the others', async () => {
    const { ctx, scope } = await mounted()
    const second = { id: 'overlay-second', name: plugin('global-service'), config: { service: 'secondService', label: 'second' } }
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [row('first')] })
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['secondService'], rows: [second] }, 'capabilities')
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toEqual({ label: 'first' })
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, 'secondService' as string & keyof Context)).toEqual({ label: 'second' })

    await ctx.agentPresets.overlay(scope.ctx, undefined)
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toBeUndefined()
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, 'secondService' as string & keyof Context)).toEqual({ label: 'second' })

    await ctx.agentPresets.overlay(scope.ctx, undefined, 'capabilities')
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, 'secondService' as string & keyof Context)).toBeUndefined()
    expect(ctx.agentPresets.composedPreset(scope.ctx)).toBe('standard')
  })

  it('keeps the other layers when a new layer fails to mount', async () => {
    const { ctx, scope } = await mounted()
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [row('first')] })
    const failing = { id: 'overlay-throws', name: plugin('throws'), config: { message: 'refused' } }
    await expect(ctx.agentPresets.overlay(scope.ctx, { isolate: [], rows: [failing] }, 'capabilities')).rejects.toMatchObject({ code: 'agent-preset/invalid' })
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toEqual({ label: 'first' })
  })

  it('rejects an overlay row that leaks a service outside its isolated realms', async () => {
    const { ctx, scope } = await mounted()
    await expect(ctx.agentPresets.overlay(scope.ctx, { isolate: [], rows: [row('leak')] })).rejects.toMatchObject({ code: 'agent-preset/invalid' })
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toBeUndefined()
  })

  it('rejects an overlay row that stays pending on a missing service', async () => {
    const { ctx, scope } = await mounted()
    const waiting = { id: 'overlay-waiting', name: plugin('needs-missing') }
    await expect(ctx.agentPresets.overlay(scope.ctx, { isolate: [], rows: [waiting] })).rejects.toMatchObject({ code: 'agent-preset/invalid' })
    expect(ctx.agentPresets.composedPreset(scope.ctx)).toBe('standard')
  })

  it('carries managed instructions into the overlay generation', async () => {
    const ctx = await harness({ live: true })
    contexts.push(ctx)
    const id = 'personal-00112233445566778899aabbccddeeff'
    await liveRegistries.get(ctx)!.update({ managedPresets: [{ id, name: 'Research', instructions: 'Managed text', tools: [] }] })
    const scope = createScope(ctx, {})
    await ctx.agentPresets.mount(scope.ctx, id)
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [row('first')] })
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toEqual({ label: 'first' })
    expect(ctx.agentPresets.composedPreset(scope.ctx)).toBe(id)
  })

  it('refuses an overlay for a scope without a mounted composition', async () => {
    const { ctx } = await mounted()
    await expect(ctx.agentPresets.overlay(createScope(ctx, {}).ctx, undefined)).rejects.toThrow('requires a mounted preset composition')
  })

  it('survives a failing tools observer notification', async () => {
    const { ctx, scope } = await mounted()
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [row('first')] })
    let notifications = 0
    const stop = ctx.on('tools/change', () => { notifications++ })
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [row('second')] })
    const perReplacement = notifications
    stop()
    let seen = 0
    ctx.on('tools/change', () => { if (++seen === perReplacement) throw new Error('observer broke') })
    await ctx.agentPresets.overlay(scope.ctx, { isolate: ['fixtureService'], rows: [row('third')] })
    expect(seen).toBe(perReplacement)
    expect(ctx.agentPresets.serviceFor({ ctx: scope.ctx }, SERVICE)).toEqual({ label: 'third' })
  })
})
