import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime, { type ToolDefinition } from '@moonweaveai/cantilune-tools'

async function boot() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, {})
  return ctx
}

function tool(name = 'inspect'): ToolDefinition {
  return {
    name, description: name, parameters: {},
    output: { schema: { type: 'string' }, render: () => [] },
    execute: () => Promise.resolve('ok'),
  }
}

describe('tool effect attestations', () => {
  it('leaves a registered definition unattested until its provider attests it', async () => {
    const ctx = await boot()
    const definition = tool()
    ctx.tools.register(definition)
    expect(ctx.tools.effectLease(definition, {})).toBeUndefined()
    ctx.tools.attestEffect(definition, { plugin: 'pkg', effect: 'read' })
    expect(ctx.tools.effectLease(definition, {})).toMatchObject({ plugin: 'pkg', effect: 'read', intrinsic: false })
  })

  it('binds the attestation to the exact object and its execution function', async () => {
    const ctx = await boot()
    const definition = tool()
    ctx.tools.attestEffect(definition, { plugin: 'pkg', effect: 'read' })
    expect(ctx.tools.effectLease({ ...definition }, {})).toBeUndefined()
    definition.execute = () => Promise.resolve('replaced')
    expect(ctx.tools.effectLease(definition, {})).toBeUndefined()
  })

  it('classifies per call and attests nothing for a throwing or unknown classification', async () => {
    const ctx = await boot()
    const definition = tool()
    ctx.tools.attestEffect(definition, {
      plugin: 'pkg',
      effect: (args) => {
        if (args === 'boom') throw new Error('unclassifiable')
        return args === 'view' ? 'read' : args === 'odd' ? 'other' as 'read' : 'write'
      },
    })
    expect(ctx.tools.effectLease(definition, 'view')?.effect).toBe('read')
    expect(ctx.tools.effectLease(definition, 'create')?.effect).toBe('write')
    expect(ctx.tools.effectLease(definition, 'boom')).toBeUndefined()
    expect(ctx.tools.effectLease(definition, 'odd')).toBeUndefined()
  })

  it('refuses a second attestation, a definition without an own body, and withdraws with disposer or fiber', async () => {
    const ctx = await boot()
    const definition = tool()
    const withdraw = ctx.tools.attestEffect(definition, { plugin: 'pkg', intrinsic: true, effect: 'read' })
    expect(ctx.tools.effectLease(definition, {})?.intrinsic).toBe(true)
    expect(() => ctx.tools.attestEffect(definition, { plugin: 'other', effect: 'read' })).toThrow(TypeError)
    expect(() => ctx.tools.attestEffect(Object.create(tool()) as ToolDefinition, { plugin: 'pkg', effect: 'read' })).toThrow(TypeError)
    const first = ctx.tools.effectLease(definition, {})?.lease
    withdraw()
    expect(ctx.tools.effectLease(definition, {})).toBeUndefined()
    const fiber = await ctx.plugin({
      name: 'provider', inject: ['tools'],
      apply: (child: Context) => { child.tools.attestEffect(definition, { plugin: 'pkg', effect: 'write' }) },
    })
    expect(ctx.tools.effectLease(definition, {})?.lease).not.toBe(first)
    await fiber.dispose()
    expect(ctx.tools.effectLease(definition, {})).toBeUndefined()
  })

  it('describes the live attestation of a definition without a call, naming argument-dependent effects', async () => {
    const ctx = await boot()
    const fixed = tool('fixed')
    const mixed = tool('mixed')
    expect(ctx.tools.attestedEffect(fixed)).toBeUndefined()
    ctx.tools.attestEffect(fixed, { plugin: 'pkg', effect: 'read', intrinsic: true })
    ctx.tools.attestEffect(mixed, { plugin: 'pkg', effect: () => 'write' })
    expect(ctx.tools.attestedEffect(fixed)).toEqual({ plugin: 'pkg', effect: 'read', intrinsic: true })
    expect(ctx.tools.attestedEffect(mixed)).toEqual({ plugin: 'pkg', effect: 'varies', intrinsic: false })
    fixed.execute = () => Promise.resolve('replaced')
    expect(ctx.tools.attestedEffect(fixed)).toBeUndefined()
  })
})
