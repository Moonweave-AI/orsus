// @vitest-environment jsdom
/** A long conversation draws only the messages near the window, and keeps what the reader acts on. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { MessagesPage, type MessagesPageProps } from '../src/messages/MessagesPage.tsx'
import { ThreadBody, type ThreadBodyProps } from '../src/messages/Thread.tsx'
import { createDirectory } from '../src/messages/model.ts'
import { en } from '../src/messages/locales.ts'
import type { Outbox } from '../src/messages/outbox.tsx'
import type { GroupEntity, MessageEntity } from '../src/messages/entities.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const t = makeTranslate(en)
const NOW = 1_700_000_000_000
const dir = createDirectory([
  { id: EntityId('me'), rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
  { id: EntityId('a1'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false },
])
const group = {
  id: EntityId('g1'), rev: 1, kind: 'group', name: 'Launch', members: ['me', 'a1'], lead: 'a1', left: [], trashed: false,
  readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false, by: 'me',
} as unknown as GroupEntity
const thread: readonly MessageEntity[] = Array.from({ length: 5000 }, (_, i) => ({
  id: EntityId(`m${i}`), rev: 1, conv: 'g1', from: i % 2 === 0 ? 'a1' : 'me', at: NOW + i, text: `Text ${i}`, rx: {},
  edited: false, deleted: false, card: false,
}) as MessageEntity)

function body(patch: Partial<ThreadBodyProps> = {}): ThreadBodyProps {
  const messages = patch.messages ?? thread
  return {
    t, dir, self: 'me', group, messages, all: messages, editing: undefined, needing: [], onOpenNeed: vi.fn(),
    onReact: vi.fn(), onPin: vi.fn(), onEdit: vi.fn(), onQuote: vi.fn(), onSaveEdit: vi.fn(), onCancelEdit: vi.fn(), onDelete: vi.fn(),
    onRestore: vi.fn(), onThread: vi.fn(), ...patch,
  }
}

const drawn = (): string[] => [...document.querySelectorAll('[data-mid]')].map(element => element.getAttribute('data-mid') as string)
const rowOf = (id: string) => document.querySelector(`[data-window-row="${id}"]`)

describe('long conversation', () => {
  it('draws the newest messages of 5,000 and as many nodes as for 200', () => {
    const { container, rerender } = render(<ThreadBody {...body()} />)
    const shortPage = container.getElementsByTagName('*').length
    expect(drawn().at(-1)).toBe('m4999')
    expect(drawn().length).toBeLessThan(40)
    // A link to the first message makes all 5,000 part of the thread; they stay so afterwards.
    rerender(<ThreadBody {...body({ highlightedMessageId: 'm0' })} />)
    rerender(<ThreadBody {...body()} />)
    expect(screen.queryByText(en.loadEarlier)).toBeNull()
    expect(drawn().at(-1)).toBe('m4999')
    expect(drawn().length).toBeLessThan(40)
    expect(container.getElementsByTagName('*').length).toBeLessThan(shortPage + 200)
    const last = rowOf('m4999') as Element
    expect(last.getAttribute('aria-setsize')).toBe('5000')
    expect(last.getAttribute('aria-posinset')).toBe('5000')
    expect(last.getAttribute('role')).toBe('article')
  })

  it('brings a linked old message into view and draws it', () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    try {
      render(<ThreadBody {...body({ highlightedMessageId: 'm10' })} />)
      expect(document.querySelector('[data-mid="m10"]')?.getAttribute('data-highlighted')).toBe('true')
      expect(scroll).toHaveBeenCalledWith({ block: 'center' })
      expect(drawn().length).toBeLessThan(80)
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })

  it('keeps the focused row, its neighbours and the rows of a text selection drawn while the window moves', () => {
    const top = { value: 0 }
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      // Only the list has a layout: it starts `top` pixels above the window.
      return (this.firstElementChild?.getAttribute('aria-hidden') === 'true' || this.querySelector(':scope > [data-window-row]') !== null)
        ? new DOMRect(0, -top.value, 800, 15_000)
        : new DOMRect()
    })
    render(<ThreadBody {...body({ messages: thread.slice(-80) })} />)
    top.value = 5000
    act(() => { fireEvent.scroll(document) })
    const near = drawn()
    const focused = near.at(-3) as string
    act(() => { (document.querySelector(`[data-mid="${focused}"]`) as HTMLElement).focus() })
    const from = (rowOf(near.at(-8) as string) as Element).querySelector('p') as Element
    const to = (rowOf(near.at(-5) as string) as Element).querySelector('p') as Element
    act(() => {
      const range = document.createRange()
      range.setStart(from.firstChild as Node, 0)
      range.setEnd(to.firstChild as Node, 4)
      document.getSelection()?.removeAllRanges()
      document.getSelection()?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    })
    top.value = 1000
    act(() => { fireEvent.scroll(document) })
    const now = drawn()
    expect(now).toContain(focused)
    for (const id of near.slice(-8, -4)) expect(now).toContain(id)
    // The rows between the window and the kept ones are not drawn.
    expect(now.length).toBeLessThan(55)
    act(() => {
      document.getSelection()?.selectAllChildren(document.body)
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(drawn().length).toBe(80)
    document.getSelection()?.removeAllRanges()
  })

  it('keeps the message being edited drawn', () => {
    const { rerender } = render(<ThreadBody {...body()} />)
    rerender(<ThreadBody {...body({ editing: 'm4801' })} />)
    expect(rowOf('m4801')).not.toBeNull()
  })

  it('leaves the text in view where it was when older messages load above it', () => {
    const scroller = () => document.querySelector('[data-thread-scroll]') as HTMLElement
    const rows = () => [...document.querySelectorAll<HTMLElement>('[data-window-row]')]
    // A layout of 100px rows in a 600px scroller, read back from the spacers and rows of the list.
    const place = (element: Element): { top: number; height: number } => {
      const list = element.parentElement as HTMLElement
      let top = -scroller().scrollTop
      for (const child of list.children) {
        const height = child.hasAttribute('data-window-row') ? 100 : Number.parseFloat((child as HTMLElement).style.height)
        if (child === element) return { top, height }
        top += height
      }
      return { top, height: 0 }
    }
    const listHeight = () => rows()[0] === undefined ? 0 : place(rows()[0]?.parentElement?.lastElementChild as Element)
    let scrollTop = 0
    render(<ThreadBody {...body()} />)
    const element = scroller()
    element.style.overflowY = 'auto'
    Object.defineProperty(element, 'clientHeight', { configurable: true, value: 600 })
    Object.defineProperty(element, 'scrollHeight', {
      configurable: true,
      get: () => { const last = listHeight(); return last === 0 ? 0 : last.top + last.height + scrollTop },
    })
    Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = value } })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-window-row') ? 100 : 0
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === element) return new DOMRect(0, 0, 800, 600)
      if (this.hasAttribute('data-window-row')) { const at = place(this); return new DOMRect(0, at.top, 800, at.height) }
      if (this.querySelector(':scope > [data-window-row]') !== null) {
        const last = listHeight()
        return new DOMRect(0, -scrollTop, 800, last === 0 ? 0 : last.top + last.height + scrollTop)
      }
      return new DOMRect()
    })
    // The list opens at its end; then the reader scrolls up to the first of the shown messages.
    act(() => { fireEvent.scroll(element) })
    scrollTop = 0
    act(() => { fireEvent.scroll(element) })
    act(() => { fireEvent.scroll(element) })
    const firstInView = () => rows().find(row => row.getBoundingClientRect().bottom > 0) as HTMLElement
    const id = firstInView().dataset['windowRow'] as string
    const at = firstInView().getBoundingClientRect().top
    fireEvent.click(screen.getByRole('button', { name: en.loadEarlier }))
    expect(rowOf(id)?.getBoundingClientRect().top).toBeCloseTo(at)
    expect(scrollTop).toBeGreaterThan(10_000)
  })

  it('shows the reader what they just sent', () => {
    const outbox = (items: number): Outbox => ({
      items: Array.from({ length: items }, (_, i) => ({
        id: i, requestId: `r${i}`, message: { conv: 'g1', scope: '', body: 'mine', attached: [] }, known: new Set<string>(),
        since: NOW, post: vi.fn(async () => undefined), restore: vi.fn(),
      })),
      add: vi.fn(), retry: vi.fn(), remove: vi.fn(),
    })
    const { rerender } = render(<ThreadBody {...body({ outbox: outbox(0) })} />)
    const element = document.querySelector('[data-thread-scroll]') as HTMLElement
    let scrollTop = 0
    Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 9000 })
    Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = value } })
    rerender(<ThreadBody {...body({ outbox: outbox(1) })} />)
    expect(screen.getByText('mine')).toBeTruthy()
    expect(scrollTop).toBe(9000)
  })
})

describe('long conversation on the page', () => {
  const view = <T extends { readonly id: string }>(items: readonly T[]) => {
    const state = { status: 'ready', refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) }
    return (select: (value: typeof state) => unknown) => select(state)
  }
  const page = (onFocusChannel: MessagesPageProps['onFocusChannel']) => (
    <MessagesPage t={t} self="me" useGroups={view([group]) as never} useMessages={view(thread.slice(-500)) as never}
      usePeople={view([]) as never} useAllowances={select => select([])} useInbox={view([]) as never}
      act={vi.fn(async () => ({ ok: true as const, value: null }))} reload={vi.fn()} onFocusChannel={onFocusChannel} />
  )

  it('jumps to a linked message that was not drawn, and straight back to the newest one', () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    try {
      let focus: ((id: string, options?: { messageId?: string }) => void) | undefined
      render(page((listener) => { focus = listener; return () => undefined }))
      expect(document.querySelector('[data-mid="m4600"]')).toBeNull()
      act(() => { focus?.('g1', { messageId: 'm4600' }) })
      expect(document.querySelector('[data-mid="m4600"]')?.getAttribute('data-highlighted')).toBe('true')
      expect(scroll).toHaveBeenCalledWith({ block: 'center' })

      const element = document.querySelector('[data-thread-scroll]') as HTMLElement
      let scrollTop = 200
      const smooth = vi.fn()
      element.scrollTo = smooth
      Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 40_000 })
      Object.defineProperty(element, 'clientHeight', { configurable: true, value: 600 })
      Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = value } })
      act(() => { fireEvent.scroll(element) })
      fireEvent.click(screen.getByRole('button', { name: en.scrollToLatest }))
      expect(scrollTop).toBe(40_000)
      expect(smooth).not.toHaveBeenCalled()
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })
})
