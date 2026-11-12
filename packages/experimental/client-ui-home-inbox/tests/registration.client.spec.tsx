// @vitest-environment jsdom
/** Browser registration of the Home main panel and its sidebar entry. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { apply, inject } from '../src/client/index.ts'
import { Home } from '../src/home/Home.tsx'
import { HomeIcon } from '../src/home/HomeIcon.tsx'
import { en } from '../src/home/locales.ts'
import { PANEL_ID } from '../src/home/mount.ts'
import { port } from './support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  runtime.remote.provideNamespaces({ home: scripted })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, scripted }
}

describe('home browser plugin', () => {
  it('waits for the mounted Remote namespace and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'remote.home'])
    expect(runtime.slots.entries('main')).toHaveLength(1)
    expect(runtime.slots.entries('main')[0]).toMatchObject({ component: Home, locale: 'home' })
    expect(runtime.slots.entries('main')[0]?.options).toMatchObject({ key: PANEL_ID })
    const [entry] = runtime.slots.entries('sidebar.panellist')
    expect(entry).toMatchObject({ component: HomeIcon })
    expect(entry?.options).toMatchObject({ id: PANEL_ID, order: 5 })
    const label = entry?.options !== undefined && 'label' in entry.options && typeof entry.options.label === 'function'
      ? entry.options.label as () => string
      : undefined
    expect(label?.()).toBe(en['panel'])
    expect(runtime.ctx.locale.bind('home')('panel')).toBe(en['panel'])
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders the Home page through the main slot with the mounted port', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    expect(scripted.getToday).toHaveBeenCalledTimes(1)
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<HomeIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
