// @vitest-environment jsdom
/** SpaceChat page: restoring deleted groups, row preferences, read receipts across channels, and the approval slot. */
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { SpaceChat, type SpaceChatProps } from '../src/chat/SpaceChat.tsx'
import { en } from '../src/chat/locales.ts'
import { ANALYST, GENERATED_AT, channel, list, message, ok, port, rejected, timeline } from './support.client.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

type Port = ReturnType<typeof port>

const withDeleted = (extra: Parameters<typeof port>[0] = {}): Port => port({
  listChannels: () => Promise.resolve(ok(list({
    deleted: [{ id: 'chan-old', name: 'Old plan', deletedAt: GENERATED_AT, restorableUntil: GENERATED_AT + 86_400_000 }],
  }))),
  ...extra,
})

const restoreButton = (): HTMLElement => screen.getByRole('button', { name: en['deleted.restore'].replace('{name}', 'Old plan') })

async function open(scripted: Port, extra: Partial<SpaceChatProps> = {}) {
  const view = render(<SpaceChat port={scripted} t={makeTranslate(en)} {...extra} />)
  await screen.findByRole('heading', { level: 1 })
  return view
}

describe('restoring a deleted group', () => {
  it('shows a refusal or a thrown failure in place', async () => {
    const answers = [() => Promise.resolve(rejected('channel-not-found')), () => Promise.reject(new Error('down'))]
    const scripted = withDeleted({ restoreGroup: () => (answers.shift() as () => ReturnType<Port['restoreGroup']>)() })
    await open(scripted)
    fireEvent.click(restoreButton())
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.channel-not-found'])
    fireEvent.click(restoreButton())
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.generic']) })
  })

  it('ignores a restore that answers after the page closed', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<Port['restoreGroup']>>>()
    const scripted = withDeleted({ restoreGroup: () => pending.promise })
    const view = await open(scripted)
    fireEvent.click(restoreButton())
    const loads = scripted.listChannels.mock.calls.length
    view.unmount()
    pending.resolve(ok(channel()))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    expect(scripted.listChannels.mock.calls.length).toBe(loads)
    const failing = withDeleted({ restoreGroup: () => Promise.reject(new Error('late')) })
    const second = await open(failing)
    fireEvent.click(restoreButton())
    second.unmount()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  })
})

describe('row preferences', () => {
  it('ignores a refused or failed preference that answers after the page closed', async () => {
    for (const answer of [() => Promise.resolve(rejected('channel-not-found')), () => Promise.reject(new Error('late'))]) {
      const pending = Promise.withResolvers<Awaited<ReturnType<Port['setPreference']>>>()
      const scripted = port({ setPreference: () => pending.promise })
      const view = await open(scripted)
      fireEvent.click(screen.getByRole('button', { name: en['row.actions'].replace('{name}', 'Product engineering') }))
      fireEvent.click(await screen.findByRole('menuitem', { name: en['row.mute'].replace('{name}', 'Product engineering') }))
      view.unmount()
      await answer().then((value) => { pending.resolve(value) }, (error: unknown) => { pending.reject(error) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
      cleanup()
    }
  })

  it('mutes and unmutes through the row menu', async () => {
    const answers = [() => Promise.resolve(ok({ pinned: false, hidden: false, muted: true })), () => Promise.resolve(ok({ pinned: false,
      hidden: false, muted: false }))]
    const scripted = port({ setPreference: () => (answers.shift() as () => ReturnType<Port['setPreference']>)() })
    await open(scripted)
    const act = async (item: string) => {
      if (screen.queryByRole('menu') === null) fireEvent.click(screen.getByRole('button', { name: en['row.actions'].replace('{name}', 'Product engineering') }))
      fireEvent.click(await screen.findByRole('menuitem', { name: item }))
    }
    await act(en['row.mute'].replace('{name}', 'Product engineering'))
    expect(scripted.setPreference).toHaveBeenLastCalledWith({ channelId: 'chan-1', muted: true }, undefined)
    await act(en['row.unmute'].replace('{name}', 'Product engineering'))
    expect(scripted.setPreference).toHaveBeenLastCalledWith({ channelId: 'chan-1', muted: false }, undefined)
  })
})

describe('read receipts across conversations', () => {
  it('updates only the acknowledged conversation in the list', async () => {
    let intersects: ((visible: boolean) => void) | undefined
    class Observer {
      constructor(notify: (entries: readonly Pick<IntersectionObserverEntry, 'isIntersecting'>[]) => void) {
        intersects = (visible) => { notify([{ isIntersecting: visible }]) }
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', Observer)
    const first = channel({ unreadCount: 3 })
    const second = channel({ id: 'chan-2', name: 'Design', unreadCount: 5 })
    const scripted = port({
      listChannels: () => Promise.resolve(ok(list({ channels: [first, second] }))),
      getTimeline: () => Promise.resolve(ok(timeline({ channel: first, messages: [message({ id: 'last' })] }))),
      markRead: () => Promise.resolve(ok({ unreadCount: 0 })),
    })
    await open(scripted)
    await waitFor(() => { expect(intersects).toBeDefined() })
    await act(async () => { intersects?.(true) })
    expect(screen.queryByLabelText(en['channel.unread'].replace('{count}', '3'))).toBeNull()
    expect(screen.getByLabelText(en['channel.unread'].replace('{count}', '5'))).toBeTruthy()
  })
})

describe('approval slot', () => {
  it('lets the approval slot render the delivered run through the transcript slot', async () => {
    const run = { sessionId: 'sess', resident: ANALYST, canApprove: true }
    const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [message({ runs: [run] })] }))) })
    const renderSlot: NonNullable<SpaceChatProps['renderSlot']> = (slot, owner, options) => {
      if (slot === 'spaceChat.states') return options?.fallback ?? null
      if (slot === 'spaceChat.run') return <p>native transcript</p>
      const renderRun = Reflect.get(owner, 'renderRun') as ((run: unknown) => ReactNode) | undefined
      const runs: unknown = Reflect.get(owner, 'runs')
      return renderRun !== undefined && Array.isArray(runs) ? renderRun(runs[0]) : null
    }
    await open(scripted, { renderSlot })
    expect((await screen.findAllByText('native transcript')).length).toBeGreaterThan(1)
  })
})
