// @vitest-environment jsdom
/** Browser registration of the resident profile slot occupant. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { apply as nodeApply } from '../src/index.ts'
import * as clientEntry from '../src/client/index.ts'
import { inject, registerResidentProfile as apply } from '../src/client/mount.ts'
import { en } from '../src/client/locales.ts'
import { ResidentProfile } from '../src/profile/ResidentProfile.tsx'
import { allowancePort, ok, port, RESIDENT } from './support.client.ts'
import generated from './remote-contribution.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(withEntrypoint = false, withAllowances = false) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  const modelCatalog = vi.fn(async () => ok({
    default: { provider: 'provider', model: 'model' },
    groups: [{ id: 'provider', name: 'Provider', models: [{ id: 'model', name: 'Model A' }] }],
  }))
  const allowances = allowancePort()
  runtime.remote.provideNamespaces({
    residentProfile: scripted, session: { modelCatalog }, ...withAllowances ? { autonomyAllowance: allowances } : {},
  })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'resident.profile': { kind: 'single', scope: 'root' },
    'resident.profile.directory': { kind: 'single', scope: 'root' },
  })
  const remoteMount = vi.spyOn(runtime.remote, '$mount')
  if (withEntrypoint) {
    remoteMount.mockImplementation(async () => {
      expect(runtime.slots.entries('resident.profile')).toHaveLength(0)
      return async () => {}
    })
  }
  const handle = withEntrypoint
    ? await runtime.mount(clientEntry)
    : await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, remoteMount, scripted, modelCatalog, allowances }
}

function frameServices(runtime: SlotTestRuntime) {
  const sidePeek = { register: vi.fn(() => () => {}), open: vi.fn(() => true), close: vi.fn(() => true) }
  const layout = { selectPanel: vi.fn() }
  const breadcrumbs = { register: vi.fn(() => () => {}) }
  const access = { revision: 1, signal: new AbortController().signal }
  runtime.ctx.provide('sidePeek', sidePeek as never)
  runtime.ctx.provide('layout', layout as never)
  runtime.ctx.provide('breadcrumbs', breadcrumbs as never)
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => {} } as never)
  return { sidePeek, layout, breadcrumbs }
}

describe('resident profile browser plugin', () => {
  it('mounts the generated contribution before registering the slot occupant', async () => {
    const { runtime, handle, remoteMount } = await setup(true)
    expect(clientEntry.inject).toEqual(['remote', 'slots', 'locale'])
    expect(remoteMount).toHaveBeenCalledTimes(2)
    expect(remoteMount).toHaveBeenNthCalledWith(1, generated)
    expect(remoteMount).toHaveBeenNthCalledWith(2, generated)
    expect(runtime.slots.entries('resident.profile')).toHaveLength(1)
    await handle.dispose()
    expect(runtime.slots.entries('resident.profile')).toHaveLength(0)
  })

  it('lists the agent\'s allowances when the Host serves the allowance namespace, and omits them otherwise', async () => {
    const withList = await setup(false, true)
    const shown = withList.runtime.renderSlot('resident.profile', { residentId: RESIDENT })
    await shown.view.findByText('bash')
    expect(withList.allowances.list.mock.calls[0]?.[0]).toEqual({ residentId: RESIDENT })
    fireEvent.click(shown.view.getByRole('button', { name: en['allowances.revokeFor'].replace('{tool}', 'bash') }))
    await waitFor(() => { expect(withList.allowances.revoke.mock.calls[0]?.[0]).toEqual({ id: 'al-1' }) })
    await shown.view.findByText(en['allowances.none'])
    cleanup()

    const without = await setup()
    const bare = without.runtime.renderSlot('resident.profile', { residentId: RESIDENT })
    await bare.view.findByRole('article')
    expect(bare.view.queryByText(en['allowances.title'])).toBeNull()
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

  it('reads the Host model catalog for the editor', async () => {
    const { runtime, modelCatalog } = await setup()
    const slot = runtime.renderSlot('resident.profile.directory', { residentId: RESIDENT })
    fireEvent.click(await slot.view.findByRole('button', { name: en['config.configure'] }))
    expect(await screen.findByRole('option', { name: 'Provider · Model A' })).toHaveProperty('value', 'provider/model')
    expect(modelCatalog).toHaveBeenCalledOnce()
  })

  it('provides the agent seam once the frame services exist, and withdraws it on dispose', async () => {
    const { runtime, handle } = await setup()
    expect(runtime.ctx.get('uiResidentAgents')).toBeUndefined()
    const { sidePeek, breadcrumbs } = frameServices(runtime)
    await vi.waitFor(() => { expect(runtime.ctx.get('uiResidentAgents')).toBeDefined() })
    expect(sidePeek.register.mock.calls.map(call => (call as unknown[])[0])).toEqual(['resident'])
    expect(breadcrumbs.register).toHaveBeenCalledOnce()
    const agents = runtime.ctx.get('uiResidentAgents')!
    expect(agents.open(RESIDENT)).toBe(true)
    expect(agents.create({ roleId: 'role-free' })).toBe(true)
    expect(sidePeek.open.mock.calls.map(call => (call as unknown[])[0])).toEqual([{ kind: 'resident', id: RESIDENT }])
    await handle.dispose()
    expect(runtime.ctx.get('uiResidentAgents')).toBeUndefined()
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
