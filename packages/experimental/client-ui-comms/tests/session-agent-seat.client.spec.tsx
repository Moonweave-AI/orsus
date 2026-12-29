// @vitest-environment jsdom
/** Tests for SessionAgentSeat: reactive workspace agent picker, hero heading/brand mark, header agent, and bindSessionAgent persistence. */

import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act as reactAct, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { KindView, StoreResult, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { PersonEntity, SessionEntity } from '../src/kinds.ts'
import { en } from '../src/session/locales.ts'
import {
  BUILTIN_SESSION_AGENT_ID, createSessionAgentSelectionStore, resolveSessionAgent,
  runWithActionErrorToast, SessionAssistantIdentity, SessionSystemMark, SessionHeaderAgent,
  SessionHeroHeading, withConversationAgents, WorkspaceAgentChip,
} from '../src/session/SessionAgentSeat.tsx'
import { SessionChrome, type SessionChromeProps } from '../src/session/SessionChrome.tsx'
import type { SessionTranslate } from '../src/session/translate.ts'

afterEach(cleanup)

const t: SessionTranslate = ((key: keyof typeof en, params?: Record<string, string | number>) => {
  let out: string = en[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}) as SessionTranslate

const people: readonly PersonEntity[] = [
  { id: EntityId('me'), rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
  { id: EntityId('atlas'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false },
  { id: EntityId('scout'), rev: 1, kind: 'agent', name: 'Scout', status: 'active', self: false },
  { id: EntityId('gone'), rev: 1, kind: 'agent', name: 'Gone', status: 'retired', self: false },
]

describe('withConversationAgents', () => {
  it('shows the agent of a conversation in the Session it answers in, and keeps a choice made by the person', async () => {
    const groups = (agentSessions?: Record<string, string>) => [{ id: EntityId('room'), agentSessions }]
    let current = groups({ scout: 'resident-1' })
    const listeners = new Set<() => void>()
    const store = {
      act: vi.fn(async () => ({ ok: true as const, value: 'ses_1' })),
      all: () => current,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    } as never as WorkspaceStore
    const selection = withConversationAgents(createSessionAgentSelectionStore(store), store)
    const seen = vi.fn()
    const stop = selection.subscribe(seen)
    const first = selection.getSnapshot()
    expect(resolveSessionAgent(first, 'resident-1', [], people)?.name).toBe('Scout')
    expect(selection.resolveAgentId('resident-1', [], people)).toBe('scout')

    current = groups({ scout: 'resident-1' })
    for (const listener of listeners) listener()
    expect(seen).toHaveBeenCalledTimes(1)
    // A changed conversation with the same agents gives readers the same snapshot.
    expect(selection.getSnapshot()).toBe(first)

    await selection.select('resident-1', 'atlas')
    expect(selection.resolveAgentId('resident-1', [], people)).toBe('atlas')
    stop()
    expect(listeners.size).toBe(0)
  })
})

describe('SessionAgentSeat', () => {
  it('switches workspace agents reactively across hero chip, heading, and header and persists bindSessionAgent', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_1' }))
    const storeStub = { act } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const workSessionsView: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useWorkSessions = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(workSessionsView)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)
    const sessionId = 'prod-1' as SessionId

    render(
      <div>
        <SessionHeroHeading sessionId={sessionId} workspace="acme/web" useWorkSessions={useWorkSessions}
          usePeople={usePeople} selection={selection} t={t} />
        <WorkspaceAgentChip sessionId={sessionId} useWorkSessions={useWorkSessions} usePeople={usePeople}
          selection={selection} t={t} />
        <SessionHeaderAgent sessionId={sessionId} isBlank useWorkSessions={useWorkSessions}
          usePeople={usePeople} selection={selection} t={t} />
      </div>,
    )

    expect(screen.getByRole('heading', { name: 'What should Atlas work on?' })).toBeTruthy()
    expect(screen.queryByText(/Atlas reads code, edits files and runs commands in acme\/web/)).toBeNull()

    const triggers = screen.getAllByRole('button', { name: 'Choose agent' })
    expect(triggers).toHaveLength(1)
    expect(triggers[0]?.querySelector('[data-bot-live]')).toBeNull()
    expect(document.querySelector('[data-header-agent]')?.textContent).toBe('Atlas')
    expect(document.querySelector('[data-header-agent] button')).toBeNull()
    fireEvent.click(triggers[0] as HTMLElement)
    expect(screen.queryByRole('menuitemradio', { name: /Gone/ })).toBeNull()
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Scout/ }))

    expect(act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 'prod-1', agent: 'scout' })
    expect(screen.getByRole('heading', { name: 'What should Scout work on?' })).toBeTruthy()
    expect(screen.queryByText(/Scout reads code, edits files and runs commands in acme\/web/)).toBeNull()
    expect(document.querySelector('[data-header-agent]')?.textContent).toBe('Scout')
    expect(document.querySelector('[data-header-agent]')?.getAttribute('data-header-agent')).toBe('scout')
  })

  it('syncs the Session model on init for blank headers and again when the resident changes its model, from the label and the chip', () => {
    const selection = createSessionAgentSelectionStore({ act: vi.fn() } as never as WorkspaceStore)
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useEmpty = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const sessionId = 'sync-1' as SessionId
    let current: readonly PersonEntity[] = people.map(p => p.id === 'atlas' ? { ...p, model: 'm/one' } : p)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(current)
    const sync = vi.fn(() => Promise.resolve(true))
    const tree = () => (
      <div>
        <SessionHeaderAgent sessionId={sessionId} isBlank useWorkSessions={useEmpty} usePeople={usePeople}
          selection={selection} onSyncSessionModel={sync} t={t} />
        <WorkspaceAgentChip sessionId={sessionId} useWorkSessions={useEmpty} usePeople={usePeople}
          selection={selection} onSyncSessionModel={sync} t={t} />
      </div>
    )
    const { rerender } = render(tree())
    expect(sync).toHaveBeenCalledTimes(2)
    expect(sync).toHaveBeenNthCalledWith(1, sessionId, 'm/one', { reason: 'init' })
    rerender(tree())
    expect(sync).toHaveBeenCalledTimes(2)
    current = people.map(p => p.id === 'atlas' ? { ...p, rev: 2, model: 'm/two' } : p)
    rerender(tree())
    expect(sync).toHaveBeenCalledTimes(4)
    expect(sync).toHaveBeenLastCalledWith(sessionId, 'm/two', { reason: 'resident-changed' })
  })

  it('does not misleadingly display an unbound default agent in SessionHeaderAgent for non-blank sessions', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_2' }))
    const storeStub = { act } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useEmpty = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)
    const sessionId = 'ordinary-session' as SessionId

    expect(resolveSessionAgent(new Map(), sessionId, [], people, { fallbackToFirst: false })).toBeUndefined()

    const { container } = render(
      <SessionHeaderAgent sessionId={sessionId} isBlank={false} useWorkSessions={useEmpty}
        usePeople={usePeople} selection={selection} t={t} />,
    )
    expect(container.textContent).toBe('')

    cleanup()
    const boundSessions: KindView<SessionEntity> = {
      status: 'ready',
      refreshing: false,
      items: [{ id: EntityId('w1'), rev: 1, title: 'Bound work', agent: 'scout', status: 'running', created: 1, sessionId }],
      byId: new Map(),
    }
    const useBound = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(boundSessions)
    render(
      <SessionHeaderAgent sessionId={sessionId} isBlank={false} useWorkSessions={useBound}
        usePeople={usePeople} selection={selection} t={t} />,
    )
    expect(screen.getByText('Scout')).toBeTruthy()
  })

  it('falls back to live animated Orsus in a 0-agent Space, offers Create workspace agent, and avoids binding the builtin id', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_3' }))
    const onOpenPeople = vi.fn()
    const storeStub = { act } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useEmpty = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const useOnlyHuman = <T,>(select: (items: readonly PersonEntity[]) => T): T => select([people[0] as PersonEntity])
    const sessionId = 'fresh-session' as SessionId

    const { container } = render(
      <div>
        <SessionHeroHeading sessionId={sessionId} workspace="Default workspace" useWorkSessions={useEmpty}
          usePeople={useOnlyHuman} selection={selection} t={t} />
        <WorkspaceAgentChip sessionId={sessionId} useWorkSessions={useEmpty} usePeople={useOnlyHuman}
          selection={selection} onOpenPeople={onOpenPeople} t={t} />
        <SessionHeaderAgent sessionId={sessionId} isBlank useWorkSessions={useEmpty} usePeople={useOnlyHuman}
          selection={selection} onOpenPeople={onOpenPeople} t={t} />
      </div>,
    )

    expect(screen.getByRole('heading', { name: 'What should Orsus work on?' })).toBeTruthy()
    const triggers = screen.getAllByRole('button', { name: 'Choose agent' })
    expect(triggers.length).toBe(1)
    expect(container.querySelector('[data-header-agent="__builtin_atlas__"]')?.textContent).toBe('Orsus')

    fireEvent.click(triggers[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Orsus/ }))
    expect(act).not.toHaveBeenCalled()

    fireEvent.click(triggers[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: /Create workspace agent/ }))
    expect(onOpenPeople).toHaveBeenCalledOnce()
  })

  it('marks a transcript system line with the Session agent\'s avatar', () => {
    const NO_OVERRIDES = new Map<string, string>()
    const props = {
      sessionId: 's1',
      useWorkSessions: (select: (view: { items: never[] }) => unknown) => select({ items: [] }),
      usePeople: (select: (items: never[]) => unknown) => select([]),
      selection: { get: () => undefined, subscribe: () => () => {}, getSnapshot: () => NO_OVERRIDES },
    } as never as ComponentProps<typeof SessionSystemMark>
    const { container } = render(<SessionSystemMark {...props} />)
    expect(container.firstElementChild).not.toBeNull()
  })

  it('renders SessionAssistantIdentity once per assistant run and reflects live tool/thinking activity from SessionChrome', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_4' }))
    const storeStub = { act } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const sessionId = 'active-session' as SessionId
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useEmpty = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)

    kit.setAgentActivity('atlas', 'idle')
    const makeChromeProps = (
      running: boolean,
      runningCalls: readonly { readonly callId: string; readonly name: string }[],
    ): SessionChromeProps => ({
      sessionId,
      act: act as never,
      selection,
      t,
      useSession: <T,>(select: (s: { readonly blank: boolean }) => T) => select({ blank: false }),
      useSessions: <T,>(select: (s: { readonly byId: Readonly<Record<SessionId, SessionSummary>> }) => T) => select({
        byId: {
          [sessionId]: { id: sessionId, displayTitle: 'Active', running, retainedBy: {}, blank: false, updatedAt: 1000 },
        },
      }),
      useProjection: () => undefined,
      useConversation: <T,>(select: (s: { readonly views: { readonly get: (target: string) => unknown } }) => T) => select({
        views: { get: (target: string) => (target === 'chat' ? { legacy: { nodes: [], runningCalls } } : undefined) },
      }),
      useWorkSessions: useEmpty,
      useCheckpoints: <T,>(select: (items: readonly never[]) => T) => select([]),
      useAllowances: <T,>(select: (items: readonly never[]) => T) => select([]),
      usePeople,
    } as never as SessionChromeProps)

    const { rerender } = render(
      <div>
        <SessionChrome {...makeChromeProps(true, [{ callId: 'c1', name: 'bash' }])} />
        <SessionAssistantIdentity sessionId={sessionId} seq={1} useWorkSessions={useEmpty}
          usePeople={usePeople} selection={selection} t={t} />
        <SessionAssistantIdentity sessionId={sessionId} seq={2} previousSeq={1} useWorkSessions={useEmpty}
          usePeople={usePeople} selection={selection} t={t} />
      </div>,
    )

    // The label follows the shared activity store, which the Host state writes.
    reactAct(() => { kit.setAgentActivity(BUILTIN_SESSION_AGENT_ID, 'tool') })
    expect(screen.getAllByText('Orsus')).toHaveLength(1)
    expect(screen.getByText('Using a tool')).toBeTruthy()

    rerender(
      <div>
        <SessionChrome {...makeChromeProps(true, [{ callId: 'c2', name: 'read_file' }])} />
        <SessionAssistantIdentity sessionId={sessionId} seq={1} useWorkSessions={useEmpty}
          usePeople={usePeople} selection={selection} t={t} />
      </div>,
    )
    reactAct(() => { kit.setAgentActivity(BUILTIN_SESSION_AGENT_ID, 'reading') })
    expect(screen.getByText('Reading')).toBeTruthy()

    rerender(
      <div>
        <SessionChrome {...makeChromeProps(false, [])} />
        <SessionAssistantIdentity sessionId={sessionId} seq={1} useWorkSessions={useEmpty}
          usePeople={usePeople} selection={selection} t={t} />
      </div>,
    )
    reactAct(() => { kit.setAgentActivity(BUILTIN_SESSION_AGENT_ID, 'idle') })
    expect(screen.queryByText('Reading')).toBeNull()
    reactAct(() => { kit.setAgentActivity(BUILTIN_SESSION_AGENT_ID, 'idle') })
  })

  it('shows what its own Session does, not a decision the agent waits for elsewhere', () => {
    const storeStub = { act: vi.fn() } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const sessionId = 'busy-session' as SessionId
    const empty: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const session = { sessionId, agentId: BUILTIN_SESSION_AGENT_ID, since: 1 }
    render(<SessionAssistantIdentity sessionId={sessionId} seq={1} useWorkSessions={select => select(empty)}
      usePeople={select => select([])} selection={selection} t={t} />)
    reactAct(() => { kit.setAgentActivity(BUILTIN_SESSION_AGENT_ID, 'approval') })
    expect(screen.queryByText('Waiting for approval')).toBeNull()
    reactAct(() => { kit.setLiveWork({ revision: 1, activities: [], sessions: [{ ...session, state: 'tool', tool: 'web_search' }] }) })
    expect(screen.getByText('Reading')).toBeTruthy()
    reactAct(() => { kit.setLiveWork({ revision: 2, activities: [], sessions: [{ ...session, state: 'waiting' }] }) })
    expect(screen.getByText('Waiting for approval')).toBeTruthy()
    reactAct(() => { kit.setLiveWork(undefined); kit.setAgentActivity(BUILTIN_SESSION_AGENT_ID, 'idle') })
  })

  it('shows the agent of a stopped Session paused, without a status label, until it runs again', () => {
    const storeStub = { act: vi.fn() } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const sessionId = 'stopped-session' as SessionId
    const empty: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useEmpty = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(empty)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)
    const identity = (stopped: boolean) => (
      <SessionAssistantIdentity sessionId={sessionId} seq={1} turn={1} isCurrentActiveTurn={false} sessionStopped={stopped}
        useWorkSessions={useEmpty} usePeople={usePeople} selection={selection} t={t} />
    )
    const { container, rerender } = render(identity(true))
    const avatar = (): HTMLElement | null => container.querySelector('[data-k="agent"]')
    expect([avatar()?.dataset['act'], avatar()?.dataset['dim']]).toEqual(['paused', 'pause'])
    expect(screen.queryByText('Paused')).toBeNull()
    rerender(identity(false))
    expect(avatar()?.dataset['act']).toBe('idle')
  })

  it('renders 2-column headers on every distinct turn with still avatars and live activity only on the active turn', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_5' }))
    const storeStub = { act } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const sessionId = 'multi-turn-session' as SessionId
    const boundSessions: KindView<SessionEntity> = {
      status: 'ready',
      refreshing: false,
      items: [{ id: EntityId(sessionId), rev: 1, sessionId, title: 'Multi-turn', agent: 'atlas', status: 'idle', created: 1000 }],
      byId: new Map(),
    }
    const useBound = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(boundSessions)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)

    reactAct(() => { kit.setAgentActivity('atlas', 'thinking') })
    const { container } = render(
      <div>
        <div data-testid="turn-1">
          <SessionAssistantIdentity
            sessionId={sessionId}
            seq={1}
            turn={1}
            turnPreviousSeq={undefined}
            time={new Date(2026, 0, 1, 10, 24).getTime()}
            isCurrentActiveTurn={false}
            model="claude-sonnet-4"
            useWorkSessions={useBound}
            usePeople={usePeople}
            selection={selection}
            t={t}
          />
        </div>
        <div data-testid="turn-2">
          <SessionAssistantIdentity
            sessionId={sessionId}
            seq={5}
            previousSeq={1}
            turn={2}
            turnPreviousSeq={undefined}
            time={new Date(2026, 0, 1, 10, 25).getTime()}
            isCurrentActiveTurn
            model="claude-sonnet-4"
            useWorkSessions={useBound}
            usePeople={usePeople}
            selection={selection}
            t={t}
          />
        </div>
      </div>,
    )

    const turn1 = screen.getByTestId('turn-1')
    const turn2 = screen.getByTestId('turn-2')

    // Both Turn 1 and Turn 2 render their own 2-column agent headers.
    expect(within(turn1).getByText('Atlas')).toBeTruthy()
    expect(within(turn1).getByText('10:24')).toBeTruthy()
    expect(within(turn1).getByText('claude-sonnet-4')).toBeTruthy()
    expect(within(turn2).getByText('Atlas')).toBeTruthy()
    expect(within(turn2).getByText('10:25')).toBeTruthy()
    expect(within(turn2).getByText('claude-sonnet-4')).toBeTruthy()

    // Historical Turn 1 is strictly static (SVG, no data-bot-live, no active status badge).
    expect(turn1.querySelector('[data-active-turn="false"]')).toBeTruthy()
    expect(turn1.querySelector('[data-bot-live="true"]')).toBeNull()
    expect(turn1.querySelector('img')).toBeTruthy()
    expect(within(turn1).queryByText('Thinking')).toBeNull()

    // Active Turn 2 keeps a still avatar and reflects global agent events.
    expect(turn2.querySelector('[data-active-turn="true"]')).toBeTruthy()
    expect(turn2.querySelector('[data-bot-live="true"]')).toBeNull()
    expect(within(turn2).getByText('Thinking')).toBeTruthy()

    reactAct(() => { kit.emitAgentEvent('atlas', 'tool-start', { kind: 'run' }) })
    expect(within(turn1).queryByText('Using a tool')).toBeNull()
    expect(turn1.querySelector('[data-react]')).toBeNull()
    expect(within(turn2).getByText('Using a tool')).toBeTruthy()

    expect(container.querySelectorAll('[data-session-assistant-identity="atlas"]')).toHaveLength(2)
    reactAct(() => { kit.setAgentActivity('atlas', 'idle') })
  })

  it('eagerly binds the default Resident on blank session mount and attributes live streaming turns to session modelSelection', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_eager' }))
    const storeStub = { act } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const sessionId = 'blank-eager-1' as SessionId
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useEmpty = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const peopleWithModel: readonly PersonEntity[] = [
      people[0] as PersonEntity,
      { ...(people[1] as PersonEntity), model: 'deepseek-flash' } as PersonEntity,
    ]
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(peopleWithModel)

    const chromeProps: SessionChromeProps = {
      sessionId,
      useSession: select => select({ blank: true } as never),
      useSessions: select => select({ byId: {} } as never),
      useProjection: () => undefined,
      useConversation: (() => undefined) as SessionChromeProps['useConversation'],
      useWorkSessions: useEmpty,
      useAllowances: select => select([]),
      usePeople,
      act: vi.fn(async () => ({ ok: true as const, value: null, id: 'act-1' as never, patches: [] })),
      selection,
      t,
    }
    const useProjection = ((key: string) => (key === 'modelSelection'
      ? { next: { provider: 'openai', model: 'gpt-4o-mini' }, lastUsed: null }
      : undefined)) as NonNullable<Parameters<typeof SessionAssistantIdentity>[0]['useProjection']>

    render(
      <div>
        <SessionChrome {...chromeProps} />
        <SessionAssistantIdentity
          sessionId={sessionId}
          seq={1}
          turn={1}
          isCurrentActiveTurn
          useProjection={useProjection}
          useWorkSessions={useEmpty}
          usePeople={usePeople}
          selection={selection}
          t={t}
        />
      </div>,
    )

    expect(act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 'blank-eager-1', agent: 'atlas' })
    expect(screen.getByText('gpt-4o-mini')).toBeTruthy()
    expect(screen.queryByText('deepseek-flash')).toBeNull()
  })

  it('hides builtin Orsus from picker menus while preserving Orsus identity on unbound historical sessions', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_real' }))
    const storeStub = { act } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const sessionId = 'real-org-session' as SessionId
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useEmpty = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const customPeople: readonly PersonEntity[] = [
      { id: EntityId('me'), rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
      { id: EntityId('zizhi'), rev: 1, kind: 'agent', name: '子智', status: 'active', self: false },
      { id: EntityId('xingyu'), rev: 1, kind: 'agent', name: '星语', status: 'active', self: false },
    ]
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(customPeople)

    // Explicit builtin Orsus selection and unbound historical sessions stay Orsus even after real Org agents are created.
    const builtinMap = new Map<string, string>([
      [sessionId, BUILTIN_SESSION_AGENT_ID],
      ['__default__', BUILTIN_SESSION_AGENT_ID],
    ])
    expect(resolveSessionAgent(builtinMap, sessionId, [], customPeople)?.name).toBe('Orsus')
    expect(
      resolveSessionAgent(new Map(), sessionId, [], customPeople, { fallbackToFirst: false, includeBuiltinFallback: true })?.name,
    ).toBe('Orsus')
    // Blank sessions without a prior override still default to the first real Org agent.
    expect(resolveSessionAgent(new Map(), sessionId, [], customPeople)?.name).toBe('子智')

    render(
      <WorkspaceAgentChip
        sessionId={sessionId}
        useWorkSessions={useEmpty}
        usePeople={usePeople}
        selection={selection}
        t={t}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Choose agent' }))
    expect(screen.getByRole('menuitemradio', { name: /子智/u })).toBeTruthy()
    expect(screen.getByRole('menuitemradio', { name: /星语/u })).toBeTruthy()
    expect(screen.queryByRole('menuitemradio', { name: /Orsus/u })).toBeNull()
  })
})

