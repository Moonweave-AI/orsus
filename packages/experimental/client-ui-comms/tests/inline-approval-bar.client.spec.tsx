// @vitest-environment jsdom
/** InlineApprovalBar: queue badge, in-flight click guard, and failure reporting for each action. */
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { scopesOf } from '@moonweaveai/orsus-client-ui-approval/client'
import type { InboxEntity } from '../src/kinds.ts'
import { InlineApprovalBar, type InlineApprovalAct, type InlineApprovalLabels } from '../src/shared/InlineApprovalBar.tsx'

afterEach(cleanup)

const labels: InlineApprovalLabels = {
  barAria: 'Approval',
  needsPermission: 'Needs permission',
  moreCount: '+2 more',
  allowOnce: 'Allow once',
  allowSession: 'Allow similar in this session',
  allowJob: 'Allow similar in this job',
  allowAlways: 'Allow similar from now on',
  similar: what => `Similar: ${what}`,
  reject: 'Reject',
  failed: 'Action failed',
  details: 'Details',
  hideDetails: 'Hide details',
}

function entry(patch: Partial<InboxEntity> = {}): InboxEntity {
  return {
    id: EntityId('in-1'), rev: 1, kind: 'approval', agent: 'scout', title: 'Run bash', body: 'Scout wants bash',
    status: 'open', at: 1000, unread: true, later: false, repeatable: true, dismissed: false, questions: [], actions: 0,
    ...patch,
  }
}

interface BarProps { current?: InboxEntity; pendingCount?: number; labels?: InlineApprovalLabels }

function renderBar(act: InlineApprovalAct, props: BarProps = {}): void {
  render(
    <InlineApprovalBar
      current={props.current ?? entry()}
      agentName="Scout"
      pendingCount={props.pendingCount ?? 1}
      dataAttr="data-session-approval"
      act={act}
      labels={props.labels ?? labels}
    />,
  )
}

