// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { SessionLogDownloadController } from '../src/client/controller.ts'
import { SessionLogDownloadHeaderAction, SessionLogDownloadMenuItems } from '../src/client/HeaderAction.tsx'
import type { SessionLogDownloadHeaderProps, SessionLogDownloadMenuItemsProps } from '../src/client/HeaderAction.tsx'
import { en } from '../src/client/locales.ts'

const SID = 'session-export-header' as SessionId

function bindSnapshot<State>(store: ObservableSnapshot<State>) {
  return function useSnapshot<T>(selector: (state: State) => T): T {
    return useSyncExternalStore(
      listener => store.subscribe(listener),
      () => selector(store.getSnapshot()),
    )
  }
}

function bench(feedbackAvailable = false, merged = false, overlay = false) {
  const controller = new SessionLogDownloadController(async () => new Response('zip'), vi.fn())
  const request = vi.fn((sessionId: SessionId) => controller.download(sessionId))
  const dismiss = vi.fn((sessionId: SessionId) => { controller.dismiss(sessionId) })
  const openFeedback = vi.fn()
  const feedback = createSnapshotStore(feedbackAvailable)
  const mergedInMenu = createSnapshotStore(merged)
  const overlayMounted = createSnapshotStore(overlay)
  const useSessionLogDownload = bindSnapshot(controller.store)
  const props = {
    sessionId: SID,
    useSessionLogDownload,
    useFeedbackAvailable: bindSnapshot(feedback),
    useMergedInMenu: bindSnapshot(mergedInMenu),
    useOverlayMounted: bindSnapshot(overlayMounted),
    openFeedback,
    request,
    dismiss,
    t: (key: keyof typeof en): string => en[key],
  } as SessionLogDownloadHeaderProps
  const view = render(<SessionLogDownloadHeaderAction {...props} />)
  return { controller, request, openFeedback, feedback, mergedInMenu, view }
}

afterEach(cleanup)

