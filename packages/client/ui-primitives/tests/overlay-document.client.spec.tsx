// @vitest-environment jsdom
/** Overlays opened under a second window's document are drawn in that document. */
import { useRef } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HoverCard, ImageLightbox, Menu, MenuSurface, Modal, OverlayDocumentProvider, Tooltip,
} from '@moonweaveai/orsus-client-ui-primitives'
import { isDomElement, isDomNode, isHtmlElement, windowOf } from '../src/overlay-document.ts'
import { Popover } from '../src/kit/shared/Popover.tsx'

afterEach(() => { cleanup(); vi.useRealTimers(); document.body.replaceChildren() })
beforeEach(() => { vi.useFakeTimers() })

/** The document of a second window, which has its own element classes. */
function secondDocument(): Document {
  return document.body.appendChild(document.createElement('iframe')).contentDocument!
}

/** A second document with its content rendered into its body, as a tool window draws a tab. */
function renderThere(node: ReactNode) {
  const target = secondDocument()
  function Host(): ReactNode {
    return createPortal(<OverlayDocumentProvider value={target}>{node}</OverlayDocumentProvider>, target.body)
  }
  render(<Host />)
  return target
}

/** React derives enter events from the bubbling `over` events of the document that holds the element. */
function hover(element: Element, type: 'mouseover' | 'pointerover') {
  act(() => { element.dispatchEvent(new (element.ownerDocument.defaultView!.MouseEvent)(type, { bubbles: true })) })
  act(() => { vi.advanceTimersByTime(1000) })
}

function PopoverHost(): ReactNode {
  const anchor = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={anchor} type="button">anchor</button>
    <Popover anchor={anchor} open onClose={() => {}} label="popover">popover body</Popover>
  </>
}

describe('overlay document', () => {
  it('draws a tooltip in the second document', () => {
    const target = renderThere(<Tooltip label="tip text" portal delayMs={0}><button type="button">tip anchor</button></Tooltip>)
    hover(target.querySelector('button')!, 'mouseover')
    expect(target.body.textContent).toContain('tip text')
    expect(document.body.textContent).not.toContain('tip text')
  })

  it('draws a hover card in the second document', () => {
    const target = renderThere(<HoverCard anchor={<span>row</span>} content={<div>card body</div>} openDelayMs={0} />)
    hover(target.querySelector('span')!, 'pointerover')
    expect(target.body.textContent).toContain('card body')
    expect(document.body.textContent).not.toContain('card body')
  })

  it.each([
    ['a portaled menu', <Menu open portal anchor={<button type="button">menu</button>} items={[{ id: 'a', label: 'menu row' }]} onClose={() => {}} />, 'menu row'],
    ['a modal', <Modal open title="modal title" closeLabel="close" onClose={() => {}}>modal body</Modal>, 'modal body'],
    ['a popover', <PopoverHost />, 'popover body'],
  ] as const)('draws %s in the second document', (_name, node, text) => {
    const target = renderThere(node)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(target.body.textContent).toContain(text)
    expect(document.body.textContent).not.toContain(text)
  })

  it('places a menu surface backing in the second document', () => {
    const target = renderThere(<MenuSurface>surface body</MenuSurface>)
    expect(target.querySelector('[data-menu-backing]')).not.toBeNull()
    expect(document.querySelector('[data-menu-backing]')).toBeNull()
  })

  it('draws the image lightbox in the second document', () => {
    const target = renderThere(<ImageLightbox src="blob:original" alt="image" labels={{ dialog: 'Image', close: 'Close image' }} onClose={() => {}} />)
    expect(target.querySelector('img')).not.toBeNull()
    expect(document.querySelector('img')).toBeNull()
  })

  it('closes a modal whose document has no window without restoring focus there', () => {
    const target = document.implementation.createHTMLDocument('closed')
    const view = render(<OverlayDocumentProvider value={target}>
      <Modal open title="modal title" closeLabel="close" onClose={() => {}}>modal body</Modal>
    </OverlayDocumentProvider>)
    expect(target.body.textContent).toContain('modal body')
    expect(() => { view.unmount() }).not.toThrow()
    expect(target.body.hasAttribute('data-orsus-automatic-focus')).toBe(false)
  })

  it('reads elements of another document by their members', () => {
    const target = secondDocument()
    const element = target.createElement('div')
    expect(isDomNode(element)).toBe(true)
    expect(isDomElement(element)).toBe(true)
    expect(isHtmlElement(element)).toBe(true)
    expect(isDomElement(target.createTextNode('x'))).toBe(false)
    expect(isHtmlElement(null)).toBe(false)
    expect(windowOf(element)).toBe(target.defaultView)
    expect(windowOf(document.implementation.createHTMLDocument().body)).toBe(window)
  })
})
