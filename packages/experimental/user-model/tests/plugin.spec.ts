import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import { createUserModelPlugin, Config } from '../src/index.ts'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { teardown } from './harness.ts'

afterEach(teardown)

describe('plugin', () => {
  it('validates configuration and applies defaults', () => {
    expect(Config({})).toMatchObject({ maxTextChars: 400, pageSize: 100 })
    expect(Config({}).sensitiveTerms).toContain('password')
    expect(() => Config({ maxTextChars: 0 })).toThrow()
    expect(() => Config({ pageSize: 1.5 })).toThrow()
    expect(() => Config({ sensitiveTerms: [''] })).toThrow()
  })

  it('provides ctx.userModel and removes it with the fiber', async () => {
    const ctx = new Context()
    await ctx.plugin(class extends InMemoryMemory { constructor(inner: Context) { super(inner, () => new Date()) } })
    const fiber = await ctx.plugin(createUserModelPlugin({ clock: systemClock }), {})
    expect(ctx.get('userModel')).toBeDefined()
    await fiber.dispose()
    expect(ctx.get('userModel')).toBeUndefined()
    await ctx.fiber.dispose()
  })
})
