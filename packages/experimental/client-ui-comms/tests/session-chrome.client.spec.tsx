// @vitest-environment jsdom
/** Composer permission seat, branch seat, and checkpoint controls. */
import { cleanup, fireEvent, render, screen, waitFor, within, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AllowanceEntity, PersonEntity, SessionEntity } from '../src/kinds.ts'
import { SessionChrome, SessionPermissionSeat, workSessionOf, type SessionChromeProps } from '../src/session/SessionChrome.tsx'
import { en } from '../src/session/locales.ts'

afterEach(cleanup)

const sid = (value: string): SessionId => value as SessionId

const session = (patch: Partial<SessionEntity> = {}): SessionEntity =>
  ({ id: EntityId('w1'), rev: 1, title: 'Fix login timeout', agent: 'atlas', status: 'running', created: 1, sessionId: 'product-1', ...patch })
const view = (items: readonly SessionEntity[], status: KindView<SessionEntity>['status'] = 'ready'): KindView<SessionEntity> =>
  ({ status, refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) })

interface SetupOptions {
  items?: readonly SessionEntity[]
  status?: KindView<SessionEntity>['status']
  /** Answer of every workspace action. */
  outcome?: unknown
  allowances?: readonly AllowanceEntity[]
  blank?: boolean
  sessionsById?: Readonly<Record<SessionId, SessionSummary>>
  projections?: Readonly<Record<string, unknown>>
  chatLegacy?: { readonly nodes: readonly unknown[]; readonly runningCalls: readonly unknown[] }
  people?: readonly PersonEntity[]
  projectGit?: SessionChromeProps['projectGit']
  projectGitUnavailable?: boolean
  /** The Session belongs to no registered project. */
  outsideProjects?: boolean
  worktree?: Pick<SessionChromeProps, 'useWorktrees' | 'refreshWorktree' | 'runWorktree'>
}

