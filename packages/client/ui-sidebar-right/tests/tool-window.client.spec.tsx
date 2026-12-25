// @vitest-environment jsdom
/** Sidebar tabs shown in a second window: opening, styling, closing, and the panel's notices. */
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestNextFrame } from '@moonweaveai/orsus-client-store'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import { openToolWindow, TOOL_WINDOW_NAME, useToolWindows } from '../src/client/shell/tool-window.ts'
import { BlockedNotice, DetachedNotice, TabContainer } from '../src/client/shell/ToolWindow.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.head.replaceChildren()
  document.documentElement.removeAttribute('data-theme')
})

/** A second window with its own document; closing it fires `pagehide` as a browser does. */
function fakeWindow() {
  const events = new EventTarget()
  const frames = new Map<number, FrameRequestCallback>()
  let nextFrameId = 1
  const child = {
    closed: false,
    opener: window as Window | null,
    document: document.implementation.createHTMLDocument(),
    addEventListener: events.addEventListener.bind(events),
    requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => {
      const id = nextFrameId++
      frames.set(id, callback)
      return id
    }),
    cancelAnimationFrame: vi.fn((id: number) => { frames.delete(id) }),
    flushFrames: () => {
      const pending = [...frames.entries()]
      frames.clear()
      for (const [, callback] of pending) callback(16)
    },
    close: vi.fn(() => { child.closed = true; events.dispatchEvent(new Event('pagehide')) }),
  }
  return child
}

const stubOpen = (...windows: readonly (ReturnType<typeof fakeWindow> | null)[]) => {
  const open = vi.spyOn(window, 'open')
  for (const child of windows) open.mockReturnValueOnce(child as Window | null)
  return open
}

const t = ((key: keyof typeof en) => en[key]) as Parameters<typeof DetachedNotice>[0]['t']
const A = 'a' as TabId

