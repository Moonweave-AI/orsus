// @vitest-environment jsdom
/** Tests for SessionAgentSeat: reactive workspace agent picker, hero heading/brand mark, header agent, and bindSessionAgent persistence. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act as reactAct, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import { EntityId } from '@moonweaveai/cantilune-experimental-workspace-domain/types'
import type { KindView, StoreResult, WorkspaceStore } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { SessionSummary } from '@moonweaveai/cantilune-api-session-controller/client'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { PersonEntity, SessionEntity } from '../src/kinds.ts'
import { en } from '../src/session/locales.ts'
import {
  BUILTIN_SESSION_AGENT_ID, createSessionAgentSelectionStore, resolveSessionAgent,
  runWithActionErrorToast, SessionAssistantIdentity, SessionHeaderAgent, SessionHeroBrandMark, SessionHeroHeading, WorkspaceAgentChip,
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

describe('SessionAgentSeat', () => {
  it('switches workspace agents reactively across hero chip, heading, brand mark, and header and persists bindSessionAgent', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_1' }))
    const storeStub = { act } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const workSessionsView: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useWorkSessions = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(workSessionsView)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)
    const sessionId = 'prod-1' as SessionId

    render(
      <div>
        <SessionHeroBrandMark size={48} sessionId={sessionId} useWorkSessions={useWorkSessions}
          usePeople={usePeople} selection={selection} t={t} />
        <SessionHeroHeading sessionId={sessionId} workspace="acme/web" useWorkSessions={useWorkSessions}
          usePeople={usePeople} selection={selection} t={t} />
        <WorkspaceAgentChip sessionId={sessionId} useWorkSessions={useWorkSessions} usePeople={usePeople}
          selection={selection} t={t} />
        <SessionHeaderAgent sessionId={sessionId} isBlank useWorkSessions={useWorkSessions}
          usePeople={usePeople} selection={selection} t={t} />
      </div>,
    )

    expect(screen.getByRole('heading', { name: 'What should Atlas work on?' })).toBeTruthy()
    expect(screen.getByText(/Atlas reads code, edits files and runs commands in acme\/web/)).toBeTruthy()

    const triggers = screen.getAllByRole('button', { name: 'Choose agent' })
    fireEvent.click(triggers[0] as HTMLElement)
    expect(screen.queryByRole('menuitemradio', { name: /Gone/ })).toBeNull()
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Scout/ }))

    expect(act).toHaveBeenCalledWith('bindSessionAgent', { sessionId: 'prod-1', agent: 'scout' })
    expect(screen.getByRole('heading', { name: 'What should Scout work on?' })).toBeTruthy()
    expect(screen.getByText(/Scout reads code, edits files and runs commands in acme\/web/)).toBeTruthy()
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

  it('falls back to live animated Atlas in a 0-agent Space, offers Create workspace agent, and avoids binding the builtin id', () => {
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
        <SessionHeroBrandMark size={48} sessionId={sessionId} useWorkSessions={useEmpty}
          usePeople={useOnlyHuman} selection={selection} onOpenPeople={onOpenPeople} t={t} />
        <SessionHeroHeading sessionId={sessionId} workspace="Default workspace" useWorkSessions={useEmpty}
          usePeople={useOnlyHuman} selection={selection} t={t} />
        <WorkspaceAgentChip sessionId={sessionId} useWorkSessions={useEmpty} usePeople={useOnlyHuman}
          selection={selection} onOpenPeople={onOpenPeople} t={t} />
        <SessionHeaderAgent sessionId={sessionId} isBlank useWorkSessions={useEmpty} usePeople={useOnlyHuman}
          selection={selection} onOpenPeople={onOpenPeople} t={t} />
      </div>,
    )

    expect(container.querySelector('[data-hero-agent="__builtin_atlas__"] [data-bot-live="true"]')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'What should Atlas work on?' })).toBeTruthy()
    const triggers = screen.getAllByRole('button', { name: 'Choose agent' })
    expect(triggers.length).toBe(2)

    fireEvent.click(triggers[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Atlas/ }))
    expect(act).not.toHaveBeenCalled()

    fireEvent.click(triggers[1] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: /Create workspace agent/ }))
    expect(onOpenPeople).toHaveBeenCalledOnce()
  })

  it('renders SessionAssistantIdentity once per assistant run and reflects live tool/thinking activity from SessionChrome', () => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'ses_4' }))
    const storeStub = { act } as never as WorkspaceStore
    const selection = createSessionAgentSelectionStore(storeStub)
    const sessionId = 'active-session' as SessionId
    const emptySessions: KindView<SessionEntity> = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const useEmpty = <T,>(select: (view: KindView<SessionEntity>) => T): T => select(emptySessions)
    const usePeople = <T,>(select: (items: readonly PersonEntity[]) => T): T => select(people)

    lab.setAgentActivity('atlas', 'idle')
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

    expect(screen.getAllByText('Atlas')).toHaveLength(1)
    expect(screen.getByText('Using a tool')).toBeTruthy()

    rerender(
      <div>
        <SessionChrome {...makeChromeProps(true, [{ callId: 'c2', name: 'read_file' }])} />
        <SessionAssistantIdentity sessionId={sessionId} seq={1} useWorkSessions={useEmpty}
          usePeople={usePeople} selection={selection} t={t} />
      </div>,
    )
    expect(screen.getByText('Reading')).toBeTruthy()

    rerender(
      <div>
        <SessionChrome {...makeChromeProps(false, [])} />
        <SessionAssistantIdentity sessionId={sessionId} seq={1} useWorkSessions={useEmpty}
          usePeople={usePeople} selection={selection} t={t} />
      </div>,
    )
    expect(screen.queryByText('Reading')).toBeNull()
    reactAct(() => { lab.setAgentActivity(BUILTIN_SESSION_AGENT_ID, 'idle') })
  })

  it('renders 2-column headers on every distinct turn while isolating historical turns as static SVGs', () => {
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

    reactAct(() => { lab.setAgentActivity('atlas', 'thinking') })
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
    expect(turn1.querySelector('svg')).toBeTruthy()
    expect(within(turn1).queryByText('Thinking')).toBeNull()

    // Active Turn 2 animates live and reflects global agent events.
    expect(turn2.querySelector('[data-active-turn="true"]')).toBeTruthy()
    expect(turn2.querySelector('[data-bot-live="true"]')).toBeTruthy()
    expect(within(turn2).getByText('Thinking')).toBeTruthy()

    reactAct(() => { lab.emitAgentEvent('atlas', 'tool-start', { kind: 'run' }) })
    expect(within(turn1).queryByText('Using a tool')).toBeNull()
    expect(turn1.querySelector('[data-react]')).toBeNull()
    expect(within(turn2).getByText('Using a tool')).toBeTruthy()

    expect(container.querySelectorAll('[data-session-assistant-identity="atlas"]')).toHaveLength(2)
    reactAct(() => { lab.setAgentActivity('atlas', 'idle') })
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
      useCheckpoints: select => select([]),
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

  it('hides builtin Atlas from picker menus while preserving Atlas identity on unbound historical sessions', () => {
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

    // Explicit builtin Atlas selection and unbound historical sessions stay Atlas even after real Org agents are created.
    const builtinMap = new Map<string, string>([
      [sessionId, BUILTIN_SESSION_AGENT_ID],
      ['__default__', BUILTIN_SESSION_AGENT_ID],
    ])
    expect(resolveSessionAgent(builtinMap, sessionId, [], customPeople)?.name).toBe('Atlas')
    expect(
      resolveSessionAgent(new Map(), sessionId, [], customPeople, { fallbackToFirst: false, includeBuiltinFallback: true })?.name,
    ).toBe('Atlas')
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
    expect(screen.queryByRole('menuitemradio', { name: /Atlas/u })).toBeNull()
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

  it('pushes the failure message, the fallback title, or nothing depending on the outcome', async () => {
    const push = vi.fn<(toast: { v: 'error'; title: string }) => void>()
    runWithActionErrorToast({ ok: false, reason: { params: { message: '  Agent is busy  ' } } }, push, 'Fallback')
    runWithActionErrorToast({ ok: false, reason: { params: { message: '   ' } } }, push, 'Fallback')
    runWithActionErrorToast({ ok: false }, push, 'Fallback')
    runWithActionErrorToast(Promise.resolve({ ok: true }), push, 'Fallback')
    runWithActionErrorToast(undefined, push, 'Fallback')
    await flush()
    expect(push.mock.calls.map(([toast]) => toast.title)).toEqual(['  Agent is busy  ', 'Fallback', 'Fallback'])
  })

  it('pushes the fallback title when the action rejects', async () => {
    const push = vi.fn()
    runWithActionErrorToast(Promise.reject(new Error('offline')), push, 'Fallback')
    await flush()
    expect(push).toHaveBeenCalledWith({ v: 'error', title: 'Fallback' })
  })
})