function setup(options: SetupOptions = {}) {
  const act = vi.fn(() => Promise.resolve(options.outcome ?? { ok: true }))
  const openSession = vi.fn()
  const forkSession = vi.fn(() => Promise.resolve())
  const refreshProjectGit = vi.fn()
  const byId = options.sessionsById ?? {
    [sid('product-1')]: {
      id: sid('product-1'),
      displayTitle: 'Fix login timeout',
      running: false,
      retainedBy: {},
      blank: options.blank ?? false,
      updatedAt: 1000,
    },
  }
  const props = {
    sessionId: sid('product-1'),
    act: act as never,
    openSession,
    forkSession,
    t: makeTranslate(en),
    useSession: <T,>(select: (s: { readonly blank: boolean }) => T) => select({ blank: options.blank ?? false }),
    useSessions: <T,>(select: (s: { readonly byId: Readonly<Record<SessionId, SessionSummary>> }) => T) => select({ byId }),
    useProjection: (key: string) => options.projections?.[key],
    useConversation: <T,>(select: (s: { readonly views: { readonly get: (target: string) => unknown } }) => T) => select({
      views: {
        get: (target: string) => target === 'chat' && options.chatLegacy !== undefined ? { legacy: options.chatLegacy } : undefined,
      },
    }),
    useWorkSessions: <T,>(select: (v: KindView<SessionEntity>) => T) => select(view(options.items ?? [], options.status ?? 'ready')),
    useAllowances: <T,>(select: (v: readonly AllowanceEntity[]) => T) => select(options.allowances ?? []),
    usePeople: <T,>(select: (v: readonly PersonEntity[]) => T) => select(options.people ?? [{ id: EntityId('atlas'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false }]),
    projectGit: options.projectGit,
    projectGitUnavailable: options.projectGitUnavailable,
    refreshProjectGit: options.outsideProjects === true ? undefined : refreshProjectGit,
    ...options.worktree,
  } as never as SessionChromeProps
  const toasts: string[] = []
  render(<kit.LabToastContext.Provider value={({ title }) => { toasts.push(title) }}><div data-composer-footer="">
    <SessionPermissionSeat {...props} />
    <SessionChrome {...props} />
  </div></kit.LabToastContext.Provider>)
  return { toasts, act, openSession, forkSession, refreshProjectGit, props }
}

describe('SessionChrome', () => {
  it('finds the work session by the product session id', () => {
    expect(workSessionOf([session({ sessionId: 'other' }), session()], 'product-1')?.id).toBe('w1')
    expect(workSessionOf([session({ sessionId: 'other' })], 'product-1')).toBeUndefined()
  })

  it('keeps the permission and branch seats on blank sessions and renders no Plan or Output toggles', () => {
    setup({ blank: true })
    expect(screen.queryByRole('button', { name: 'Plan (floating)' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Output (floating)' })).toBeNull()
    expect(screen.getByRole('button', { name: /^Access mode, current:/ }).closest('[data-session-seat="permission"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Branches' }).closest('[data-session-seat="branch"]')).toBeTruthy()
  })

  it('drops the branch seat of a session outside every project', () => {
    setup({ outsideProjects: true })
    expect(screen.queryByRole('button', { name: 'Branches' })).toBeNull()
  })

  it('shows the default permission mode while no agent is bound to a session', () => {
    setup({ items: [], people: [] })
    expect(screen.getByRole('button', { name: /^Access mode, current:/ }).textContent).toContain('Approve for me')
  })

  it('opens a dedicated Grants popover with only the 3 unified permission modes and no per-tool allowance rows', () => {
    const allowances: AllowanceEntity[] = [
      { id: EntityId('al1'), rev: 1, agent: 'atlas', capability: 'run-code', scope: 'session', by: 'chika', createdAt: 1000, status: 'active', uses: 1 },
    ]
    setup({
      items: [],
      allowances,
      projections: { permissions: { currentValue: 'workspace-write' } },
    })
    const permBtn = screen.getByRole('button', { name: /^Access mode, current:/ })
    expect(permBtn.textContent).not.toContain('1')
    fireEvent.click(permBtn)
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: /Approve for me/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Revoke Run code in the sandbox' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Allow Type into the terminal for 1 hour' })).toBeNull()
  })

  it('shows the project Git branch on the footer chip and keeps session branches in its dialog', () => {
    const { refreshProjectGit } = setup({ projectGit: {
      repository: true, branch: 'feature/inbox', detached: false, ahead: 0, behind: 0,
      staged: 0, unstaged: 0, untracked: 0, conflicted: 0,
    } })
    const branch = screen.getByRole('button', { name: 'Working branch · feature/inbox' })
    expect(branch.closest('[data-composer-footer]')).toBeTruthy()
    expect(branch.textContent).toContain('feature/inbox')
    fireEvent.click(branch)
    expect(refreshProjectGit).toHaveBeenCalledOnce()
    const dialog = screen.getByRole('dialog', { name: 'Branches' })
    expect(within(dialog).getByText('Project Git branch: feature/inbox')).toBeTruthy()
    expect(within(dialog).getByText(en.branchesOfSession)).toBeTruthy()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Branches' })).toBeNull()
    expect(document.activeElement).toBe(branch)
  })

  it('copies the working branch name from the branch menu', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    setup({ projectGit: {
      repository: true, branch: 'feature/inbox', detached: false, ahead: 0, behind: 0,
      staged: 0, unstaged: 0, untracked: 0, conflicted: 0,
    } })
    fireEvent.click(screen.getByRole('button', { name: 'Working branch · feature/inbox' }))
    fireEvent.click(screen.getByRole('button', { name: en.copyBranchName }))
    await waitFor(() => { expect(writeText).toHaveBeenCalledWith('feature/inbox') })
    expect(screen.queryByRole('dialog', { name: 'Branches' })).toBeNull()
  })

  it('shows detached and unavailable project Git states without changing the session branch list', () => {
    const { refreshProjectGit } = setup({ projectGit: {
      repository: true, detached: true, ahead: 0, behind: 0,
      staged: 0, unstaged: 0, untracked: 0, conflicted: 0,
    } })
    const branch = screen.getByRole('button', { name: `Working branch · ${en.detachedHead}` })
    expect(branch.textContent).toContain(en.detachedHead)
    fireEvent.click(branch)
    fireEvent.click(branch)
    expect(refreshProjectGit).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog', { name: 'Branches' })).toBeNull()
    cleanup()

    setup({ projectGitUnavailable: true })
    fireEvent.click(screen.getByRole('button', { name: 'Branches' }))
    const dialog = screen.getByRole('dialog', { name: 'Branches' })
    expect(within(dialog).getByText(en.workingBranchUnavailable)).toBeTruthy()
    expect(within(dialog).getByText(en.branchesOfSession)).toBeTruthy()
    fireEvent.keyDown(dialog, { key: 'Escape', isComposing: true })
    fireEvent.pointerDown(dialog)
    expect(screen.getByRole('dialog', { name: 'Branches' })).toBe(dialog)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog', { name: 'Branches' })).toBeNull()
  })

  it('opens a dedicated Branches popover with lineage count, switch, fork, and a new checkpoint', () => {
    const { act, openSession, forkSession } = setup({
      items: [session()],
      sessionsById: {
        [sid('product-1')]: { id: sid('product-1'), displayTitle: 'Main thread', running: false, retainedBy: {}, blank: false, updatedAt: 1000 },
        [sid('product-2')]: { id: sid('product-2'), parentId: sid('product-1'), displayTitle: 'Alt approach', running: false, retainedBy: {}, blank: false, updatedAt: 2000 },
      },
    })
    const branchBtn = screen.getByRole('button', { name: 'Branches' })
    expect(branchBtn.textContent).toContain('2')
    fireEvent.click(branchBtn)
    expect(screen.getByText('Main thread')).toBeTruthy()
    expect(screen.getByText('Alt approach')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Switch' }))
    expect(openSession).toHaveBeenCalledWith('product-2')

    fireEvent.click(branchBtn)
    fireEvent.click(screen.getByRole('button', { name: 'Branch from latest' }))
    expect(forkSession).toHaveBeenCalledWith('product-1')

    fireEvent.click(branchBtn)
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint' }))
    expect(act).toHaveBeenCalledWith('createCheckpoint', { session: 'w1' })
    expect(screen.queryByRole('dialog', { name: 'Branches' })).toBeNull()
  })

  it.each([
    [{ ok: true }, 'Checkpoint created'],
    [{ ok: false, reason: { key: 'checkpoint.not-a-git-repository' } }, 'The workspace is not a Git repository, so no checkpoint can be saved.'],
    [{ ok: false, reason: { key: 'something.else' } }, en.actionFailed],
    [{ ok: false }, en.actionFailed],
  ])('reports the outcome %j of creating a checkpoint', async (outcome, message) => {
    const { toasts } = setup({ items: [session()], outcome })
    fireEvent.click(screen.getByRole('button', { name: 'Branches' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint' }))
    await waitFor(() => { expect(toasts).toEqual([message]) })
  })

  it('SessionPermissionSeat switches unified 3-mode permission via setAutonomy without rendering the legacy per-plugin matrix', () => {
    const act = vi.fn(() => Promise.resolve({ ok: true }))
    const setSessionPermissionPreset = vi.fn()
    const openAgentPermissions = vi.fn()
    const props = {
      sessionId: sid('product-1'),
      act: act as never,
      setSessionPermissionPreset,
      openAgentPermissions,
      t: makeTranslate(en),
      useSession: <T,>(select: (s: { readonly blank: boolean }) => T) => select({ blank: false }),
      useSessions: <T,>(select: (s: { readonly byId: Readonly<Record<SessionId, SessionSummary>> }) => T) => select({
        byId: { [sid('product-1')]: { id: sid('product-1'), displayTitle: 'Main', running: false, retainedBy: {}, blank: false, updatedAt: 1000 } },
      }),
      useProjection: (key: string) => key === 'permissions' ? { currentValue: 'workspace-write' } : undefined,
      useConversation: <T,>(select: (s: { readonly views: { readonly get: (target: string) => unknown } }) => T) =>
        select({ views: { get: () => undefined } }),
      useWorkSessions: <T,>(select: (v: KindView<SessionEntity>) => T) => select(view([session()])),
      useAllowances: <T,>(select: (v: readonly AllowanceEntity[]) => T) => select([]),
      usePeople: <T,>(select: (v: readonly PersonEntity[]) => T) => select([
        { id: EntityId('atlas'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false, autonomy: 'auto', perms: { files: 'write', web: 'read' } } as PersonEntity,
      ]),
      usePlugins: <T,>(
        select: (v: readonly { readonly id: string; readonly name: string; readonly installed: boolean; readonly on: boolean }[]) => T,
      ) => select([
        { id: 'mcp:github', name: 'GitHub', installed: true, on: true },
      ]),
    } as never as SessionChromeProps
    render(<SessionPermissionSeat {...props} />)

    const permBtn = screen.getByRole('button', { name: /^Access mode, current:/ })
    expect(permBtn.textContent).toContain('Approve for me')
    fireEvent.click(permBtn)

    expect(screen.getByText(en.modeAsk)).toBeTruthy()
    expect(screen.getByText(en.modeAskDesc)).toBeTruthy()
    expect(screen.getByText(en.modeAutoDesc)).toBeTruthy()
    expect(screen.getByText(en.modeFullDesc)).toBeTruthy()
    expect(document.querySelector('[data-capability="mcp:github"]')).toBeNull()
    expect(document.querySelector('button[data-level]')).toBeNull()

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Full access/ }))
    const dialog = screen.getByRole('dialog', { name: 'Give Atlas Full access?' })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: en.fullAccessAcknowledge }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.fullAccessConfirm }))
    expect(setSessionPermissionPreset).toHaveBeenCalledWith('product-1', 'danger-full-access')
    expect(act).toHaveBeenCalledWith('setAutonomy', { agent: 'atlas', autonomy: 'full' })

    fireEvent.click(permBtn)
    fireEvent.click(screen.getByRole('button', { name: 'Open Atlas permissions…' }))
    expect(openAgentPermissions).toHaveBeenCalledWith('atlas')
  })

  it('opens the Session changes from the branch menu', () => {
    const { props } = setup()
    cleanup()
    const reviewChanges = vi.fn()
    render(<SessionChrome {...props} reviewChanges={reviewChanges} />)
    fireEvent.click(screen.getByRole('button', { name: 'Branches' }))
    fireEvent.click(screen.getByRole('button', { name: en.reviewChanges }))
    expect(reviewChanges).toHaveBeenCalledExactlyOnceWith(sid('product-1'))
  })
})

