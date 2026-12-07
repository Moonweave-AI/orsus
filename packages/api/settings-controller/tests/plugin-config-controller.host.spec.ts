/** `pluginConfig` Remote over a real profile, Loader and configuration editor. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { remoteMethods } from '@moonweaveai/cantilune-typert-protocol'
import PluginConfigController from '../src/plugin-config.ts'
import { Context } from '@moonweaveai/cordis'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'

async function boot() {
  const fixture = await configurationFixture()
  await fixture.ctx.plugin(PluginConfigController)
  return { ...fixture, controller: fixture.ctx.pluginConfigController }
}

describe('pluginConfig Remote', () => {
  it('publishes the namespace methods and lists the editable entries', async () => {
    const { controller } = await boot()
    expect(controller.typertRemote.namespace).toBe('pluginConfig')
    expect(remoteMethods(controller).map(method => method.method)).toEqual(['list', 'describe', 'edit'])
    expect(controller.list()).toContainEqual({ id: 'first', name: 'cordis:probe', hasSchema: true })
  })

  it('describes layers without secret values and reports which secrets are set', async () => {
    const { controller } = await boot()
    const view = controller.describe('first')
    expect(view).toMatchObject({ id: 'first', inherited: { ordinary: 'fixed' }, overriddenByHigherLayer: [], profileOwned: false })
    expect(view.schema).toMatchObject({ uid: expect.any(Number) as number })
    expect(JSON.stringify(view)).not.toContain('private')
    expect(view.secrets).toContainEqual({ path: ['token'], set: true })
    expect(() => controller.describe('missing')).toThrow('No active configuration entry')
  })

  it('edits top-level keys, returns to the inherited layer, and refuses a schema violation', async () => {
    const { controller } = await boot()
    const edited = await controller.edit('first', { ordinary: 'mine', token: 'new-secret' }, [])
    expect(edited.override).toEqual({ ordinary: 'mine' })
    expect(edited.effective).toMatchObject({ ordinary: 'mine' })
    expect(JSON.stringify(edited)).not.toContain('new-secret')
    const reset = await controller.edit('first', {}, ['ordinary', 'absent'])
    expect(reset.effective.ordinary).toBe('fixed')
    await expect(controller.edit('first', { count: 'not a number' }, [])).rejects.toMatchObject({ code: 'plugin-config/rejected' })
  })

  it('reports a missing editor, and passes through the values of a plugin without a Config schema', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(PluginConfigController)
    expect(() => ctx.pluginConfigController.list()).toThrow('configuration editor is absent')
    const entry = { options: { id: 'bare', name: 'bare-plugin' } }
    ctx.provide('configEditor', {
      entries: () => [entry],
      describe: () => ({
        entry, schema: undefined, inherited: { a: 1 }, override: {}, effective: { a: 1 }, overriddenByHigherLayer: [], profileOwned: true,
      }),
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises a non-Error rejection
      edit: () => Promise.reject('plain failure'),
    } as never)
    expect(ctx.pluginConfigController.list()).toEqual([{ id: 'bare', name: 'bare-plugin', hasSchema: false }])
    expect(ctx.pluginConfigController.describe('bare')).toEqual({
      id: 'bare', name: 'bare-plugin', inherited: { a: 1 }, override: {}, effective: { a: 1 },
      overriddenByHigherLayer: [], secrets: [], profileOwned: true,
    })
    await expect(ctx.pluginConfigController.edit('bare', {}, [])).rejects.toMatchObject({ code: 'plugin-config/rejected', message: 'plain failure' })
  })

  it('refuses a non-owner caller', async () => {
    const { controller } = await boot()
    Object.defineProperty(controller['ctx'], 'invocation', { value: { peer: { principal: { kind: 'guest' } } } })
    expect(() => controller.list()).toThrow('owner session')
    expect(() => controller.describe('first')).toThrow('owner session')
    await expect(controller.edit('first', {}, [])).rejects.toMatchObject({ code: 'plugin-config/forbidden' })
  })
})
