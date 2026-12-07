// @vitest-environment jsdom
/** Session header seat: Plan/Output floats, Grants popover, and Branches/Checkpoints popover. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/cantilune-experimental-workspace-domain/types'
import type { KindView } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { SessionSummary } from '@moonweaveai/cantilune-api-session-controller/client'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import type { AllowanceEntity, CheckpointEntity, PersonEntity, SessionEntity } from '../src/kinds.ts'
import { SessionChrome, workSessionOf, type SessionChromeProps } from '../src/session/SessionChrome.tsx'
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
  checkpoints?: readonly CheckpointEntity[]
  allowances?: readonly AllowanceEntity[]
  blank?: boolean
  sessionsById?: Readonly<Record<SessionId, SessionSummary>>
  projections?: Readonly<Record<string, unknown>>
  chatLegacy?: { readonly nodes: readonly unknown[]; readonly runningCalls: readonly unknown[] }
  people?: readonly PersonEntity[]
}

function setup(options: SetupOptions = {}) {
  const act = vi.fn(() => Promise.resolve({ ok: true }))
  const openSession = vi.fn()
  const forkSession = vi.fn(() => Promise.resolve())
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
    useCheckpoints: <T,>(select: (v: readonly CheckpointEntity[]) => T) => select(options.checkpoints ?? []),
    useAllowances: <T,>(select: (v: readonly AllowanceEntity[]) => T) => select(options.allowances ?? []),
    usePeople: <T,>(select: (v: readonly PersonEntity[]) => T) => select(options.people ?? [{ id: EntityId('atlas'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false }]),
  } as never as SessionChromeProps
  render(<SessionChrome {...props} />)
  return { act, openSession, forkSession }
}

describe('SessionChrome', () => {
  it('finds the work session by the product session id', () => {
    expect(workSessionOf([session({ sessionId: 'other' }), session()], 'product-1')?.id).toBe('w1')
    expect(workSessionOf([session({ sessionId: 'other' })], 'product-1')).toBeUndefined()
  })

  it('hides Plan/Output buttons on blank sessions while keeping Grants and Branches interactive', () => {
    setup({ blank: true })
    expect(screen.queryByRole('button', { name: 'Plan (floating)' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Output (floating)' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Grants and access' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Branches' })).toBeTruthy()
  })

  it('shows Plan and Output floats on every non-blank session and renders real todos and tool output', () => {
    setup({
      blank: false,
      projections: {
        todos: [
          { content: 'Reproduce timeout', status: 'completed' },
          { content: 'Update retry policy', status: 'in_progress' },
          { content: 'Run tests', status: 'pending' },
        ],
      },
      chatLegacy: {
        runningCalls: [],
        nodes: [{
          kind: 'tool-result',
          seq: 5,
          time: 1000,
          callId: 'c1',
          name: 'bash',
          args: { string: (k: string) => (k === 'command' ? 'pnpm test --filter auth' : undefined) },
          call: { name: 'bash', argsRaw: '{"command":"pnpm test --filter auth"}' },
          callTime: 900,
          content: [{ type: 'text', text: 'line 1\nline 2' }],
          isError: false,
          subCalls: [],
        }],
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Plan (floating)' }))
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('33')
    expect(screen.getByText('Reproduce timeout')).toBeTruthy()
    expect(screen.getByText('Update retry policy')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Output (floating)' }))
    expect(screen.getByText('Done')).toBeTruthy()
    expect(screen.getByText('pnpm test --filter auth')).toBeTruthy()
    expect(screen.getByText(/line 1/)).toBeTruthy()
  })

  it('shows the default permission mode while no agent is bound to a session', () => {
    setup({ items: [], people: [] })
    expect(screen.getByRole('button', { name: 'Grants and access' }).textContent).toContain('Approve for me')
  })

  describe('Output float copy action', () => {
    const toolResult = (text: string) => ({
      kind: 'tool-result',
      seq: 5,
      time: 1000,
      callId: 'c1',
      name: 'bash',
      args: { text: (key: string) => (key === 'command' ? ' pnpm lint ' : undefined) },
      call: { name: 'bash', argsRaw: '{}' },
      callTime: 900,
      content: text === '' ? [] : [{ type: 'text', text }],
      isError: false,
      subCalls: [],
    })

    afterEach(() => { Reflect.deleteProperty(navigator, 'clipboard') })

    function openOutput(text: string): void {
      setup({ blank: false, chatLegacy: { runningCalls: [], nodes: [toolResult(text)] } })
      fireEvent.click(screen.getByRole('button', { name: 'Output (floating)' }))
    }

    it('reads the command from the tool arguments and shows the copied state without a clipboard', () => {
      openOutput('lint ok')
      expect(screen.getByText('pnpm lint')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
    })

    it('copies the output text, or the command when the tool printed nothing', () => {
      const writeText = vi.fn(() => Promise.resolve())
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
      openOutput('lint ok')
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      expect(writeText).toHaveBeenLastCalledWith('lint ok')
      cleanup()
      openOutput('')
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      expect(writeText).toHaveBeenLastCalledWith('pnpm lint')
    })

    it('still shows the copied state when the clipboard rejects the write', async () => {
      const writeText = vi.fn(() => Promise.reject(new Error('denied')))
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
      openOutput('lint ok')
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      await waitFor(() => { expect(writeText).toHaveBeenCalledTimes(1) })
      expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
    })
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
    const permBtn = screen.getByRole('button', { name: 'Grants and access' })
    expect(permBtn.textContent).not.toContain('1')
    fireEvent.click(permBtn)
    expect(screen.getByRole('button', { name: /Approve for me/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Revoke Run code in the sandbox' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Allow Type into the terminal for 1 hour' })).toBeNull()
  })

  it('opens a dedicated Branches popover with lineage count, switch, fork, and checkpoints', () => {
    const checkpoints: CheckpointEntity[] = [
      { id: EntityId('cp1'), rev: 1, session: 'w1', title: 'Initial', at: 1000, kind: 'checkpoint', status: 'open', by: 'atlas' },
      { id: EntityId('cp2'), rev: 1, session: 'w1', title: 'Latest', at: 2000, kind: 'checkpoint', status: 'open', by: 'atlas' },
    ]
    const { act, openSession, forkSession } = setup({
      items: [session()],
      checkpoints,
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
    fireEvent.click(screen.getByRole('button', { name: 'Revert to “Initial”' }))
    expect(act).toHaveBeenCalledWith('requestRevert', { checkpoint: 'cp1' })
  })

  it('switches unified 3-mode permission via setAutonomy without rendering the legacy per-plugin matrix', () => {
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
      useCheckpoints: <T,>(select: (v: readonly CheckpointEntity[]) => T) => select([]),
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
    render(<SessionChrome {...props} />)

    const permBtn = screen.getByRole('button', { name: 'Grants and access' })
    expect(permBtn.textContent).toContain('Approve for me')
    fireEvent.click(permBtn)

    expect(screen.getByText(en.modeAsk)).toBeTruthy()
    expect(screen.getByText(en.modeAskDesc)).toBeTruthy()
    expect(screen.getByText(en.modeAutoDesc)).toBeTruthy()
    expect(screen.getByText(en.modeFullDesc)).toBeTruthy()
    expect(document.querySelector('[data-capability="mcp:github"]')).toBeNull()
    expect(document.querySelector('button[data-level]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Full access/ }))
    expect(setSessionPermissionPreset).toHaveBeenCalledWith('product-1', 'danger-full-access')
    expect(act).toHaveBeenCalledWith('setAutonomy', { agent: 'atlas', autonomy: 'full' })

    fireEvent.click(screen.getByRole('button', { name: 'Open Atlas permissions…' }))
    expect(openAgentPermissions).toHaveBeenCalledWith('atlas')
  })
})
