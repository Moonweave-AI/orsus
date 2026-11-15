// @vitest-environment jsdom
/** Browser registration of the automation editor and its sidebar entry. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { IconListPenOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { registerPages as apply, pagesInject as inject } from '../src/client/pages.ts'
import { en } from '../src/automations/locales.ts'
import { PANEL_ID } from '../src/automations/mount.ts'
import { card, list, ok, port } from './automations.support.client.ts'
import { port as dashboardsPort } from './support.client.ts'
import { port as goalsPort } from './goals.support.client.ts'
import { port as signalsPort } from './signals.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  const lifetime = new AbortController()
  let access: { signal: AbortSignal | undefined; revision: number } = { signal: lifetime.signal, revision: 0 }
  const listeners = new Set<() => void>()
  runtime.ctx.provide('uiSpaceMemberAccess', {
    getSnapshot: () => access,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  })
  runtime.remote.provideNamespaces({
    automationsPage: scripted, dashboardPage: dashboardsPort(), goalsPage: goalsPort(), signalsPage: signalsPort(),
    appCenterPage: { read: async () => ({ ok: true, value: {} }), replace: async () => ({ ok: true, value: {} }) },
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
  const handle = await runtime.mount({ inject: [...inject], apply })
  const switchMember = (signal?: AbortSignal): void => {
    access = { signal, revision: access.revision + 1 }
    for (const listener of listeners) listener()
  }
  return { runtime, handle, scripted, lifetime, switchMember }
}

describe('automation editor browser plugin', () => {
  it('registers the page at order 16 and removes it on dispose', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toContain('remote.automationsPage')
    const main = runtime.slots.entries('main').filter(entry => entry.options !== undefined && 'key' in entry.options && entry.options.key === PANEL_ID)
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ locale: 'automations', options: { key: PANEL_ID } })
    const sidebar = runtime.slots.entries('sidebar.panellist').filter(entry => entry.options !== undefined && 'id' in entry.options && entry.options.id === PANEL_ID)
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]).toMatchObject({ component: IconListPenOutlineRegular })
    expect(sidebar[0]?.options).toMatchObject({ id: PANEL_ID, order: 16 })
    const options = sidebar[0]?.options
    const text = options !== undefined && 'label' in options && typeof options.label === 'function' ? options.label() : undefined
    expect(text).toBe(en.panel)
    await handle.dispose()
    expect(runtime.slots.entries('main').some(entry => entry.options !== undefined && 'key' in entry.options && entry.options.key === PANEL_ID)).toBe(false)
  })

  it('renders the page through the main slot', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1, name: en.panel })
    expect(scripted.list).toHaveBeenCalledTimes(1)
  })

  it('clears the editor on access loss and loads again for the next verified member', async () => {
    const { runtime, scripted, lifetime, switchMember } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1, name: en.panel })
    await act(async () => {
      lifetime.abort()
      switchMember(lifetime.signal)
    })
    await slot.view.findByText(en['error.unauthenticated'])
    expect(slot.view.queryByRole('heading', { level: 1, name: en.panel })).toBeNull()
    await act(async () => { switchMember() })
    await act(async () => { switchMember(new AbortController().signal) })
    await slot.view.findByRole('heading', { level: 1, name: en.panel })
    expect(scripted.list).toHaveBeenCalledTimes(2)
  })

  it('aborts an in-flight read on revocation and discards its late result', async () => {
    const { runtime, scripted, lifetime, switchMember } = await setup()
    const old = Promise.withResolvers<Awaited<ReturnType<typeof scripted.list>>>()
    const fresh = Promise.withResolvers<Awaited<ReturnType<typeof scripted.list>>>()
    scripted.list.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    const signal = scripted.list.mock.calls[0]?.[0]
    expect(signal?.aborted).toBe(false)
    lifetime.abort()
    expect(signal?.aborted).toBe(true)
    await act(async () => { switchMember(new AbortController().signal) })
    await act(async () => { old.resolve(await port().list()) })
    expect(slot.view.queryByRole('heading', { level: 1, name: en.panel })).toBeNull()
    await act(async () => { fresh.resolve(await port().list()) })
    await slot.view.findByRole('heading', { level: 1, name: en.panel })
  })

  it('cancels history and an in-flight mutation when a member loses access', async () => {
    const { runtime, scripted, lifetime } = await setup()
    scripted.list.mockResolvedValueOnce(ok(list({ rules: [card()] })))
    const history = Promise.withResolvers<Awaited<ReturnType<typeof scripted.history>>>()
    const deletion = Promise.withResolvers<Awaited<ReturnType<typeof scripted.deleteRule>>>()
    scripted.history.mockReturnValueOnce(history.promise)
    scripted.deleteRule.mockReturnValueOnce(deletion.promise)
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.change(await slot.view.findByRole('combobox', { name: en.chooseRule }), { target: { value: 'rule-1' } })
    const historySignal = scripted.history.mock.calls[0]?.[1]
    fireEvent.click(slot.view.getByRole('button', { name: en.remove }))
    const deleteSignal = scripted.deleteRule.mock.calls[0]?.[1]
    expect(historySignal?.aborted).toBe(false)
    expect(deleteSignal?.aborted).toBe(false)
    lifetime.abort()
    expect(historySignal?.aborted).toBe(true)
    expect(deleteSignal?.aborted).toBe(true)
    await act(async () => {
      history.resolve(await port().history({ id: 'rule-1' }))
      deletion.resolve(await port().deleteRule({ id: 'rule-1', expectedRevision: 2 }))
    })
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<IconListPenOutlineRegular size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
