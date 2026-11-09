// @vitest-environment jsdom

import { Context } from '@moonweaveai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotRegistry } from '@moonweaveai/dsh-client-ui-renderer/client'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { apply as nodeApply } from '../src/index.ts'
import { apply, inject } from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'
import { SpaceViewHost, type SpaceViewHostProps } from '../src/client/SpaceViewHost.tsx'
import { ViewInstallNotice } from '../src/client/ViewInstallNotice.tsx'

afterEach(() => { cleanup() })

const view = {
  id: 'view-1', spaceId: 's', databasePageId: 'd', name: 'Plan', kind: 'gantt', config: null,
  titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar' as const, chartPropertyId: null,
  filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
}

function hostProps(kind: string, renderSlot: unknown): SpaceViewHostProps {
  return {
    view: { ...view, kind }, properties: [], rows: [], values: [], onOpen: () => {}, renderSlot, t: makeTranslate(en),
  } as unknown as SpaceViewHostProps
}

describe('ViewInstallNotice', () => {
  it('names the providing package of a delivered kind', () => {
    render(<ViewInstallNotice kind="gantt" t={makeTranslate(en)} />)
    expect(screen.getByRole('status').textContent).toContain('This view cannot be shown')
    expect(screen.getByRole('status').textContent).toContain('"gantt" come from @moonweaveai/dsh-experimental-client-ui-space-views')
    expect(screen.getByRole('status').textContent).toContain('Plugins page')
  })

  it('says no installed plugin shows an unknown kind, in Chinese too', () => {
    render(<ViewInstallNotice kind="mind-map" t={makeTranslate(zh)} />)
    expect(screen.getByRole('status').textContent).toBe('无法显示此视图没有已安装的插件能显示“mind-map”视图。请在“插件”页面安装或启用能显示它的插件。已保存的视图配置保持不变')
  })
})

describe('SpaceViewHost', () => {
  it('dispatches to the renderer registered for the view kind and falls back to the notice', () => {
    const renderSlot = vi.fn((_slot: string, _owner: unknown, options: { fallback: React.ReactNode }) => options.fallback)
    const props = hostProps('mind-map', renderSlot)
    render(<>{SpaceViewHost(props)}</>)
    expect(renderSlot).toHaveBeenCalledWith('space.view',
      { view: props.view, properties: [], rows: [], values: [], onOpen: props.onOpen },
      expect.objectContaining({ entryKey: 'mind-map' }))
    expect(screen.getByRole('status').textContent).toContain('"mind-map"')
  })
})

describe('Space views browser plugin', () => {
  it('registers one disposable occupant and its dictionary', async () => {
    const ctx = new Context()
    ctx.provide('locale', new LocaleRuntime(ctx))
    await ctx.plugin(SlotRegistry).await()
    const root = ctx.slots.register({
      name: 'root',
      children: { 'space.database.view': { kind: 'single', scope: 'root' } },
    } as never, () => null)
    expect(inject).toEqual(['slots', 'locale'])
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const entries = () => ctx.slots.entries('space.database.view')
    expect(entries()).toHaveLength(1)
    expect(entries()[0]).toMatchObject({ component: SpaceViewHost, locale: 'space-views' })
    expect(ctx.locale.bind('space-views')('notice.title')).toBe('This view cannot be shown')
    await fiber.dispose()
    expect(entries()).toHaveLength(0)
    root()
    await ctx.fiber.dispose()
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
