// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { PersonEntity } from '../src/messages/entities.ts'
import type { InboxEntity, RoundAgentState } from '../src/kinds.ts'
import { en, zh } from '../src/messages/locales.ts'
import { createDirectory } from '../src/messages/model.ts'
import { RoundBar, type RoundBarProps } from '../src/messages/RoundBar.tsx'
import type { ActFn, ActOutcome } from '../src/messages/types.ts'

const person = (id: string, name: string): PersonEntity =>
  ({ id: EntityId(id), rev: 1, kind: 'agent', name, status: 'active', self: false })
const dir = createDirectory([person('a1', 'Atlas'), person('a2', 'Nova')])
const done: ActOutcome = { ok: true, value: null }
const turn = (resident: string, phase: RoundAgentState['phase'], patch: Partial<RoundAgentState> = {}): RoundAgentState =>
  ({ resident, phase, since: Date.now(), ...patch })

function mount(agents: readonly RoundAgentState[], props: Partial<RoundBarProps> = {}) {
  const run = vi.fn<ActFn>(async () => done)
  const all: RoundBarProps = {
    t: makeTranslate(en), dir, conv: 'g1', approvals: [], act: run,
    queue: { position: 1, total: agents.length, waiting: [], agents, round: 'r1' }, ...props,
  }
  const view = render(<RoundBar {...all} />)
  return { run, view, rerender: (next: Partial<RoundBarProps>) => { view.rerender(<RoundBar {...all} {...next} />) } }
}