describe('SessionPermissionSeat mode changes', () => {
  const modeProps = (currentValue: string, patch: Record<string, unknown> = {}) => {
    const act = vi.fn(() => Promise.resolve({ ok: true }))
    const setSessionPermissionPreset = vi.fn(() => Promise.resolve())
    const props = {
      sessionId: sid('product-1'),
      act: act as never,
      setSessionPermissionPreset,
      t: makeTranslate(en),
      useSession: <T,>(select: (s: { readonly blank: boolean }) => T) => select({ blank: false }),
      useSessions: <T,>(select: (s: { readonly byId: Readonly<Record<SessionId, SessionSummary>> }) => T) => select({
        byId: { [sid('product-1')]: { id: sid('product-1'), displayTitle: 'Main', running: false, retainedBy: {}, blank: false, updatedAt: 1000 } },
      }),
      useProjection: (key: string) => key === 'permissions' ? { currentValue } : undefined,
      useConversation: <T,>(select: (s: { readonly views: { readonly get: (target: string) => unknown } }) => T) =>
        select({ views: { get: () => undefined } }),
      useWorkSessions: <T,>(select: (v: KindView<SessionEntity>) => T) => select(view([session()])),
      useAllowances: <T,>(select: (v: readonly AllowanceEntity[]) => T) => select([]),
      usePeople: <T,>(select: (v: readonly PersonEntity[]) => T) => select([
        { id: EntityId('atlas'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false },
      ]),
      ...patch,
    } as never as SessionChromeProps
    render(<SessionPermissionSeat {...props} />)
    const trigger = screen.getByRole('button', { name: /^Access mode, current:/ })
    return { act, setSessionPermissionPreset, trigger }
  }
  const choose = (trigger: HTMLElement, label: string): void => {
    fireEvent.click(trigger)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(label) }))
  }

  it('names no mode before the mode of the Session has arrived, and applies any choice made by then', () => {
    const { setSessionPermissionPreset, trigger } = modeProps('', { useProjection: () => undefined })
    expect(trigger.textContent).toBe(en.modeLoading)
    fireEvent.click(trigger)
    const modes = within(screen.getByRole('dialog')).getAllByRole('button').filter(button => button.hasAttribute('aria-pressed'))
    expect(modes.map(button => button.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false'])
    // The agent's own default is "Approve for me"; choosing it is still a choice for this Session.
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(en.modeAuto) }))
    expect(setSessionPermissionPreset).toHaveBeenCalledExactlyOnceWith('product-1', 'workspace-write')
  })

  it('applies a lower mode at once, closes the selector, and returns focus to the chip', () => {
    for (const [from, to, preset] of [
      ['danger-full-access', en.modeAuto, 'workspace-write'],
      ['danger-full-access', en.modeAsk, 'read-only'],
      ['workspace-write', en.modeAsk, 'read-only'],
      ['read-only', en.modeAuto, 'workspace-write'],
    ] as const) {
      const { act, setSessionPermissionPreset, trigger } = modeProps(from)
      choose(trigger, to)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      expect(setSessionPermissionPreset).toHaveBeenCalledWith('product-1', preset)
      expect(act).toHaveBeenCalledTimes(1)
      cleanup()
    }
  })

  it('names settings that match no mode as custom, marks no mode as current, and asks before Full access', () => {
    const { act, setSessionPermissionPreset, trigger } = modeProps('custom')
    expect(trigger.getAttribute('aria-label')).toBe(en.accessModeCurrent.replace('{name}', en.modeCustom))
    expect(trigger.textContent).toBe(en.modeCustom)
    fireEvent.click(trigger)
    expect(within(screen.getByRole('dialog')).queryAllByRole('button', { pressed: true })).toHaveLength(0)
    fireEvent.click(trigger)
    choose(trigger, en.modeFull)
    expect(setSessionPermissionPreset).not.toHaveBeenCalled()
    expect(act).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog').textContent).toContain(en.fullAccessConfirmAgentTitle.replace('{agentName}', 'Atlas'))
  })

  it('applies a safer mode that is already shown, because the Session can be ahead of the shown mode', () => {
    for (const [shown, label] of [['workspace-write', en.modeAuto], ['read-only', en.modeAsk]] as const) {
      const { setSessionPermissionPreset, trigger } = modeProps(shown)
      choose(trigger, label)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(setSessionPermissionPreset).toHaveBeenCalledExactlyOnceWith('product-1', shown)
      cleanup()
    }
  })

  it('closes without a change when Full access is chosen again', () => {
    const { act, setSessionPermissionPreset, trigger } = modeProps('danger-full-access')
    choose(trigger, en.modeFull)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(setSessionPermissionPreset).not.toHaveBeenCalled()
    expect(act).not.toHaveBeenCalled()
  })

  it('keeps the previous mode when raising to Full access is cancelled, from Ask or Approve for me', () => {
    for (const [from, label] of [['read-only', en.modeAsk], ['workspace-write', en.modeAuto]] as const) {
      const { act, setSessionPermissionPreset, trigger } = modeProps(from)
      choose(trigger, en.modeFull)
      const dialog = screen.getByRole('dialog', { name: 'Give Atlas Full access?' })
      expect(dialog.textContent).toContain('This session and all of Atlas’s work will run without approval prompts')
      expect(within(dialog).getByRole('button', { name: en.fullAccessConfirm }).hasAttribute('disabled')).toBe(true)
      fireEvent.click(within(dialog).getByText(en.fullAccessCancel, { selector: 'button' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      expect(trigger.textContent).toContain(label)
      expect(setSessionPermissionPreset).not.toHaveBeenCalled()
      expect(act).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it('asks again on the next attempt and applies Full access only after the risk is acknowledged', () => {
    const { act, setSessionPermissionPreset, trigger } = modeProps('workspace-write')
    choose(trigger, en.modeFull)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    choose(trigger, en.modeFull)
    const dialog = screen.getByRole('dialog', { name: 'Give Atlas Full access?' })
    const acknowledge = within(dialog).getByRole('checkbox', { name: en.fullAccessAcknowledge })
    expect((acknowledge as HTMLInputElement).checked).toBe(false)
    fireEvent.click(acknowledge)
    fireEvent.click(within(dialog).getByRole('button', { name: en.fullAccessConfirm }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(setSessionPermissionPreset).toHaveBeenCalledTimes(1)
    expect(setSessionPermissionPreset).toHaveBeenCalledWith('product-1', 'danger-full-access')
    expect(act).toHaveBeenCalledWith('setAutonomy', { agent: 'atlas', autonomy: 'full' })
  })

  it('names the session alone when no agent is bound', () => {
    const { setSessionPermissionPreset, trigger } = modeProps('read-only', {
      useWorkSessions: <T,>(select: (v: KindView<SessionEntity>) => T) => select(view([])),
      usePeople: <T,>(select: (v: readonly PersonEntity[]) => T) => select([]),
    })
    choose(trigger, en.modeFull)
    const dialog = screen.getByRole('dialog', { name: en.fullAccessConfirmSessionTitle })
    expect(dialog.textContent).toContain(en.fullAccessConfirmSessionDesc)
    fireEvent.click(within(dialog).getByRole('checkbox', { name: en.fullAccessAcknowledge }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.fullAccessConfirm }))
    expect(setSessionPermissionPreset).toHaveBeenCalledWith('product-1', 'danger-full-access')
  })

  it('names only the agent when the Session preset cannot be changed', () => {
    const { act, trigger } = modeProps('read-only', { setSessionPermissionPreset: undefined })
    choose(trigger, en.modeFull)
    const dialog = screen.getByRole('dialog', { name: 'Give Atlas Full access?' })
    expect(dialog.textContent).toContain('All of Atlas’s work will run without approval prompts')
    fireEvent.click(within(dialog).getByRole('checkbox', { name: en.fullAccessAcknowledge }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.fullAccessConfirm }))
    expect(act).toHaveBeenCalledWith('setAutonomy', { agent: 'atlas', autonomy: 'full' })
  })
})

describe('SessionPermissionSeat grants', () => {
  const grantsProps = (patch: Record<string, unknown> = {}) => {
    const act = vi.fn(() => Promise.resolve({ ok: true }))
    const props = {
      sessionId: sid('product-1'),
      act: act as never,
      t: makeTranslate(en),
      useSession: <T,>(select: (s: { readonly blank: boolean }) => T) => select({ blank: false }),
      useSessions: <T,>(select: (s: { readonly byId: Readonly<Record<SessionId, SessionSummary>> }) => T) => select({ byId: {} }),
      useProjection: (key: string) => key === 'permissions' ? { currentValue: 'workspace-write' } : undefined,
      useWorkSessions: <T,>(select: (v: KindView<SessionEntity>) => T) => select(view([session()])),
      useAllowances: <T,>(select: (v: readonly AllowanceEntity[]) => T) => select([]),
      usePeople: <T,>(select: (v: readonly PersonEntity[]) => T) => select([
        { id: EntityId('atlas'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false },
      ]),
      ...patch,
    } as never as SessionChromeProps
    return { act, props }
  }

  it('reports a rejected Session preset change as an action failure and does not offer the agent profile without a destination', async () => {
    const setSessionPermissionPreset = vi.fn(() => Promise.reject(new Error('denied')))
    const { act, props } = grantsProps({ setSessionPermissionPreset })
    render(<SessionPermissionSeat {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /^Access mode, current:/ }))
    expect(screen.queryByRole('button', { name: 'Open Atlas permissions…' })).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(en.modeAsk) }))
    await waitFor(() => { expect(setSessionPermissionPreset).toHaveBeenCalledWith('product-1', 'read-only') })
    expect(act).toHaveBeenCalledWith('setAutonomy', { agent: 'atlas', autonomy: 'ask' })
  })

  it('closes the grants popover on an outside pointer press', () => {
    const { props } = grantsProps()
    render(<SessionPermissionSeat {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /^Access mode, current:/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('disables the permission chip while the seat is locked', () => {
    const { props } = grantsProps({ locked: true })
    render(<SessionPermissionSeat {...props} />)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Access mode, current:/ }).disabled).toBe(true)
  })
})

describe('session facts behind the seats', () => {
  it('reads the live status of the Session', () => {
    const { props } = setup()
    cleanup()
    const statuses = vi.fn((select: (map: ReadonlyMap<string, unknown>) => unknown) => select(new Map([['product-1', { running: true }]])))
    render(<SessionChrome {...props} useSessionStatus={statuses as never} />)
    expect(statuses).toHaveReturnedWith({ running: true })
  })

  it('reports a checkpoint call that is lost', async () => {
    const { toasts, act } = setup({ items: [session()] })
    act.mockRejectedValue(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Branches' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint' }))
    await waitFor(() => { expect(toasts).toEqual([en.actionFailed]) })
  })

  it('says when the branch name cannot be copied', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('no')) } })
    const { toasts } = setup({ projectGit: {
      repository: true, branch: 'main', detached: false, ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0,
    } })
    fireEvent.click(screen.getByRole('button', { name: 'Working branch · main' }))
    fireEvent.click(screen.getByRole('button', { name: en.copyBranchName }))
    await waitFor(() => { expect(toasts).toEqual([en.branchNameCopyFailed]) })
  })

  it('shows the autonomy of the bound agent, not the allowances it holds', () => {
    const act = vi.fn(() => Promise.resolve({ ok: true }))
    const { props } = setup()
    cleanup()
    const atlas = { id: EntityId('atlas'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false, autonomy: 'ask' }
    const allowance = { id: 'al-1', rev: 1, agent: 'atlas', status: 'active', scope: 'session', session: 'w1', capability: 'bash', label: 'git push', createdAt: 1 }
    const seat = {
      ...props,
      act: act as never,
      useWorkSessions: ((select: (v: unknown) => unknown) => select(view([session()]))) as never,
      usePeople: ((select: (v: unknown) => unknown) => select([atlas])) as never,
      useAllowances: ((select: (v: unknown) => unknown) => select([allowance])) as never,
    } as SessionChromeProps
    render(<SessionPermissionSeat {...seat} />)
    const trigger = screen.getByRole('button', { name: `Access mode, current: ${en.modeAsk}` })
    fireEvent.click(trigger)
    expect(screen.queryByRole('button', { name: /^Revoke/ })).toBeNull()
  })
})

