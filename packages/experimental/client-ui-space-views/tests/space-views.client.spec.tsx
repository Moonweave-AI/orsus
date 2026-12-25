// @vitest-environment jsdom
/** Saved-view dispatch through the production slot renderer. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SpaceViewOwnerProps } from '@moonweaveai/orsus-client-ui-space/client'
import { registerViews as apply, inject } from '../src/client/views.ts'
import { en, zh } from '../src/client/locales.ts'
import { api } from '../../../client/ui-space/tests/space-api.ts'
import { SpaceViewHost } from '../src/client/SpaceViewHost.tsx'
import { ViewInstallNotice } from '../src/client/ViewInstallNotice.tsx'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

function owner(kind: string): SpaceViewOwnerProps {
  return {
    view: {
      id: 'view-1', spaceId: 's', databasePageId: 'd', name: 'Plan', kind, config: null,
      titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
      filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
    },
    properties: [], rows: [], values: [], onOpen: () => {},
  }
}

async function setup() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  const access = { signal: undefined, revision: 0 }
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => {} })
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({ 'space.database.view': { kind: 'single', scope: 'root' } })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle }
}

describe('ViewInstallNotice', () => {
  it('says the view is unavailable and points to the Plugins page', () => {
    render(<ViewInstallNotice t={makeTranslate(en)} />)
    expect(screen.getByRole('status').textContent).toBe(`${en['notice.title']}${en['notice.body']}${en['notice.open']}`)
    expect(screen.getByRole('status').textContent).toContain('Plugins page')
  })

  it('opens the Plugins page from its button', () => {
    render(<ViewInstallNotice t={makeTranslate(en)} />)
    fireEvent.click(screen.getByRole('button', { name: en['notice.open'] }))
    expect(window.location.hash).toBe('#/plugins')
    window.location.hash = ''
  })

  it('uses the Chinese dictionary', () => {
    render(<ViewInstallNotice t={makeTranslate(zh)} />)
    expect(screen.getByRole('status').textContent).toBe('此视图不可用请在“插件”页面安装或启用能显示此视图的插件。已保存的视图保持不变。打开“插件”页面')
  })
})

describe('Space views browser plugin', () => {
  it('dispatches the selected view to the renderer keyed by its kind and falls back to the notice', async () => {
    const { runtime } = await setup()
    const seen: SpaceViewOwnerProps[] = []
    const dispose = runtime.slots.register({ name: 'space.view', key: 'plugin-kind' }, (props: SpaceViewOwnerProps) => {
      seen.push(props)
      return <p>{`plugin:${props.view.name}`}</p>
    })
    const plugin = owner('plugin-kind')
    const slot = runtime.renderSlot('space.database.view', plugin)
    expect(slot.view.getByText('plugin:Plan')).toBeTruthy()
    expect(seen.at(-1)).toMatchObject({ view: plugin.view, rows: [], values: [], properties: [], onOpen: plugin.onOpen })
    slot.update(owner('mind-map'))
    expect(slot.view.getByRole('status').textContent).toBe(`${en['notice.title']}${en['notice.body']}${en['notice.open']}`)
    dispose()
    slot.update(plugin)
    expect(slot.view.getByRole('status')).toBeTruthy()
  })

  it('reopens persisted nondefault activity filters through the registered timeline slot', async () => {
    const { runtime } = await setup()
    const host = await api()
    try {
      const space = await host.space.createSpace('Activity slots')
      const { page } = await host.space.createPage({ spaceId: space.id, title: 'Database', kind: 'organization',
        bodyKind: 'prose', mediaType: 'text/plain' })
      const { view: table } = await host.space.defineDatabase(page.id, [{ name: 'Status', type: 'status' }], 'owner')
      const saved = await host.space.saveView({ ...table, name: 'Activity', kind: 'activity',
        config: { actions: [], actors: { kind: 'all' } } }, undefined, 'owner')
      const config = { actions: ['write-page'], actors: { kind: 'agents' } }
      await host.space.saveView({ ...saved, config }, saved.id, 'owner')
      const reopened = host.space.snapshot(space.id, 'owner').views.find(view => view.id === saved.id)!
      const timeline = vi.fn((_props: PropsRuntime<'space.activity.timeline'>) => <p>Authorized activity</p>)
      runtime.slots.register({ name: 'space.activity.timeline' }, timeline)
      const activity = { spaceId: space.id, actorId: 'owner', members: [], actorKinds: { 'former-agent': 'agent' } as const, avatars: {},
        onRetry: vi.fn(), saveFilters: vi.fn() }
      const selected = { ...owner('activity'), view: reopened, activity }
      const slot = runtime.renderSlot('space.database.view', { ...owner('table'), view: table })
      slot.update(selected)
      expect(slot.view.getByText('Authorized activity')).toBeTruthy()
      const timelineProps = timeline.mock.calls[0]?.[0]
      expect(timelineProps).toMatchObject({ filters: config, viewId: saved.id, openPage: selected.onOpen })
      expect(JSON.stringify(timelineProps?.actorKinds)).toBe('{"former-agent":"agent"}')
    } finally {
      await host.dispose()
    }
  })

  it('registers one disposable occupant and its dictionary', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale', 'uiSpaceMemberAccess'])
    const entries = () => runtime.slots.entries('space.database.view')
    expect(entries()).toHaveLength(1)
    expect(entries()[0]).toMatchObject({ component: SpaceViewHost, locale: 'space-views' })
    expect(runtime.ctx.locale.bind('space-views')('notice.title')).toBe(en['notice.title'])
    await handle.dispose()
    expect(entries()).toHaveLength(0)
  })

  it('keeps browser registration on slots and locale', () => {
    expect(inject).toEqual(['slots', 'locale', 'uiSpaceMemberAccess'])
  })
})
