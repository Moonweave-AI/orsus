// @vitest-environment jsdom
/** Diagram and linked-content previews load near the viewport and release their observers on removal. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { DiagramPreview } from '../src/client/SpaceDiagram.tsx'
import { SpaceLinkedContent } from '../src/client/SpaceLinkedContent.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function stubObserver() {
  const disconnect = vi.fn()
  let notify!: (entries: { isIntersecting: boolean }[]) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof notify) { notify = callback }
    observe = vi.fn()
    disconnect = disconnect
  })
  return { disconnect, notify: (visible: boolean) => { act(() => { notify([{ isIntersecting: visible }]) }) } }
}

const t = (key: keyof typeof en): string => en[key]

it('stops observing a diagram when it is removed and keeps an empty source blank', () => {
  const observer = stubObserver()
  const view = render(<DiagramPreview format="mermaid" source="" label="Flow" t={t} />)
  observer.notify(true)
  expect(view.container.querySelector('div')?.childElementCount).toBe(1)
  expect(observer.disconnect).not.toHaveBeenCalled()
  view.unmount()
  expect(observer.disconnect).toHaveBeenCalledOnce()
})

it('resolves linked content only once it is near the viewport and stops observing on removal', () => {
  const observer = stubObserver()
  const resolve = vi.fn(() => new Promise<never>(() => undefined))
  const block = { id: 'reference', type: 'linkedContent' as const, url: 'cantilune://missing', label: 'Source', display: 'reference' as const,
    width: 'third' as const }
  const view = render(<SpaceLinkedContent block={block} t={t} locked={false} resolveContentReference={resolve}
    onChange={() => undefined} />)
  expect(resolve).not.toHaveBeenCalled()
  observer.notify(true)
  view.unmount()
  expect(observer.disconnect).toHaveBeenCalledOnce()
})