describe('worktree of a Session', () => {
  const state = { ok: true as const, current: { branch: 'fix', path: '/p/fix' }, branches: [] }

  it('names the worktree on the chip and runs return and removal with their outcomes', async () => {
    const runWorktree = vi.fn<NonNullable<SessionChromeProps['runWorktree']>>()
      .mockResolvedValueOnce({ ok: false, code: 'session-running', detail: '' })
      .mockResolvedValueOnce({ ok: false, code: 'needs-confirmation', detail: '', unpushed: 2 })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, code: 'in-use', detail: '' })
    const refreshWorktree = vi.fn()
    const { toasts } = setup({ worktree: {
      useWorktrees: select => select(new Map([['product-1', state]])), refreshWorktree, runWorktree,
    } })
    const press = async (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: /fix/ }))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
    }
    await press(en.worktreeLeave)
    await press(en.worktreeRemove)
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.worktreeRemove })) })
    await press(en.worktreeRemove)
    expect(runWorktree.mock.calls.map(call => call[1])).toEqual([
      { action: 'leave' }, { action: 'remove', confirm: false }, { action: 'remove', confirm: true },
      { action: 'remove', confirm: false },
    ])
    expect(toasts).toContain(en.worktreeRemoved)
    expect(toasts).toContain(en.worktreeInUse)
    expect(refreshWorktree).toHaveBeenCalledWith('product-1')
    fireEvent.click(screen.getByRole('button', { name: /fix/ }))
    fireEvent.click(screen.getByRole('button', { name: en.worktreeOpen }))
    expect(screen.getByRole('dialog').textContent).toContain(en.worktreeHint)
  })

  it('reports a removal or return it cannot run, and asks to confirm a removal that names no losses', async () => {
    const bare = setup({ worktree: { useWorktrees: select => select(new Map([['product-1', state]])), refreshWorktree: vi.fn() } })
    const press = async (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: /fix/ }))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
    }
    await press(en.worktreeLeave)
    expect(bare.toasts).toHaveLength(1)
    cleanup()
    const runWorktree = vi.fn<NonNullable<SessionChromeProps['runWorktree']>>()
      .mockResolvedValue({ ok: false, code: 'needs-confirmation', detail: '' })
    setup({ worktree: { useWorktrees: select => select(new Map([['product-1', state]])), refreshWorktree: vi.fn(), runWorktree } })
    await press(en.worktreeRemove)
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: en.worktreeRemove })).toBeTruthy()
    cleanup()
    const left = vi.fn<NonNullable<SessionChromeProps['runWorktree']>>().mockResolvedValue({ ok: true })
    const done = setup({ worktree: { useWorktrees: select => select(new Map([['product-1', state]])), refreshWorktree: vi.fn(), runWorktree: left } })
    await press(en.worktreeLeave)
    expect(left).toHaveBeenCalledOnce()
    expect(done.toasts).toEqual([])
  })
})
