// @vitest-environment jsdom
/** The stored approvals above a Work Session composer. */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { InboxEntity, PersonEntity } from '../src/kinds.ts'
import { SessionApprovalBar } from '../src/session/SessionApprovalBar.tsx'

afterEach(cleanup)

const item = {
  id: 'i1', at: 1, status: 'open', kind: 'permission', agent: 'a1', title: 'Run a command', body: '',
  capability: 'bash', toolCall: { sessionId: 's1', toolName: 'bash', arguments: '{"command":"ls"}' },
} as never as InboxEntity

const selection = { subscribe: () => () => {}, getSnapshot: () => EMPTY }
const EMPTY = new Map()
const act = vi.fn()
const CARDS = { t: (key: string) => key, words: () => ({ title: '' }), values: () => undefined, worded: (item: unknown) => item } as never

function bar(people: readonly PersonEntity[]) {
  return (
    <SessionApprovalBar
      sessionId={'s1' as SessionId}
      useWorkSessions={select => select({ items: [] } as never)}
      usePeople={select => select(people)}
      useItems={select => select(ITEMS)}
      selection={selection as never}
      act={act}
      cards={CARDS}
      lockReason={() => 'Guests of this Space cannot decide'}
    />
  )
}

const ITEMS = [item]

describe('SessionApprovalBar', () => {
  it('gives a guest the reason of the Space once the people have loaded', () => {
    const view = render(bar([]))
    view.rerender(bar([{ id: 'me', self: true, spaceRole: 'guest', name: 'Me' } as never]))
    expect(view.getByRole('status').textContent).toContain('Guests of this Space cannot decide')
  })
})

describe('a stored approval decision', () => {
  const rows = (items: readonly InboxEntity[], run: (name: string, input: unknown) => Promise<unknown>) => render(
    <SessionApprovalBar
      sessionId={'s1' as SessionId}
      useWorkSessions={select => select({ items: [] } as never)}
      usePeople={select => select([])}
      useItems={select => select(items)}
      useSessionStatus={((select: (map: ReadonlyMap<string, unknown>) => unknown) => select(new Map())) as never}
      useWorkspaces={((select: (state: object) => unknown) => select({ archivedSessionIds: [] })) as never}
      selection={selection as never}
      act={run as never}
      cards={{ t: (key: string) => key, words: () => ({ title: 'Restore files' }), values: () => undefined, worded: item => item }}
    />,
  )
  const inbox = (id: string, patch: Record<string, unknown>): InboxEntity =>
    ({ ...(item as object), id, toolCall: { sessionId: 's1', toolName: 'custom_tool', arguments: '' }, ...patch }) as never

  it('sends a denial or an allowance, and keeps the card when it was not stored', async () => {
    const run = vi.fn(() => Promise.resolve({ ok: false, status: 'refused' }))
    const view = rows([inbox('i2', { consequence: 'Deletes the build folder' })], run)
    fireEvent.click(view.getByRole('button', { name: /^reject/ }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('denyRequest', { id: 'i2' }) })
    await waitFor(() => { expect(view.getByRole('button', { name: /^allowOnce/ })).toHaveProperty('disabled', false) })
    fireEvent.click(view.getByRole('button', { name: /^allowOnce/ }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('allowRequest', { id: 'i2', scope: 'once' }) })
  })

  it('shows a requested restore in full beside the request after it, without its optional detail', () => {
    const view = rows([
      inbox('r1', { at: 1, request: { action: 'requestRevert' }, risk: { level: 'high', tier: 'L2', note: 'Discards work' } }),
      inbox('r2', { at: 2, request: { action: 'deleteTask' }, toolCall: { sessionId: 's1' }, capability: undefined }),
    ], vi.fn())
    const cards = view.container.querySelectorAll('[data-session-approval]')
    expect(cards).toHaveLength(2)
    expect(within(cards[0] as HTMLElement).getByText('Discards work', { exact: false })).toBeTruthy()
  })
})

describe('a stored approval that says what is similar', () => {
  it('shows it in the reader\'s language and stores the chosen scope', async () => {
    const run = vi.fn(() => Promise.resolve({ ok: true }))
    const similar = { en: 'docker commands', zh: 'docker 命令' }
    const stored = { ...(item as object), toolCall: { sessionId: 's1', toolName: 'bash', arguments: '', similar } } as never as InboxEntity
    const view = render(
      <SessionApprovalBar
        sessionId={'s1' as SessionId}
        useWorkSessions={select => select({ items: [] } as never)}
        usePeople={select => select([])}
        useItems={select => select([stored])}
        selection={selection as never}
        act={run as never}
        cards={{
          t: (key: string, params?: Record<string, string | number>) => key === 'similar' ? `同类包括：${String(params?.['what'])}` : key,
          resolveText: text => text['zh'] ?? text.en, words: () => ({ title: '' }), values: () => undefined, worded: value => value,
        }}
      />,
    )
    expect(view.getByText('同类包括：docker 命令')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'allowAlways' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('allowRequest', { id: 'i1', scope: 'always' }) })
  })
})
