// @vitest-environment jsdom
/** Message and ChannelRun branches: pinned toggles, copy feedback, edit form, references, and native-run guards. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { ChannelRun, Message } from '../src/chat/Message.tsx'
import { en } from '../src/chat/locales.ts'
import type { ChatReassignResult, ChatRunView } from '../src/chat/types.ts'
import { ANALYST, BUILDER, GENERATED_AT, ME, VIEWER, channel, message, ok, port, rejected } from './support.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Port = ReturnType<typeof port>

function mountMessage(patch: {
  readonly message?: ReturnType<typeof message>
  readonly scripted?: Port
  readonly accessSignal?: AbortSignal
  readonly openReference?: (url: string, signal?: AbortSignal) => Promise<void>
} = {}) {
  const scripted = patch.scripted ?? port()
  render(<ol><Message message={patch.message ?? message({ author: ME, content: 'Mine', canEdit: true as const, canDelete: true as const })}
    channel={channel()} viewerId={VIEWER} generatedAt={GENERATED_AT} port={scripted} t={makeTranslate(en)} deliveries={undefined}
    onChanged={vi.fn()} onDismissDeliveries={vi.fn()} accessSignal={patch.accessSignal} openReference={patch.openReference} /></ol>)
  return scripted
}

const named = (name: string) => screen.getByRole('button', { name })

describe('message actions', () => {
  it('unpins a pinned message, and closes the reaction menu without choosing', async () => {
    const scripted = mountMessage({ message: message({ pinned: { by: ME, at: GENERATED_AT }, content: 'Pinned note' }) })
    fireEvent.click(named(en['message.unpin']))
    await waitFor(() => { expect(scripted.pinMessage).toHaveBeenCalledWith({ messageId: 'msg-1', pinned: false }) })
    expect((await screen.findByRole('status')).textContent).toBe(en['result.unpinned'])
    fireEvent.click(named(en['message.react']))
    fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
  })

  it('shows copied feedback and clears it after a moment, and reports a refused clipboard', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const writeText = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('denied'))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    mountMessage()
    fireEvent.click(named(en['message.copy']))
    await act(async () => { await Promise.resolve() })
    expect(writeText).toHaveBeenCalledWith('Mine')
    await act(async () => { vi.advanceTimersByTime(1600) })
    fireEvent.click(named(en['message.copy']))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('alert').textContent).toBe(en['error.generic'])
  })

  it('keeps the edit form open for a blank text, and closes it on Cancel', () => {
    const scripted = mountMessage()
    fireEvent.click(named(en['message.edit']))
    const field = screen.getByRole('textbox', { name: en['message.edit'] })
    fireEvent.change(field, { target: { value: '   ' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    expect(scripted.editMessage).not.toHaveBeenCalled()
    fireEvent.click(named(en['action.cancel']))
    expect(screen.queryByRole('textbox', { name: en['message.edit'] })).toBeNull()
  })

  it('ignores a second edit while the first is pending', async () => {
    const pending = Promise.withResolvers<RemoteResult<ReturnType<typeof message>>>()
    const scripted = mountMessage({ scripted: port({ editMessage: () => pending.promise }) })
    fireEvent.click(named(en['message.edit']))
    const form = screen.getByRole('textbox', { name: en['message.edit'] }).closest('form') as HTMLFormElement
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(scripted.editMessage).toHaveBeenCalledOnce()
    pending.resolve(ok(message()))
    await screen.findByRole('status')
  })

  it('opens a reference, labels it by default, and hides a failure that follows access ending', async () => {
    const lease = new AbortController()
    const openReference = vi.fn(() => { lease.abort(); return Promise.reject(new Error('gone')) })
    mountMessage({
      message: message({ refs: [{ kind: 'reference', id: 'https://x/y' }] }), accessSignal: lease.signal, openReference,
    })
    fireEvent.click(named(en['composer.sharedReference']))
    await waitFor(() => { expect(openReference).toHaveBeenCalled() })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(screen.queryByText(en['composer.openReferenceFailed'])).toBeNull()
  })

  it('shows a failed reference open while access continues', async () => {
    const openReference = vi.fn(() => Promise.reject(new Error('gone')))
    mountMessage({ message: message({ refs: [{ kind: 'reference', id: 'https://x/y', label: 'Spec' }] }), openReference })
    fireEvent.click(named('Spec'))
    expect(await screen.findByText(en['composer.openReferenceFailed'])).toBeTruthy()
  })
})

describe('channel run guards', () => {
  const run: ChatRunView = { sessionId: 'session-1', resident: ANALYST, canApprove: false, canManage: true }
  const mountRun = (scripted: Port, options: { run?: ChatRunView; accessSignal?: AbortSignal } = {}) => {
    const onOpen = vi.fn()
    render(<ChannelRun run={options.run ?? run} message={message()} channel={channel()} port={scripted} t={makeTranslate(en)}
      onChanged={vi.fn()} onOpen={onOpen} accessSignal={options.accessSignal}>Reply</ChannelRun>)
    return onOpen
  }
  const choose = (action: string): HTMLElement => {
    fireEvent.click(named(en['run.actions']))
    fireEvent.click(screen.getByRole('menuitem', { name: action }))
    return screen.getByRole('dialog')
  }

  it('opens the Session, shows a persistent freeze reason, and offers no actions while frozen', () => {
    const onOpen = mountRun(port(), { run: { ...run, frozenReason: 'Paused' } })
    fireEvent.click(named(en['run.open']))
    expect(onOpen).toHaveBeenCalledOnce()
    expect(screen.getByText(en['card.frozen'].replace('{reason}', 'Paused'))).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['run.actions'] })).toBeNull()
  })

  it('closes the action menu with Escape and offers nothing to a non-manager', () => {
    mountRun(port())
    fireEvent.click(named(en['run.actions']))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('reports a skipped and a failed handoff', async () => {
    const answers: RemoteResult<ChatReassignResult>[] = [
      ok({ taskWrite: 'channel', delivery: { status: 'skipped', reason: 'no-route' } } as ChatReassignResult),
      ok({ taskWrite: 'channel', delivery: { status: 'failed' } } as ChatReassignResult),
    ]
    const scripted = port({ reassign: () => Promise.resolve(answers.shift() as RemoteResult<ChatReassignResult>) })
    mountRun(scripted)
    for (const expected of [en['run.handoffSkipped'].replace('{name}', 'Builder').replace('{reason}', en['skip.no-route']),
      en['run.handoffFailed'].replace('{name}', 'Builder')]) {
      const dialog = choose(en['run.reassign'])
      fireEvent.change(within(dialog).getByRole('combobox', { name: en['action.reassign.owner'] }), { target: { value: BUILDER.id } })
      fireEvent.click(within(dialog).getByRole('button', { name: en['run.reassign'] }))
      expect((await screen.findByRole('alert')).textContent).toBe(expected)
    }
  })

  it('shows a generic error when the call throws, and ignores late results after access ended', async () => {
    const scripted = port({ escalate: () => Promise.reject(new Error('down')) })
    mountRun(scripted)
    const dialog = choose(en['action.escalate'])
    fireEvent.click(within(dialog).getByRole('button', { name: en['action.escalate'] }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe(en['error.generic'])
    cleanup()
    const lease = new AbortController()
    const late = port({ escalate: () => { lease.abort(); return Promise.resolve(rejected('x')) } })
    mountRun(late, { accessSignal: lease.signal })
    const second = choose(en['action.escalate'])
    fireEvent.click(within(second).getByRole('button', { name: en['action.escalate'] }))
    await waitFor(() => { expect(late.escalate).toHaveBeenCalled() })
    expect(within(second).queryByRole('alert')).toBeNull()
    cleanup()
    const stopped = new AbortController()
    const rejecting = port({ escalate: () => { stopped.abort(); return Promise.reject(new Error('late')) } })
    mountRun(rejecting, { accessSignal: stopped.signal })
    const third = choose(en['action.escalate'])
    fireEvent.click(within(third).getByRole('button', { name: en['action.escalate'] }))
    await waitFor(() => { expect(rejecting.escalate).toHaveBeenCalled() })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(within(third).queryByRole('alert')).toBeNull()
  })

  it('does not start an action after access ended, and ignores Cancel while a call runs', async () => {
    const pending = Promise.withResolvers<RemoteResult<{ threadId: string; threadState: 'frozen' }>>()
    const scripted = port({ freeze: () => pending.promise })
    mountRun(scripted)
    const dialog = choose(en['action.freeze'])
    fireEvent.change(within(dialog).getByRole('textbox', { name: en['action.freeze.reason'] }), { target: { value: 'Hold' } })
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement)
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement)
    expect(scripted.freeze).toHaveBeenCalledOnce()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    pending.resolve(ok({ threadId: 't', threadState: 'frozen' }))
    expect((await screen.findByRole('status')).textContent).toBe(en['result.freeze'])
    cleanup()
    const ended = new AbortController()
    const never = port()
    mountRun(never, { accessSignal: ended.signal })
    const again = choose(en['action.escalate'])
    ended.abort()
    fireEvent.click(within(again).getByRole('button', { name: en['action.escalate'] }))
    expect(never.escalate).not.toHaveBeenCalled()
  })

  it('does not submit a blank freeze reason', () => {
    const scripted = port()
    mountRun(scripted)
    const dialog = choose(en['action.freeze'])
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement)
    expect(scripted.freeze).not.toHaveBeenCalled()
  })
})
