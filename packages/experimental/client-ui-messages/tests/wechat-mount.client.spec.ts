// @vitest-environment jsdom
/** The page, its address, sidebar row and opener follow the owning fiber. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type {} from '@moonweaveai/orsus-experimental-client-ui-comms/client'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { registerWechat, WECHAT_PANEL } from '../src/client/wechat/mount.ts'
import { resolveLimits } from '../src/client/wechat/config.ts'
import { SidebarRow } from '../src/client/wechat/SidebarRow.tsx'
import { en } from '../src/client/wechat/locales.ts'
import { fakeAccount } from './wechat-fixture.client.tsx'

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/') })

it('registers the page, follows its address and withdraws everything', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SlotRegistry).await()
    ctx.provide('locale', new LocaleRuntime(ctx))
    const panel = createSnapshotStore<{ activePanelId: string | null }>({ activePanelId: null })
    const selectPanel = vi.fn((id: string | null) => { panel.set({ activePanelId: id }) })
    ctx.provide('layout', { panelInfo: panel, selectPanel } as never)
    ctx.provide('breadcrumbs', { register: () => () => {} } as never)
    const slots = ctx.get('slots') as SlotRegistry
    slots.register({ name: 'root', children: {
      'main': { kind: 'keyed', scope: 'root' }, 'messages.sidebar.footer': { kind: 'list', scope: 'root' },
    } } as never, () => null)
    window.history.replaceState(null, '', '#/wechat/friends')
    const fiber = ctx.plugin({
      inject: ['slots', 'locale', 'layout', 'breadcrumbs'],
      apply: (child: Context) => { registerWechat(child, fakeAccount().remote, resolveLimits({})) },
    })
    await fiber.await()
    expect(slots.entries('main').map(entry => entry.options.key)).toEqual(['wechat'])
    expect(slots.entries('messages.sidebar.footer')).toHaveLength(1)
    expect(selectPanel).toHaveBeenLastCalledWith(WECHAT_PANEL)
    selectPanel(null)
    expect(window.location.hash).toBe('')
    ;(ctx.get('uiWechat') as { open(): void }).open()
    expect(window.location.hash).toBe('#/wechat')
    await fiber.dispose()
    expect(slots.entries('main')).toHaveLength(0)
    expect(slots.entries('messages.sidebar.footer')).toHaveLength(0)
    expect(ctx.get('uiWechat')).toBeUndefined()
  } finally { await ctx.fiber.dispose() }
})

it('opens the page from the sidebar row and closes the drawer', () => {
  const open = vi.fn()
  const dismissDrawer = vi.fn()
  render(createElement(SidebarRow, { t: makeTranslate(en), open, dismissDrawer }))
  fireEvent.click(screen.getByRole('button', { name: en.sidebarRow }))
  expect(open).toHaveBeenCalled()
  expect(dismissDrawer).toHaveBeenCalled()
})
