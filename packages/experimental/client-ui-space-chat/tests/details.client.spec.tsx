// @vitest-environment jsdom
/** Details rendered directly: busy and aborted calls, frozen handoff notice, failures, and the add-member placeholder. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Details } from '../src/chat/Details.tsx'
import { en } from '../src/chat/locales.ts'
import type { ChatChannelView, ChatDetachResult } from '../src/chat/types.ts'
import { ANALYST, BUILDER, GENERATED_AT, ME, VIEWER, channel, list, ok, port } from './support.client.ts'

afterEach(cleanup)

const NEWCOMER = { kind: 'agent' as const, id: 'res-new', name: 'Newcomer' }
const group = (): ChatChannelView => channel({
  id: 'chan-g', name: 'Release', kind: 'group', scopeKind: 'group', projection: false, members: [ME, ANALYST, BUILDER],
  group: { outcome: 'Ship', leadId: ANALYST.id, replyMode: 'lead', maxHops: 4, createdById: VIEWER },
})

function mountDetails(scripted: ReturnType<typeof port>, accessSignal?: AbortSignal) {
  const onChanged = vi.fn()
  render(<Details channel={group()} messages={[]} list={list({ candidates: [NEWCOMER] })} viewerId={VIEWER} states={{}}
    sessions={[]} links={[{ sessionId: 'sess-1', linkedAt: GENERATED_AT, by: ME }]} onOpenLink={undefined} port={scripted}
    t={makeTranslate(en)} accessSignal={accessSignal} onClose={vi.fn()} onChanged={onChanged} onListChanged={vi.fn()}
    onOpenSession={vi.fn()} onStop={vi.fn()} />)
  return onChanged
}

const removeBuilder = (): HTMLElement => screen.getByRole('button', { name: en['details.removeMember'].replace('{name}', 'Builder') })

describe('details calls', () => {
  it('ignores a second call while one is pending and shows an idle linked Session', async () => {
    const pending = Promise.withResolvers<{ ok: true; value: ChatChannelView }>()
    const scripted = port({ updateGroup: () => pending.promise })
    mountDetails(scripted)
    expect(screen.getByText(en['session.chip'].replace('{name}', 'Mika').replace('{state}', en['state.idle']))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['details.edit'] }))
    const form = screen.getByRole('textbox', { name: en['details.outcome'] }).closest('form') as HTMLFormElement
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(scripted.updateGroup).toHaveBeenCalledOnce()
    pending.resolve({ ok: true, value: group() })
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['details.outcome'] })).toBeNull() })
  })

  it('reports frozen handoffs after removing a member', async () => {
    const removed: ChatDetachResult = { channel: group(), cancelledHandoffs: 2 }
    const scripted = port({ removeMember: () => Promise.resolve(ok(removed)) })
    const onChanged = mountDetails(scripted)
    fireEvent.click(removeBuilder())
    expect((await screen.findByRole('alert')).textContent).toBe(en['details.removedFrozen'].replace('{count}', '2'))
    expect(onChanged).toHaveBeenCalledWith(removed.channel)
  })

  it('reports nothing extra when a removal froze no handoffs', async () => {
    const scripted = port({ removeMember: () => Promise.resolve(ok({ channel: group(), cancelledHandoffs: 0 })) })
    const onChanged = mountDetails(scripted)
    fireEvent.click(removeBuilder())
    await waitFor(() => { expect(onChanged).toHaveBeenCalled() })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a generic error when a member call throws', async () => {
    const scripted = port({ removeMember: () => Promise.reject(new Error('down')) })
    mountDetails(scripted)
    fireEvent.click(removeBuilder())
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
  })

  it('drops a result and a failure that arrive after access ended', async () => {
    const lease = new AbortController()
    const scripted = port({
      removeMember: () => { lease.abort(); return Promise.resolve(ok({ channel: group(), cancelledHandoffs: 0 })) },
      addMember: () => Promise.reject(new Error('late')),
    })
    const onChanged = mountDetails(scripted, lease.signal)
    fireEvent.click(removeBuilder())
    await waitFor(() => { expect(scripted.removeMember).toHaveBeenCalled() })
    expect(onChanged).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('combobox', { name: en['details.addMember'] }), { target: { value: `agent:${NEWCOMER.id}` } })
    await waitFor(() => { expect(scripted.addMember).toHaveBeenCalled() })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('adds a picked candidate and ignores the placeholder choice', async () => {
    const scripted = port()
    mountDetails(scripted)
    const picker = screen.getByRole('combobox', { name: en['details.addMember'] })
    fireEvent.change(picker, { target: { value: '' } })
    expect(scripted.addMember).not.toHaveBeenCalled()
    fireEvent.change(picker, { target: { value: `agent:${NEWCOMER.id}` } })
    await waitFor(() => { expect(scripted.addMember).toHaveBeenCalledWith({ channelId: 'chan-g', member: { kind: 'agent', id: NEWCOMER.id } }, undefined) })
    within(screen.getByRole('complementary')).getByText(en['details.title'])
  })
})