const row = (name: string): HTMLElement => screen.getByText(name).closest('li')!

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('round bar rows', () => {
  it.each([
    ['queued', en['round.phase.queued'], true, false],
    ['starting', en['round.phase.starting'], true, false],
    ['running', en['round.phase.running'], true, false],
    ['waiting-approval', en['round.phase.waiting-approval'], true, false],
    ['failed', en['round.phase.failed'], false, true],
    ['stopped', en['round.phase.stopped'], false, true],
    ['interrupted', en['round.phase.interrupted'], false, true],
  ] as const)('says %s in plain words and offers what can be done then', (phase, words, stoppable, continuable) => {
    mount([turn('a1', phase)])
    const atlas = within(row('Atlas'))
    expect(atlas.getByRole('status').textContent).toBe(words)
    expect(atlas.queryByRole('button', { name: 'Stop Atlas' }) !== null).toBe(stoppable)
    expect(atlas.queryByRole('button', { name: 'Continue Atlas' }) !== null).toBe(continuable)
  })

  it.each(['no-answer', 'start-failed', 'model-failed', 'process-lost', 'restarted', 'not-allowed'] as const)(
    'names the reason %s', (reason) => {
      mount([turn('a1', 'failed', { reason, withoutMemory: true })])
      expect(within(row('Atlas')).getByRole('status').textContent)
        .toBe(`${en['round.phase.failed']} · ${en[`round.reason.${reason}`]} · ${en['round.withoutMemory']}`)
      expect(zh[`round.reason.${reason}`]).not.toBe('')
    })

  it('counts the running time and opens the session of a turn', () => {
    const onOpenSession = vi.fn()
    mount([turn('a1', 'running', { sessionId: 'resident-1' }), turn('a2', 'queued')], { onOpenSession })
    void act(() => vi.advanceTimersByTime(65_000))
    expect(within(row('Atlas')).getByText('1:05')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open the session of Atlas' }))
    expect(onOpenSession).toHaveBeenCalledWith('resident-1')
    expect(screen.queryByRole('button', { name: 'Open the session of Nova' })).toBeNull()
  })

  it('folds to one line once every agent is done and shows a chevron disclosure icon', () => {
    const { view } = mount([turn('a1', 'done'), turn('a2', 'done')])
    expect(screen.queryByText('Atlas')).toBeNull()
    expect(view.container.querySelectorAll('li')).toHaveLength(0)
    const toggle = screen.getByRole('button', { name: 'Round done · 2 agents' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.querySelector('svg')).not.toBeNull()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Atlas')).toBeTruthy()
  })

  it('auto-folds when all agents finish even after manual toggles while working, and remembers manual choice across remounts of that turn', () => {
    const running = [turn('a1', 'running', { since: 1_000 }), turn('a2', 'queued', { since: 1_000 })]
    const allFinished = [turn('a1', 'done', { since: 2_000 }), turn('a2', 'done', { since: 2_000 })]
    const first = mount(running, {
      conv: 'conv-turn-memory',
      queue: { position: 1, total: 2, waiting: [], agents: running, round: 'turn-alpha' },
    })
    expect(screen.getByText('Atlas')).toBeTruthy()

    // Person folds while working -> choice is remembered across timer ticks and remounts of the same turn.
    fireEvent.click(screen.getByRole('button', { name: /This round/u }))
    expect(screen.queryByText('Atlas')).toBeNull()
    void act(() => vi.advanceTimersByTime(5_000))
    expect(screen.queryByText('Atlas')).toBeNull()
    first.view.unmount()

    const remounted = mount(running, {
      conv: 'conv-turn-memory',
      queue: { position: 1, total: 2, waiting: [], agents: running, round: 'turn-alpha' },
    })
    expect(screen.queryByText('Atlas')).toBeNull()

    // Person opens it back while working; once everyone finishes, it folds to one line automatically.
    fireEvent.click(screen.getByRole('button', { name: /This round/u }))
    expect(screen.getByText('Atlas')).toBeTruthy()
    remounted.rerender({
      conv: 'conv-turn-memory',
      queue: { position: 2, total: 2, waiting: [], agents: allFinished, round: 'turn-alpha' },
    })
    expect(screen.queryByText('Atlas')).toBeNull()

    // Person opens the finished turn -> remembered across remounts of turn-alpha, while turn-beta starts fresh.
    fireEvent.click(screen.getByRole('button', { name: 'Round done · 2 agents' }))
    expect(screen.getByText('Atlas')).toBeTruthy()
    remounted.view.unmount()

    const reopened = mount(allFinished, {
      conv: 'conv-turn-memory',
      queue: { position: 2, total: 2, waiting: [], agents: allFinished, round: 'turn-alpha' },
    })
    expect(screen.getByText('Atlas')).toBeTruthy()
    reopened.view.unmount()

    mount(allFinished, {
      conv: 'conv-turn-memory',
      queue: { position: 2, total: 2, waiting: [], agents: allFinished, round: 'turn-beta' },
    })
    expect(screen.queryByText('Atlas')).toBeNull()
  })

  it('stays folded through a failure or a restart, and opens only when an agent needs an answer', () => {
    const queueOf = (agents: ReturnType<typeof turn>[]) => ({ position: 1, total: 2, waiting: [], agents, round: 'turn-fail' })
    const running = [turn('a1', 'running', { since: 1_000 }), turn('a2', 'done', { since: 1_000 })]
    const failed = [turn('a1', 'failed', { since: 2_000, reason: 'model-failed' }), turn('a2', 'done', { since: 1_000 })]
    const { rerender } = mount(running, { conv: 'conv-stays-folded', queue: queueOf(running) })
    fireEvent.click(screen.getByRole('button', { name: /This round/u }))

    rerender({ conv: 'conv-stays-folded', queue: queueOf(failed) })
    expect(screen.queryByText('Atlas')).toBeNull()
    expect(screen.getByRole('button', { name: /1 failed/u })).toBeTruthy()
    rerender({ conv: 'conv-stays-folded', queue: queueOf(running) })
    expect(screen.queryByText('Atlas')).toBeNull()

    const asking = [turn('a1', 'waiting-approval', { since: 3_000 }), turn('a2', 'done', { since: 1_000 })]
    rerender({ conv: 'conv-stays-folded', queue: queueOf(asking) })
    expect(screen.getByText('Atlas')).toBeTruthy()
  })

  it('renders CliMark when a resident is bound to a CLI harness', () => {
    const cliDir = createDirectory([{ ...person('a1', 'Codex Resident'), harnessId: 'codex' } as PersonEntity])
    const { view } = mount([turn('a1', 'running')], {
      dir: cliDir,
      conv: 'conv-cli',
      queue: { position: 1, total: 1, waiting: [], agents: [turn('a1', 'running')], round: 'turn-cli' },
    })
    expect(view.container.querySelector('[data-cli-mark="codex"]')).not.toBeNull()
  })

  it('answers an approval from the row of the agent that waits', () => {
    const request = {
      id: EntityId('in-1'), rev: 1, kind: 'approval', agent: 'a1', title: 'Run a command', body: 'asks', status: 'open', at: 1,
      unread: true, later: false, repeatable: false, dismissed: false, questions: [], actions: 0,
    } as InboxEntity
    const { run } = mount([turn('a1', 'waiting-approval')], { approvals: [request] })
    fireEvent.click(within(row('Atlas')).getByRole('button', { name: en['approval.allowOnce'] }))
    expect(run).toHaveBeenCalledWith('allowRequest', { id: 'in-1', scope: 'once' })
  })

  it('gives a reader the states without any control', () => {
    mount([turn('a1', 'running'), turn('a2', 'failed')], { viewer: true })
    expect(screen.queryByRole('button', { name: en['floor.stopTurn'] })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stop Atlas' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Continue Nova' })).toBeNull()
  })
})