describe('agent picker keyboard dismissal', () => {
  it('closes on Escape, but not on another key or an Escape that cancels an input-method candidate', () => {
    const selection = createSessionAgentSelectionStore({ act: vi.fn() } as never as WorkspaceStore)
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    render(
      <WorkspaceAgentChip
        sessionId={'prod-esc' as SessionId}
        useWorkSessions={select => select(emptySessions)}
        usePeople={select => select(people)}
        selection={selection}
        t={t}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Choose agent' }))
    fireEvent.keyDown(document, { key: 'a' })
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(document, { key: 'Escape', keyCode: 229 })
    expect(screen.getByRole('menu', { name: 'Choose agent' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
  it('clamps the agent picker inside a 360px viewport and renders CliMark for CLI-backed agents', () => {
    const origWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 })
    try {
      const selection = createSessionAgentSelectionStore({ act: vi.fn() } as never as WorkspaceStore)
      const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
      const cliPeople: readonly PersonEntity[] = [
        people[0] as PersonEntity,
        { ...(people[1] as PersonEntity), harnessId: 'claude-code' } as PersonEntity,
      ]
      render(
        <WorkspaceAgentChip
          sessionId={'prod-narrow' as SessionId}
          useWorkSessions={select => select(emptySessions)}
          usePeople={select => select(cliPeople)}
          selection={selection}
          t={t}
        />,
      )
      const trigger = screen.getByRole('button', { name: 'Choose agent' })
      expect(trigger.querySelector('[data-cli-mark="claude-code"]')).not.toBeNull()
      trigger.getBoundingClientRect = () => ({
        x: 220, y: 40, width: 110, height: 28, top: 40, left: 220, right: 330, bottom: 68, toJSON: () => ({}),
      })
      fireEvent.click(trigger)
      const menu = screen.getByRole('menu', { name: 'Choose agent' })
      expect(Number.parseFloat(menu.style.left)).toBeLessThanOrEqual(32)
      expect(menu.querySelector('[data-cli-mark="claude-code"]')).not.toBeNull()
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth })
    }
  })
})

describe('session agent selection store persistence', () => {
  const bound: StoreResult = { ok: true, value: 'ses', id: 'act-1' as never, patches: [] }
  const unavailable: StoreResult = { ok: false, status: 'unavailable', reason: { key: 'workspace.unavailable' }, error: { code: 'gateway/internal', message: 'workspace unavailable' } }

  function createStore(result: StoreResult) {
    const act = vi.fn(async (): Promise<StoreResult> => result)
    const store: Partial<WorkspaceStore> = { act }
    const selection = createSessionAgentSelectionStore(store as WorkspaceStore)
    const seen: number[] = []
    selection.subscribe(() => { seen.push(selection.getSnapshot().size) })
    return { act, selection, seen }
  }

  it('restores the previous selection when binding the picked agent fails', async () => {
    const { selection, seen } = createStore(unavailable)
    const result = await selection.select('s1', 'atlas')
    expect(result).toEqual(unavailable)
    expect(selection.getSnapshot().size).toBe(0)
    expect(seen).toEqual([2, 0])
  })

  it('stages a Session agent with a binding and without touching the default seat', async () => {
    const { act, selection } = createStore(bound)
    expect(await selection.stage('s1', 'atlas')).toEqual(bound)
    expect(act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 's1', agent: 'atlas' })
    expect(selection.getSnapshot().get('s1')).toBe('atlas')
    expect(selection.getSnapshot().size).toBe(1)
  })

  it('restores the previous selection when staging fails', async () => {
    const { selection } = createStore(unavailable)
    expect(await selection.stage('s1', 'atlas')).toEqual(unavailable)
    expect(selection.getSnapshot().size).toBe(0)
  })

  it('stages the built-in agent locally without a binding request', async () => {
    const { act, selection } = createStore(bound)
    expect(await selection.stage('s1', BUILTIN_SESSION_AGENT_ID)).toBeUndefined()
    expect(act).not.toHaveBeenCalled()
    expect(selection.getSnapshot().get('s1')).toBe(BUILTIN_SESSION_AGENT_ID)
  })
})

describe('runWithActionErrorToast', () => {
  const flush = async (): Promise<void> => { await new Promise(resolve => setTimeout(resolve, 0)) }

  it('shows the localized reason and the Host words with secrets masked, never exception text', async () => {
    const push = vi.fn<(toast: { v: 'error'; title: string; desc?: string }) => void>()
    runWithActionErrorToast({ ok: false, reason: { params: { message: 'denied for api_key=sk-abcdef0123456789' } } }, push, 'Fallback')
    runWithActionErrorToast({ ok: false, reason: { params: { message: '   ' } } }, push, 'Fallback')
    runWithActionErrorToast({ ok: false }, push, 'Fallback')
    runWithActionErrorToast(Promise.resolve({ ok: true }), push, 'Fallback')
    runWithActionErrorToast(undefined, push, 'Fallback')
    await flush()
    runWithActionErrorToast({ ok: false, status: 'forbidden' }, push, 'Fallback', status => `why ${status}`)
    await flush()
    expect(push.mock.calls.map(([toast]) => [toast.title, toast.desc])).toEqual([
      ['Fallback', 'denied for api_key=•••'], ['Fallback', undefined], ['Fallback', undefined], ['Fallback', 'why forbidden'],
    ])
  })

  it('reports a rejected action through the localized status mapper instead of raw error.message', async () => {
    const push = vi.fn()
    runWithActionErrorToast(Promise.reject(new Error('offline stack trace')), push, 'Fallback', status => `why ${status}`)
    await flush()
    expect(push).toHaveBeenCalledWith({ v: 'error', title: 'Fallback', desc: 'why unavailable' })
  })
})

describe('assistant turn identity facts', () => {
  const seat = (patch: { work?: readonly Partial<SessionEntity>[]; selection?: unknown; models?: boolean; model?: string }) => {
    const selection = createSessionAgentSelectionStore({ act: vi.fn() } as never as WorkspaceStore)
    const groups = [{ models: [{ id: 'm1', name: '' }] }, { models: [{ id: 'm1', name: 'Model One' }] }]
    return render(
      <SessionAssistantIdentity
        sessionId={'s-1' as SessionId}
        seq={1}
        isCurrentActiveTurn={false}
        {...patch.model === undefined ? {} : { model: patch.model }}
        useProjection={(() => patch.selection)}
        {...patch.models === true ? { modelCatalogOf: () => ({ subscribe: () => () => {}, getSnapshot: () => groups as never }) } : {}}
        useWorkSessions={select => select({ items: patch.work ?? [] } as never)}
        usePeople={select => select(people)}
        selection={selection}
        t={t}
      />,
    )
  }

  it('shows the catalog name of the chosen model, or the id no provider names', () => {
    expect(seat({ models: true, selection: { next: { model: 'm1' } } }).container.textContent).toContain('Model One')
    cleanup()
    expect(seat({ models: true, selection: { lastUsed: { model: 'm2' } } }).container.textContent).toContain('m2')
  })

  it.each([
    [[{ status: 'waiting', sessionId: 's-1' }]],
    [[{ status: 'waiting', id: 's-1' }]],
  ])('shows a turn of a waiting Session as waiting %#', (work) => {
    expect(seat({ work: work as never }).container.querySelector('[data-act="approval"]')).toBeTruthy()
    cleanup()
    expect(seat({ work: [{ status: 'idle', sessionId: 's-1' }] as never }).container.querySelector('[data-act="approval"]')).toBeNull()
  })
})
