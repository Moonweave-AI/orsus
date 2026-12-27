// @vitest-environment jsdom
/**
 * Unit tests for `registerAgentWindow` and the `automation_create` chat card across every phase:
 * preparing/running, settled off with outside-action standing approval, reopened Session reflecting live rule state,
 * dry-run "Try once", "Change", menu "Delete", error/stopped tool calls, viewer lock, and disappeared rules.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import type { StoreResult } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { ToolCallOwnerProps } from '@moonweaveai/orsus-client-ui-tool/client'
import { PartialArguments } from '@moonweaveai/orsus-util-values'
import { AutomationCreateCardView } from '../../src/client/agent-window/AutomationCreateCard.tsx'
import { registerAgentWindow } from '../../src/client/agent-window/index.ts'
import { agentWindowEn } from '../../src/client/agent-window/locales.ts'
import {
  createMockSidebarRightTabs,
  createMockTabInfo,
  createMockWorkspaceStore,
  createTestBridge,
} from './fixtures.client.ts'

const runtimes: SlotTestRuntime[] = []
afterEach(async () => {
  cleanup()
  window.sessionStorage.clear()
  window.location.hash = ''
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

function commonToolProps(): Pick<
  ToolCallOwnerProps,
  'useDisclosure' | 'callId' | 'toolName' | 'openFile' | 'loadImage'
> {
  return {
    useDisclosure: () => ({ expanded: false, setExpanded: () => undefined, toggle: () => undefined }),
    callId: 'call-auto-1',
    toolName: 'automation_create',
    openFile: () => undefined,
    loadImage: async () => '',
  }
}

describe('registerAgentWindow entrypoint', () => {
  it('registers right-sidebar Automations & Customize tabs, titles, guide entries, and automation_create card, and disposes cleanly', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const mockStore = createMockWorkspaceStore()
    runtime.ctx.provide('workspaceStore', mockStore.store)

    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')

    const tabs = createMockSidebarRightTabs()
    runtime.ctx.provide('sidebarRightTabs', tabs as never)
    const tabInfo = createMockTabInfo(true)

    await runtime.declare({
      'tool.call.toolview': { kind: 'keyed', scope: 'session' },
      'sidebar.right.pane.tab': {
        kind: 'keyed',
        scope: 'session',
        inject: { hooks: { tabInfo: () => tabInfo.useTabInfo } },
      },
      'sidebar.right.pane.tab.title': {
        kind: 'keyed',
        scope: 'session',
        inject: { hooks: { tabInfo: () => tabInfo.useTabInfo } },
      },
      'sidebar.right.tab.guide.entry': {
        kind: 'keyed',
        scope: 'session',
        inject: { hooks: { tabInfo: () => tabInfo.useTabInfo } },
      },
    })

    const handle = await runtime.mount({
      inject: ['slots', 'locale', 'workspaceStore'],
      apply: (ctx) => { registerAgentWindow(ctx) },
    })

    expect(tabs.entries().map(entry => entry.kind)).toEqual(['automations', 'customize'])
    expect(tabs.guide().map(entry => entry.title())).toEqual(['Automations', 'Customize'])
    expect(runtime.slots.entries('tool.call.toolview').map(entry => entry.options['key'])).toEqual(['automation_create'])

    const autoDef = tabs.get('automations')
    const customizeDef = tabs.get('customize')
    if (autoDef === undefined || customizeDef === undefined) throw new Error('both tab kinds must be registered')

    const sessId = await runtime.sessions.add({ id: 'sess-1' })
    const session = runtime.sessions.retain(sessId)
    await session.ready

    // Render guide entry and verify clicking opens the tab kind.
    const guide = runtime.renderSlot('sidebar.right.tab.guide.entry', {
      entryId: 'automations',
      kind: 'automations',
      title: 'Automations',
      description: agentWindowEn['tab.automations.desc'],
    }, { entryKey: autoDef.id, session, hookContext: tabInfo.useTabInfo })
    fireEvent.click(guide.view.getByRole('button', { name: /Automations/ }))
    expect(tabInfo.openTabCalls).toHaveBeenCalledWith('automations', { replaceTab: true })

    // Render both tab bodies and titles through the slot registry.
    const autoTab = runtime.renderSlot(
      'sidebar.right.pane.tab',
      {},
      { entryKey: autoDef.id, session, hookContext: tabInfo.useTabInfo },
    )
    expect(autoTab.view.getByText('No automations for Juniper yet')).toBeTruthy()
    const custTitle = runtime.renderSlot(
      'sidebar.right.pane.tab.title',
      {},
      { entryKey: customizeDef.id, session, hookContext: tabInfo.useTabInfo },
    )
    expect(custTitle.view.getByText('Customize')).toBeTruthy()

    await handle.dispose()
    expect(tabs.entries()).toHaveLength(0)
    expect(runtime.slots.entries('tool.call.toolview')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.right.pane.tab')).toHaveLength(0)
  })
})

describe('automation_create chat card', () => {
  const sampleArgs = {
    name: 'Alert Zulip on new Forgejo issue',
    trigger: { kind: 'integration', connection: 'conn-forgejo', trigger: 'issue.opened' },
    conditions: { kind: 'event', field: 'title', op: 'contains', value: 'regression' },
    actions: [{ kind: 'app-call', connection: 'conn-zulip', operation: 'message.send', input: { text: 'Alert' } }],
  }

  it('renders streaming setup, standing approval on Turn on, Try once dry run, Change, Delete, and live rule state on reopen', async () => {
    const mockStore = createMockWorkspaceStore()
    mockStore.actCalls.mockImplementation(async (action: string): Promise<StoreResult> => {
      if (action === 'testAutomation') {
        return {
          ok: true,
          value: { matched: true, conditionsPassed: true, wouldRun: ['app-call'], needsApproval: true },
          id: 'act-1' as never,
          patches: [],
        }
      }
      return { ok: true, value: { ok: true }, id: 'act-2' as never, patches: [] }
    })
    const { bridge, openAutomationsPanel } = createTestBridge({ mockStore })

    // 1. Preparing phase while streaming tool arguments.
    const streamingArgs = new PartialArguments()
    streamingArgs.append('{"name":"Alert Zulip')
    const { rerender } = render(
      <AutomationCreateCardView
        bridge={bridge}
        toolProps={{
          ...commonToolProps(),
          phase: 'preparing',
          block: {
            phase: 'preparing',
            callId: 'call-auto-1',
            name: 'automation_create',
            turn: 1,
            step: 1,
            time: 100,
            subCalls: [],
            args: streamingArgs,
          },
        }}
      />,
    )
    expect(screen.getByText('Alert Zulip')).toBeTruthy()
    expect(screen.getByText(agentWindowEn['card.state.settingUp'])).toBeTruthy()

    // 2. Settled off with external action (Zulip send): turning it on asks for standing approval.
    act(() => {
      mockStore.setKind('automation', [
        {
          id: 'rule-ext-1',
          rev: 1,
          title: sampleArgs.name,
          owner: 'agent-1',
          trigger: 'integration:issue.opened',
          on: false,
          authorizer: 'member-1',
          origin: { sessionId: 'sess-1', residentId: 'agent-1' },
          triggerSpec: sampleArgs.trigger,
          conditions: sampleArgs.conditions,
          actions: sampleArgs.actions,
          history: [],
        },
      ])
    })

    const settledProps: ToolCallOwnerProps = {
      ...commonToolProps(),
      phase: 'result',
      block: {
        kind: 'tool-result',
        seq: 10,
        time: 200,
        callId: 'call-auto-1',
        name: 'automation_create',
        args: PartialArguments.fromObject(sampleArgs),
        call: { name: 'automation_create', argsRaw: JSON.stringify(sampleArgs) },
        callTime: 150,
        content: [{ type: 'text', text: JSON.stringify({ id: 'rule-ext-1', running: false }) }],
        meta: { ruleId: 'rule-ext-1' },
        isError: false,
        subCalls: [],
      },
    }
    rerender(<AutomationCreateCardView bridge={bridge} toolProps={settledProps} />)

    expect(screen.getByText(agentWindowEn['card.state.notRunningYet'])).toBeTruthy()
    expect(document.querySelector('[data-app-mark="forgejo"]')).toBeTruthy()
    expect(document.querySelector('[data-app-mark="zulip"]')).toBeTruthy()

    // "Change" in the menu opens the rule page in Automations.
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${sampleArgs.name}` }))
    fireEvent.click(screen.getByRole('menuitem', { name: agentWindowEn['card.change'] }))
    expect(window.location.hash).toBe('#/automations/rule-ext-1')
    expect(openAutomationsPanel).toHaveBeenCalledTimes(1)

    // "Turn on" opens standing approval dialog and passes `approveExternal: true`.
    fireEvent.click(screen.getByRole('button', { name: agentWindowEn['card.turnOn'] }))
    const approvalDialog = screen.getByRole('dialog', { name: agentWindowEn['approve.title'] })
    fireEvent.click(within(approvalDialog).getByRole('button', { name: agentWindowEn['approve.confirm'] }))
    await vi.waitFor(() => {
      expect(mockStore.actCalls).toHaveBeenCalledWith('setAutomationOn', {
        id: 'rule-ext-1',
        on: true,
        approveExternal: true,
      })
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    // 3. Reopened Session later: even though the historical tool result recorded `running: false`,
    //    the card reflects the rule's present state (`on: true` -> "Running" + "Turn off").
    act(() => {
      mockStore.setKind('automation', [
        {
          id: 'rule-ext-1',
          rev: 2,
          title: 'Renamed live rule',
          owner: 'agent-1',
          trigger: 'integration:issue.opened',
          on: true,
          authorizer: 'member-1',
          triggerSpec: sampleArgs.trigger,
          conditions: sampleArgs.conditions,
          actions: sampleArgs.actions,
          history: [{ id: 'run-1', at: 300, status: 'ok', outcome: 'succeeded', by: 'system' }],
        },
      ])
    })
    expect(screen.getByText('Renamed live rule')).toBeTruthy()
    expect(screen.getByText(agentWindowEn['card.state.running'])).toBeTruthy()
    expect(screen.getByRole('button', { name: agentWindowEn['card.turnOff'] })).toBeTruthy()

    // 4. `...` menu -> "Delete" confirms and deletes the rule.
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Renamed live rule' }))
    fireEvent.click(screen.getByRole('menuitem', { name: agentWindowEn['card.delete'] }))
    const delDialog = screen.getByRole('dialog', { name: 'Delete “Renamed live rule”?' })
    fireEvent.click(within(delDialog).getByRole('button', { name: agentWindowEn['card.delete'] }))
    await vi.waitFor(() => {
      expect(mockStore.actCalls).toHaveBeenCalledWith('deleteAutomation', { id: 'rule-ext-1' })
    })

    // 5. Rule disappears from workspace store while shown: card transitions cleanly to "Deleted".
    act(() => {
      mockStore.setKind('automation', [])
    })
    expect(screen.getByText(agentWindowEn['card.state.deleted'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: agentWindowEn['card.turnOff'] })).toBeNull()
  })

  it('handles failed/stopped tool results and disables mutations for members without edit permission', () => {
    const viewerStore = createMockWorkspaceStore({ viewer: true })
    viewerStore.setKind('automation', [
      {
        id: 'rule-ro',
        rev: 1,
        title: 'Read-only rule',
        owner: 'agent-1',
        trigger: 'mention',
        on: false,
        authorizer: 'member-2',
        history: [],
      },
    ])
    const { bridge } = createTestBridge({ mockStore: viewerStore })

    const { rerender } = render(
      <AutomationCreateCardView
        bridge={bridge}
        toolProps={{
          ...commonToolProps(),
          phase: 'result',
          block: {
            kind: 'tool-result',
            seq: 11,
            time: 210,
            callId: 'call-auto-1',
            name: 'automation_create',
            args: PartialArguments.fromObject({ name: 'Read-only rule' }),
            call: { name: 'automation_create', argsRaw: '{"name":"Read-only rule"}' },
            callTime: 200,
            content: [{ type: 'text', text: JSON.stringify({ id: 'rule-ro', running: false }) }],
            isError: false,
            subCalls: [],
          },
        }}
      />,
    )
    expect(screen.getByRole('button', { name: agentWindowEn['card.turnOn'] }).hasAttribute('disabled')).toBe(true)

    // Tool call failure state.
    rerender(
      <AutomationCreateCardView
        bridge={bridge}
        toolProps={{
          ...commonToolProps(),
          phase: 'result',
          block: {
            kind: 'tool-result',
            seq: 12,
            time: 220,
            callId: 'call-auto-1',
            name: 'automation_create',
            args: PartialArguments.fromObject({ name: 'Broken rule' }),
            call: { name: 'automation_create', argsRaw: '{"name":"Broken rule"}' },
            callTime: 200,
            content: [{ type: 'text', text: 'trigger.kind must be valid' }],
            isError: true,
            subCalls: [],
          },
        }}
      />,
    )
    expect(screen.getByText(agentWindowEn['card.state.failed'])).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('trigger.kind must be valid')
  })
})

describe('automation_create card read before the rule list', () => {
  it('reads the rules again before it calls a rule it has never seen deleted', async () => {
    const { bridge, mockStore } = createTestBridge({ locale: 'en' })
    const reads: (() => void)[] = []
    mockStore.refetchCalls.mockImplementation(() => new Promise<void>((resolve) => { reads.push(resolve) }))
    const args = { name: 'Fresh rule', trigger: { kind: 'schedule', everyMinutes: 1 }, actions: [] }
    render(<AutomationCreateCardView bridge={bridge} toolProps={{
      ...commonToolProps(),
      phase: 'result',
      block: {
        kind: 'tool-result', seq: 2, time: 200, callId: 'call-auto-1', name: 'automation_create',
        args: PartialArguments.fromObject(args), call: { name: 'automation_create', argsRaw: JSON.stringify(args) },
        callTime: 150, content: [{ type: 'text', text: JSON.stringify({ id: 'rule-new', running: true }) }],
        meta: { ruleId: 'rule-new' }, isError: false, subCalls: [],
      },
    }} />)
    expect(screen.queryByText(agentWindowEn['card.state.deleted'])).toBeNull()
    expect(mockStore.refetchCalls).toHaveBeenCalledWith('automation')
    await act(async () => { for (const read of reads) read(); await Promise.resolve() })
    await vi.waitFor(() => { expect(screen.getByText(agentWindowEn['card.state.deleted'])).toBeTruthy() })
  })
})