describe('Session export Header action', () => {
  it('opens Session feedback and closes the menu without starting a download', () => {
    const b = bench(true)
    fireEvent.click(b.view.getByRole('button', { name: 'More actions' }))
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Feedback' }))
    expect(b.openFeedback).toHaveBeenCalledWith(SID)
    expect(b.request).not.toHaveBeenCalled()
    expect(b.view.queryByRole('menu')).toBeNull()
  })

  it('keeps export available without the feedback plugin', () => {
    const b = bench()
    fireEvent.click(b.view.getByRole('button', { name: 'More actions' }))
    expect(b.view.queryByRole('menuitem', { name: 'Feedback' })).toBeNull()
    expect(b.view.getByRole('menuitem', { name: 'Download session log' })).toBeTruthy()
  })

  it('updates the open menu when feedback becomes available, unloads, and reloads', () => {
    const b = bench()
    fireEvent.click(b.view.getByRole('button', { name: 'More actions' }))
    expect(b.view.queryByRole('menuitem', { name: 'Feedback' })).toBeNull()

    act(() => { b.feedback.set(true) })
    expect(b.view.getByRole('menuitem', { name: 'Feedback' })).toBeTruthy()
    act(() => { b.feedback.set(false) })
    expect(b.view.queryByRole('menuitem', { name: 'Feedback' })).toBeNull()
    expect(b.view.getByRole('menuitem', { name: 'Download session log' })).toBeTruthy()

    act(() => { b.feedback.set(true) })
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Feedback' }))
    expect(b.openFeedback).toHaveBeenCalledWith(SID)
    expect(b.request).not.toHaveBeenCalled()
    expect(b.view.queryByRole('menu')).toBeNull()
  })

  it('opens the more-actions menu and downloads through the shared controller', async () => {
    const b = bench()
    const button = b.view.getByRole('button', { name: 'More actions' })
    expect(button.querySelector('svg')).not.toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Download session log' }))
    await waitFor(() => { expect(b.request).toHaveBeenCalledWith(SID) })
    expect(b.view.queryByRole('menuitem', { name: 'Download session log' })).toBeNull()
    expect(await b.view.findByRole('dialog', { name: 'Session download started' })).toBeTruthy()
  })

  it('closes the menu on Escape without downloading', () => {
    const b = bench()
    fireEvent.click(b.view.getByRole('button', { name: 'More actions' }))
    expect(b.view.getByRole('menuitem', { name: 'Download session log' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(b.view.queryByRole('menuitem', { name: 'Download session log' })).toBeNull()
    expect(b.request).not.toHaveBeenCalled()
  })

  it('leaves the dialog to the application-wide overlay while that is mounted', async () => {
    const own = bench(false, true)
    await act(async () => { await own.controller.download(SID) })
    expect(own.view.getByRole('dialog')).toBeTruthy()
    own.view.unmount()
    const shared = bench(false, true, true)
    await act(async () => { await shared.controller.download(SID) })
    expect(shared.view.queryByRole('dialog')).toBeNull()
  })

  it('disables the download row while either entry path downloads this Session', async () => {
    const b = bench(true)
    let release!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { release = resolve })
    const controller = new SessionLogDownloadController(() => pending, vi.fn())
    const useSessionLogDownload = bindSnapshot(controller.store)
    b.view.rerender(<SessionLogDownloadHeaderAction {...({
      sessionId: SID,
      useSessionLogDownload,
      useFeedbackAvailable: bindSnapshot(b.feedback),
      useMergedInMenu: bindSnapshot(b.mergedInMenu),
      useOverlayMounted: bindSnapshot(createSnapshotStore(false)),
      openFeedback: b.openFeedback,
      request: (sessionId: SessionId) => controller.download(sessionId),
      dismiss: (sessionId: SessionId) => { controller.dismiss(sessionId) },
      t: (key: keyof typeof en): string => en[key],
    } as SessionLogDownloadHeaderProps)} />)

    const download = controller.download(SID)
    const button = b.view.getByRole('button', { name: 'More actions' })
    await waitFor(() => { expect(button.getAttribute('aria-busy')).toBe('true') })
    fireEvent.click(button)
    const item = b.view.getByRole('menuitem', { name: 'Download session log' })
    expect((item as HTMLButtonElement).disabled).toBe(true)
    expect((b.view.getByRole('menuitem', { name: 'Feedback' }) as HTMLButtonElement).disabled).toBe(false)
    release(new Response('zip'))
    await download
    await waitFor(() => { expect(button.getAttribute('aria-busy')).toBe('false') })
    expect((item as HTMLButtonElement).disabled).toBe(false)
  })

  it('omits the standalone trigger while merged into the consolidated menu, keeping the dialog active', async () => {
    const b = bench(true, true)
    expect(b.view.queryByRole('button', { name: 'More actions' })).toBeNull()
    await b.controller.download(SID)
    expect(await b.view.findByRole('dialog', { name: 'Session download started' })).toBeTruthy()
  })

  it('renders consolidated menu items that dismiss the host menu and invoke export or feedback', () => {
    const controller = new SessionLogDownloadController(async () => new Response('zip'), vi.fn())
    const request = vi.fn((sessionId: SessionId) => controller.download(sessionId))
    const openFeedback = vi.fn()
    const setMenuOpen = vi.fn()
    const feedback = createSnapshotStore(true)
    const props = {
      sessionId: SID,
      displayTitle: 'Session',
      useMenuOpenState: () => [true, setMenuOpen] as const,
      useSessionLogDownload: bindSnapshot(controller.store),
      useFeedbackAvailable: bindSnapshot(feedback),
      request,
      openFeedback,
      t: (key: keyof typeof en): string => en[key],
    } as SessionLogDownloadMenuItemsProps
    const view = render(<SessionLogDownloadMenuItems {...props} />)
    fireEvent.click(view.getByRole('menuitem', { name: 'Download session log' }))
    expect(setMenuOpen).toHaveBeenCalledWith(false)
    expect(request).toHaveBeenCalledWith(SID)
    fireEvent.click(view.getByRole('menuitem', { name: 'Feedback' }))
    expect(setMenuOpen).toHaveBeenCalledTimes(2)
    expect(openFeedback).toHaveBeenCalledWith(SID)
  })
})
