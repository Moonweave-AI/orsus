// @vitest-environment jsdom
/** Browser registration of the resident profile slot occupant. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { apply as nodeApply } from '../src/index.ts'
import { apply as mountClient, inject as clientInject } from '../src/client/index.ts'
import { inject, registerResidentProfile as apply } from '../src/client/mount.ts'
import { en } from '../src/client/locales.ts'
import { ResidentProfile } from '../src/profile/ResidentProfile.tsx'
import { ok, port, RESIDENT } from './support.client.ts'
import generated from './remote-contribution.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(withEntrypoint = false, strictRemote = false) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port({ listFacts: () => Promise.resolve({ ok: true, value: { items: [] } }) })
  const modelCatalog = vi.fn(async () => ok({ groups: [{ id: 'provider', name: 'Provider', models: [{ id: 'model', name: 'Model A' }] }] }))
  const pluginInventory = vi.fn(async () => ok({ agentPresets: [{ id: 'default', rows: [{ enabled: true, moduleName: 'review-tool' }] }] }))
  const capabilityInventory = vi.fn(async () => ok({
    skills: [{ id: 'review', label: 'Review skill' }], mcpServers: [{ id: 'docs', label: 'Docs server' }],
  }))
  runtime.remote.provideNamespaces({
    residentProfile: { ...scripted, capabilityInventory }, session: { modelCatalog }, pluginInventory: { list: pluginInventory },
  })
  if (strictRemote) {
    const namespaces = new Set(['session', 'pluginInventory', 'residentProfile'])
    runtime.ctx.set('remote', new Proxy(runtime.remote, {
      get(target, property, receiver) {
        if (typeof property === 'string' && namespaces.has(property)) throw new Error(`Read remote.${property} as a mounted service`)
        return Reflect.get(target, property, receiver)
      },
    }) as never)
  }
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'resident.profile': { kind: 'single', scope: 'root' },
    'resident.profile.directory': { kind: 'single', scope: 'root' },
  })
  if (withEntrypoint) {
    vi.spyOn(runtime.remote, '$mount').mockImplementation(async () => {
      expect(runtime.slots.entries('resident.profile')).toHaveLength(0)
      return async () => {}
    })
  }
  const handle = withEntrypoint
    ? await runtime.mount({ inject: clientInject, apply: mountClient })
    : await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, scripted, modelCatalog, pluginInventory, capabilityInventory }
}

describe('resident profile browser plugin', () => {
  it('mounts the generated contribution before registering the slot occupant', async () => {
    const { runtime, handle } = await setup(true)
    expect(clientInject).toEqual(['remote', 'slots', 'locale'])
    expect(runtime.remote.$mount).toHaveBeenCalledExactlyOnceWith(generated)
    expect(runtime.slots.entries('resident.profile')).toHaveLength(1)
    await handle.dispose()
    expect(runtime.slots.entries('resident.profile')).toHaveLength(0)
  })

  it('renders the profile of the resident the owner names, through the mounted Remote namespace', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('resident.profile', { residentId: RESIDENT })
    await slot.view.findByRole('article')
    expect(scripted.getProfile.mock.calls[0]?.[0]).toEqual({ residentId: RESIDENT })
    expect(slot.view.getByRole('heading', { name: 'Analyst' })).toBeTruthy()
  })

  it('registers one disposable occupant per owning panel and their dictionary', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'remote.residentProfile'])
    const entries = () => runtime.slots.entries('resident.profile')
    expect(entries()).toHaveLength(1)
    expect(entries()[0]).toMatchObject({ component: ResidentProfile, locale: 'resident-profile' })
    expect(runtime.slots.entries('resident.profile.directory')).toHaveLength(1)
    expect(runtime.ctx.locale.bind('resident-profile')('profile.label')).toBe(en['profile.label'])
    await handle.dispose()
    expect(entries()).toHaveLength(0)
    expect(runtime.slots.entries('resident.profile.directory')).toHaveLength(0)
  })

  it('loads charter options through mounted namespaces and retains model choices when inventory fails', async () => {
    const { runtime, modelCatalog, pluginInventory, capabilityInventory } = await setup(false, true)
    pluginInventory.mockRejectedValueOnce(new Error('Inventory unavailable'))
    const slot = runtime.renderSlot('resident.profile.directory', { residentId: RESIDENT })
    fireEvent.click(await slot.view.findByRole('button', { name: en['charter.edit'] }))
    expect(await screen.findByRole('option', { name: 'Provider · Model A' })).toHaveProperty('value', 'provider/model')
    expect(await screen.findByText(en['capabilities.unavailable'])).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'Review skill' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'Docs server' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['profile.retry'] }))
    expect(await screen.findByRole('checkbox', { name: 'review-tool' })).toBeTruthy()
    expect(modelCatalog).toHaveBeenCalledTimes(2)
    expect(pluginInventory).toHaveBeenCalledTimes(2)
    expect(capabilityInventory).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(en['capabilities.unavailable'])).toBeNull()
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
