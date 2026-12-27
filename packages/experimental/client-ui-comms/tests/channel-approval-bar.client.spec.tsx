// @vitest-environment jsdom
/** Inline ChannelApprovalBar: filters open channel approvals and runs 1-click once/session/always/reject actions. */
import { toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { isRuntimePermissionItem } from '@moonweaveai/orsus-client-ui-approval/client'
import { en as approvalEn } from '@moonweaveai/orsus-client-ui-approval/src/client/locales.ts'
import type { InboxEntity } from '../src/kinds.ts'
import { ChannelApprovalBar } from '../src/messages/ChannelApprovalBar.tsx'
import { en } from '../src/messages/locales.ts'
import { SessionApprovalBar } from '../src/session/SessionApprovalBar.tsx'
import { createSessionAgentSelectionStore } from '../src/session/SessionAgentSeat.tsx'
import { SessionId } from '@moonweaveai/orsus-session/types'

afterEach(cleanup)

const t = makeTranslate(en)
const cards = { t: makeTranslate(approvalEn), words: () => ({ title: 'Delete task CAN-12' }), values: () => undefined, worded: (item: InboxEntity) => item }
const allowOnce = approvalEn.allowOnce

function approvalItem(patch: Partial<InboxEntity> = {}): InboxEntity {
  return {
    id: EntityId('in-1'),
    rev: 1,
    kind: 'approval',
    agent: 'scout',
    title: 'Run shell command',
    body: 'Scout wants to run bash',
    status: 'open',
    at: 1000,
    unread: true,
    later: false,
    repeatable: true,
    dismissed: false,
    questions: [],
    actions: 0,
    toolCall: { toolName: 'bash', sessionId: 'sess-1', pluginId: '@moonweaveai/orsus-tool-bash' },
    plugin: '@moonweaveai/orsus-tool-bash',
    channelId: 'ch-1',
    ...patch,
  }
}

describe('ChannelApprovalBar', () => {
  it('renders nothing when no open approvals match the active channel', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: null }))
    const { container } = render(
      <ChannelApprovalBar
        channelId="ch-1"
        memberIds={['chika', 'scout']}
        agentNames={new Map([['scout', 'Scout']])}
        inboxItems={[
          approvalItem({ id: EntityId('other-ch'), channelId: 'ch-2' }),
          approvalItem({ id: EntityId('done-item'), status: 'allowed' }),
        ]}
        act={act}
        t={t}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('approves once, for session, always (without legacy setAccess), and rejects directly inline', async () => {
    const act = vi.fn(async () => ({ ok: true as const, value: null }))
    const names = new Map([['scout', 'Scout']])

    const view = render(
      <ChannelApprovalBar
        channelId="ch-1"
        memberIds={['chika', 'scout']}
        agentNames={names}
        inboxItems={[approvalItem()]}
        act={act}
        t={t}
      />,
    )
    expect(screen.getByText(/Scout needs permission: Run shell command/)).toBeTruthy()
    expect(screen.getAllByText('Bash').length).toBeGreaterThan(0)
    expect(screen.queryByText('@moonweaveai/orsus-tool-bash')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('allowRequest', { id: 'in-1', scope: 'once' }) })

    fireEvent.click(screen.getByRole('button', { name: 'Allow similar in this session' }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('allowRequest', { id: 'in-1', scope: 'session' }) })

    fireEvent.click(screen.getByRole('button', { name: 'Allow similar from now on' }))
    await waitFor(() => {
      expect(act).toHaveBeenCalledWith('allowRequest', { id: 'in-1', scope: 'always' })
    })
    expect(act).not.toHaveBeenCalledWith('setAccess', expect.anything())

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('denyRequest', { id: 'in-1' }) })
    view.unmount()
  })

  it('names the gated tool in the reader\'s language instead of the Host\'s title', () => {
    render(<ChannelApprovalBar channelId="ch-1" memberIds={['scout']} agentNames={new Map([['scout', 'Scout']])}
      inboxItems={[approvalItem({ title: 'Approve bash' })]} act={vi.fn()} t={t} />)
    expect(screen.getByText(t('approval.needsPermission', { agent: 'Scout', title: toolDisplayName('bash') }))).toBeTruthy()
    expect(screen.queryByText(/Approve bash/)).toBeNull()
  })

  it('shows how many further approvals are waiting behind the current one', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: null }))
    render(
      <ChannelApprovalBar
        channelId="ch-1"
        memberIds={['chika', 'scout']}
        agentNames={new Map([['scout', 'Scout']])}
        inboxItems={[approvalItem(), approvalItem({ id: EntityId('in-2'), at: 2000 }), approvalItem({ id: EntityId('in-3'), at: 3000 })]}
        act={act}
        t={t}
      />,
    )
    expect(screen.getByText(t('approval.moreCount', { count: 2 }))).toBeTruthy()
  })

  it('classifies runtime permission items out of Inbox and renders SessionApprovalBar inline for Work Session drafts and background Main Agent approvals', async () => {
    const infoItem: InboxEntity = {
      id: EntityId('info-1'), rev: 1, kind: 'info', agent: 'scout', title: 'Daily brief', body: 'All green',
      status: 'open', at: 1000, unread: true, later: false, repeatable: false, dismissed: false, questions: [], actions: 0,
    }
    const draftMain: InboxEntity = {
      id: EntityId('draft-main'), rev: 1, kind: 'decision', agent: 'scout', title: 'Draft: canti_space_query',
      body: 'canti_space_query', status: 'open', at: 1000, unread: true, later: false, repeatable: true, dismissed: false,
      questions: [], actions: 0, toolCall: { toolName: 'canti_space_query', sessionId: 'sess-main' },
    }
    const livePanel: InboxEntity = {
      id: EntityId('live-panel'), rev: 1, kind: 'approval', agent: 'scout', title: 'Approve dispatch_swarm_wave', body: 'Run swarm wave',
      status: 'open', at: 2000, unread: true, later: false, repeatable: true, dismissed: false, questions: [], actions: 0,
      toolCall: { toolName: 'dispatch_swarm_wave', sessionId: 'sess-main' },
    }
    expect(isRuntimePermissionItem(approvalItem({ kind: 'approval' }))).toBe(true)
    expect(isRuntimePermissionItem(draftMain)).toBe(true)
    expect(isRuntimePermissionItem(infoItem)).toBe(false)

    const act = vi.fn(async () => ({ ok: true as const, value: null, id: 'act-1' as never, patches: [] }))
    const selection = createSessionAgentSelectionStore({} as never)
    const items: InboxEntity[] = [
      // Channel approval belongs to Messages, not Work Session.
      approvalItem({ id: EntityId('ch-only'), channelId: 'ch-1' }),
      // Parked Resident approval renders inline when no live ui-approval panel is active.
      livePanel,
      // Earlier tool draft on the current Work Session renders first in SessionApprovalBar.
      draftMain,
    ]
    const view = render(
      <SessionApprovalBar
        sessionId={SessionId('sess-main')}
        useWorkSessions={select => select({ status: 'ready', refreshing: false, byId: new Map(), items: [{ id: EntityId('ws-1'), rev: 1, sessionId: 'sess-main', agent: 'scout', title: 'Main', status: 'idle' } as never] })}
        usePeople={select => select([{ id: EntityId('scout'), rev: 1, kind: 'agent', name: 'Scout', status: 'active' } as never])}
        useItems={select => select(items)}
        selection={selection}
        act={act}
        cards={cards}
      />,
    )
    expect(screen.getAllByText('Scout')).toHaveLength(2)
    expect(screen.getByText('canti_space_query')).toBeTruthy()
    expect(screen.queryByText(/Draft:/)).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: new RegExp(allowOnce) })[0]!)
    await waitFor(() => { expect(act).toHaveBeenCalledWith('allowRequest', { id: 'draft-main', scope: 'once' }) })
    view.unmount()

    // When only the parked Resident approval remains and no live ui-approval card is active, render it inline.
    const parkedView = render(
      <SessionApprovalBar
        sessionId={SessionId('sess-main')}
        useWorkSessions={select => select({ status: 'ready', refreshing: false, byId: new Map(), items: [{ id: EntityId('ws-1'), rev: 1, sessionId: 'sess-main', agent: 'scout', title: 'Main', status: 'idle' } as never] })}
        usePeople={select => select([{ id: EntityId('scout'), rev: 1, kind: 'agent', name: 'Scout', status: 'active' } as never])}
        useItems={select => select([livePanel])}
        selection={selection}
        act={act}
        cards={cards}
      />,
    )
    expect(screen.getByText(toolDisplayName('dispatch_swarm_wave'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: allowOnce }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('allowRequest', { id: 'live-panel', scope: 'once' }) })
    parkedView.unmount()
  })

  it('suppresses SessionApprovalBar when ui-approval already displays a pending approval on the Session', () => {
    const draftMain: InboxEntity = {
      id: EntityId('draft-main'), rev: 1, kind: 'decision', agent: 'scout', title: 'Draft: canti_space_query',
      body: 'canti_space_query', status: 'open', at: 1000, unread: true, later: false, repeatable: true, dismissed: false,
      questions: [], actions: 0, toolCall: { toolName: 'canti_space_query', sessionId: 'sess-main' },
    }
    const { container } = render(
      <SessionApprovalBar
        sessionId={SessionId('sess-main')}
        useSessionStatus={((select: (map: ReadonlyMap<SessionId, unknown>) => unknown) =>
          select(new Map([[SessionId('sess-main'), { pendingInteraction: { kind: 'approval' } }]]))) as never}
        useWorkSessions={select => select({ status: 'ready', refreshing: false, byId: new Map(), items: [] })}
        usePeople={select => select([{ id: EntityId('scout'), rev: 1, kind: 'agent', name: 'Scout', status: 'active' } as never])}
        useItems={select => select([draftMain])}
        selection={createSessionAgentSelectionStore({} as never)}
        act={vi.fn(async () => ({ ok: true as const, value: null, id: 'act-1' as never, patches: [] }))}
        cards={cards}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('shows every waiting draft, oldest first, with the key hints on the first only', () => {
    const draft = (id: string, at: number): InboxEntity => ({
      id: EntityId(id), rev: 1, kind: 'decision', agent: 'scout', title: `Draft ${id}`,
      body: 'canti_space_query', status: 'open', at, unread: true, later: false, repeatable: true, dismissed: false,
      questions: [], actions: 0, toolCall: { toolName: 'canti_space_query', sessionId: 'sess-main' },
    })
    const items = [draft('d2', 2000), draft('d1', 1000)]
    const view = render(
      <SessionApprovalBar
        sessionId={SessionId('sess-main')}
        useWorkSessions={select => select({ status: 'ready', refreshing: false, byId: new Map(), items: [] })}
        usePeople={select => select([{ id: EntityId('scout'), rev: 1, kind: 'agent', name: 'Scout', status: 'active' } as never])}
        useItems={select => select(items)}
        selection={createSessionAgentSelectionStore({} as never)}
        act={vi.fn(async () => ({ ok: true as const, value: null, id: 'act-1' as never, patches: [] }))}
        cards={cards}
      />,
    )
    const bars = [...view.container.querySelectorAll('[data-session-approval]')]
    expect(bars.map(bar => bar.getAttribute('data-session-approval'))).toEqual(['d1', 'd2'])
    expect(bars.map(bar => bar.textContent?.includes('Ctrl+Enter'))).toEqual([true, false])
  })

  it('never leaks a Work Session approval without channelId into ChannelApprovalBar or across Sessions', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: null }))
    const { channelId: _omitted, ...workOnly } = approvalItem({
      id: EntityId('work-only'),
      toolCall: { toolName: 'web_fetch', sessionId: 'sess-other', pluginId: '@moonweaveai/orsus-tool-web-fetch' },
    })
    const { container } = render(
      <ChannelApprovalBar
        channelId="ch-1"
        memberIds={['chika', 'scout']}
        agentNames={new Map([['scout', 'Scout']])}
        inboxItems={[workOnly]}
        act={act}
        t={t}
      />,
    )
    expect(container.firstChild).toBeNull()

    const otherSessionDraft: InboxEntity = {
      id: EntityId('other-sess-draft'), rev: 1, kind: 'decision', agent: 'scout', title: 'Other Session Draft',
      body: 'bash', status: 'open', at: 1000, unread: true, later: false, repeatable: true, dismissed: false,
      questions: [], actions: 0, toolCall: { toolName: 'bash', sessionId: 'sess-other' },
    }
    const { container: sessionContainer } = render(
      <SessionApprovalBar
        sessionId={SessionId('sess-main')}
        useWorkSessions={select => select({ status: 'ready', refreshing: false, byId: new Map(), items: [{ id: EntityId('ws-1'), rev: 1, sessionId: 'sess-main', agent: 'scout', title: 'Main', status: 'idle' } as never] })}
        usePeople={select => select([{ id: EntityId('scout'), rev: 1, kind: 'agent', name: 'Scout', status: 'active' } as never])}
        useItems={select => select([otherSessionDraft])}
        selection={createSessionAgentSelectionStore({} as never)}
        act={vi.fn(async () => ({ ok: true as const, value: null, id: 'act-1' as never, patches: [] }))}
        cards={cards}
      />,
    )
    expect(sessionContainer.firstChild).toBeNull()
  })

  const stored = (patch: Partial<InboxEntity> = {}): InboxEntity => approvalItem({
    id: EntityId('s-1'), channelId: undefined as never,
    toolCall: { toolName: 'bash', sessionId: 'sess-main' }, ...patch,
  })
  const sessionBar = (item: InboxEntity, act: unknown, approvalCards: Parameters<typeof SessionApprovalBar>[0]['cards'] = cards) => (
    <SessionApprovalBar
      sessionId={SessionId('sess-main')}
      useWorkSessions={select => select({ status: 'ready', refreshing: false, byId: new Map(), items: [] })}
      usePeople={select => select([{ id: EntityId('scout'), rev: 1, kind: 'agent', name: 'Scout', status: 'active' } as never])}
      useItems={select => select([item])}
      selection={createSessionAgentSelectionStore({} as never)}
      act={act as never}
      cards={approvalCards}
    />
  )

  it('keeps the request answerable and shows the failure when the store refuses the decision', async () => {
    const act = vi.fn(async () => ({ ok: false as const, status: 'conflict' }))
    render(sessionBar(stored(), act))
    const allow = screen.getByRole('button', { name: allowOnce })
    fireEvent.click(allow)
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(approvalEn.failed) })
    expect((allow as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(allow)
    await waitFor(() => { expect(act).toHaveBeenCalledTimes(2) })
  })

  it('offers a one-off request always but not for the session', () => {
    render(sessionBar(stored({ repeatable: false }), vi.fn()))
    expect(screen.getByRole('button', { name: approvalEn.allowAlways })).toBeTruthy()
    expect(screen.queryByRole('button', { name: approvalEn.allowSession })).toBeNull()
  })

  it('offers a request that needs a fresh decision only once', () => {
    render(sessionBar(stored({ toolCall: { toolName: 'bash', sessionId: 'sess-main', freshApproval: true } }), vi.fn()))
    expect(screen.getByRole('button', { name: allowOnce })).toBeTruthy()
    expect(screen.queryByRole('button', { name: approvalEn.allowAlways })).toBeNull()
    expect(screen.queryByRole('button', { name: approvalEn.allowSession })).toBeNull()
  })

  it('hands a sensitive call to the takeover view', () => {
    const onOpenTakeover = vi.fn()
    const item = stored({
      toolCall: {
        toolName: 'environment', sessionId: 'sess-main', freshApproval: true,
        arguments: JSON.stringify({ action: 'update', takeover: 'browser' }),
      },
    })
    render(sessionBar(item, vi.fn(), { ...cards, onOpenTakeover }))
    fireEvent.click(screen.getAllByRole('button', { name: approvalEn['card.takeover'] })[0]!)
    expect(onOpenTakeover).toHaveBeenCalledWith(item)
  })
})

