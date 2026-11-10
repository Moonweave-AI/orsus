// @vitest-environment jsdom
/** Saved-view dispatch through the production slot renderer. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime, makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { SpaceViewOwnerProps } from '@moonweaveai/dsh-client-ui-space/client'
import { apply as nodeApply } from '../src/index.ts'
import { apply, inject } from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'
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
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({ 'space.database.view': { kind: 'single', scope: 'root' } })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle }
}

describe('ViewInstallNotice', () => {
  it('says the view is unavailable and points to the Plugins page', () => {
    render(<ViewInstallNotice t={makeTranslate(en)} />)
    expect(screen.getByRole('status').textContent).toBe(`${en['notice.title']}${en['notice.body']}`)
    expect(screen.getByRole('status').textContent).toContain('Plugins page')
  })

  it('uses the Chinese dictionary', () => {
    render(<ViewInstallNotice t={makeTranslate(zh)} />)
    expect(screen.getByRole('status').textContent).toBe('此视图不可用请在“插件”页面安装或启用能显示此视图的插件。已保存的视图保持不变。')
  })
})

describe('Space views browser plugin', () => {
  it('dispatches the selected view to the renderer keyed by its kind and falls back to the notice', async () => {
    const { runtime } = await setup()
    const seen: SpaceViewOwnerProps[] = []
    const dispose = runtime.slots.register({ name: 'space.view', key: 'gantt' }, (props: SpaceViewOwnerProps) => {
      seen.push(props)
      return <p>{`gantt:${props.view.name}`}</p>
    })
    const gantt = owner('gantt')
    const slot = runtime.renderSlot('space.database.view', gantt)
    expect(slot.view.getByText('gantt:Plan')).toBeTruthy()
    expect(seen.at(-1)).toMatchObject({ view: gantt.view, rows: [], values: [], properties: [], onOpen: gantt.onOpen })
    slot.update(owner('mind-map'))
    expect(slot.view.getByRole('status').textContent).toBe(`${en['notice.title']}${en['notice.body']}`)
    dispose()
    slot.update(gantt)
    expect(slot.view.getByRole('status')).toBeTruthy()
  })

  it('forwards saved activity filters to the database page’s activity renderer', async () => {
    const { runtime } = await setup()
    const saved = owner('activity')
    const config = { actions: ['write-page'], actors: { kind: 'agents' } }
    const renderActivity = vi.fn(() => <p>Authorized activity</p>)
    const slot = runtime.renderSlot('space.database.view', { ...saved, view: { ...saved.view, config }, renderActivity })
    expect(slot.view.getByText('Authorized activity')).toBeTruthy()
    expect(renderActivity).toHaveBeenCalledWith(config)
  })

  it('registers one disposable occupant and its dictionary', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual(['slots', 'locale'])
    const entries = () => runtime.slots.entries('space.database.view')
    expect(entries()).toHaveLength(1)
    expect(entries()[0]).toMatchObject({ component: SpaceViewHost, locale: 'space-views' })
    expect(runtime.ctx.locale.bind('space-views')('notice.title')).toBe(en['notice.title'])
    await handle.dispose()
    expect(entries()).toHaveLength(0)
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
