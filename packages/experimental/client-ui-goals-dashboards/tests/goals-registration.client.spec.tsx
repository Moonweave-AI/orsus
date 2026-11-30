// @vitest-environment jsdom
/** Browser registration of the Goals main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { IconGoalOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { WorkspaceState } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { PANEL_ID, inject, personName, registerGoals as apply } from '../src/goals/mount.ts'
import { en } from '../src/goals/locales.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

function fakeStore(state: WorkspaceState) {
  const listeners = new Set<() => void>()
  const store = {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    select: <T,>(pick: (value: WorkspaceState) => T) => ({
      getSnapshot: () => pick(state),
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }),
    load: vi.fn(async () => undefined),
    refetch: vi.fn(async () => undefined),
    act: vi.fn(async () => ({ ok: true as const, value: null, id: 'a', patches: [] })),
  }
  return { store, publish: (next: WorkspaceState) => { state = next; for (const listener of listeners) listener() } }
}

async function setup(authenticated = true, state: WorkspaceState = { link: 'live', kinds: {} }) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const fake = fakeStore(state)
  const access = { signal: authenticated ? new AbortController().signal : undefined, revision: 0 }
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => {} })
  runtime.ctx.provide('workspaceStore', fake.store as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, fake }
}

describe('Goals browser plugin', () => {
  it('registers the page and its sidebar entry and loads the goal kind', async () => {
    const { runtime, handle, fake } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'workspaceStore', 'uiSpaceMemberAccess'])
    expect(fake.store.load).toHaveBeenCalledWith('goal')
    const main = runtime.slots.entries('main')
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ locale: 'goals', options: { key: PANEL_ID } })
    const sidebar = runtime.slots.entries('sidebar.panellist')
    expect(sidebar[0]).toMatchObject({ component: IconGoalOutlineRegular })
    expect(sidebar[0]?.options).toMatchObject({ id: PANEL_ID, order: 10 })
    const options = sidebar[0]?.options
    const label = options !== undefined && 'label' in options && typeof options.label === 'function' ? options.label() : undefined
    expect(label).toBe(en.panel)
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders loading, then the goals the store publishes, and runs actions through the store', async () => {
    const { runtime, fake } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByLabelText(en.loading)
    const goal = {
      id: 'g1', rev: 1, title: 'Grow', owner: null, people: [], startsAt: 0, endsAt: Date.now() + 86_400_000, state: 'active', projects: [], krs: [], checkins: [],
    }
    fake.publish({ link: 'live', kinds: { goal: { status: 'ready', refreshing: false, items: [goal], byId: new Map() } } } as never)
    await slot.view.findByText('Grow')
    slot.view.getByText('Grow').click()
    ;(await slot.view.findByText(en.archive)).click()
    await vi.waitFor(() => { expect(fake.store.act).toHaveBeenCalledWith('archiveGoal', { id: 'g1' }) })
    fake.publish({ link: 'live', kinds: { goal: { status: 'error', refreshing: false, items: [], byId: new Map(), error: { code: 'x', message: 'm' } } } } as never)
    ;(await slot.view.findByText(en.retry)).click()
    expect(fake.store.refetch).toHaveBeenCalledWith('goal')
  })

  it('keeps the panel closed until a Space member signs in', async () => {
    const { runtime } = await setup(false)
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByText(en['error.unauthenticated'])
    expect(slot.view.queryByRole('heading', { level: 1 })).toBeNull()
  })

  it('shows a person by id until the people area names them', () => {
    expect(personName('ana')).toBe('ana')
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<IconGoalOutlineRegular size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
