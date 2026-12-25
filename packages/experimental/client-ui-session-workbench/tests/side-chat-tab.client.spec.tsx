// @vitest-environment jsdom
/** Side chat tab: the context line, opening in the main view, the question field and moving the latest question. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { SessionReference } from '@moonweaveai/orsus-api-session-controller/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ComponentProps, ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FixedSideChatView, SideChatConversationPanel, SideChatTab, SideChatTitle,
  type SideChatConversationOwnerProps, type SideChatConversationPanelProps, type SideChatTabProps,
} from '../src/client/SideChatTab.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const PARENT = 's-parent' as SessionId
const CHILD = 's-child' as SessionId

describe('SideChatTab', () => {
  it('opens the parallel Session in the main view and moves the latest question to the main composer', async () => {
    const question = createSnapshotStore<string | undefined>(undefined)
    const openParallelSession = vi.fn(async () => ({ sessionId: CHILD }) as SessionReference)
    const { signal } = new AbortController()
    const openInMainView = vi.fn()
    const moveToMain = vi.fn()
    const props = {
      sessionId: PARENT,
      SessionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
      renderSlot: (_name: string, { move }: SideChatConversationOwnerProps) =>
        move === undefined ? null : <button type="button" data-move="" onClick={move}>move</button>,
      useTabInfo: () => ({ tab: { signal } }),
      openParallelSession,
      openInMainView,
      latestQuestion: () => question,
      moveToMain,
      t: (key: string) => (en as Record<string, string>)[key] ?? key,
    } as SideChatTabProps
    const view = render(<SideChatTab {...props} />)
    expect(view.container.textContent).toContain(en['sideChat.context'])
    await waitFor(() => { expect(view.container.querySelector('[data-workbench-sidechat-promote]')).not.toBeNull() })
    expect(view.container.querySelector('[data-move]')).toBeNull()
    fireEvent.click(view.container.querySelector('[data-workbench-sidechat-promote]')!)
    expect(openInMainView).toHaveBeenCalledWith(CHILD)
    question.set('Why does it retry?')
    await waitFor(() => { expect(view.container.querySelector('[data-move]')).not.toBeNull() })
    fireEvent.click(view.container.querySelector('[data-move]')!)
    expect(moveToMain).toHaveBeenCalledWith(PARENT, 'Why does it retry?')
    expect(openParallelSession).toHaveBeenCalledWith(PARENT, signal)
  })
})

describe('SideChatTab states', () => {
  const tab = (openParallelSession: SideChatTabProps['openParallelSession'], latestQuestion: SideChatTabProps['latestQuestion']) => {
    const moves: (undefined | (() => void))[] = []
    const { signal } = new AbortController()
    const props = {
      sessionId: PARENT,
      SessionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
      renderSlot: (_name: string, { move }: SideChatConversationOwnerProps) => { moves.push(move); return null },
      useTabInfo: () => ({ tab: { signal } }),
      openParallelSession,
      openInMainView: vi.fn(),
      latestQuestion,
      moveToMain: vi.fn(),
      t: (key: string) => (en as Record<string, string>)[key] ?? key,
    } as SideChatTabProps
    const title = props as never as ComponentProps<typeof SideChatTitle>
    return { view: render(<><SideChatTab {...props} /><SideChatTitle {...title} /></>), moves }
  }

  it('says that the side chat could not be opened and tries again', async () => {
    const open = vi.fn<SideChatTabProps['openParallelSession']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ sessionId: CHILD } as SessionReference)
    const { view, moves } = tab(open, () => undefined)
    expect(view.getByRole('status', { name: en['sideChat.creating'] })).toBeTruthy()
    expect(view.container.textContent).toContain(en['tab.sideChat'])
    fireEvent.click(await view.findByRole('button', { name: en['sideChat.retry'] }))
    await waitFor(() => { expect(view.container.querySelector('[data-workbench-sidechat-promote]')).not.toBeNull() })
    expect(open).toHaveBeenCalledTimes(2)
    // A Session whose window is not loaded has no question to move.
    expect(moves.at(-1)).toBeUndefined()
  })

  it('drops a Session or failure that answers after the tab body closed', async () => {
    const opened = Promise.withResolvers<SessionReference>()
    const refused = Promise.withResolvers<SessionReference>()
    const first = tab(() => opened.promise, () => undefined)
    first.view.unmount()
    const second = tab(() => refused.promise, () => undefined)
    second.view.unmount()
    await act(async () => {
      opened.resolve({ sessionId: CHILD } as SessionReference)
      refused.reject(new Error('late'))
    })
    expect(first.moves).toEqual([])
  })
})

describe('SideChatConversationPanel', () => {
  const mount = (state: { draft?: string; phase?: string; running?: boolean; move?: () => void }) => {
    const actions = { setDraft: vi.fn(), submit: vi.fn() }
    const stop = vi.fn()
    const input = { draft: state.draft ?? '', phase: state.phase ?? 'plain' }
    const session = { blank: false, promptAttempted: true, openState: 'open', running: state.running ?? false }
    const props = {
      sessionId: CHILD,
      useSession: (select: (value: unknown) => unknown) => select(session),
      useSessions: (select: (value: unknown) => unknown) => select({ byId: {} }),
      useInput: (select: (value: unknown) => unknown) => select(input),
      inputActions: actions,
      renderFactorySlot: (_name: string, { composerFallback }: { composerFallback: ReactNode }) => composerFallback,
      renderSlot: (name: string, { locked }: { locked: boolean }) =>
        <button type="button" data-side-slot={name} disabled={locked}>mode</button>,
      move: state.move,
      stop,
      t: (key: string) => (en as Record<string, string>)[key] ?? key,
    } satisfies Record<string, unknown>
    const view = render(<SideChatConversationPanel {...Object.assign(Object.create(null) as SideChatConversationPanelProps, props)} />)
    return { ...actions, stop, view, field: view.getByRole('textbox', { name: en['tab.sideChat'] }) }
  }

  it('shows the access control of the parallel Session in the field and locks it while a send is in progress', () => {
    const idle = mount({}).view.container.querySelector<HTMLButtonElement>('[data-side-slot]')
    expect(idle?.dataset['sideSlot']).toBe('conversation.side.permission')
    expect(idle?.disabled).toBe(false)
    cleanup()
    expect(mount({ phase: 'submitting' }).view.container.querySelector<HTMLButtonElement>('[data-side-slot]')?.disabled).toBe(true)
  })

  it('writes the draft of the parallel Session and sends it with Enter or the button', () => {
    const { field, setDraft, submit, view } = mount({ draft: 'Why 3?' })
    fireEvent.change(field, { target: { value: 'Why 4?' } })
    expect(setDraft).toHaveBeenCalledWith('Why 4?')
    fireEvent.keyDown(field, { key: 'a' })
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    expect(submit).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.click(view.getByRole('button', { name: en['sideChat.send'] }))
    expect(submit).toHaveBeenCalledTimes(2)
  })

  it('sends nothing while the draft is empty or being sent', () => {
    const blank = mount({ draft: '  ' })
    fireEvent.keyDown(blank.field, { key: 'Enter' })
    expect(blank.submit).not.toHaveBeenCalled()
    expect((blank.view.getByRole('button', { name: en['sideChat.send'] }) as HTMLButtonElement).disabled).toBe(true)
    blank.view.unmount()
    const sending = mount({ draft: 'Why 3?', phase: 'submitting' })
    fireEvent.keyDown(sending.field, { key: 'Enter' })
    expect(sending.submit).not.toHaveBeenCalled()
    expect((sending.field as HTMLInputElement).readOnly).toBe(true)
  })

  it('stops a running answer until a new question is typed', () => {
    const running = mount({ running: true })
    fireEvent.click(running.view.getByRole('button', { name: en['sideChat.stop'] }))
    expect(running.stop).toHaveBeenCalledOnce()
    running.view.unmount()
    expect(mount({ running: true, draft: 'And?' }).view.queryByRole('button', { name: en['sideChat.stop'] })).toBeNull()
  })

  it('offers to move a question only when there is one', () => {
    const none = mount({})
    expect(none.view.queryByRole('button', { name: en['sideChat.move'] })).toBeNull()
    none.view.unmount()
    const move = vi.fn()
    fireEvent.click(mount({ move }).view.getByRole('button', { name: en['sideChat.move'] }))
    expect(move).toHaveBeenCalledOnce()
  })
})

describe('SideChatConversationPanel phase', () => {
  it('shows the settled empty transcript once an unused Session is known to be blank', () => {
    const phases: string[] = []
    const mount = (openState: string, blank: boolean | undefined): void => {
      const props = {
        sessionId: CHILD,
        useSession: (select: (value: unknown) => unknown) => select({ blank: true, promptAttempted: false, openState, running: false }),
        useSessions: (select: (value: unknown) => unknown) => select({ byId: { [CHILD]: { blank } } }),
        useInput: (select: (value: unknown) => unknown) => select({ draft: '', phase: 'plain' }),
        inputActions: { setDraft: vi.fn(), submit: vi.fn() },
        renderSlot: () => null,
        renderFactorySlot: (_name: string, options: { phase: string }) => { phases.push(options.phase); return null },
        t: (key: string) => key,
      } satisfies Record<string, unknown>
      render(<SideChatConversationPanel {...Object.assign(Object.create(null) as SideChatConversationPanelProps, props)} />)
    }
    mount('loading', undefined)
    mount('loading', true)
    mount('open', false)
    expect(phases).toEqual(['settling', 'active', 'active'])
  })

  it('renders the chat view inside the embedded Conversation', () => {
    const renderSlot = vi.fn(() => 'chat')
    const view = render(<FixedSideChatView {...{ renderSlot } as never as ComponentProps<typeof FixedSideChatView>} />)
    expect(view.container.textContent).toBe('chat')
    expect(renderSlot).toHaveBeenCalledWith('conversation.session', { view: 'chat' })
  })
})