describe('openToolWindow', () => {
  it('reports a blocked window', () => {
    stubOpen(null)
    const closed = vi.fn()
    expect(openToolWindow(closed)).toBeUndefined()
    expect(closed).not.toHaveBeenCalled()
  })

  it('opens a named blank window without an opener and copies styles and theme attributes', async () => {
    const child = fakeWindow()
    const open = stubOpen(child)
    const style = document.head.appendChild(document.createElement('style'))
    style.textContent = '.a{}'
    const link = document.head.appendChild(document.createElement('link'))
    link.rel = 'stylesheet'
    link.href = 'theme.css'
    document.documentElement.setAttribute('data-theme', 'dark')
    openToolWindow(() => {})
    expect(open.mock.calls[0]![0]).toBe('about:blank')
    expect(open.mock.calls[0]![1]!.startsWith(TOOL_WINDOW_NAME)).toBe(true)
    expect(child.opener).toBeNull()
    expect(child.document.head.querySelector('style')!.textContent).toBe('.a{}')
    expect(child.document.head.querySelector('link')!.getAttribute('href')).toBe(link.href)
    expect(child.document.documentElement.getAttribute('data-theme')).toBe('dark')
    document.documentElement.setAttribute('data-theme', 'light')
    style.textContent = '.b{}'
    await act(async () => { await Promise.resolve() })
    expect(child.document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(child.document.head.querySelector('style')!.textContent).toBe('.b{}')
    style.remove()
    document.documentElement.removeAttribute('data-theme')
    await act(async () => { await Promise.resolve() })
    expect(child.document.head.querySelector('style')).toBeNull()
    expect(child.document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('refuses a dropped file so it cannot replace the window', () => {
    const child = fakeWindow()
    stubOpen(child)
    openToolWindow(() => {})
    for (const type of ['dragover', 'drop']) {
      const event = new Event(type, { bubbles: true, cancelable: true })
      child.document.body.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    }
  })

  it('closes with the application page and reports closing once', () => {
    const child = fakeWindow()
    stubOpen(child)
    const closed = vi.fn()
    openToolWindow(closed)
    window.dispatchEvent(new Event('pagehide'))
    expect(child.close).toHaveBeenCalledOnce()
    expect(closed).toHaveBeenCalledOnce()
  })

  it('registers the window for animation frames and removes it on close', () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1)
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {})
    const child = fakeWindow()
    stubOpen(child)
    const handle = openToolWindow(() => {})
    expect(handle).toBeDefined()

    const first = vi.fn()
    requestNextFrame(first)
    expect(child.requestAnimationFrame).toHaveBeenCalledTimes(1)
    child.flushFrames()
    expect(first).toHaveBeenCalledOnce()

    handle!.close()
    const second = vi.fn()
    const cancel = requestNextFrame(second)
    expect(child.requestAnimationFrame).toHaveBeenCalledTimes(1)
    child.flushFrames()
    expect(second).not.toHaveBeenCalled()
    cancel()
  })
})

describe('a window that reloads', () => {
  it('closes instead of staying blank', () => {
    const events = new EventTarget()
    const child = { ...fakeWindow(), addEventListener: events.addEventListener.bind(events) }
    stubOpen(child)
    const closed = vi.fn()
    openToolWindow(closed)
    events.dispatchEvent(new Event('pagehide'))
    expect(child.close).toHaveBeenCalledOnce()
    expect(closed).toHaveBeenCalledOnce()
  })
})

describe('useToolWindows', () => {
  const initialProps: { tabs: Record<string, unknown> } = { tabs: { [A]: {} } }
  const mount = () => renderHook(({ tabs }) => useToolWindows(tabs), { initialProps })

  it('closes a window when its tab closes', () => {
    const child = fakeWindow()
    stubOpen(child)
    const hook = mount()
    act(() => { hook.result.current.detach(A) })
    expect(hook.result.current.windows.has(A)).toBe(true)
    hook.rerender({ tabs: {} })
    expect(child.close).toHaveBeenCalled()
    expect(hook.result.current.windows.size).toBe(0)
  })

  it('returns a tab to the panel, and closes remaining windows with the surface', () => {
    const first = fakeWindow()
    const second = fakeWindow()
    stubOpen(first, second)
    const hook = mount()
    act(() => { hook.result.current.detach(A) })
    act(() => { hook.result.current.attach(A) })
    expect(first.close).toHaveBeenCalled()
    expect(hook.result.current.windows.size).toBe(0)
    act(() => { hook.result.current.detach(A) })
    hook.unmount()
    expect(second.close).toHaveBeenCalled()
  })

  it('keeps one window per tab and separate windows for two tabs', () => {
    const first = fakeWindow()
    const second = fakeWindow()
    const open = stubOpen(first, second)
    const hook = renderHook(() => useToolWindows({ [A]: {}, b: {} }))
    act(() => { hook.result.current.detach(A) })
    act(() => { hook.result.current.detach(A) })
    act(() => { hook.result.current.detach('b' as TabId) })
    expect(open).toHaveBeenCalledTimes(2)
    expect(hook.result.current.windows.size).toBe(2)
    act(() => { first.close() })
    expect([...hook.result.current.windows.keys()]).toEqual(['b'])
    expect(second.close).not.toHaveBeenCalled()
  })

  it('records a blocked tab until the notice is dismissed', () => {
    stubOpen(null)
    const hook = mount()
    act(() => { hook.result.current.detach(A) })
    expect(hook.result.current.blocked).toBe(A)
    act(() => { hook.result.current.dismissBlocked() })
    expect(hook.result.current.blocked).toBeUndefined()
  })
})

describe('window content and notices', () => {
  it('moves one mounted body into the window and back, keeping its state and events', () => {
    const target = document.implementation.createHTMLDocument()
    function Body() {
      const [count, setCount] = useState(0)
      return <button type="button" data-count onClick={() => { setCount(count + 1) }}>{count}</button>
    }
    const tab = (where: Document | undefined) => <TabContainer target={where} title="Terminal"><Body /></TabContainer>
    const view = render(tab(undefined))
    const button = view.container.querySelector<HTMLButtonElement>('[data-count]')!
    fireEvent.click(button)
    view.rerender(tab(target))
    expect(target.title).toBe('Terminal · Orsus')
    expect(target.querySelector('[data-sidebar-right-window] [data-count]')).toBe(button)
    expect(view.container.querySelector('[data-count]')).toBeNull()
    act(() => { button.click() })
    expect(button.textContent).toBe('2')
    view.rerender(tab(undefined))
    expect(target.querySelector('[data-sidebar-right-window]')).toBeNull()
    expect(view.container.querySelector('[data-count]')).toBe(button)
    fireEvent.click(button)
    expect(button.textContent).toBe('3')
  })

  it('offers the return command', () => {
    const onReturn = vi.fn()
    const view = render(<DetachedNotice t={t} onReturn={onReturn} />)
    expect(view.container.textContent).toContain(en['window.detached'])
    fireEvent.click(view.getByRole('button'))
    expect(onReturn).toHaveBeenCalledOnce()
  })

  it('alerts a blocked window and dismisses it', () => {
    const onDismiss = vi.fn()
    const view = render(<BlockedNotice t={t} onDismiss={onDismiss} />)
    expect(view.getByRole('alert').textContent).toContain(en['window.blocked'])
    fireEvent.click(view.getByRole('button', { name: en['window.dismiss'] }))
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})
