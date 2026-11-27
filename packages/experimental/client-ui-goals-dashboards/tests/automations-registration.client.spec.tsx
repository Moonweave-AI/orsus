// @vitest-environment jsdom
/** Browser registration of the automation rule provider in the shared Automations page. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { AutomationRuleRegistry, type AutomationRuleSource } from '@moonweaveai/dsh-client-ui-schedule/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { registerPages as apply, pagesInject as inject } from '../src/client/pages.ts'
import { en } from '../src/automations/locales.ts'
import { inject as automationsInject } from '../src/automations/mount.ts'
import { confirmDeletion, card, list, ok, port } from './automations.support.client.ts'
import { port as dashboardsPort } from './support.client.ts'
import { port as goalsPort } from './goals.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(options: { readonly registry?: boolean } = {}) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  const lifetime = new AbortController()
  let access: { signal: AbortSignal | undefined; revision: number } = { signal: lifetime.signal, revision: 0 }
  const listeners = new Set<() => void>()
  const memberAccess: Context['uiSpaceMemberAccess'] = {
    getSnapshot: () => access,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  runtime.ctx.provide('uiSpaceMemberAccess', memberAccess)
  runtime.ctx.provide('sidePeek', { register: () => () => {}, open: () => true, back: () => true, expand: async () => {}, close: () => true })
  runtime.ctx.provide('breadcrumbs', { register: () => () => {} })
  const registry = new AutomationRuleRegistry()
  if (options.registry !== false) runtime.ctx.provide('scheduleAutomationRules', registry)
  runtime.remote.provideNamespaces({
    automationsPage: scripted, dashboardPage: dashboardsPort(), goalsPage: goalsPort(),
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
    'shell.peek': { kind: 'keyed', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...inject], apply })
  const switchMember = (signal?: AbortSignal): void => {
    access = { signal, revision: access.revision + 1 }
    for (const listener of listeners) listener()
  }
  const provider = (): AutomationRuleSource => {
    const source = registry.getSnapshot()
    if (source === undefined) throw new Error('no rule provider registered')
    return source
  }
  return { runtime, handle, scripted, lifetime, switchMember, registry, provider }
}

function mountDetail(source: AutomationRuleSource, ruleId?: string) {
  const shared = { onClose: vi.fn(), onChanged: vi.fn() }
  const view = render(<source.Detail ruleId={ruleId} {...shared} />)
  return { view, ...shared }
}

describe('automation rule provider browser plugin', () => {
  it('registers a rule provider and neither a main panel nor a sidebar entry, and removes it on dispose', async () => {
    const { runtime, handle, registry, provider } = await setup()
    expect(automationsInject).toEqual(['locale', 'remote.automationsPage', 'uiSpaceMemberAccess', 'scheduleAutomationRules'])
    expect(inject).not.toContain('scheduleAutomationRules')
    const mainKeys = runtime.slots.entries('main')
      .map(entry => entry.options !== undefined && 'key' in entry.options ? entry.options.key : undefined)
    const sidebarIds = runtime.slots.entries('sidebar.panellist')
      .map(entry => entry.options !== undefined && 'id' in entry.options ? entry.options.id : undefined)
    expect(mainKeys).not.toContain('automations')
    expect(sidebarIds).not.toContain('automations')
    const source = provider()
    expect(source.label()).toBe(en['rules.type'])
    expect(source.newLabel()).toBe(en['rules.new'])
    await handle.dispose()
    expect(registry.getSnapshot()).toBeUndefined()
  })

  it('keeps the other pages when the Automations page is not available', async () => {
    const { runtime, registry } = await setup({ registry: false })
    expect(registry.getSnapshot()).toBeUndefined()
    expect(runtime.slots.entries('sidebar.panellist').length).toBeGreaterThan(0)
  })

  it('renders the editor of one rule through the provider', async () => {
    const { scripted, provider } = await setup()
    scripted.list.mockResolvedValue(ok(list({ rules: [card()] })))
    mountDetail(provider(), 'rule-1')
    await screen.findByRole('heading', { level: 2, name: 'Stored' })
    expect(scripted.list).toHaveBeenCalledTimes(1)
  })

  it('clears the editor on access loss and loads again for the next verified member', async () => {
    const { scripted, lifetime, switchMember, provider } = await setup()
    mountDetail(provider())
    await screen.findByRole('heading', { level: 2, name: en.newRule })
    await act(async () => {
      lifetime.abort()
      switchMember(lifetime.signal)
    })
    await screen.findByText(en['error.unauthenticated'])
    expect(screen.queryByRole('heading', { level: 2, name: en.newRule })).toBeNull()
    await act(async () => { switchMember() })
    await act(async () => { switchMember(new AbortController().signal) })
    await screen.findByRole('heading', { level: 2, name: en.newRule })
    expect(scripted.list).toHaveBeenCalledTimes(2)
  })

  it('aborts an in-flight read on revocation and discards its late result', async () => {
    const { scripted, lifetime, switchMember, provider } = await setup()
    const old = Promise.withResolvers<Awaited<ReturnType<typeof scripted.list>>>()
    const fresh = Promise.withResolvers<Awaited<ReturnType<typeof scripted.list>>>()
    scripted.list.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    mountDetail(provider())
    const signal = scripted.list.mock.calls[0]?.[0]
    expect(signal?.aborted).toBe(false)
    lifetime.abort()
    expect(signal?.aborted).toBe(true)
    await act(async () => { switchMember(new AbortController().signal) })
    await act(async () => { old.resolve(await port().list()) })
    expect(screen.queryByRole('heading', { level: 2, name: en.newRule })).toBeNull()
    await act(async () => { fresh.resolve(await port().list()) })
    await screen.findByRole('heading', { level: 2, name: en.newRule })
  })

  it('cancels history and an in-flight mutation when a member loses access', async () => {
    const { scripted, lifetime, provider } = await setup()
    scripted.list.mockResolvedValueOnce(ok(list({ rules: [card()] })))
    const history = Promise.withResolvers<Awaited<ReturnType<typeof scripted.history>>>()
    const deletion = Promise.withResolvers<Awaited<ReturnType<typeof scripted.deleteRule>>>()
    scripted.history.mockReturnValueOnce(history.promise)
    scripted.deleteRule.mockReturnValueOnce(deletion.promise)
    mountDetail(provider(), 'rule-1')
    await confirmDeletion(await screen.findByRole('button', { name: en.remove }))
    const historySignal = scripted.history.mock.calls[0]?.[1]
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

  it('passes the page callbacks to the editor', async () => {
    const { scripted, provider } = await setup()
    scripted.list.mockResolvedValue(ok(list({ rules: [card()] })))
    const { onChanged, onClose } = mountDetail(provider(), 'rule-1')
    await confirmDeletion(await screen.findByRole('button', { name: en.remove }))
    await waitFor(() => { expect(onClose).toHaveBeenCalledTimes(1) })
    expect(onChanged).toHaveBeenCalledTimes(1)
  })
})