describe('stopping and continuing', () => {
  it('shows a stop at once and ends the other work of the conversation with the round', async () => {
    const answer = Promise.withResolvers<ActOutcome>()
    const run = vi.fn<ActFn>(() => answer.promise)
    const onStopRound = vi.fn()
    mount([turn('a1', 'running'), turn('a2', 'queued')], { act: run, onStopRound })
    fireEvent.click(screen.getByRole('button', { name: en['floor.stopTurn'] }))
    expect(run).toHaveBeenCalledWith('stopChannelAgents', { conv: 'g1' })
    expect(onStopRound).toHaveBeenCalledOnce()
    expect(within(row('Atlas')).getByRole('status').textContent).toBe(en['round.stopping'])
    expect(within(row('Nova')).getByRole('status').textContent).toBe(en['round.stopping'])
    await act(async () => { answer.resolve(done) })
    expect(within(row('Atlas')).getByRole('status').textContent).toBe(en['round.phase.running'])
  })

  it.each([
    ['is refused', async (): Promise<ActOutcome> => ({ ok: false, status: 'refused', reason: { key: 'round.superseded' } }), en['err.roundSuperseded']],
    ['fails on the way', async (): Promise<ActOutcome> => { throw new Error('gone') }, en.cannotReachTheWorkspaceTry],
    ['gets no answer', () => new Promise<ActOutcome>(() => {}), en['round.noAnswer']],
  ])('says so when a stop %s and offers to repeat it', async (_case, answer, detail) => {
    const run = vi.fn<ActFn>(answer)
    mount([turn('a1', 'running')], { act: run })
    fireEvent.click(screen.getByRole('button', { name: 'Stop Atlas' }))
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('alert').textContent).toContain(detail)
    expect(run).toHaveBeenCalledWith('stopChannelAgents', { conv: 'g1', resident: 'a1' })
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(run).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(10_000))
  })

  it('continues one agent or all of the round it shows', async () => {
    const { run } = mount([turn('a1', 'interrupted', { reason: 'restarted' }), turn('a2', 'stopped', { reason: 'person-stopped' })])
    fireEvent.click(screen.getByRole('button', { name: 'Continue Atlas' }))
    expect(within(row('Atlas')).getByRole('status').textContent).toBe(en['round.continuing'])
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: en['round.continueAll'] }))
    await act(async () => {})
    expect(run.mock.calls).toEqual([
      ['continueRound', { conv: 'g1', round: 'r1', resident: 'a1' }],
      ['continueRound', { conv: 'g1', round: 'r1' }],
    ])
    expect(within(row('Nova')).getByRole('status').textContent).toBe(en['round.phase.stopped'])
  })
})
