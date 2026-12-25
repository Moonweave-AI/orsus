// @vitest-environment jsdom
/**
 * Unit tests for the agent-window right-sidebar Automations tab: loading, empty, error+retry, offline, grouped rules,
 * live run updates, failed run investigation & retry, new-automation menu, standing approval, viewer lock, and rule deletion.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AutomationsTabView } from '../../src/client/agent-window/AutomationsTab.tsx'
import { agentWindowEn } from '../../src/client/agent-window/locales.ts'
import { NOW, createMockTabInfo, createMockWorkspaceStore, createTestBridge } from './fixtures.client.ts'

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
  window.location.hash = ''
})

beforeEach(() => {
  window.sessionStorage.clear()
  window.location.hash = ''
})

describe('Agent-window Automations tab', () => {
  it('defers auxiliary store loads while hidden and renders loading, error+retry, and empty states', () => {
    const mockStore = createMockWorkspaceStore()
    mockStore.setKind('plugin', [], 'loading')
    mockStore.setKind('schedule', [], 'loading')
    const { bridge } = createTestBridge({ mockStore })
    const tabInfo = createMockTabInfo(false)

    const { rerender } = render(
      <AutomationsTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} now={NOW} />,
    )
    expect(mockStore.loadCalls).not.toHaveBeenCalledWith('session')
    expect(screen.getByRole('status', { name: agentWindowEn['loading.automations'] })).toBeTruthy()

    // Reveal the right sidebar tab: auxiliary kinds load once visible.
    tabInfo.setVisible(true)
    rerender(<AutomationsTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} now={NOW} />)
    expect(mockStore.loadCalls).toHaveBeenCalledWith('session')

    // Transition to load error with Retry action.
    act(() => {
      mockStore.setKind('plugin', [], 'error')
      mockStore.setKind('skill', [], 'error')
      mockStore.setKind('schedule', [], 'error')
      mockStore.setKind('automation', [], 'error')
    })
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: agentWindowEn.retry }))
    expect(mockStore.refetchCalls).toHaveBeenCalledWith('automation')

    // Transition to an agent without automations (empty state).
    act(() => {
      mockStore.setKind('plugin', [], 'ready')
      mockStore.setKind('skill', [], 'ready')
      mockStore.setKind('schedule', [], 'ready')
      mockStore.setKind('automation', [], 'ready')
    })
    expect(screen.getByText('No automations for Juniper yet')).toBeTruthy()
  })

  it('groups "In this session" and "<agent> also runs", updates live when runs finish, and handles failed runs', async () => {
    const mockStore = createMockWorkspaceStore()
    mockStore.setKind('automation', [
      {
        id: 'rule-session',
        rev: 1,
        title: 'Triage new issues',
        owner: 'agent-1',
        trigger: 'integration:issue.opened',
        on: true,
        authorizer: 'member-1',
        origin: { sessionId: 'sess-1', residentId: 'agent-1' },
        triggerSpec: { kind: 'integration', connection: 'conn-forgejo', trigger: 'issue.opened' },
        actions: [{ kind: 'ask-resident', resident: 'agent-1', instruction: 'Triage issue' }],
        history: [
          {
            id: 'run-fail-1',
            at: NOW - 120_000,
            status: 'failed',
            outcome: 'failed',
            by: 'system',
            reason: 'Webhook signature expired',
            receipts: [{ index: 0, kind: 'ask-resident', status: 'failed', detail: 'Token missing' }],
          },
        ],
      },
    ])
    mockStore.setKind('schedule', [
      {
        id: 'sched-agent',
        rev: 1,
        title: 'Friday wrap-up',
        owner: 'agent-1',
        every: 'Fri 16:00',
        paused: false,
        authorizer: 'member-1',
        origin: { sessionId: 'sess-other', residentId: 'agent-1' },
        triggerSpec: { kind: 'schedule', weekly: { days: [5], minute: 960 } },
        actions: [{ kind: 'notify', text: 'Post weekly summary' }],
        history: [{ id: 'run-ok-1', at: NOW - 300_000, status: 'ok', outcome: 'succeeded', by: 'system' }],
      },
    ])

    const { bridge, setDraft, focusComposer, openAutomationsPanel } = createTestBridge({ mockStore })
    const tabInfo = createMockTabInfo(true)
    render(<AutomationsTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} now={NOW} />)

    const inSessionSection = screen.getByRole('region', { name: 'In this session' })
    const alsoRunsSection = screen.getByRole('region', { name: 'Juniper also runs' })
    expect(within(inSessionSection).getByText('Triage new issues')).toBeTruthy()
    expect(within(alsoRunsSection).getByText('Friday wrap-up')).toBeTruthy()

    // Failed row offers "Look into it" (puts prepared question in composer without sending) and "Run again".
    fireEvent.click(within(inSessionSection).getByRole('button', { name: 'Look into it' }))
    expect(setDraft).toHaveBeenCalledTimes(1)
    const preparedText = String(setDraft.mock.calls[0]?.[0] ?? '')
    expect(preparedText).toContain('Triage new issues')
    expect(preparedText).toContain('Webhook signature expired')
    expect(preparedText).toContain('Token missing')
    expect(focusComposer).toHaveBeenCalledTimes(1)

    fireEvent.click(within(inSessionSection).getByRole('button', { name: 'Run again' }))
    await vi.waitFor(() => {
      expect(mockStore.actCalls).toHaveBeenCalledWith('runNow', { kind: 'automation', id: 'rule-session' })
    })

    // Selecting the rule name opens its rule page in Automations.
    fireEvent.click(within(inSessionSection).getByRole('button', { name: 'Triage new issues' }))
    expect(window.location.hash).toBe('#/automations/rule-session')
    expect(openAutomationsPanel).toHaveBeenCalledTimes(1)

    // Live run update: a newly finished run updates the row without reload, and a disappeared rule vanishes cleanly.
    act(() => {
      mockStore.setKind('automation', [
        {
          id: 'rule-session',
          rev: 2,
          title: 'Triage new issues',
          owner: 'agent-1',
          trigger: 'integration:issue.opened',
          on: true,
          authorizer: 'member-1',
          origin: { sessionId: 'sess-1', residentId: 'agent-1' },
          history: [{ id: 'run-ok-2', at: NOW - 30_000, status: 'ok', outcome: 'succeeded', by: 'system' }],
        },
      ])
      mockStore.setKind('schedule', [])
    })
    expect(within(inSessionSection).queryByRole('button', { name: 'Look into it' })).toBeNull()
    expect(within(inSessionSection).getByText('just now')).toBeTruthy()
    expect(screen.queryByText('Friday wrap-up')).toBeNull()
  })

  it('asks for standing approval when turning on an external-action rule and supports New automation menu paths', async () => {
    const mockStore = createMockWorkspaceStore()
    mockStore.setKind('schedule', [
      {
        id: 'sched-ext',
        rev: 1,
        title: 'Post release digest',
        owner: 'agent-1',
        every: 'Mon 09:00',
        paused: true,
        authorizer: 'member-1',
        origin: { sessionId: 'sess-1', residentId: 'agent-1' },
        triggerSpec: { kind: 'schedule', weekly: { days: [1], minute: 540 } },
        actions: [{ kind: 'app-call', connection: 'conn-zulip', operation: 'message.send', input: { text: 'Digest' } }],
        history: [],
      },
    ])

    const { bridge, setDraft, openAutomationsPanel } = createTestBridge({ mockStore })
    const tabInfo = createMockTabInfo(true)
    render(<AutomationsTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} now={NOW} />)

    // Turning on a rule with an external send operation opens the standing approval dialog first.
    fireEvent.click(screen.getByRole('switch', { name: 'Post release digest' }))
    const dialog = screen.getByRole('dialog', { name: agentWindowEn['approve.title'] })
    expect(within(dialog).getByText(/Send message/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: agentWindowEn['approve.confirm'] }))

    await vi.waitFor(() => {
      expect(mockStore.actCalls).toHaveBeenCalledWith('updateSchedule', {
        id: 'sched-ext',
        patch: { approveExternal: true },
      })
      expect(mockStore.actCalls).toHaveBeenCalledWith('setSchedulePaused', {
        id: 'sched-ext',
        paused: false,
      })
    })

    // "New automation" -> "Describe it here" prepares composer without sending.
    fireEvent.click(screen.getByRole('button', { name: agentWindowEn['au.new'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: agentWindowEn['au.new.describe'] }))
    expect(setDraft).toHaveBeenCalledWith(agentWindowEn['au.describeDraft'])

    // "New automation" -> "From a template" picks a template and opens the rule editor with a draft.
    fireEvent.click(screen.getByRole('button', { name: agentWindowEn['au.new'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: agentWindowEn['au.new.template'] }))
    const tplDialog = screen.getByRole('dialog', { name: agentWindowEn['tpl.title'] })
    fireEvent.click(within(tplDialog).getByRole('button', { name: /Fix new bugs/ }))
    expect(window.location.hash).toMatch(/^#\/automations\/new\?draft=\d+$/)
    expect(openAutomationsPanel).toHaveBeenCalled()

    // "New automation" -> "Build it yourself" opens #/automations/new.
    fireEvent.click(screen.getByRole('button', { name: agentWindowEn['au.new'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: agentWindowEn['au.new.empty'] }))
    expect(window.location.hash).toBe('#/automations/new')
  })

  it('locks switches and manual runs when the member is a viewer or offline', () => {
    const mockStore = createMockWorkspaceStore({ viewer: true, link: 'reconnecting' })
    mockStore.setKind('automation', [
      {
        id: 'rule-1',
        rev: 1,
        title: 'Watch mentions',
        owner: 'agent-1',
        trigger: 'mention',
        on: true,
        authorizer: 'member-2',
        origin: { sessionId: 'sess-1' },
        history: [{ id: 'r1', at: NOW - 10_000, status: 'failed', outcome: 'failed', by: 'system' }],
      },
    ])
    const { bridge } = createTestBridge({ mockStore })
    const tabInfo = createMockTabInfo(true)
    render(<AutomationsTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} now={NOW} />)

    expect(screen.getByText(agentWindowEn.offline)).toBeTruthy()
    expect(screen.getByText(agentWindowEn.viewerNotice)).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Watch mentions' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Run again' }).hasAttribute('disabled')).toBe(true)
  })

  it('leaves the create button out of the empty tab for a viewer', () => {
    const mockStore = createMockWorkspaceStore({ viewer: true })
    const { bridge } = createTestBridge({ mockStore })
    const tabInfo = createMockTabInfo(true)
    render(<AutomationsTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} now={NOW} />)

    expect(screen.getByRole('heading', { name: 'No automations for Juniper yet' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: agentWindowEn['au.new'] })).toBeNull()
  })
})
