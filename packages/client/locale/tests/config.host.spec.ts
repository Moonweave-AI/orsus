import { Context } from '@moonweaveai/cordis'
import { describe, expect, it } from 'vitest'
import * as HostPlugin from '../src/index.ts'
import { liveConfig, omitsGeneratedPage } from '../../../settings/settings/tests/live-config.ts'
import { plainConfig } from '../../../settings/settings/src/schema.ts'
import {
  Config, apply,
} from '@moonweaveai/orsus-client-locale'


describe('locale host', () => {
  it('registers an open locale preference with the Host settings lifecycle', async () => {
    const ctx = new Context()
    const configuration = await liveConfig(ctx, { Config, apply })
    const { fiber } = configuration
    expect(configuration.fiber.config).toMatchObject({ systemLanguage: expect.any(String) as string })
    await configuration.update({ preference: 'en' })
    expect(plainConfig(configuration.fiber.config)).toMatchObject({ preference: 'en' })
    await configuration.update({ preference: 'pt-BR' })
    expect(plainConfig(configuration.fiber.config)).toMatchObject({ preference: 'pt-BR' })
    await expect(configuration.update({ preference: 'bad locale' })).rejects.toThrow()
    await expect(configuration.update({ preference: '123' })).rejects.toThrow()
    await fiber.dispose()
  })

  it('tells the Host which language its sentences use, following a change at once', async () => {
    const ctx = new Context()
    const chinese = await liveConfig(ctx, { Config, apply }, { systemLanguage: 'zh-CN' })
    expect(ctx.interfaceLanguage.current()).toBe('zh')
    await chinese.update({ preference: 'en' })
    expect(ctx.interfaceLanguage.current()).toBe('en')
    await chinese.update({ preference: 'zh' })
    expect(ctx.interfaceLanguage.current()).toBe('zh')
    await chinese.fiber.dispose()
  })
})

it('keeps its own instance off the generated Settings pages', () => omitsGeneratedPage(ctx => ctx.plugin(HostPlugin)))
