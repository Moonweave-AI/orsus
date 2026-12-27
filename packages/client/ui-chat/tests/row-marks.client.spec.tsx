// @vitest-environment jsdom
/** Rows and their column carry the attributes that spacing rules select, in every state of a row. */
import { act, cleanup, render } from '@testing-library/react'
import { useRef, type ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { useRowMarks } from '../src/client/chat/row-marks.ts'

afterEach(cleanup)

const settle = (): Promise<void> => act(() => new Promise<void>((resolve) => { setTimeout(resolve) }))

function Row({ id, turnRow = false, children }: { id: string; turnRow?: boolean; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useRowMarks(ref, turnRow)
  return <div ref={ref} data-testid={id}><div data-slot="conversation.chat.node">{children}</div></div>
}

const header = (named: boolean, toggle: boolean) => (
  <div>
    <div data-chat-turn-header=""><div data-slot="conversation.chat.assistant.identity">{named ? <b>Ada</b> : null}</div></div>
    {toggle ? <button type="button" data-turn-process="1">worked</button> : null}
  </div>
)

describe('useRowMarks', () => {
  it('marks a row whose renderer drew nothing and follows content that appears or leaves later', async () => {
    const view = render(<Row id="row" />)
    const row = view.getByTestId('row')
    expect(row.hasAttribute('data-chat-node-empty')).toBe(true)
    const drawn = document.createElement('p')
    row.firstElementChild?.append(drawn)
    await settle()
    expect(row.hasAttribute('data-chat-node-empty')).toBe(false)
    drawn.remove()
    await settle()
    expect(row.hasAttribute('data-chat-node-empty')).toBe(true)
    expect(row.hasAttribute('data-chat-turn-silent')).toBe(false)
  })

  it('marks Turn rows by naming and folding, and the column while any row names an agent', async () => {
    const column = (a: ReactNode, b: ReactNode) => <div data-chat-column="" data-testid="column">{a}{b}</div>
    const view = render(column(<Row id="a" turnRow key="a">{header(false, false)}</Row>, null))
    const node = view.getByTestId('column')
    expect(view.getByTestId('a').hasAttribute('data-chat-turn-silent')).toBe(true)
    expect(node.hasAttribute('data-chat-named')).toBe(false)
    view.rerender(column(<Row id="a" turnRow key="a">{header(false, true)}</Row>, null))
    await settle()
    expect(view.getByTestId('a').hasAttribute('data-chat-turn-silent')).toBe(false)
    expect(node.hasAttribute('data-chat-named')).toBe(false)
    view.rerender(column(
      <Row id="a" turnRow key="a">{header(true, false)}</Row>,
      <Row id="b" turnRow key="b">{header(true, true)}</Row>,
    ))
    await settle()
    expect(view.getByTestId('a').hasAttribute('data-chat-turn-silent')).toBe(false)
    expect(node.hasAttribute('data-chat-named')).toBe(true)
    view.rerender(column(null, <Row id="b" turnRow key="b">{header(true, true)}</Row>))
    expect(node.hasAttribute('data-chat-named')).toBe(true)
    view.rerender(column(null, null))
    expect(node.hasAttribute('data-chat-named')).toBe(false)
  })

  it('reads a name that the identity slot fills after the row rendered, and works outside a column', async () => {
    const view = render(<Row id="lone" turnRow>{header(false, false)}</Row>)
    const row = view.getByTestId('lone')
    expect(row.hasAttribute('data-chat-turn-silent')).toBe(true)
    row.querySelector('[data-slot="conversation.chat.assistant.identity"]')?.append(document.createElement('b'))
    await settle()
    expect(row.hasAttribute('data-chat-turn-silent')).toBe(false)
  })
})
