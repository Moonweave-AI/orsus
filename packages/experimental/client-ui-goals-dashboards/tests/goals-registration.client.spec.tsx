// @vitest-environment jsdom
/** Browser registration of the Goals main panel and its sidebar entry. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { PANEL_ID, inject, registerGoals as apply } from '../src/goals/mount.ts'
import { IconGoalOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { en } from '../src/goals/locales.ts'
import { port } from './goals.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(authenticated = true) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  const access = { signal: authenticated ? new AbortController().signal : undefined, revision: 0 }
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => {} })
  runtime.remote.provideNamespaces({ goalsPage: scripted })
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

describe('Goals browser plugin', () => {
  it('waits for the mounted Remote namespace and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'remote.goalsPage', 'uiSpaceMemberAccess'])
    const main = runtime.slots.entries('main')
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({
      locale: 'goals',
      options: { key: PANEL_ID },
    })
    const sidebar = runtime.slots.entries('sidebar.panellist')
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]).toMatchObject({ component: IconGoalOutlineRegular })
    expect(sidebar[0]?.options).toMatchObject({ id: PANEL_ID, order: 10 })
    const entry = sidebar[0]
    const label = entry?.options !== undefined && 'label' in entry.options && typeof entry.options.label === 'function'
      ? (entry.options.label as () => string)()
      : undefined
    expect(label).toBe(en['panel'])
    expect(runtime.ctx.locale.bind('goals')('panel')).toBe(en['panel'])
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders the page through the main slot with the mounted port', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    expect(scripted.getTree).toHaveBeenCalledTimes(1)
  })

  it('keeps the panel closed until a Space member signs in', async () => {
    const { runtime } = await setup(false)
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByText(en['error.unauthenticated'])
    expect(slot.view.queryByRole('heading', { level: 1 })).toBeNull()
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<IconGoalOutlineRegular size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
