// @vitest-environment jsdom
/** Browser registration of the app center Plugins card. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import * as clientEntry from '../src/client/index.ts'
import { AppCenter } from '../src/app-center/AppCenter.tsx'
import { AppCenterToast } from '../src/app-center/AppCenterToast.tsx'
import { en } from '../src/app-center/locales.ts'
import { ITEM_ID, ORDER } from '../src/app-center/mount.ts'
import { port as goalsPort } from './goals.support.client.ts'
import { port as dashboardsPort } from './support.client.ts'
import { port as automationsPort } from './automations.support.client.ts'

const contribution = vi.hoisted(() => ({ package: 'fixture-goals-dashboards', descriptors: [] }))
vi.mock('@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote', () => ({ default: contribution }))

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(beforeRemoteMount?: (runtime: SlotTestRuntime) => void) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const read = async () => ({
    ok: true as const,
    value: {
      mcpServers: [], syncFields: [], gaps: [], limits: { maxServers: 1, maxResidents: 1, maxSyncFields: 1 },
      writable: true, revision: '2:ab', withheld: false,
    },
  })
  const access = { signal: new AbortController().signal, revision: 0 }
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => {} })
  runtime.ctx.provide('sidePeek', { register: () => () => {} } as never)
  runtime.ctx.provide('breadcrumbs', { register: () => () => {} } as never)
  runtime.remote.provideNamespaces({
    goalsPage: goalsPort(), dashboardPage: dashboardsPort(),
    automationsPage: automationsPort(), appCenterPage: { read, replace: read },
  })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'plugins.item': { kind: 'list', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  })
  const remoteMount = vi.spyOn(runtime.remote, '$mount').mockImplementation(async () => {
    beforeRemoteMount?.(runtime)
    return async () => {}
  })
  const handle = await runtime.mount(clientEntry)
  return { runtime, handle, remoteMount }
}

describe('app center browser plugin', () => {
  it('registers the Plugins card and removes it on dispose', async () => {
    const { runtime, handle, remoteMount } = await setup((runtime) => {
      expect(runtime.slots.entries('plugins.item')).toHaveLength(0)
      expect(runtime.slots.entries('shell.overlay')).toHaveLength(0)
    })
    expect(remoteMount).toHaveBeenCalledExactlyOnceWith(contribution)
    const entries = runtime.slots.entries('plugins.item')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ component: AppCenter, locale: 'appCenter' })
    expect(entries[0]?.options).toMatchObject({ id: ITEM_ID, order: ORDER })
    const options = entries[0]?.options
    const label = options !== undefined && 'label' in options && typeof options.label === 'function' ? options.label() : undefined
    expect(label).toBe(en['title'])
    const overlays = runtime.slots.entries('shell.overlay')
    expect(overlays).toHaveLength(1)
    expect(overlays[0]).toMatchObject({ component: AppCenterToast, locale: 'appCenter' })
    expect(overlays[0]?.options).toMatchObject({ id: 'app-center.toast' })
    expect(overlays[0]?.inject?.()).toHaveProperty('notices.publish')
    await handle.dispose()
    expect(runtime.slots.entries('plugins.item')).toHaveLength(0)
    expect(runtime.slots.entries('shell.overlay')).toHaveLength(0)
  })

  it('renders the summary and the page through the Plugins slot', async () => {
    const { runtime } = await setup()
    const slot = runtime.renderSlot('plugins.item', { view: 'summary' })
    expect(slot.view.getByText(en['summary'])).toBeTruthy()
    slot.update({ view: 'page' })
    expect(await slot.view.findByRole('heading', { level: 1, name: en['title'] })).toBeTruthy()
  })
})
