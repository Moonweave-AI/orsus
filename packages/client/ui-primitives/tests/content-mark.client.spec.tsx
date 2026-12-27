// @vitest-environment jsdom
/** The content mark answers like `:has()` and follows later changes of the element's own content. */
import { act, cleanup, render } from '@testing-library/react'
import { useRef, type ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { useContentMark, useContentMarks, watchContent, type ContentMark, type ContentWatch } from '../src/content-mark.ts'

afterEach(cleanup)

const settle = (): Promise<void> => act(() => new Promise<void>((resolve) => { setTimeout(resolve) }))

function Marked({ selector, watch, children, shown = true }: {
  selector: string
  watch?: ContentWatch
  children?: ReactNode
  shown?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useContentMark(ref, 'data-marked', selector, watch)
  return shown ? <div ref={ref} data-testid="box">{children}</div> : null
}

describe('useContentMark', () => {
  it('marks while a slot anchor holds content, including content that arrives without a render of the owner', async () => {
    const view = render(<Marked selector=":scope > [data-slot] > *"><div data-slot="s" /></Marked>)
    const box = view.getByTestId('box')
    expect(box.hasAttribute('data-marked')).toBe(false)
    const item = document.createElement('i')
    box.firstElementChild?.append(item)
    await settle()
    expect(box.hasAttribute('data-marked')).toBe(true)
    item.remove()
    await settle()
    expect(box.hasAttribute('data-marked')).toBe(false)
  })

  it('counts text for an :empty question and follows a replaced anchor', async () => {
    const view = render(<Marked selector=":scope > [data-slot]:empty"><div data-slot="s" key="a" /></Marked>)
    const box = view.getByTestId('box')
    expect(box.hasAttribute('data-marked')).toBe(true)
    box.firstElementChild?.append('text')
    await settle()
    expect(box.hasAttribute('data-marked')).toBe(false)
    view.rerender(<Marked selector=":scope > [data-slot]:empty"><div data-slot="s" key="b" /></Marked>)
    const next = view.getByTestId('box')
    await settle()
    expect(next.hasAttribute('data-marked')).toBe(true)
    next.firstElementChild?.append('more')
    await settle()
    expect(next.hasAttribute('data-marked')).toBe(false)
  })

  it('follows deep content and attributes when asked, and does nothing while the element is absent', async () => {
    const watch: ContentWatch = { subtree: true, attributeFilter: ['data-state'] }
    const view = render(<Marked selector="[data-state='error']" watch={watch} shown={false} />)
    view.rerender(<Marked selector="[data-state='error']" watch={watch}><p><span data-testid="deep" data-state="ok" /></p></Marked>)
    const box = view.getByTestId('box')
    expect(box.hasAttribute('data-marked')).toBe(false)
    view.getByTestId('deep').setAttribute('data-state', 'error')
    await settle()
    expect(box.hasAttribute('data-marked')).toBe(true)
  })

  it('stops reading after disposal', async () => {
    const element = document.createElement('div')
    let reads = 0
    const dispose = watchContent(element, () => { reads += 1 })
    dispose()
    element.append(document.createElement('b'))
    await settle()
    expect(reads).toBe(1)
  })
})

const MARKS: readonly ContentMark[] = [
  { target: '[data-slot]', parent: true, attribute: 'data-host' },
  { target: '[data-slot] > div', has: '[role="switch"]', attribute: 'data-switch' },
]

function Page({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useContentMarks(ref, MARKS, ['role'])
  return <div ref={ref}>{children}</div>
}

describe('useContentMarks', () => {
  it('marks what other components draw below the root and follows attribute changes', async () => {
    const view = render(<Page><section data-testid="host"><div data-slot="item"><div data-testid="row"><i data-testid="control" /></div></div></section></Page>)
    expect(view.getByTestId('host').hasAttribute('data-host')).toBe(true)
    expect(view.getByTestId('row').hasAttribute('data-switch')).toBe(false)
    view.getByTestId('control').setAttribute('role', 'switch')
    await settle()
    expect(view.getByTestId('row').hasAttribute('data-switch')).toBe(true)
    view.getByTestId('control').remove()
    await settle()
    expect(view.getByTestId('row').hasAttribute('data-switch')).toBe(false)
  })
})
