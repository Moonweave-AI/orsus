// @vitest-environment jsdom
/** What an approval will run: the whole call on every surface that approves, and no Approve where it is not shown. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Home } from '../src/home/Home.tsx'
import { en as homeEn } from '../src/home/locales.ts'
import { en } from '../src/inbox/locales.ts'
import { argumentText, revealHidden } from '../src/inbox/tool-call-text.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxRow } from '../src/inbox/types.ts'
import { GENERATED_AT, ok, port, view } from './support.client.ts'
import { InboxPeekUnderTest, InboxUnderTest, VIEWER, disposeInboxOwners } from './support-inbox.client.ts'

afterEach(() => {
  cleanup()
  disposeInboxOwners()
})

const t = makeTranslate(en)
const LONG = `{"command":"echo ${'a'.repeat(20_000)} END-OF-COMMAND"}`

function row(patch: Partial<InboxRow> = {}): InboxRow {
  return {
    id: 'a1', kind: 'approval', title: 'Approve shell', body: 'Body', section: 'important', storedSection: 'approval', read: false,
    state: 'open', from: 'Analyst', fromAgent: true, createdAt: GENERATED_AT - 1000, basis: {},
    toolCall: { toolName: 'shell', pluginId: 'dsh-shell', arguments: LONG }, ...patch,
  }
}

function inboxPort(items: readonly InboxRow[]): InboxPort {
  return {
    list: vi.fn(() => Promise.resolve(ok({ generatedAt: GENERATED_AT, viewer: VIEWER, items, truncated: false }))),
    decide: vi.fn(() => Promise.resolve(ok({ settled: [], failed: [] }))),
  }
}

const argumentBlock = (): HTMLElement => document.querySelector('pre')!

describe('tool call text', () => {
  it('names every disguising character and keeps the rest in order', () => {
    const text = 'a‮b⁦​\r\u0007 ㅤ \u{E0041}️\t\n é中'
    const segments = revealHidden(text)
    expect(segments.flatMap(segment => segment.kind === 'hidden' ? [segment.code] : [])).toEqual([
      'U+202E', 'U+2066', 'U+200B', 'U+000D', 'U+0007', 'U+00A0', 'U+3164', 'U+2028', 'U+E0041', 'U+FE0F',
    ])
    expect(segments.flatMap(segment => segment.kind === 'text' ? [segment.text] : []).join('')).toBe('ab\t\n é中')
  })

  it('indents valid JSON without rewriting any token', () => {
    const stored = '{"id":12345678901234567890,"a":"{x, y: [1]} \\" \\\\","a":[],"b":{},"c":[1.50,null]}'
    expect(argumentText(stored)).toEqual({ valid: true, text: [
      '{', '  "id": 12345678901234567890,', '  "a": "{x, y: [1]} \\" \\\\",', '  "a": [],', '  "b": {},', '  "c": [',
      '    1.50,', '    null', '  ]', '}',
    ].join('\n') })
  })

  it('returns text that is not JSON unchanged', () => {
    expect(argumentText('rm -rf {')).toEqual({ valid: false, text: 'rm -rf {' })
  })
})

describe('Inbox detail', () => {
  for (const [surface, component] of [['list detail', InboxUnderTest], ['side peek', InboxPeekUnderTest]] as const) {
    it(`shows the plugin, tool, and whole arguments before Approve in the ${surface}`, async () => {
      const source = inboxPort([row()])
      render(createElement(component as typeof InboxPeekUnderTest, {
        port: source, t, id: 'a1' as never, renamePeek: () => {},
        ...(component === InboxUnderTest ? { takeInitialItem: () => 'a1' } : {}),
      }))
      const heading = await screen.findByRole('heading', { name: en['toolCall.title'] })
      expect(screen.getByText('dsh-shell')).toBeTruthy()
      expect(screen.getByText('shell')).toBeTruthy()
      expect(argumentBlock().textContent).toContain(`${'a'.repeat(20_000)} END-OF-COMMAND`)
      const approve = screen.getByRole('button', { name: en['action.approve'] })
      expect(heading.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })
  }

  it('renders markup and links as text and marks bidirectional overrides', async () => {
    const stored = JSON.stringify({ command: '<img src=x onerror=alert(1)> [x](https://example.test) ‮gnp.exe' })
    render(createElement(InboxPeekUnderTest, {
      port: inboxPort([row({ toolCall: { toolName: 'shell', arguments: stored } })]), t, id: 'a1' as never, renamePeek: () => {},
    }))
    await screen.findByText(en['toolCall.pluginMissing'])
    expect(argumentBlock().textContent).toContain('<img src=x onerror=alert(1)> [x](https://example.test) U+202Egnp.exe')
    expect(argumentBlock().textContent).not.toContain('‮')
    expect(argumentBlock().querySelector('img, a')).toBeNull()
    expect(argumentBlock().querySelector('mark')?.textContent).toBe('U+202E')
  })

  it('says plainly when the arguments are missing', async () => {
    render(createElement(InboxPeekUnderTest, {
      port: inboxPort([row({ toolCall: { toolName: 'shell' } })]), t, id: 'a1' as never, renamePeek: () => {},
    }))
    expect(await screen.findByText(en['toolCall.argumentsMissing'])).toBeTruthy()
    expect(argumentBlock()).toBeNull()
  })

  it('says plainly when the arguments are not JSON and shows them as stored', async () => {
    render(createElement(InboxPeekUnderTest, {
      port: inboxPort([row({ toolCall: { toolName: 'shell', arguments: '{"command":' } })]), t, id: 'a1' as never,
      renamePeek: () => {},
    }))
    expect(await screen.findByText(en['toolCall.argumentsInvalid'])).toBeTruthy()
    expect(argumentBlock().textContent).toBe('{"command":')
  })

  it('leaves tool calls out of a batch approval and says why', async () => {
    render(createElement(InboxUnderTest, { port: inboxPort([row()]), t }))
    fireEvent.click(await screen.findByRole('button', { name: en['list.selectMode'] }))
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['batch.approve'] }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['batch.reject'] }).disabled).toBe(false)
    expect(screen.getByText(en['batch.toolCalls'].replace('{count}', '1'))).toBeTruthy()
  })
})

describe('Home', () => {
  const source = () => port({
    getToday: () => Promise.resolve(ok(view({ awaiting: [{ ...view().awaiting[0]!, runsToolCall: true }] }))),
  })
  const inbox = { list: vi.fn(), decide: vi.fn() }

  it('offers the item detail instead of Approve for a tool call', async () => {
    const openInboxItem = vi.fn()
    render(<Home port={source()} t={makeTranslate(homeEn)} inbox={inbox} openInboxItem={openInboxItem} />)
    fireEvent.click(await screen.findByRole('button', { name: homeEn['today.reviewCall'] }))
    expect(openInboxItem).toHaveBeenCalledWith('i1')
    expect(screen.queryByRole('button', { name: homeEn['today.approve'] })).toBeNull()
    expect(screen.getByRole('button', { name: homeEn['today.reject'] })).toBeTruthy()
  })

  it('names the Inbox when it cannot navigate there', async () => {
    render(<Home port={source()} t={makeTranslate(homeEn)} inbox={inbox} />)
    expect(await screen.findByText(homeEn['today.reviewInInbox'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: homeEn['today.approve'] })).toBeNull()
  })
})
