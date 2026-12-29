// @vitest-environment jsdom
/**
 * Targeted regression tests for Comms P1 fixes: permissions isolation, resident steps, SearchBar,
 * deep-links, scroll-to-latest, and readable titles.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { SessionEntity } from '../src/kinds.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from '../src/messages/entities.ts'
import { en, zh } from '../src/messages/locales.ts'
import { en as sessionEn } from '../src/session/locales.ts'
import { createDirectory } from '../src/messages/model.ts'
import { buildGrantAllowanceInput, ChannelPermissionsMenu } from '../src/messages/ChannelPermissionsMenu.tsx'
import { SearchBar } from '../src/messages/Flows.tsx'
import { EditBox } from '../src/messages/Msgx.tsx'
import { Rail } from '../src/messages/Rail.tsx'
import { ThreadBody } from '../src/messages/Thread.tsx'
import { MessagesPage } from '../src/messages/MessagesPage.tsx'
import { InlineApprovalBar } from '../src/shared/InlineApprovalBar.tsx'
import { SessionChrome, type SessionChromeProps } from '../src/session/SessionChrome.tsx'
import type { ActFn, ActOutcome, UseKindView } from '../src/messages/types.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const sessionT = makeTranslate(sessionEn)
const NOW = 1_700_000_000_000

const person = (
  id: string,
  name: string,
  kind: PersonEntity['kind'] = 'agent',
  extra: Record<string, unknown> = {},
): PersonEntity => ({
  id: EntityId(id),
  rev: 1,
  kind,
  name,
  status: 'active',
  self: id === 'me',
  ...extra,
})

const group = (id: string, patch: Record<string, unknown> = {}): GroupEntity => ({
  id: EntityId(id),
  rev: 1,
  kind: 'group',
  name: `Group ${id}`,
  members: ['me', 'agent-a', 'agent-b', 'agent-c'],
  lead: 'agent-a',
  sec: 'groups',
  unread: 0,
  needs: false,
  readOnly: false,
  trashed: false,
  by: 'me',
  left: [],
  muted: false,
  ...patch,
})

const msg = (id: string, conv: string, patch: Record<string, unknown> = {}): MessageEntity => ({
  id: EntityId(id),
  rev: 1,
  conv,
  from: 'agent-a',
  at: NOW,
  text: `Message ${id}`,
  rx: {},
  edited: false,
  deleted: false,
  card: false,
  ...patch,
} as MessageEntity)

function hookOf<T extends { readonly id: EntityId; readonly rev: number }>(items: readonly T[]): UseKindView<T> {
  const view = { status: 'ready' as const, refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) }
  return <S,>(select: (v: typeof view) => S): S => select(view)
}

describe('ChannelPermissionsMenu per-agent isolation and grantAllowance (P1-03 & P1-07)', () => {
  it('mutates ONLY the selected agent even when all agents start on the same mode, and mutates all only via explicit bulk button', async () => {
    const agents = [
      person('agent-a', 'test role A', 'agent', { autonomy: 'auto' }),
      person('agent-b', 'test role B', 'agent', { autonomy: 'auto' }),
      person('agent-c', 'test role C', 'agent', { autonomy: 'auto' }),
    ]
    const actFn = vi.fn<ActFn>(async () => ({ ok: true, value: null }) satisfies ActOutcome)
    const workSessions: readonly SessionEntity[] = [
      { id: EntityId('ws-a'), rev: 1, title: 'Work A', agent: 'agent-a', status: 'running', sessionId: 'ses-work-a', created: NOW },
    ]

    render(
      <ChannelPermissionsMenu
        agents={agents}
        allowances={[]}
        plugins={[]}
        t={t}
        sessionT={sessionT}
        defaultAutonomy="ask"
        channelId="g1"
        workSessions={workSessions}
        act={actFn}
      />,
    )

    // Open menu
    fireEvent.click(screen.getByRole('button', { name: en['perm.buttonAria'] }))

    // Select 'full' while focused on 'test role A' -> MUST mutate strictly 'agent-a' once confirmed
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${sessionEn.modeFull}`) }))
    const dialog = screen.getByRole('dialog', { name: 'Give test role A Full access?' })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: sessionEn.fullAccessAcknowledge }))
    fireEvent.click(within(dialog).getByRole('button', { name: sessionEn.fullAccessConfirm }))
    await waitFor(() => {
      expect(actFn).toHaveBeenCalledTimes(1)
    })
    expect(actFn).toHaveBeenCalledWith('setAutonomy', { agent: 'agent-a', autonomy: 'full' })

    // Explicit bulk apply button -> mutates all 3 agents
    actFn.mockClear()
    fireEvent.click(screen.getByRole('button', { name: en['perm.buttonAria'] }))
    const applyAllLabel = en['perm.applyAll'].replace('{mode}', sessionEn.modeAuto)
    fireEvent.click(screen.getByRole('button', { name: applyAllLabel }))
    await waitFor(() => {
      expect(actFn).toHaveBeenCalledTimes(3)
    })
    expect(actFn.mock.calls).toEqual([
      ['setAutonomy', { agent: 'agent-a', autonomy: 'auto' }],
      ['setAutonomy', { agent: 'agent-b', autonomy: 'auto' }],
      ['setAutonomy', { agent: 'agent-c', autonomy: 'auto' }],
    ])

    // Allowance grant payload uses registered 'grantAllowance' (not 'grantCapability') and attaches session for session scope
    expect(buildGrantAllowanceInput('agent-a', 'bash', 'session', 'ses-work-a')).toEqual({
      action: 'grantAllowance',
      input: { agent: 'agent-a', capability: 'bash', scope: 'session', session: 'ses-work-a' },
    })
    expect(buildGrantAllowanceInput('agent-a', 'bash', 'hour', 'ses-work-a')).toEqual({
      action: 'grantAllowance',
      input: { agent: 'agent-a', capability: 'bash', scope: 'hour' },
    })
  })

  it('closes after a lower mode, returns focus to the chip, and confirms Full access for one agent or all of them', async () => {
    const agents = [
      person('agent-a', 'Atlas', 'agent', { autonomy: 'full' }),
      person('agent-b', 'Brook', 'agent', { autonomy: 'ask' }),
    ]
    const actFn = vi.fn<ActFn>(async () => ({ ok: true, value: null }) satisfies ActOutcome)
    render(<ChannelPermissionsMenu agents={agents} allowances={[]} plugins={[]} t={t} sessionT={sessionT} act={actFn} />)
    const chip = screen.getByRole('button', { name: en['perm.buttonAria'] })
    expect(chip.textContent).toContain(en['perm.mixed'])

    fireEvent.click(chip)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${sessionEn.modeAsk}`) }))
    expect(chip.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(chip)
    await waitFor(() => { expect(actFn).toHaveBeenCalledWith('setAutonomy', { agent: 'agent-a', autonomy: 'ask' }) })
    expect(screen.queryByRole('dialog')).toBeNull()

    actFn.mockClear()
    fireEvent.click(chip)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${sessionEn.modeFull}`) }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(actFn).not.toHaveBeenCalled()

    fireEvent.click(chip)
    fireEvent.click(screen.getByRole('button', { name: en['perm.applyAll'].replace('{mode}', sessionEn.modeFull) }))
    const all = screen.getByRole('dialog', { name: sessionEn.fullAccessConfirmChannelTitle })
    expect(all.textContent).toContain(sessionEn.fullAccessConfirmChannelDesc)
    fireEvent.click(within(all).getByText(sessionEn.fullAccessCancel, { selector: 'button' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(chip)
    expect(actFn).not.toHaveBeenCalled()

    fireEvent.click(chip)
    fireEvent.click(screen.getByRole('tab', { name: 'Brook' }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${sessionEn.modeFull}`) }))
    const one = screen.getByRole('dialog', { name: 'Give Brook Full access?' })
    expect(one.textContent).toContain('All of Brook’s work will run without approval prompts')
    fireEvent.click(within(one).getByText(sessionEn.fullAccessCancel, { selector: 'button' }))
    expect(actFn).not.toHaveBeenCalled()

    fireEvent.click(chip)
    fireEvent.click(screen.getByRole('tab', { name: 'Atlas' }))
    fireEvent.click(screen.getByRole('button', { name: en['perm.applyAll'].replace('{mode}', sessionEn.modeFull) }))
    const again = screen.getByRole('dialog', { name: sessionEn.fullAccessConfirmChannelTitle })
    fireEvent.click(within(again).getByRole('checkbox', { name: sessionEn.fullAccessAcknowledge }))
    fireEvent.click(within(again).getByRole('button', { name: sessionEn.fullAccessConfirm }))
    await waitFor(() => { expect(actFn).toHaveBeenCalledTimes(2) })
    expect(actFn.mock.calls).toEqual([
      ['setAutonomy', { agent: 'agent-a', autonomy: 'full' }],
      ['setAutonomy', { agent: 'agent-b', autonomy: 'full' }],
    ])
  })

  it('resolves null agent autonomy from Space defaultAutonomy instead of hardcoded auto', () => {
    const agents = [person('agent-a', 'test role A', 'agent', { autonomy: null })]
    render(
      <ChannelPermissionsMenu
        agents={agents}
        allowances={[]}
        plugins={[]}
        t={t}
        sessionT={sessionT}
        defaultAutonomy="full"
        act={vi.fn<ActFn>(async () => ({ ok: true, value: null }))}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en['perm.buttonAria'] }))
    const fullBtn = screen.getByRole('button', { name: new RegExp(`^${sessionEn.modeFull}`) })
    expect(fullBtn.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('MessageSteps resident-* filtering (P1-02)', () => {
  it('omits internal resident-* threads from clickable Work session chips while keeping real Work Sessions', () => {
    const people = [person('me', 'Chika', 'human'), person('agent-a', 'Atlas', 'agent')]
    const dir = createDirectory(people)
    const residentOnly = msg('m-res', 'g1', {
      text: 'Delivered reply',
      runs: [{ resident: 'agent-a', sessionId: 'resident-agent-a-123', state: 'done' }],
    })
    const realWorkSession = msg('m-real', 'g1', {
      text: 'Escalated work',
      runs: [{ resident: 'agent-a', sessionId: 'ses-work-42', state: 'running' }],
    })

    const { rerender } = render(
      <ThreadBody
        t={t}
        dir={dir}
        self="me"
        group={group('g1', { sessionLinks: [{ sessionId: 'resident-agent-a-123', linkedAt: NOW, linkedBy: 'agent-a' }] })}
        messages={[residentOnly]}
        all={[residentOnly]}
        needing={[]} onOpenNeed={vi.fn()}
        editing={undefined}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onReact={vi.fn()}
        onQuote={vi.fn()}
        onThread={vi.fn()}
        onPin={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onRestore={vi.fn()}
      />,
    )
    expect(screen.queryByText(/Steps \(/)).toBeNull()
    expect(screen.queryByText(en['entity.sessionFallback'])).toBeNull()

    rerender(
      <ThreadBody
        t={t}
        dir={dir}
        self="me"
        group={group('g1')}
        messages={[realWorkSession]}
        all={[realWorkSession]}
        needing={[]} onOpenNeed={vi.fn()}
        editing={undefined}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onReact={vi.fn()}
        onQuote={vi.fn()}
        onThread={vi.fn()}
        onPin={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onRestore={vi.fn()}
      />,
    )
    const stepsBtn = screen.getByRole('button', { name: en['trace.toggleAria'] })
    fireEvent.click(stepsBtn)
    expect(screen.getByText(en['entity.sessionFallback'])).toBeTruthy()
  })
})

describe('SearchBar opaque overlay, Escape, and outside-click dismissal (P1-05)', () => {
  it('closes on Escape and outside pointerdown without closing on inside interaction', () => {
    const people = [person('me', 'Chika', 'human'), person('agent-a', 'Atlas', 'agent')]
    const dir = createDirectory(people)
    const onClose = vi.fn()
    const onJump = vi.fn()
    const { container } = render(
      <div>
        <button type="button">Outside target</button>
        <SearchBar
          t={t}
          dir={dir}
          messages={[msg('m1', 'g1', { text: 'Alpha release checklist' })]}
          onJump={onJump}
          onClose={onClose}
        />
      </div>,
    )
    expect(container.querySelector('[data-comms-search-bar]')).toBeTruthy()
    const input = screen.getByPlaceholderText(en.searchThisConversation)
    fireEvent.pointerDown(input)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: 'Alpha' } })
    expect(container.querySelector('[data-comms-search-results]')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    // Outside pointerdown
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside target' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('MessagesPage deep-link jump and scroll-to-latest button (P1-11 & P1-30)', () => {
  it('deep-links to a target message with highlight flash and shows centered scroll-to-latest when scrolled up', async () => {
    const people = [person('me', 'Chika', 'human'), person('agent-a', 'Atlas', 'agent')]
    const g1 = group('g1', { members: ['me', 'agent-a'] })
    const g2 = group('g2', { members: ['me', 'agent-a'] })
    const m1 = msg('m-1', 'g1', { text: 'First message' })
    const mTarget = msg('m-target', 'g2', { text: 'Anchored target message' })

    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true })

    let focusListener: ((id: string, opts?: { messageId?: string }) => void) | undefined
    const { container } = render(
      <MessagesPage
        t={t}
        self="me"
        useGroups={hookOf([g1, g2])}
        useMessages={hookOf([m1, mTarget])}
        usePeople={hookOf(people)}
        useAllowances={select => select([])}
        useInbox={hookOf([])}
        act={vi.fn<ActFn>(async () => ({ ok: true, value: null }))}
        reload={vi.fn()}
        onFocusChannel={(listener) => {
          focusListener = listener
          return () => { focusListener = undefined }
        }}
      />,
    )

    // Deep-link into g2 at m-target
    act(() => { focusListener?.('g2', { messageId: 'm-target' }) })
    await waitFor(() => {
      const targetEl = container.querySelector('[data-mid="m-target"]')
      expect(targetEl).toBeTruthy()
      expect(targetEl?.getAttribute('data-highlighted')).toBe('true')
    })
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' })

    // Simulate scrolled-up viewport -> floating scroll-to-latest button appears
    const scrollEl = container.querySelector<HTMLDivElement>('[data-thread-scroll]')
    expect(scrollEl).toBeTruthy()
    if (scrollEl !== null) {
      Object.defineProperty(scrollEl, 'scrollHeight', { value: 2000, configurable: true })
      Object.defineProperty(scrollEl, 'clientHeight', { value: 500, configurable: true })
      Object.defineProperty(scrollEl, 'scrollTop', { value: 200, writable: true, configurable: true })
      fireEvent.scroll(scrollEl)
    }
    const scrollBtn = await screen.findByRole('button', { name: en.scrollToLatest })
    expect(scrollBtn).toBeTruthy()
    fireEvent.click(scrollBtn)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: en.scrollToLatest })).toBeNull()
    })
  })
})

describe('SessionChrome readable branch titles (P1-29)', () => {
  it('sanitizes UUID, resident-*, and default-workspace titles into localized fallbacks in the branches menu', () => {
    const rootId = 'ses-root' as SessionId
    const bUuid = 'ses-b1' as SessionId
    const bResident = 'ses-b2' as SessionId
    const bDefault = 'ses-b3' as SessionId
    const byId: Readonly<Record<SessionId, SessionSummary>> = {
      [rootId]: { id: rootId, displayTitle: 'Main Session', running: false, retainedBy: {}, blank: false, updatedAt: 1000 },
      [bUuid]: { id: bUuid, parentId: rootId, displayTitle: '550e8400-e29b-41d4-a716-446655440000', running: false, retainedBy: {}, blank: false, updatedAt: 2000 },
      [bResident]: { id: bResident, parentId: rootId, displayTitle: 'resident-agent-1', running: false, retainedBy: {}, blank: false, updatedAt: 3000 },
      [bDefault]: { id: bDefault, parentId: rootId, displayTitle: 'default-workspace', running: false, retainedBy: {}, blank: false, updatedAt: 4000 },
    }
    const props = {
      sessionId: rootId,
      act: vi.fn(async () => ({ ok: true })) as never,
      openSession: vi.fn(),
      forkSession: vi.fn(async () => undefined),
      t: sessionT,
      useSession: <T,>(select: (s: { readonly blank: boolean }) => T) => select({ blank: false }),
      useSessions: <T,>(select: (s: { readonly byId: Readonly<Record<SessionId, SessionSummary>> }) => T) => select({ byId }),
      useProjection: () => undefined,
      useConversation: <T,>(
        select: (s: { readonly views: { readonly get: () => undefined } }) => T,
      ) => select({ views: { get: () => undefined } }),
      useWorkSessions: <T,>(select: (v: { readonly status: 'ready'; readonly refreshing: false; readonly items: readonly SessionEntity[]; readonly byId: ReadonlyMap<string, SessionEntity> }) => T) =>
        select({ status: 'ready', refreshing: false, items: [], byId: new Map() }),
      useCheckpoints: <T,>(select: (v: readonly never[]) => T) => select([]),
      useAllowances: <T,>(select: (v: readonly never[]) => T) => select([]),
      usePeople: <T,>(select: (v: readonly PersonEntity[]) => T) => select([person('atlas', 'Atlas', 'agent')]),
    } as never as SessionChromeProps

    render(<SessionChrome {...props} />)
    fireEvent.click(screen.getByRole('button', { name: sessionEn.branches }))
    expect(screen.queryByText(/550e8400/)).toBeNull()
    expect(screen.queryByText(/resident-agent-1/)).toBeNull()
    expect(screen.queryByText(/default-workspace/)).toBeNull()
  })
})

describe('Domain 1B Comms execution trace, SearchBar guard, EditBox mentions, permissions deep-link, and approval risk badges', () => {
  it('renders ExecutionTraceBar on Agent replies (never human triggers) and opens work session at exact turnSeq', () => {
    const people = [person('me', 'Chika', 'human'), person('agent-a', 'Atlas', 'agent')]
    const dir = createDirectory(people)
    const onOpenWorkSession = vi.fn()
    const humanPrompt = msg('m-h', 'g1', {
      from: 'me',
      text: 'Inspect the roadmap',
      traceSteps: [{ tool: 'read_file', summary: 'Should not appear on human message' }],
    })
    const agentReply = msg('m-a', 'g1', {
      from: 'agent-a',
      text: 'Checked the roadmap.',
      traceSteps: [{
        tool: 'read_file',
        summary: 'Read roadmap doc',
        entityUris: ['orsus://page/p-1'],
        durationMs: 120,
        workSessionId: 'ses-work-99',
        turnSeq: 7,
      }],
    })
    render(
      <ThreadBody
        t={t}
        dir={dir}
        self="me"
        group={group('g1')}
        messages={[humanPrompt, agentReply]}
        all={[humanPrompt, agentReply]}
        needing={[]} onOpenNeed={vi.fn()}
        editing={undefined}
        onOpenWorkSession={onOpenWorkSession}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onReact={vi.fn()}
        onQuote={vi.fn()}
        onThread={vi.fn()}
        onPin={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onRestore={vi.fn()}
      />,
    )
    const toggles = screen.getAllByRole('button', { name: en['trace.toggleAria'] })
    expect(toggles).toHaveLength(1)
    fireEvent.click(toggles[0]!)
    expect(screen.getByText('Read file')).toBeTruthy()
    expect(screen.getByText('Read roadmap doc')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['trace.openWorkSession'] }))
    expect(onOpenWorkSession).toHaveBeenCalledWith('ses-work-99', { turnSeq: 7 })
  })

  it('hides empty SearchBar popover, ignores clicks on [data-comms-search-trigger], and inserts canonical @mention links in EditBox', () => {
    const people = [person('me', 'Chika', 'human'), person('agent-a', 'Atlas', 'agent')]
    const dir = createDirectory(people)
    const onClose = vi.fn()
    const { container } = render(
      <div>
        <button type="button" data-comms-search-trigger="">Trigger</button>
        <SearchBar t={t} dir={dir} messages={[msg('m1', 'g1', { text: 'Alpha' })]} onClose={onClose} />
      </div>,
    )
    expect(container.querySelector('[data-comms-search-bar]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Alpha/ })).toBeNull()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Trigger' }))
    expect(onClose).not.toHaveBeenCalled()

    cleanup()
    const cliDir = createDirectory(people, [
      { id: 'codex', name: 'Codex', detail: 'CLI', group: 'CLI', icon: () => <span data-cli-mark="codex" /> },
    ])
    const onSave = vi.fn()
    const editView = render(<EditBox t={t} dir={cliDir} initial="Ping " onSave={onSave} onCancel={vi.fn()} />)
    const box = screen.getByRole('textbox', { name: en.editMessage })
    fireEvent.change(box, { target: { value: 'Ping @Co', selectionStart: 8 } })
    expect(editView.container.querySelector('[data-cli-mark="codex"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('option', { name: /Codex/ }))
    expect((box as HTMLTextAreaElement).value).toBe('Ping @Codex ')

    fireEvent.change(box, { target: { value: 'Ping @At', selectionStart: 8 } })
    fireEvent.click(screen.getByRole('option', { name: /Atlas/ }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.save}\\s*Ctrl\\+Enter$`) }))
    expect(onSave).toHaveBeenCalledWith('Ping [Atlas](orsus://agent/agent-a)')
  })

  it('passes targetAgent.id into onOpenAgentPermissions and renders PersonAvatar + risk badges in InlineApprovalBar', () => {
    const agents = [person('agent-a', 'Atlas', 'agent', { autonomy: 'auto' })]
    const onOpenAgentPermissions = vi.fn()
    render(
      <ChannelPermissionsMenu
        agents={agents}
        allowances={[]}
        plugins={[]}
        t={t}
        sessionT={sessionT}
        act={vi.fn<ActFn>(async () => ({ ok: true, value: null }))}
        onOpenAgentPermissions={onOpenAgentPermissions}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en['perm.buttonAria'] }))
    fireEvent.click(screen.getByRole('button', { name: /Open Atlas permissions/ }))
    expect(onOpenAgentPermissions).toHaveBeenCalledWith('agent-a')

    cleanup()
    const approvalItem = {
      id: EntityId('apr-1'),
      rev: 1,
      kind: 'approval' as const,
      title: 'Run deploy script',
      agent: 'agent-a',
      at: NOW,
      unread: true,
      later: false,
      repeatable: true,
      status: 'open' as const,
      dismissed: false,
      questions: [],
      actions: 0,
      body: 'Deploy to staging',
      riskLevel: 'high',
      riskReason: 'Mutates production deployment',
      impactScope: 'merge-deploy',
      matchedRule: 'AUTONOMY_L0',
    }
    const { container } = render(
      <InlineApprovalBar
        current={approvalItem}
        agentName="Atlas"
        pendingCount={1}
        dataAttr="data-channel-approval"
        act={vi.fn<ActFn>(async () => ({ ok: true, value: null }))}
        labels={{
          barAria: 'Approval',
          needsPermission: 'Atlas needs permission',
          allowOnce: 'Allow once',
          allowSession: 'Allow session',
          allowJob: 'Allow job',
          allowAlways: 'Allow always',
          similar: () => 'Allow similar',
          reject: 'Deny',
          failed: 'Failed',
          details: 'Details',
          hideDetails: 'Hide',
          riskLevel: level => level === 'high' ? 'High risk' : undefined,
          impactScope: scope => scope === 'merge-deploy' ? 'Merge or deploy' : undefined,
        }}
      />,
    )
    expect(container.textContent).toContain('High risk')
    expect(container.textContent).toContain('Mutates production deployment')
    expect(container.textContent).toContain('Merge or deploy')
    expect(container.textContent).not.toContain('AUTONOMY_L0')
    expect(container.textContent).not.toContain('merge-deploy')

    cleanup()
    const elsewhere = { ...approvalItem, impactScope: 'cluster:prod', matchedRule: 'TAINT_SINK_REFUSED' }
    const unknownScope = render(
      <InlineApprovalBar
        current={elsewhere}
        agentName="Atlas"
        pendingCount={1}
        dataAttr="data-channel-approval"
        act={vi.fn<ActFn>(async () => ({ ok: true, value: null }))}
        labels={{
          barAria: 'Approval',
          needsPermission: 'Atlas needs permission',
          allowOnce: 'Allow once',
          allowSession: 'Allow session',
          allowJob: 'Allow job',
          allowAlways: 'Allow always',
          similar: () => 'Allow similar',
          reject: 'Deny',
          failed: 'Failed',
          details: 'Details',
          hideDetails: 'Hide',
          riskLevel: level => level === 'high' ? 'High risk' : undefined,
          impactScope: scope => scope === 'merge-deploy' ? 'Merge or deploy' : undefined,
        }}
      />,
    )
    expect(unknownScope.container.textContent).not.toContain('cluster:prod')
    expect(unknownScope.container.textContent).not.toContain('TAINT_SINK_REFUSED')

    cleanup()
    const onRetry = vi.fn()
    render(
      <Rail
        t={t}
        dir={createDirectory(agents)}
        self="me"
        groups={[]}
        lastByConv={new Map()}
        selected=""
        onSelect={vi.fn()}
        pending="failed"
        query=""
        onQuery={vi.fn()}
        {...({ onRetry } as Record<string, unknown>)}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(onRetry).toHaveBeenCalledOnce()

    cleanup()
    const excerptPrompt = msg('m-excerpt', 'g1', {
      from: 'me',
      text: 'See session excerpt',
      refs: [{ kind: 'session', id: 'ses-1', excerpt: 'User: hi\nAssistant: hello' }],
    })
    const excerptView = render(
      <ThreadBody
        t={t}
        dir={createDirectory([person('me', 'Chika', 'human'), ...agents])}
        self="me"
        group={group('g1')}
        messages={[excerptPrompt]}
        all={[excerptPrompt]}
        needing={[]}
        onOpenNeed={vi.fn()}
        editing={undefined}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onReact={vi.fn()}
        onQuote={vi.fn()}
        onThread={vi.fn()}
        onPin={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onRestore={vi.fn()}
      />,
    )
    expect(excerptView.container.querySelector('[data-has-session-disclosure]')).not.toBeNull()

    expect(zh.unpinPanel).not.toContain(',')
    expect(zh.pinPanel).not.toContain(',')
    expect(zh.needYouMany).not.toContain('位 需')
  })

  it('portals ChannelPermissionsMenu clamped inside a 390px viewport and restores focus on Escape', () => {
    const origWidth = window.innerWidth
    const origHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    try {
      const agents = [person('agent-a', 'Atlas', 'agent', { autonomy: 'auto' })]
      const { container } = render(
        <ChannelPermissionsMenu
          agents={agents}
          allowances={[]}
          plugins={[]}
          t={t}
          sessionT={sessionT}
          act={vi.fn<ActFn>(async () => ({ ok: true, value: null }))}
        />,
      )
      const wrap = container.firstElementChild as HTMLElement
      wrap.getBoundingClientRect = () => ({
        x: 160, y: 16, width: 74, height: 28, top: 16, left: 160, right: 234, bottom: 44, toJSON: () => ({}),
      })
      const trigger = screen.getByRole('button', { name: en['perm.buttonAria'] })
      fireEvent.click(trigger)
      const portal = document.body.querySelector('[data-popover-portal]') as HTMLElement
      expect(portal).not.toBeNull()
      expect(container.contains(portal)).toBe(false)
      expect(Number.parseFloat(portal.style.left)).toBeGreaterThanOrEqual(8)
      expect(Number.parseFloat(portal.style.width)).toBeLessThanOrEqual(374)
      fireEvent.pointerDown(portal)
      expect(document.body.querySelector('[data-popover-portal]')).not.toBeNull()
      fireEvent.keyDown(document, { key: 'Escape', keyCode: 229 })
      expect(document.body.querySelector('[data-popover-portal]')).not.toBeNull()
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(document.body.querySelector('[data-popover-portal]')).toBeNull()
      expect(document.activeElement).toBe(trigger)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight })
    }
  })
})
