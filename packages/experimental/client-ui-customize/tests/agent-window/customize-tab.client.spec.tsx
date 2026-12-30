// @vitest-environment jsdom
/**
 * Unit tests for the agent-window right-sidebar Customize tab: deferred visible-only remote reads, loading/error/offline,
 * connected apps & account scope, skills & agent settings link, approval mode (with Full access confirmation), model
 * selection, short instruction, and "Use for every session of <agent>" resident persistence.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { CustomizeTabView } from '../../src/client/agent-window/CustomizeTab.tsx'
import { agentWindowEn, agentWindowZh } from '../../src/client/agent-window/locales.ts'
import { createMockTabInfo, createMockWorkspaceStore, createTestBridge } from './fixtures.client.ts'

afterEach(() => {
  cleanup()
})

describe('Agent-window Customize tab', () => {
  it('makes zero remote calls while the right sidebar is closed and aborts in-flight calls when hidden', async () => {
    let capturedSignal: AbortSignal | undefined
    const selectionRpc = vi.fn(async (_req: unknown, signal?: AbortSignal) => {
      capturedSignal = signal
      return { ok: true, value: ['conn-forgejo'] }
    })
    const skillsRpc = vi.fn(async () => ({ ok: true, value: { skills: [{ name: 'release-notes' }] } }))
    const loadModels = vi.fn(async () => undefined)

    const { bridge } = createTestBridge({
      services: {
        'remote.integrations': { selection: selectionRpc, select: vi.fn(async () => ({ ok: true })) },
        'remote.skills': { list: skillsRpc },
        modelDirectories: {
          directoryFor: () => ({
            store: {
              getSnapshot: () => ({ current: null, groups: [], status: 'ready', error: null }),
              subscribe: () => () => undefined,
            },
            load: loadModels,
            select: vi.fn(async () => ({ ok: true })),
          }),
        },
      },
    })
    const tabInfo = createMockTabInfo(false)

    const { rerender } = render(
      <CustomizeTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} />,
    )
    expect(selectionRpc).not.toHaveBeenCalled()
    expect(skillsRpc).not.toHaveBeenCalled()
    expect(loadModels).not.toHaveBeenCalled()

    // Opening the Customize tab starts the remote queries.
    tabInfo.setVisible(true)
    rerender(<CustomizeTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} />)
    await vi.waitFor(() => {
      expect(selectionRpc).toHaveBeenCalledTimes(1)
      expect(skillsRpc).toHaveBeenCalledTimes(1)
      expect(loadModels).toHaveBeenCalledTimes(1)
    })

    // Closing the right sidebar aborts the active visibility signal.
    tabInfo.setVisible(false)
    rerender(<CustomizeTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} />)
    expect(capturedSignal?.aborted).toBe(true)
  })

  it('renders Apps with scopes, Skills with agent-settings link, approval mode, model, and resident save without an unstored session instruction field', async () => {
    const mockStore = createMockWorkspaceStore()
    mockStore.setKind('skill', [
      {
        id: 'skill-review',
        rev: 1,
        name: ['代码审查规范', 'Code review rubric'],
        desc: ['审查要点', 'Review checklist'],
        body: 'Check contracts.',
        scope: 'space',
        on: true,
        agents: ['agent-1'],
        updatedAt: 1,
        by: 'member-1',
      },
      {
        id: 'skill-unassigned',
        rev: 1,
        name: ['未分配技能', 'Unassigned rubric'],
        desc: ['无智能体', 'Unassigned'],
        body: 'Unassigned body.',
        scope: 'space',
        on: true,
        agents: [],
        updatedAt: 1,
        by: 'member-1',
      },
    ])

    const selectionRpc = vi.fn(async () => ({ ok: true, value: ['conn-forgejo'] }))
    const selectAppsRpc = vi.fn(async () => ({ ok: true }))
    const sessionCommand = vi.fn(async () => ({ ok: true, value: { matched: true } }))
    const selectModelRpc = vi.fn(async () => ({ ok: true }))
    const openAgentProfile = vi.fn()

    const { bridge, openCustomizeTab } = createTestBridge({
      mockStore,
      services: {
        'remote.integrations': {
          selection: selectionRpc,
          select: selectAppsRpc,
        },
        'remote.skills': {
          list: vi.fn(async () => ({ ok: true, value: { skills: [{ name: 'Code review rubric' }] } })),
        },
        uiPeopleOpenAgentProfile: openAgentProfile,
        sessions: {
          binding: (id: string) => ({
            ctx: { sessionId: id },
            session: {
              command: sessionCommand,
              projections: {
                faceOf: () => ({
                  getSnapshot: () => ({ currentValue: 'workspace-write' }),
                  subscribe: () => () => undefined,
                }),
              },
            },
          }),
        },
        modelDirectories: {
          directoryFor: () => ({
            store: {
              getSnapshot: () => ({
                current: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
                groups: [{
                  id: 'anthropic',
                  name: 'Anthropic',
                  models: [
                    { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
                    { id: 'claude-opus-4-7', name: 'Claude Opus 4.7' },
                  ],
                }],
                status: 'ready',
                error: null,
              }),
              subscribe: () => () => undefined,
            },
            load: vi.fn(async () => undefined),
            select: selectModelRpc,
          }),
        },
      },
    })

    const tabInfo = createMockTabInfo(true)
    render(<CustomizeTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} />)

    // Wait for visible selection fetch: direct SelectionTarget payload, Forgejo on, Zulip off, unassigned skill off.
    await vi.waitFor(() => {
      expect(selectionRpc).toHaveBeenCalledWith({ kind: 'session', id: 'sess-1' }, expect.any(AbortSignal))
      expect(screen.getByText('moonweave/orsus, moonweave/docs')).toBeTruthy()
      expect(screen.getByText(agentWindowEn['cu.apps.off'])).toBeTruthy()
    })
    expect(screen.getByRole('switch', { name: 'Code review rubric' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('switch', { name: 'Unassigned rubric' }).getAttribute('aria-checked')).toBe('false')
    expect(document.querySelector('textarea')).toBeNull()

    // Toggle Zulip ON for this Session.
    fireEvent.click(screen.getByRole('switch', { name: 'Zulip' }))
    await vi.waitFor(() => {
      expect(selectAppsRpc).toHaveBeenCalledWith(
        { target: { kind: 'session', id: 'sess-1' }, connections: ['conn-forgejo', 'conn-zulip'] },
        undefined,
      )
    })

    // "+" buttons open the Customize Apps and Skills tabs.
    fireEvent.click(screen.getByRole('button', { name: agentWindowEn['cu.apps.connect'] }))
    expect(openCustomizeTab).toHaveBeenCalledWith('apps')
    fireEvent.click(screen.getByRole('button', { name: agentWindowEn['cu.skills.add'] }))
    expect(openCustomizeTab).toHaveBeenCalledWith('skills')

    // Toggling skill switch updates the resident agent's skill assignment; agent settings link opens resident profile.
    fireEvent.click(screen.getByRole('switch', { name: 'Code review rubric' }))
    await vi.waitFor(() => {
      expect(mockStore.actCalls).toHaveBeenCalledWith('assignSkill', {
        id: 'skill-review',
        agent: 'agent-1',
        assign: false,
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open Juniper settings' }))
    expect(openAgentProfile).toHaveBeenCalledWith('agent-1', 'overview')

    // Switch Changes mode to "Full access" -> confirms via FullAccessDialog before running `/permission danger-full-access`.
    fireEvent.click(screen.getByRole('button', { name: /Changes|Approve safe changes/i }))
    fireEvent.click(await screen.findByRole('option', { name: 'Full access' }))
    const confirmDialog = screen.getByRole('dialog', { name: agentWindowEn['cu.fullConfirm.title'] })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: agentWindowEn['cu.fullConfirm.action'] }))
    await vi.waitFor(() => {
      expect(sessionCommand).toHaveBeenCalledWith('/permission danger-full-access')
    })

    // Switch Session model to Claude Opus 4.7.
    fireEvent.click(screen.getByRole('button', { name: /Model|Claude Sonnet 4\.5/i }))
    fireEvent.click(await screen.findByRole('option', { name: /Claude Opus 4\.7/ }))
    await vi.waitFor(() => {
      expect(selectModelRpc).toHaveBeenCalledWith({ provider: 'anthropic', model: 'claude-opus-4-7' })
    })

    // Persist Apps, approval mode, and model onto the resident via "Use for every session of Juniper".
    expect(screen.getByText(agentWindowEn['cu.sessionOnly'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use for every session of Juniper' }))

    await vi.waitFor(() => {
      expect(selectAppsRpc).toHaveBeenCalledWith(
        { target: { kind: 'agent', id: 'agent-1' }, connections: ['conn-forgejo', 'conn-zulip'] },
      )
      expect(mockStore.actCalls).toHaveBeenCalledWith('saveAgentProfile', {
        id: 'agent-1',
        autonomy: 'full',
        model: 'anthropic/claude-opus-4-7',
      })
    })
  }, 15_000)

  it('reverts failed model selection and surfaces session skills errors even when workspace skills exist', async () => {
    const mockStore = createMockWorkspaceStore({ resident: false })
    mockStore.setKind('skill', [
      {
        id: 'skill-space',
        rev: 1,
        name: ['空间技能', 'Space skill'],
        desc: ['描述', 'Desc'],
        body: 'Body.',
        scope: 'space',
        on: true,
        agents: [],
        updatedAt: 1,
        by: 'member-1',
      },
    ])
    const selectModelRpc = vi.fn(async () => {
      throw new Error('offline')
    })
    const { bridge } = createTestBridge({
      mockStore,
      services: {
        'remote.skills': {
          list: vi.fn(async () => ({ ok: false })),
        },
        modelDirectories: {
          directoryFor: () => ({
            store: {
              getSnapshot: () => ({
                current: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
                groups: [{
                  id: 'anthropic',
                  name: 'Anthropic',
                  models: [
                    { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
                    { id: 'claude-opus-4-7', name: 'Claude Opus 4.7' },
                  ],
                }],
                status: 'ready',
                error: null,
              }),
              subscribe: () => () => undefined,
            },
            load: vi.fn(async () => undefined),
            select: selectModelRpc,
          }),
        },
      },
    })
    const tabInfo = createMockTabInfo(true)
    render(<CustomizeTabView sessionId="sess-plain" bridge={bridge} useTabInfo={tabInfo.useTabInfo} />)

    await vi.waitFor(() => {
      expect(screen.getByText(agentWindowEn['error.skills.desc'])).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: /Model|Claude Sonnet 4\.5/i }))
    fireEvent.click(await screen.findByRole('option', { name: /Claude Opus 4\.7/ }))
    await vi.waitFor(() => {
      expect(selectModelRpc).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('button', { name: /Model/i }).textContent).toContain('Claude Sonnet 4.5')
    })
  })

  it('hides resident-wide persistence for non-resident Sessions or viewers and renders loading, error, and Chinese copy', () => {
    const nonResidentStore = createMockWorkspaceStore({ resident: false, link: 'closed' })
    nonResidentStore.setKind('plugin', [], 'loading')
    const { bridge, reloadApps } = createTestBridge({
      mockStore: nonResidentStore,
      locale: 'zh',
      appsStatus: 'absent',
    })
    const tabInfo = createMockTabInfo(true)
    render(<CustomizeTabView sessionId="sess-plain" bridge={bridge} useTabInfo={tabInfo.useTabInfo} />)

    expect(screen.getByText(agentWindowZh.offline)).toBeTruthy()
    expect(screen.getByRole('status', { name: agentWindowZh['loading.customize'] })).toBeTruthy()

    // Error state with Retry.
    act(() => {
      nonResidentStore.setKind('plugin', [], 'error')
      nonResidentStore.setKind('skill', [], 'error')
    })
    fireEvent.click(screen.getByRole('button', { name: agentWindowZh.retry }))
    expect(nonResidentStore.refetchCalls).toHaveBeenCalledWith('skill')
    expect(reloadApps).toHaveBeenCalled()

    // Ready state for non-resident Session shows "仅对当前会话生效。" without resident-wide save action.
    act(() => {
      nonResidentStore.setLink('live')
      nonResidentStore.setKind('plugin', [], 'ready')
      nonResidentStore.setKind('skill', [], 'ready')
    })
    expect(screen.getByText(agentWindowZh['cu.sessionOnly'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: /所有会话/ })).toBeNull()

    // Once workspace-scoped skills are present in a non-resident Session, the footer honestly clarifies skill scope.
    act(() => {
      nonResidentStore.setKind('skill', [{
        id: 'skill-global',
        rev: 1,
        name: ['全局技能', 'Global skill'],
        desc: ['描述', 'Desc'],
        body: 'Body.',
        scope: 'space',
        on: true,
        agents: [],
        updatedAt: 1,
        by: 'member-1',
      }], 'ready')
    })
    expect(screen.getByText(agentWindowZh['cu.sessionOnlyWithSpaceSkills'])).toBeTruthy()
  })

  it('allows toggling plugin-scoped skills per resident agent via assignSkill', async () => {
    const mockStore = createMockWorkspaceStore({ resident: true })
    mockStore.setKind('skill', [
      {
        id: 'plugin-skill-1',
        rev: 1,
        name: ['内置研究技能', 'Builtin research skill'],
        desc: ['说明', 'Description'],
        body: 'Instructions.',
        scope: 'plugin',
        on: true,
        agents: [],
        updatedAt: 1,
        by: 'system',
      },
    ])
    const { bridge } = createTestBridge({ mockStore })
    const tabInfo = createMockTabInfo(true)
    render(<CustomizeTabView sessionId="sess-1" bridge={bridge} useTabInfo={tabInfo.useTabInfo} />)

    const sw = screen.getByRole<HTMLButtonElement>('switch', { name: 'Builtin research skill' })
    expect(sw.disabled).toBe(false)
    expect(sw.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(sw)
    await vi.waitFor(() => {
      expect(mockStore.actCalls).toHaveBeenCalledWith('assignSkill', {
        id: 'plugin-skill-1',
        agent: 'agent-1',
        assign: true,
      })
    })
  })
})
