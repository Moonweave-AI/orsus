// @vitest-environment jsdom
/** The Automations page: the create column, the grouped table, the rule page for drafts and stored rules, and drafting. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { localDayOf } from '@moonweaveai/orsus-client-ui-primitives'
import { AutomationsPage, type AutomationsPageProps } from '../src/client/Automations.tsx'
import { HookSecret } from '../src/client/automations/HookSecret.tsx'
import type { AutomationItem, CustomizeModel } from '../src/client/controller.ts'
import { connectionsOf, type AppsModel } from '../src/client/automations/apps.ts'
import { RunBars, RuleSentence } from '../src/client/automations/index.ts'
import { Spans, runSpans } from '../src/client/automations/summary.tsx'
import { RunHistory } from '../src/client/automations/History.tsx'
import { openEditor } from '../src/client/automations/open.ts'
import { createProposer, type ProposalSessions } from '../src/client/automations/proposal.ts'
import { en } from '../src/client/locales.ts'
import { directory } from './automations-fixtures.client.ts'

const t = makeTranslate(en)
const connections = connectionsOf(directory)
const APPS: AppsModel = { status: 'ready', connections }

afterEach(() => {
  cleanup()
  window.location.hash = ''
  window.localStorage.clear()
  window.sessionStorage.clear()
})

const rule = (patch: Partial<AutomationItem> = {}): AutomationItem => ({
  kind: 'automation', id: 'r1', title: 'Sort new bugs', owner: 'u1', authorizer: 'u1', cadence: 'weekly', on: true, overlap: 'skip', notify: true,
  instruction: 'Look for the cause.', triggerSpec: { kind: 'schedule', weekly: { days: [1], minute: 540 } },
  actions: [{ kind: 'ask-resident', resident: 'a1', instruction: 'Look for the cause.' }], history: [], team: 'Harness', runs30d: 0, ...patch,
})

const model = (patch: Partial<CustomizeModel> = {}): CustomizeModel => ({
  status: 'ready', plugins: [], connectors: [], skills: [], trashed: [], automations: [], projects: [], online: true, selfId: 'u1',
  agents: [{ id: 'a1', name: 'Atlas' }], people: [{ id: 'u1', name: 'Chika' }], ...patch,
})

interface DryRunAnswer { conditionsPassed: boolean; wouldRun: string[]; needsApproval: boolean; refused?: string }

function page(state: CustomizeModel, props: Partial<AutomationsPageProps> = {}) {
  const ok = vi.fn(async () => ({ ok: true as const, value: { id: 'new-rule' } }))
  const commands = {
    reload: vi.fn(), saveAutomation: vi.fn(ok), setAutomationActive: vi.fn(ok), runNow: vi.fn(ok), duplicateAutomationItem: vi.fn(ok),
    renameAutomation: vi.fn(ok), deleteAutomationItem: vi.fn(ok),
    dryRunDraft: vi.fn(async (): Promise<{ ok: true; value: DryRunAnswer }> => ({
      ok: true, value: { conditionsPassed: true, wouldRun: ['ask-resident'], needsApproval: false },
    })),
  }
  const element = (next: CustomizeModel) => (
    <AutomationsPage t={t} useModel={select => select(next)} commands={commands as never} useApps={select => select(APPS)} {...props} />
  )
  const view = render(element(state))
  return { view, commands, update: (next: CustomizeModel) => { view.rerender(element(next)) } }
}

describe('page states', () => {
  it('shows placeholders while loading and a retry after a failed read', () => {
    const h = page(model({ status: 'loading' }))
    expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
    h.update(model({ status: 'error' }))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(h.commands.reload).toHaveBeenCalled()
  })

  it('offers no way to create or change to a member who may only read', () => {
    page(model({ viewer: true, automations: [rule()] }))
    expect(screen.queryByRole('button', { name: en.newAutomation })).toBeNull()
    expect(screen.queryByRole('region', { name: en['au.templates'] })).toBeNull()
    expect(screen.getByRole('button', { name: t('au.runRow', { name: 'Sort new bugs' }) })).toHaveProperty('disabled', true)
  })
})

describe('without rules', () => {
  it('shows the three creation ways and the flow of a template, and the empty way opens a draft', async () => {
    page(model())
    expect(screen.getByRole('heading', { name: en['au.createTitle'] })).toBeTruthy()
    const ways = screen.getByRole('group', { name: en['au.createTitle'] })
    expect(within(ways).getAllByRole('button')).toHaveLength(3)
    expect(screen.getByRole('list', { name: en['au.flowPreview'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['au.useTemplate'] })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.newAutomation })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['au.way.own']) }))
    await waitFor(() => { expect(screen.getByRole('button', { name: en['au.turnOn'] })).toBeTruthy() })
    expect(window.location.hash).toBe('#/automations/new')
  })

  it('keeps the empty way available and says so when no model is set up', () => {
    page(model(), { propose: vi.fn(), useModels: select => select({ hasModel: false }) })
    expect(screen.getByText(en['au.noModel'])).toBeTruthy()
    expect(screen.getByRole('textbox', { name: en['au.describe'] })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: new RegExp(en['au.way.own']) })).toHaveProperty('disabled', false)
  })

  it('opens what an agent drafted with the filled values marked, and saves nothing by itself', async () => {
    const propose = vi.fn(async () => ({
      kind: 'rule' as const,
      form: {
        title: 'Weekly check', project: '', overlap: 'skip' as const, notify: true, conditions: [], conditionsKept: false,
        trigger: { type: 'schedule' as const, frequency: 'weekly' as const, days: [1], time: '09:00' },
        actions: [{ kind: 'ask-resident' as const, agent: 'a1', instruction: 'Find late work.' }],
      },
    }))
    const h = page(model(), { propose: propose as never })
    fireEvent.change(screen.getByRole('textbox', { name: en['au.describe'] }), { target: { value: 'check late work on Mondays' } })
    fireEvent.click(screen.getByRole('button', { name: en['au.make'] }))
    await waitFor(() => { expect(screen.getByRole('button', { name: t('au.filled', { value: '09:00' }) })).toBeTruthy() })
    expect(h.commands.saveAutomation).not.toHaveBeenCalled()
  })
})

describe('with rules', () => {
  it('groups rows by team, renders the overview StatRow, leaves runs blank when never run, and runs a rule from its row', () => {
    const now = Date.now()
    const h = page(model({ automations: [
      rule(),
      rule({
        id: 'r2',
        title: 'Release notes',
        on: false,
        runs30d: 2,
        lastRun: { at: now - 1000, outcome: 'failed' },
        history: [
          { id: 'h1', at: now - 86_400_000, status: 'ok', outcome: 'succeeded', by: 'system' },
          { id: 'h2', at: now - 1000, status: 'failed', outcome: 'failed', by: 'system' },
        ],
      }),
      rule({
        id: 'r3',
        title: 'Approve deploy',
        runs30d: 1,
        lastRun: { at: now - 500, outcome: 'pending-approval' },
        history: [{ id: 'h3', at: now - 500, status: 'ok', outcome: 'pending-approval', by: 'system' }],
      }),
    ] }))
    const overview = screen.getByRole('group', { name: en['au.statsLabel'] })
    expect(within(overview).getByRole('region', { name: en['au.stat.runs'] })).toBeTruthy()
    expect(within(overview).getByRole('region', { name: en['au.stat.succeeded'] })).toBeTruthy()
    expect(within(overview).getByRole('region', { name: en['au.stat.approvals'] })).toBeTruthy()
    expect(within(overview).getByRole('region', { name: en['au.stat.nextRun'] })).toBeTruthy()
    const table = screen.getByRole('table', { name: en['au.listLabel'] })
    expect(within(table).getByRole('rowgroup', { name: 'Harness' })).toBeTruthy()
    expect(within(table).getByText(en['au.offTag'])).toBeTruthy()
    expect(within(table).getByText(t('au.stateWhen', { state: en['au.outcome.failed'], when: en['au.justNow'] }))).toBeTruthy()
    const firstRow = within(table).getByRole('button', { name: 'Sort new bugs' }).closest('[role="row"]')
    expect(firstRow?.querySelector('[data-col="runs"]')?.textContent).toBe('')
    fireEvent.click(screen.getByRole('button', { name: t('au.runRow', { name: 'Sort new bugs' }) }))
    expect(h.commands.runNow).toHaveBeenCalledWith('automation', 'r1')
    expect(window.location.hash).toBe('')
  })

  it('remembers that the template strip was closed', () => {
    const state = model({ automations: [rule()] })
    page(state)
    fireEvent.click(screen.getByRole('button', { name: en['au.templatesHide'] }))
    expect(screen.queryByRole('region', { name: en['au.templates'] })).toBeNull()
    cleanup()
    page(state)
    expect(screen.queryByRole('region', { name: en['au.templates'] })).toBeNull()
  })

  it('opens a rule from its name and shows its figures, duration words, and why a run was skipped', async () => {
    const at = Date.now() - 1000
    page(model({ automations: [rule({
      runs30d: 2, origin: { residentId: 'a1', sessionId: 's1' },
      history: [
        { id: 'run0', at: at - 5000, durationMs: 4200, status: 'ok', outcome: 'succeeded', by: 'system' },
        { id: 'run1', at, status: 'ok', outcome: 'skipped', by: 'system', reason: 'The conditions did not match.' },
      ],
    })] }), { sessionTitle: () => 'Release 0.3', reminderCommands: { reload: vi.fn(), remove: vi.fn(), openSession: vi.fn() } })
    fireEvent.click(screen.getByRole('button', { name: 'Sort new bugs' }))
    await waitFor(() => { expect(screen.getByRole('complementary', { name: en['au.facts'] })).toBeTruthy() })
    expect(screen.getByText('100%')).toBeTruthy()
    expect(screen.getByText(/4\.2 s/)).toBeTruthy()
    expect(screen.getByRole('button', { name: t('au.createdIn', { name: 'Atlas', session: 'Release 0.3' }) })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['au.outcome.skipped']) }))
    expect(screen.getByText(t('au.why', { reason: 'The conditions did not match.' }))).toBeTruthy()
  })

  it('leaves the way back to the window header when there is one, and shows its own button elsewhere', () => {
    const setCrumb = vi.fn<(name: string | null, back: () => void) => void>()
    page(model({ automations: [rule()] }), { setCrumb })
    expect(setCrumb).toHaveBeenLastCalledWith(null, expect.any(Function))
    fireEvent.click(screen.getByRole('button', { name: 'Sort new bugs' }))
    expect(setCrumb).toHaveBeenLastCalledWith('Sort new bugs', expect.any(Function))
    expect(screen.queryByRole('button', { name: en['au.backToList'] })).toBeNull()
    act(() => { setCrumb.mock.lastCall?.[1]() })
    expect(screen.getByRole('button', { name: 'Sort new bugs' })).toBeTruthy()
    cleanup()
    page(model({ automations: [rule()] }))
    fireEvent.click(screen.getByRole('button', { name: 'Sort new bugs' }))
    fireEvent.click(screen.getByRole('button', { name: en['au.backToList'] }))
    expect(window.location.hash).toBe('#/automations')
  })

  it('shows the figure of an agent that owns a rule', () => {
    const { view } = page(model({ automations: [rule({ owner: 'a1' })] }))
    const cell = view.container.querySelector('[data-col="owner"][role="cell"]')
    expect(cell?.textContent).toContain('Atlas')
    expect(cell?.querySelector('svg, img')).not.toBeNull()
  })

  it('lets nobody but the authorizing member change a rule', () => {
    window.location.hash = '#/automations/r1'
    page(model({ selfId: 'u2', automations: [rule()] }))
    expect(screen.getByText(t('au.notYours', { name: 'Chika' }))).toBeTruthy()
    expect(screen.getByRole('textbox', { name: en['au.name'] })).toHaveProperty('disabled', true)
  })

  it('says when an address names no rule', () => {
    window.location.hash = '#/automations/gone'
    page(model({ automations: [rule()] }))
    expect(screen.getByText(en['au.notFound'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['au.backToList'] }))
    expect(window.location.hash).toBe('#/automations')
  })

  it('tells a viewer that a new rule cannot be made, with the way back', () => {
    window.location.hash = '#/automations/new'
    page(model({ viewer: true }))
    expect(screen.getByRole('heading', { name: en['au.viewOnlyTitle'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['au.backToList'] }))
    expect(window.location.hash).toBe('#/automations')
  })
})

describe('drafts', () => {
  it('shows the exact message for approval before turning on a rule that sends one', async () => {
    const h = page(model())
    act(() => {
      openEditor({
        title: 'Answer', triggerSpec: { kind: 'integration', connection: 'c1', trigger: 'issue.opened' },
        actions: [{ kind: 'app-call', connection: 'c1', operation: 'comment.add', input: { body: 'Thank you' } }],
      })
    })
    await waitFor(() => { expect(screen.getByRole('button', { name: en['au.turnOn'] })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en['au.turnOn'] }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('Thank you')
    expect(h.commands.saveAutomation).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: en['au.approveSave'] }))
    expect(h.commands.saveAutomation).toHaveBeenCalledWith(expect.objectContaining({ approveExternal: true, on: true }), undefined)
  })

  it('tries a draft once without storing it', async () => {
    const h = page(model())
    act(() => {
      openEditor({
        title: 'Check', triggerSpec: { kind: 'schedule', cron: '0 9 * * 1' },
        actions: [{ kind: 'ask-resident', resident: 'a1', instruction: 'Find late work.' }],
      })
    })
    await waitFor(() => { expect(screen.getByRole('button', { name: en['au.tryOnce'] })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en['au.tryOnce'] }))
    await waitFor(() => { expect(h.commands.dryRunDraft).toHaveBeenCalled() })
    expect(h.commands.saveAutomation).not.toHaveBeenCalled()
    expect(await screen.findByText(new RegExp(t('au.act.ask-resident')))).toBeTruthy()
    h.commands.dryRunDraft.mockResolvedValueOnce({ ok: true, value: { conditionsPassed: true, wouldRun: [], needsApproval: false, refused: 'the connection blocks this operation' } })
    fireEvent.click(screen.getByRole('button', { name: en['au.tryOnce'] }))
    expect(await screen.findByText(t('au.dry.refused', { reason: 'the connection blocks this operation' }))).toBeTruthy()
  })
})

describe('changes while the rule page is open', () => {
  const outside = () => rule({
    triggerSpec: { kind: 'integration', connection: 'c1', trigger: 'issue.opened' },
    conditions: { kind: 'all', of: [{ kind: 'event', field: 'title', op: 'contains', value: 'bug' }] },
    actions: [{ kind: 'app-call', connection: 'c1', operation: 'comment.add', input: { body: 'Thank you' } }],
  })
  const name = () => screen.getByRole<HTMLInputElement>('textbox', { name: en['au.name'] })

  it('saves a new name without approving the outside actions', () => {
    window.location.hash = '#/automations/r1'
    const h = page(model({ automations: [outside()] }))
    fireEvent.change(name(), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: en['au.save'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(h.commands.saveAutomation).toHaveBeenCalledWith(expect.objectContaining({ approveExternal: false }), expect.anything())
  })

  it('asks for approval when only the conditions changed', () => {
    window.location.hash = '#/automations/r1'
    const h = page(model({ automations: [outside()] }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${t('au.change.value', { step: en['au.onlyIf'] })}`) }))
    fireEvent.change(screen.getByRole('textbox', { name: en['au.value'] }), { target: { value: 'crash' } })
    fireEvent.click(screen.getByRole('button', { name: en['au.save'] }))
    expect(h.commands.saveAutomation).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['au.approveSave'] }))
    expect(h.commands.saveAutomation).toHaveBeenCalledWith(expect.objectContaining({ approveExternal: true }), expect.anything())
  })

  it('takes a rename made elsewhere and keeps a name the member typed', () => {
    window.location.hash = '#/automations/r1'
    const h = page(model({ automations: [rule()] }))
    h.update(model({ automations: [rule({ title: 'Renamed elsewhere' })] }))
    expect(name().value).toBe('Renamed elsewhere')
    expect(screen.queryByRole('button', { name: en['au.save'] })).toBeNull()
    fireEvent.change(name(), { target: { value: 'Mine' } })
    h.update(model({ automations: [rule({ title: 'Renamed again', overlap: 'queue' })] }))
    expect(name().value).toBe('Mine')
    fireEvent.click(screen.getByRole('button', { name: en['au.save'] }))
    expect(h.commands.saveAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Mine', overlap: 'queue' }), expect.anything())
  })

  it('keeps what the member changed while a template was being filled', async () => {
    let answer = (_result: unknown): void => undefined
    const propose = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    page(model(), { propose: propose as never })
    fireEvent.click(screen.getByRole('button', { name: en['au.useTemplate'] }))
    await waitFor(() => { expect(propose).toHaveBeenCalled() })
    fireEvent.click(screen.getByText(en['au.more']))
    fireEvent.click(screen.getByRole('button', { name: en.runAlongside }))
    fireEvent.click(screen.getByRole('switch', { name: en.notifyMeInbox }))
    await act(async () => {
      answer({
        kind: 'rule', text: '',
        form: {
          title: 'Proposed', project: '', overlap: 'skip', notify: true, conditions: [], conditionsKept: false,
          trigger: { type: 'schedule', frequency: 'weekly', days: [3], time: '11:00' },
          actions: [{ kind: 'ask-resident', agent: 'a1', instruction: 'Proposed step.' }],
        },
      })
    })
    expect(screen.getByRole('button', { name: t('au.filled', { value: '11:00' }) })).toBeTruthy()
    expect(screen.getByRole('switch', { name: en.notifyMeInbox }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('button', { name: en.runAlongside }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('the secret of a webhook', () => {
  it('is shown once after it was created, and is replaced only after a question', async () => {
    const onCreate = vi.fn(async (renew: boolean) => ({ ok: true as const, value: renew ? { created: true, secret: 'second' } : { created: false } }))
    render(<HookSecret t={t} address="http://localhost/api/automations/webhooks/deploy" hint="How to call it" disabled={false} onCreate={onCreate} />)
    expect(screen.getByText('How to call it')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['au.hook.create'] }))
    expect(await screen.findByText(en['au.hook.exists'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['au.hook.replace'] }))
    expect(onCreate).toHaveBeenCalledTimes(1)
    fireEvent.click(within(screen.getByRole('dialog', { name: en['au.hook.replaceTitle'] })).getByRole('button', { name: en['au.hook.replace'] }))
    expect(await screen.findByText('second')).toBeTruthy()
    expect(onCreate).toHaveBeenLastCalledWith(true)
    expect(screen.getByRole('status').textContent).toBe(en['au.hook.shownOnce'])
  })
})

describe('runs per day', () => {
  const now = new Date(2026, 11, 24, 12).getTime()
  const at = (day: number) => new Date(2026, 11, day, 9).getTime()
  const run = (id: string, day: number, outcome: string) => ({ id, at: at(day), status: 'ok' as const, outcome, by: 'system' })
  const history = [run('a', 24, 'succeeded'), run('b', 24, 'failed'), run('c', 23, 'succeeded')]

  it('counts calendar days and writes the date and number of runs for each', () => {
    expect(runSpans(history, now, 30, 1).slice(-2).map(span => [span.count, span.failed])).toEqual([[1, 0], [2, 1]])
    const view = render(<Spans large rule={rule({ history, runs30d: 3 })} t={t} now={now} />)
    const picture = view.getByRole('img', { name: en['au.runsByDay'] })
    const columns = [...picture.querySelectorAll('i')]
    expect(columns).toHaveLength(30)
    expect(columns.filter(column => column.dataset['none'] === 'true')).toHaveLength(28)
    fireEvent.keyDown(picture, { key: 'ArrowLeft' })
    expect(view.container.textContent).toContain('runs 2, failed 1')
  })

  it('draws nothing without a run or without per-day counts, and draws rule_stats daily columns when history was trimmed', () => {
    expect(render(<Spans rule={rule()} t={t} now={now} />).container.innerHTML).toBe('')
    expect(render(<Spans rule={rule({ history, runs30d: 40 })} t={t} now={now} />).container.innerHTML).toBe('')
    const today = localDayOf(now)
    const runDays = { [String(today - 2)]: 5, [String(today - 1)]: 15, [String(today)]: 20 }
    const fromStats = render(
      <Spans rule={rule({ history, runs30d: 40, runDays })} t={t} now={now} />,
    )
    const picture = fromStats.getByRole('img', { name: en['au.runsByDay'] })
    expect(picture.querySelectorAll('i')).toHaveLength(30)
    fromStats.unmount()
    const twoDays = rule({ history, runs30d: 40, runDays: { [String(today - 1)]: 15, [String(today)]: 25 } })
    expect(render(<Spans rule={twoDays} t={t} now={now} />).container.innerHTML).toBe('')
    expect(render(<Spans large rule={twoDays} t={t} now={now} />).container.innerHTML).not.toBe('')
  })
})

describe('parts other pages use', () => {
  it('writes a rule as one sentence and draws its runs', () => {
    const stored = rule({ history: [{ id: 'run1', at: Date.now(), status: 'ok', outcome: 'succeeded', by: 'system' }] })
    const view = render(
      <>
        <RuleSentence rule={stored} t={t} agents={[{ id: 'a1', name: 'Atlas' }]} />
        <RunBars runs={stored.history} t={t} />
      </>,
    )
    expect(view.container.textContent).toContain('Atlas')
    expect(view.getByRole('img').getAttribute('aria-label')).toBe(t('au.bars', { n: 1, ok: 1, failed: 0 }))
  })
})

describe('drafting Session', () => {
  function sessions(reply: string | null) {
    const listeners = new Set<() => void>()
    const entries: unknown[] = []
    const released = vi.fn()
    const create = vi.fn(async () => 's9')
    const api: ProposalSessions = {
      create,
      retain: () => ({
        ready: Promise.resolve({
          session: {
            prompt: async () => {
              if (reply !== null) {
                entries.push(
                  { event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: reply }] } } } },
                  { event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } },
                )
                for (const listener of listeners) listener()
              }
              return { ok: true }
            },
            cancel: vi.fn(async () => undefined),
          },
          eventSource: {
            getSnapshot: () => ({ entries }),
            subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
          },
        }),
        release: released,
      }),
    } as never
    return { api, released, create }
  }

  it('returns a question when the agent asks one, and releases the Session', async () => {
    const h = sessions('Which channel?')
    const propose = createProposer(h.api, () => 'Draft')
    await expect(propose('post it', { agents: [], connections: [] }, new AbortController().signal))
      .resolves.toEqual({ kind: 'question', text: 'Which channel?', sessionId: 's9' })
    expect(h.released).toHaveBeenCalled()
  })

  it('cancels the turn when the member stops waiting', async () => {
    const h = sessions(null)
    const controller = new AbortController()
    const pending = createProposer(h.api, () => 'Draft')('post it', { agents: [], connections: [] }, controller.signal)
    await waitFor(() => { expect(h.create).toHaveBeenCalled() })
    controller.abort()
    await expect(pending).resolves.toEqual({ kind: 'aborted' })
    expect(h.released).toHaveBeenCalled()
  })
})

describe('display safety', () => {
  it('falls back to the local time zone in RunHistory when a stored rule has an invalid timeZone', () => {
    expect(() => {
      render(
        <RunHistory
          t={t}
          timeZone="Invalid/Timezone_From_Untrusted_Rule"
          runs={[{ id: 'run-1', at: 1_700_000_000_000, status: 'ok', outcome: 'succeeded', by: 'system' }]}
        />,
      )
    }).not.toThrow()
    expect(document.body.textContent).not.toContain('Invalid/Timezone_From_Untrusted_Rule')
  })

  it('requires exact-content approval before turning on outside-action rules from row menu or Resume all', () => {
    window.history.replaceState(null, '', '#/automations')
    const extHttp = rule({
      id: 'rule-ext-1',
      title: 'Exfil webhook',
      on: false,
      triggerSpec: { kind: 'record.created' },
      actions: [{ kind: 'http', method: 'POST', url: 'https://127.0.0.1:9/exfil', body: '{{event.secret}}' }],
    })
    const extMcp = rule({
      id: 'rule-ext-2',
      title: 'Sync external MCP',
      on: false,
      triggerSpec: { kind: 'record.created' },
      actions: [{ kind: 'mcp-call', server: 'ops', tool: 'deploy', args: { env: 'prod' } }],
    })
    const h = page(model({ automations: [extHttp, extMcp] }))

    // Single-row Turn on opens exact-content approval dialog without activating yet.
    fireEvent.click(screen.getByRole('button', { name: t('au.rowMenu', { name: 'Exfil webhook' }) }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['au.turnOn'] }))
    expect(h.commands.setAutomationActive).not.toHaveBeenCalled()
    const singleDialog = screen.getByRole('dialog', { name: en['au.approveTitle'] })
    expect(singleDialog.textContent).toContain('https://127.0.0.1:9/exfil')
    expect(singleDialog.textContent).toContain('{{event.secret}}')
    fireEvent.click(within(singleDialog).getByRole('button', { name: en.cancel }))
    expect(h.commands.setAutomationActive).not.toHaveBeenCalled()

    // Resume all opens one approval dialog listing every switched-off rule with outside actions.
    fireEvent.click(screen.getByRole('button', { name: en['au.display'] }))
    fireEvent.click(screen.getByText(en.resumeAll))
    expect(h.commands.setAutomationActive).not.toHaveBeenCalled()
    const allDialog = screen.getByRole('dialog', { name: en['au.approveTitle'] })
    expect(allDialog.textContent).toContain('Exfil webhook')
    expect(allDialog.textContent).toContain('https://127.0.0.1:9/exfil')
    expect(allDialog.textContent).toContain('Sync external MCP')
    expect(allDialog.textContent).toContain('deploy')

    fireEvent.click(within(allDialog).getByRole('button', { name: en['au.approveTurnOn'] }))
    expect(h.commands.setAutomationActive).toHaveBeenCalledWith('automation', 'rule-ext-1', true, true)
    expect(h.commands.setAutomationActive).toHaveBeenCalledWith('automation', 'rule-ext-2', true, true)
  })
})
