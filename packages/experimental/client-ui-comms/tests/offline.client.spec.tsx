// @vitest-environment jsdom
/** Messages keeps the thread and the draft when the connection is lost, and offers a retry for an unsent message. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { connected } from '../../client-workspace-store/tests/dropped-connection.client.ts'
import { createMessagesContainer } from '../src/messages/container.ts'
import { en } from '../src/messages/locales.ts'
import { MessagesPage, type MessagesPageProps } from '../src/messages/MessagesPage.tsx'
import type { ActFn } from '../src/messages/types.ts'

afterEach(cleanup)

const group = {
  id: 'q4', rev: 1, kind: 'group', name: 'Q4 close', members: ['me', 'atlas'], lead: 'atlas', left: [], trashed: false,
  readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false, by: 'me',
}
const message = { id: 'm1', rev: 1, conv: 'q4', from: 'me', text: 'Kept message', at: 1_700_000_000_000, edited: false, deleted: false, rx: {}, files: [], attachments: [], refs: [], card: false }

async function mount(act_?: ActFn) {
  const link = await connected({ group: [group], message: [message], inbox: [], project: [], file: [] })
  const face = createMessagesContainer(link.store, () => 'me')
  const props: MessagesPageProps = {
    t: makeTranslate(en), self: 'me',
    useGroups: bindSnapshotSelector(face.hooks.groups), useMessages: bindSnapshotSelector(face.hooks.messages),
    usePeople: bindSnapshotSelector(face.hooks.people), useOffline: bindSnapshotSelector(face.hooks.offline),
    act: act_ ?? face.act, reload: face.reload,
  }
  render(<MessagesPage {...props} />)
  await vi.waitFor(() => { expect(screen.getByText('Kept message')).toBeTruthy() })
  return link
}

const type = (text: string): HTMLElement => {
  const editor = screen.getByRole('textbox', { name: en.message })
  act(() => { editor.textContent = text; fireEvent.input(editor) })
  return editor
}

describe('lost connection', () => {
  it('keeps the thread and draft on screen and refuses to send', async () => {
    const link = await mount()
    const editor = type('my draft')
    await act(async () => { link.drop(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.getByText('Kept message')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Q4 close')
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(editor.textContent).toBe('my draft')
    expect(link.fake.acts).toHaveLength(0)
    await act(async () => { link.restore(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(editor.textContent).toBe('my draft')
    await link.dispose()
  })

  it('offers a retry for a message that could not be sent', async () => {
    const send = vi.fn<ActFn>(async () => ({ ok: false, status: 'unavailable', reason: { key: 'workspace/unavailable' } } as never))
    const link = await mount(send)
    const editor = type('try me')
    await act(async () => { fireEvent.keyDown(editor, { key: 'Enter' }) })
    expect(editor.textContent).toBe('')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.retry })) })
    expect(send.mock.calls.filter(([name]) => name === 'sendMessage')).toHaveLength(2)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.putBack })) })
    expect(editor.textContent).toBe('try me')
    await link.dispose()
  })

  it('shows the error bar and retries reload when messages fail to load', () => {
    const reload = vi.fn()
    render(
      <MessagesPage
        t={makeTranslate(en)}
        self="me"
        useGroups={sel => sel({ status: 'ready', refreshing: false, items: [group as never], byId: new Map() })}
        useMessages={sel => sel({ status: 'error', refreshing: false, items: [], byId: new Map() })}
        usePeople={sel => sel({ status: 'ready', refreshing: false, items: [], byId: new Map() })}
        act={vi.fn()}
        reload={reload}
      />,
    )
    expect(screen.getByRole('alert').textContent).toContain('Q4 close')
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(reload).toHaveBeenCalledOnce()
  })
})