describe('InlineApprovalBar', () => {
  it('shows the queue badge only when more approvals wait and the label exists', () => {
    renderBar(() => Promise.resolve({ ok: true }), { pendingCount: 3 })
    expect(screen.getByText('+2 more')).toBeTruthy()
    cleanup()
    renderBar(() => Promise.resolve({ ok: true }), { pendingCount: 3, labels: { ...labels, moreCount: undefined } })
    expect(screen.queryByText('+2 more')).toBeNull()
    cleanup()
    renderBar(() => Promise.resolve({ ok: true }), { pendingCount: 1 })
    expect(screen.queryByText('+2 more')).toBeNull()
  })

  it('hides the session grant for a single-use request and skips the charter sync for tool plugins', async () => {
    const act = vi.fn<InlineApprovalAct>(() => Promise.resolve({ ok: true }))
    renderBar(act, { current: entry({ repeatable: false, plugin: 'tool:bash' }) })
    expect(screen.queryByRole('button', { name: 'Allow similar in this session' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Allow similar from now on' }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('allowRequest', { id: 'in-1', scope: 'always' }) })
    expect(act).toHaveBeenCalledTimes(1)
  })

  it('offers only the scopes the Host accepts', () => {
    renderBar(() => Promise.resolve({ ok: true }), { current: entry({ sessionless: true }) })
    expect(screen.queryByRole('button', { name: 'Allow similar in this session' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Allow similar from now on' })).toBeTruthy()
    cleanup()
    renderBar(() => Promise.resolve({ ok: true }), { current: entry({ repeatable: false, onceOnly: true }) })
    expect(screen.queryByRole('button', { name: 'Allow similar in this session' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Allow similar from now on' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy()
  })

  it('grants for the session when the request is repeatable', async () => {
    const act = vi.fn<InlineApprovalAct>(() => Promise.resolve({ ok: true }))
    renderBar(act)
    fireEvent.click(screen.getByRole('button', { name: 'Allow similar in this session' }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('allowRequest', { id: 'in-1', scope: 'session' }) })
  })

  it('ignores clicks on the next approval while the previous action is still running', async () => {
    let finish: (outcome: { ok: boolean }) => void = () => undefined
    const act = vi.fn<InlineApprovalAct>(() => new Promise((resolve) => { finish = resolve }))
    const bar = (current: InboxEntity): ReactNode => (
      <InlineApprovalBar current={current} agentName="Scout" pendingCount={1} dataAttr="data-session-approval" act={act} labels={labels} />
    )
    const view = render(bar(entry()))
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(act).toHaveBeenCalledTimes(1)
    // The next queued approval is not marked busy, so its buttons are enabled but must not start a second action.
    view.rerender(bar(entry({ id: EntityId('in-2') })))
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(act).toHaveBeenCalledTimes(1)
    finish({ ok: true })
    await waitFor(() => { expect(act).toHaveBeenCalledTimes(1) })
  })

  it('reports a failed allow and clears the alert on retry', async () => {
    const act = vi.fn<InlineApprovalAct>(() => Promise.resolve({ ok: false }))
    renderBar(act)
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Action failed')
    act.mockResolvedValueOnce({ ok: true })
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('reports a rejected allow', async () => {
    renderBar(() => Promise.reject(new Error('offline')))
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
  })

  it('grants always via allowRequest without calling legacy setAccess', async () => {
    const act = vi.fn<InlineApprovalAct>(() => Promise.resolve({ ok: true }))
    renderBar(act, { current: entry({ plugin: '@moonweaveai/orsus-tool-bash' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Allow similar from now on' }))
    await waitFor(() => { expect(act).toHaveBeenCalledExactlyOnceWith('allowRequest', { id: 'in-1', scope: 'always' }) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('strips Arguments blocks and Draft prefix, shows compact preview, and expands full arguments on Details toggle', () => {
    const argsJson = JSON.stringify({ command: 'rm -rf /tmp/build && npm run build', cwd: '/repo' })
    renderBar(() => Promise.resolve({ ok: true }), {
      current: entry({
        title: 'Draft: Run build',
        body: `Run workspace build\nArguments: ${argsJson}`,
        toolCall: { toolName: 'bash', sessionId: 's1', arguments: argsJson },
      }),
      labels: { ...labels, needsPermission: 'Scout needs permission: Draft: Run build' },
    })
    expect(screen.getByText('Scout needs permission: Run build')).toBeTruthy()
    expect(screen.getByText('Run workspace build')).toBeTruthy()
    expect(screen.getByText('rm -rf /tmp/build && npm run build')).toBeTruthy()
    expect(document.querySelector('[data-approval-details]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(document.querySelector('[data-approval-details]')?.textContent).toContain('/repo')
    fireEvent.click(screen.getByRole('button', { name: 'Hide details' }))
    expect(document.querySelector('[data-approval-details]')).toBeNull()
  })

  it('reports a failed and a rejected deny', async () => {
    const act = vi.fn<InlineApprovalAct>(() => Promise.resolve({ ok: false }))
    renderBar(act)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    cleanup()
    renderBar(() => Promise.reject(new Error('offline')))
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
  })

  it('hides multi-use scopes and pluginId on freshApproval items and returns only once from scopesOf', async () => {
    const act = vi.fn<InlineApprovalAct>(() => Promise.resolve({ ok: true }))
    const fresh = entry({
      repeatable: true,
      plugin: 'mcp:crm',
      toolCall: { toolName: 'mcp__crm__send_email', sessionId: 's1', pluginId: 'mcp:crm', freshApproval: true },
    })
    expect(scopesOf(fresh)).toEqual(['once'])
    expect(scopesOf(entry({ repeatable: true }))).toEqual(['once', 'session', 'hour', 'always'])
    expect(scopesOf(entry({ repeatable: false }))).toEqual(['once', 'always'])
    renderBar(act, { current: fresh })
    expect(screen.queryByRole('button', { name: 'Allow similar in this session' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Allow similar from now on' })).toBeNull()
    expect(screen.queryByText('mcp:crm')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    await waitFor(() => { expect(act).toHaveBeenCalledExactlyOnceWith('allowRequest', { id: 'in-1', scope: 'once' }) })
  })
})

describe('InlineApprovalBar with what is similar', () => {
  const toolCall = { toolName: 'bash', sessionId: 's1', similar: { en: 'docker commands', zh: 'docker 命令' } }

  it('offers the standing answers of a request that is not repeatable, says what they cover, and sends their scope', async () => {
    const act = vi.fn(() => Promise.resolve({ ok: true }))
    renderBar(act, { current: entry({ repeatable: false, toolCall }) })
    expect(screen.getByText('Similar: docker commands')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Allow similar from now on' }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('allowRequest', { id: 'in-1', scope: 'always' }) })
    expect(screen.getByRole('button', { name: 'Allow similar in this session' })).toBeTruthy()
  })

  it('offers only one allow for a call that needs its own decision', () => {
    renderBar(() => Promise.resolve({ ok: true }), { current: entry({ toolCall: { ...toolCall, freshApproval: true } }) })
    expect(screen.queryByRole('button', { name: 'Allow similar from now on' })).toBeNull()
    expect(screen.queryByText(/Similar:/u)).toBeNull()
  })
})
