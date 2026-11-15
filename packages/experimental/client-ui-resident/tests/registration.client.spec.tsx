// @vitest-environment jsdom
/** Browser registration of the resident profile slot occupant. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { apply as nodeApply } from '../src/index.ts'
import { apply as mountClient, inject as clientInject } from '../src/client/index.ts'
import { inject, registerResidentProfile as apply } from '../src/client/mount.ts'
import { en } from '../src/client/locales.ts'
import { ResidentProfile } from '../src/profile/ResidentProfile.tsx'
import { port, RESIDENT } from './support.client.ts'
import generated from './remote-contribution.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(withEntrypoint = false) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port({ listFacts: () => Promise.resolve({ ok: true, value: { items: [] } }) })
  runtime.remote.provideNamespaces({ residentProfile: scripted })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({ 'resident.profile': { kind: 'single', scope: 'root' } })
  if (withEntrypoint) {
    vi.spyOn(runtime.remote, '$mount').mockImplementation(async () => {
      expect(runtime.slots.entries('resident.profile')).toHaveLength(0)
      return async () => {}
    })
  }
  const handle = withEntrypoint
    ? await runtime.mount({ inject: clientInject, apply: mountClient })
    : await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, scripted }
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

  it('registers one disposable occupant and its dictionary', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'remote.residentProfile'])
    const entries = () => runtime.slots.entries('resident.profile')
    expect(entries()).toHaveLength(1)
    expect(entries()[0]).toMatchObject({ component: ResidentProfile, locale: 'resident-profile' })
    expect(runtime.ctx.locale.bind('resident-profile')('profile.label')).toBe(en['profile.label'])
    await handle.dispose()
    expect(entries()).toHaveLength(0)
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
