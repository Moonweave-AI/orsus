// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import { SessionLogDownloadOverlay, type SessionLogDownloadOverlayProps } from '../src/client/Dialog.tsx'
import { SessionLogDownloadHeaderAction, SessionLogDownloadMenuItems } from '../src/client/HeaderAction.tsx'
import { apply, inject } from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'
import type { SessionLogDownloadHeaderInjected, SessionLogDownloadMenuItemInjected } from '../src/client/HeaderAction.tsx'
import type { SessionLogDownloadOverlayInjected } from '../src/client/Dialog.tsx'

const SID = 'session-export-apply' as SessionId

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function declare(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: {
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
      'sidebar.workspaces': { kind: 'single', scope: 'root' },
    },
  } as never, () => null)
}

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  const declaration = declare(slots)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, slots, declaration, fiber }
}

describe('session-log-download browser plugin', () => {
  it('follows feedback plugin availability and opens the selected Session form', async () => {
    const b = await bench()
    const entry = b.slots.entries('conversation.session.header.utilities')[0]!
    const injected = (entry.inject as unknown as () => SessionLogDownloadHeaderInjected)()
    expect(injected.hooks.feedbackAvailable.getSnapshot()).toBe(false)
    injected.openFeedback(SID)

    const openSession = vi.fn()
    const feedback = b.ctx.plugin((ctx) => { ctx.provide('feedbackUi', { openSession }) })
    await feedback.await()
    await vi.waitFor(() => { expect(injected.hooks.feedbackAvailable.getSnapshot()).toBe(true) })
    injected.openFeedback(SID)
    expect(openSession).toHaveBeenCalledWith(SID)

    await feedback.dispose()
    await vi.waitFor(() => { expect(injected.hooks.feedbackAvailable.getSnapshot()).toBe(false) })
    expect(b.slots.entries('conversation.session.header.utilities')).toHaveLength(1)
    await b.fiber.dispose()
  })

  it('provides one controller and removes its Header contribution on disposal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
    const b = await bench()
    expect(inject).toEqual(['slots', 'locale'])
    expect(b.ctx.sessionLogDownload).toBeDefined()
    expect(b.slots.entries('conversation.session.header.actions')).toHaveLength(0)
    const entry = b.slots.entries('conversation.session.header.utilities')[0]
    expect(entry?.component).toBe(SessionLogDownloadHeaderAction)
    expect(entry?.options).toMatchObject({ id: 'session-log-download' })
    const injected = (entry?.inject as unknown as () => import('../src/client/Dialog.tsx').SessionLogDownloadDialogInjected)()
    await injected.request(SID)
    expect(b.ctx.sessionLogDownload.store.getSnapshot().bySession[SID]?.status).toBe('error')
    injected.dismiss(SID)
    expect(b.ctx.sessionLogDownload.store.getSnapshot().bySession[SID]?.open).toBe(false)

    await b.fiber.dispose()
    expect(b.slots.entries('conversation.session.header.utilities')).toHaveLength(0)
  })

  it('downloads only for an export execution acknowledged by this browser client', async () => {
    const fetcher = vi.fn(async () => new Response('', { status: 500 }))
    vi.stubGlobal('fetch', fetcher)
    const first = await bench()
    const second = await bench()

    first.ctx.emit('command/executed', SID, 'plan', { kind: 'success' })
    expect(fetcher).not.toHaveBeenCalled()
    first.ctx.emit('command/executed', SID, 'export', { kind: 'error', text: 'bad path' })
    expect(fetcher).not.toHaveBeenCalled()
    first.ctx.emit('command/executed', SID, 'export', { kind: 'success' })
    await vi.waitFor(() => {
      expect(fetcher).toHaveBeenCalledOnce()
      expect(first.ctx.sessionLogDownload.store.getSnapshot().bySession[SID]?.status).toBe('error')
    })
    expect(second.ctx.sessionLogDownload.store.getSnapshot().bySession[SID]).toBeUndefined()

    await first.fiber.dispose()
    await second.fiber.dispose()
  })

  it('re-registers after the declaring Header slot collapses and returns', async () => {
    const b = await bench()
    b.declaration()
    expect(b.slots.entries('conversation.session.header.utilities')).toHaveLength(0)
    const redeclare = declare(b.slots)
    await Promise.resolve()
    expect(b.slots.entries('conversation.session.header.utilities')[0]?.component).toBe(SessionLogDownloadHeaderAction)
    redeclare()
    await b.fiber.dispose()
  })

  it('merges into the Session row menu when the Workspace browser declares it and restores standalone mode on unload', async () => {
    const b = await bench()
    const headerEntry = b.slots.entries('conversation.session.header.utilities')[0]!
    const headerInjected = (headerEntry.inject as never as () => SessionLogDownloadHeaderInjected)()
    expect(headerInjected.hooks.mergedInMenu.getSnapshot()).toBe(false)

    const disposeMenuSlot = b.slots.register({
      name: 'sidebar.workspaces',
      children: {
        'sidebar.workspaces.session.menu.item': { kind: 'list', scope: 'root' },
      },
    } as never, () => null)

    await vi.waitFor(() => {
      expect(headerInjected.hooks.mergedInMenu.getSnapshot()).toBe(true)
    })
    const menuEntry = b.slots.entries('sidebar.workspaces.session.menu.item')[0]
    expect(menuEntry?.component).toBe(SessionLogDownloadMenuItems)
    const menuInjected = (menuEntry?.inject as never as () => SessionLogDownloadMenuItemInjected)()
    expect(menuInjected.hooks.feedbackAvailable.getSnapshot()).toBe(false)

    disposeMenuSlot()
    await vi.waitFor(() => {
      expect(headerInjected.hooks.mergedInMenu.getSnapshot()).toBe(false)
    })
    await b.fiber.dispose()
  })

  it('mounts the export dialog in shell.overlay for inactive Sessions and suppresses header duplication', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
    const b = await bench()
    const headerEntry = b.slots.entries('conversation.session.header.utilities')[0]!
    const headerInjected = (headerEntry.inject as never as () => SessionLogDownloadHeaderInjected)()
    expect(headerInjected.hooks.overlayMounted.getSnapshot()).toBe(false)

    const disposeOverlaySlot = b.slots.register({
      name: 'sidebar.workspaces',
      children: { 'shell.overlay': { kind: 'list', scope: 'root' } },
    } as never, () => null)

    await vi.waitFor(() => {
      expect(headerInjected.hooks.overlayMounted.getSnapshot()).toBe(true)
    })
    const overlayEntry = b.slots.entries('shell.overlay')[0]
    expect(overlayEntry?.component).toBe(SessionLogDownloadOverlay)
    const overlayInjected = (overlayEntry?.inject as never as () => SessionLogDownloadOverlayInjected)()

    const store = overlayInjected.hooks.sessionLogDownload
    const useSessionLogDownload = <T,>(selector: (state: ReturnType<typeof store.getSnapshot>) => T): T =>
      useSyncExternalStore(listener => store.subscribe(listener), () => selector(store.getSnapshot()))
    const view = render(
      <SessionLogDownloadOverlay {...({
        useSessionLogDownload,
        dismiss: overlayInjected.dismiss,
        t: (key: keyof typeof en) => en[key],
      } as SessionLogDownloadOverlayProps)} />,
    )

    const otherSession = 'inactive-session-2' as SessionId
    await act(async () => { await b.ctx.sessionLogDownload.download(otherSession) })
    expect(await view.findByRole('dialog', { name: en['dialog.errorTitle'] })).toBeTruthy()
    fireEvent.click(view.getAllByRole('button', { name: en['dialog.close'] })[0]!)
    expect(b.ctx.sessionLogDownload.store.getSnapshot().bySession[otherSession]?.open).toBe(false)

    disposeOverlaySlot()
    await vi.waitFor(() => {
      expect(headerInjected.hooks.overlayMounted.getSnapshot()).toBe(false)
    })
    await b.fiber.dispose()
  })
})
