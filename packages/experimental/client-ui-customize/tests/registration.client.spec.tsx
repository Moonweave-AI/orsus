// @vitest-environment jsdom
/** Browser registration of the Customize and Settings panels, their sidebar entries, and the member gate. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import * as clientEntry from '../src/client/index.ts'
import { CustomizeIcon } from '../src/client/CustomizeIcon.tsx'
import { en } from '../src/client/locales.ts'
import { memberPage } from '../src/client/member-page.ts'

const runtimes: SlotTestRuntime[] = []
afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

const view = (items: readonly unknown[] = []) => ({ status: 'ready', refreshing: false, items, byId: new Map() })
const stableView = view()
const store = { view: () => stableView, getSnapshot: () => ({ link: 'live' }), subscribe: () => () => undefined, load: vi.fn(async () => undefined), refetch: vi.fn(async () => undefined), act: vi.fn() }

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const access = { signal: new AbortController().signal, revision: 0 }
  const registered: string[] = []
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => undefined })
  runtime.ctx.provide('breadcrumbs', { register: (id: string) => { registered.push(id); return () => undefined } } as never)
  runtime.ctx.provide('layout', {} as never)
  runtime.ctx.provide('workspaceStore', store as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({ 'main': { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' }, 'settings.section': { kind: 'list', scope: 'root' } })
  const handle = await runtime.mount(clientEntry)
  return { runtime, handle, registered, locale }
}

describe('Customize browser plugin', () => {
  it('registers the panel, sidebar entry, settings sections, loads the kinds, and removes them on dispose', async () => {
    const { runtime, handle, registered, locale } = await setup()
    expect(clientEntry.inject).toContain('workspaceStore')
    expect(runtime.slots.entries('main').map(entry => entry.options['key'])).toEqual([clientEntry.PANEL_ID])
    const items = runtime.slots.entries('sidebar.panellist')
    expect(items.map(entry => entry.component)).toEqual([CustomizeIcon])
    expect(registered).toEqual([clientEntry.PANEL_ID])
    const sections = runtime.slots.entries('settings.section').map((entry) => { const options = entry.options; return [options['id'], 'label' in options && typeof options.label === 'function' ? options.label() : undefined] })
    expect(sections).toEqual([['agents', en.agents], ['credentials', en.credentials]])
    expect(store.load).toHaveBeenCalledWith('plugin')
    expect(store.load).toHaveBeenCalledWith('credential')
    const labels = items.map((entry) => { const options = entry.options; return 'label' in options && typeof options.label === 'function' ? options.label() : undefined })
    expect(labels).toEqual([en.customize])
    const page = runtime.renderSlot('main', {}, { entryKey: clientEntry.PANEL_ID })
    await page.view.findByRole('region', { name: en.customize })
    for (const id of ['agents', 'credentials']) {
      const section = runtime.renderSlot('settings.section', { close: () => undefined }, { entryKey: id })
      await section.view.findByText(id === 'agents' ? en.perAgent : en.credentialReferences)
    }
    locale.setLocale('zh')
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
  })

  it('renders the sidebar glyph', () => {
    render(<CustomizeIcon size={16} />)
    expect(document.querySelectorAll('svg')).toHaveLength(1)
  })
})

describe('memberPage', () => {
  const page = () => <p>page</p>
  const access = (state: { signal?: AbortSignal; revision: number }) => ({ getSnapshot: () => state, subscribe: () => () => undefined })
  it('shows the sign-in notice until a member is verified, then mounts the page', () => {
    const Gate = memberPage(access({ revision: 0 }) as never, page, () => en['error.unauthenticated'])
    render(<Gate />)
    expect(screen.getByRole('status').textContent).toBe(en['error.unauthenticated'])
    cleanup()
    const aborted = new AbortController()
    aborted.abort()
    const Closed = memberPage(access({ signal: aborted.signal, revision: 1 }) as never, page, () => 'sign in')
    render(<Closed />)
    expect(screen.getByRole('status').textContent).toBe('sign in')
    cleanup()
    const Open = memberPage(access({ signal: new AbortController().signal, revision: 2 }) as never, page, () => 'sign in')
    render(<Open />)
    expect(screen.getByText('page')).toBeTruthy()
  })
})
