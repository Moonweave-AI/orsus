// @vitest-environment jsdom
/** Sheet placement, dismissal and focus. */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SummarySheet } from '../src/client/SummarySheet.tsx'

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

function mount() {
  const anchor = { current: document.body.appendChild(document.createElement('button')) }
  const close = vi.fn()
  const sheet = (view: string, label: string, sessionId = 's1') => (
    <SummarySheet anchor={anchor} id="sheet" title="Summary" view={view} sessionId={sessionId} size="summary" close={close}>
      <button type="button" key={view}>{label}</button>
    </SummarySheet>
  )
  const rendered = render(sheet('summary', 'row'))
  const element = document.getElementById('sheet')!
  return {
    anchor, close, element,
    show: (view: string) => { rendered.rerender(sheet(view, view)) },
    switchSession: (sessionId: string) => { rendered.rerender(sheet('summary', 'row', sessionId)) },
  }
}

describe('SummarySheet', () => {
  it('keeps its place as the Conversation is resized and leaves other keys and handled Escape alone', () => {
    let width = window.innerWidth
    const body = document.body.appendChild(document.createElement('div'))
    body.setAttribute('data-conversation-content', '')
    body.setAttribute('data-conversation-region', 'chat')
    body.getBoundingClientRect = () => new DOMRect(0, 50, width, 500)
    const observed: Element[] = []
    let resized = (): void => undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized = callback }
      observe(element: Element): void { observed.push(element) }
      disconnect(): void { observed.length = 0 }
    })
    const { close, element } = mount()
    expect(observed).toEqual([body])
    width -= 200
    resized()
    expect(element.style.right).toBe('208px')
    fireEvent.keyDown(document, { key: 'Enter' })
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    const handled = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    handled.preventDefault()
    document.dispatchEvent(handled)
    fireEvent.keyDown(element, { key: 'Tab' })
    expect(close).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('places itself on window resizes where element resizes cannot be observed', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const { element } = mount()
    element.style.top = ''
    fireEvent(window, new Event('resize'))
    expect(element.style.top).not.toBe('')
    cleanup()
    vi.unstubAllGlobals()
  })

  it('draws nothing to place without the button that opens it', () => {
    const close = vi.fn()
    render(<SummarySheet anchor={{ current: null }} id="alone" title="Summary" view="summary" sessionId="s1" size="summary"
      close={close}>rows</SummarySheet>)
    expect(document.getElementById('alone')!.style.top).toBe('')
    fireEvent.pointerDown(document.body)
    expect(close).not.toHaveBeenCalled()
  })

  it('takes focus, and returns it to the button on Escape', () => {
    const { anchor, close, element } = mount()
    expect(document.activeElement).toBe(element)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(anchor.current)
  })

  it('follows the Conversation of the Session in view', () => {
    const conversation = (right: number): HTMLElement => {
      const body = document.body.appendChild(document.createElement('div'))
      body.setAttribute('data-conversation-content', '')
      body.setAttribute('data-conversation-region', 'chat')
      body.getBoundingClientRect = () => new DOMRect(0, 50, right, 500)
      return body
    }
    const first = conversation(window.innerWidth)
    const { element, switchSession } = mount()
    expect(element.style.right).toBe('8px')
    first.remove()
    conversation(window.innerWidth - 100)
    switchSession('s2')
    expect(element.style.right).toBe('108px')
  })

  it('keeps focus inside when opening a page removes the pressed row', () => {
    const { element, show } = mount()
    element.querySelector('button')!.focus()
    show('plan')
    expect(document.activeElement).toBe(element)
  })

  it('closes on a press outside, but not on the button or inside a dialog opened above it', () => {
    const { anchor, close } = mount()
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('aria-modal', 'true')
    fireEvent.pointerDown(anchor.current)
    fireEvent.pointerDown(dialog)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    fireEvent.pointerDown(document.body)
    expect(close).toHaveBeenCalledTimes(1)
  })
})