it('asks for a review of a revert request and of a command that discards work, and of nothing else', () => {
  const at = (id: string, patch: Partial<InboxEntity>): InboxEntity => {
    // A request without a channel belongs to the Session that asked.
    const { channelId: _channel, ...item } = approvalItem({ id: EntityId(id), ...patch })
    return item
  }
  const bash = (command: string) => ({ toolName: 'bash', sessionId: 'sess-r', arguments: JSON.stringify({ command }) })
  const items = [
    at('revert', { request: { action: 'requestRevert', text: { key: 'checkpoint.revert-ask' } }, toolCall: { toolName: 'canti_request_revert', sessionId: 'sess-r' } }),
    at('restore', { toolCall: bash('git restore auth/retry.ts') }),
    at('push', { toolCall: bash('git push origin main') }),
  ]
  const view = render(
    <SessionApprovalBar
      sessionId={SessionId('sess-r')}
      useWorkSessions={select => select({ status: 'ready', refreshing: false, byId: new Map(), items: [] })}
      usePeople={select => select([])}
      useItems={select => select(items)}
      selection={createSessionAgentSelectionStore({} as never)}
      act={vi.fn()}
      cards={cards}
    />,
  )
  expect(view.container.querySelectorAll('[data-approval-review]')).toHaveLength(2)
  expect(screen.getByText('git restore auth/retry.ts')).toBeTruthy()
})

describe('a stored workspace request in a channel', () => {
  it('headlines the request in the words of the cards', () => {
    render(
      <ChannelApprovalBar channelId="ch-1" memberIds={['scout']} agentNames={new Map()} act={vi.fn()} t={t} cards={cards as never}
        inboxItems={[approvalItem({ request: { action: 'deleteTask' } as never })]} />,
    )
    expect(screen.getByText(/Delete task CAN-12/)).toBeTruthy()
  })
})
