// @vitest-environment jsdom
/** Linked projects, the shared-metrics summary, and the calm empty state of the Goals page. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Goals } from '../src/goals/Goals.tsx'
import { en, zh } from '../src/goals/locales.ts'
import { formatTag } from '../src/goals/mount.ts'
import type { GoalsNode, GoalsUpdateRequest, GoalsView } from '../src/goals/types.ts'
import { node, port, result, view } from './goals.support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const choices = [{ id: 'beta', title: 'Beta' }, { id: 'alpha', title: 'Alpha' }]
const mine = (patch: Partial<GoalsNode> = {}): GoalsNode => node({ keyResults: [result()], ...patch })
const board = (roots: readonly GoalsNode[], patch: Partial<GoalsView> = {}): GoalsView =>
  view({ viewer: 'owner', canCreate: true, roots, projectChoices: choices, ...patch })

function writable(shown: GoalsView) {
  const scripted = {
    ...port(),
    createObjective: vi.fn(async () => ({ ok: true as const, value: { id: 'stored' } })),
    updateObjective: vi.fn(async (_request: GoalsUpdateRequest) => ({ ok: true as const, value: { id: 'stored' } })),
  }
  scripted.getTree.mockResolvedValue({ ok: true, value: shown })
  return scripted
}

const submit = async (): Promise<void> => {
  await act(async () => { fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement) })
}

describe('linked projects', () => {
  it('names the linked projects on the goal card', async () => {
    render(<Goals port={writable(board([mine({ projects: [{ id: 'beta', title: 'Beta' }] })]))} t={t} />)
    const card = within((await screen.findByText('Grow adoption')).closest('summary') as HTMLElement)
    expect(card.getByText(en['card.projects'])).toBeDefined()
    expect(card.getByText('Beta')).toBeDefined()
  })

  it('sends the chosen projects with a new goal and offers no list without choices', async () => {
    const scripted = writable(board([mine()]))
    render(<Goals port={scripted} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en.newObjective }))
    const form = within(screen.getByRole('dialog'))
    fireEvent.change(form.getByLabelText(en.titleField), { target: { value: 'Launch' } })
    fireEvent.click(form.getByRole('checkbox', { name: 'Alpha' }))
    fireEvent.click(form.getByRole('checkbox', { name: 'Beta' }))
    fireEvent.click(form.getByRole('checkbox', { name: 'Beta' }))
    await submit()
    expect(scripted.createObjective).toHaveBeenCalledWith(expect.objectContaining({ title: 'Launch', projectIds: ['alpha'] }), expect.any(AbortSignal))
  }, 30_000)

  it('leaves an unchanged project list out of an update and sends a replacement', async () => {
    const scripted = writable(board([mine({ projects: [{ id: 'beta', title: 'Beta' }] })]))
    render(<Goals port={scripted} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en.editObjective }))
    expect(within(screen.getByRole('dialog')).getByRole<HTMLInputElement>('checkbox', { name: 'Beta' }).checked).toBe(true)
    await submit()
    expect(scripted.updateObjective.mock.calls[0]).not.toHaveProperty('0.projectIds')
    fireEvent.click(await screen.findByRole('button', { name: en.editObjective }))
    const form = within(screen.getByRole('dialog'))
    fireEvent.click(form.getByRole('checkbox', { name: 'Beta' }))
    fireEvent.click(form.getByRole('checkbox', { name: 'Alpha' }))
    await submit()
    expect(scripted.updateObjective.mock.calls[1]?.[0]).toMatchObject({ projectIds: ['alpha'] })
  })

  it('says so when the Space has no project to link', async () => {
    render(<Goals port={writable(board([mine()], { projectChoices: [] }))} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en.newObjective }))
    expect(within(screen.getByRole('dialog')).getByText(en['projects.none'])).toBeDefined()
  })

  it('omits the project list from a reader view and from a card with none', async () => {
    const { projectChoices: _omitted, ...reader } = board([mine()], { canCreate: false })
    render(<Goals port={writable(reader as GoalsView)} t={t} />)
    await screen.findByText('Grow adoption')
    expect(screen.queryByText(en['card.projects'])).toBeNull()
  })
})

describe('summary', () => {
  it('shows the shared metrics, with a dash when nothing is measured', async () => {
    const summary = { active: 3, achieved: 1, atRisk: 2, unmeasured: 1, progress: 0.625 }
    const { unmount } = render(<Goals port={writable(board([mine()], { summary }))} t={t} />)
    await screen.findByText('Grow adoption')
    expect(screen.getByText(en['metrics.progress']).nextElementSibling?.textContent).toBe('63%')
    expect(screen.getByText(en['metrics.active']).nextElementSibling?.textContent).toBe('3')
    expect(screen.getByText(en['metrics.risk']).nextElementSibling?.textContent).toBe('2')
    expect(screen.getByText(en['metrics.unmeasured']).nextElementSibling?.textContent).toBe('1')
    unmount()
    render(<Goals port={writable(board([mine()], { summary: { ...summary, progress: null } }))} t={t} />)
    await screen.findByText('Grow adoption')
    expect(screen.getByText(en['metrics.progress']).nextElementSibling?.textContent).toBe('—')
  })

  it('shows no tiles before the first goal and one action in the empty state', async () => {
    render(<Goals port={writable(board([]))} t={t} />)
    await screen.findByText(en.empty)
    expect(screen.queryByText(en['metrics.progress'])).toBeNull()
    expect(screen.getAllByRole('button', { name: en.newObjective })).toHaveLength(2)
  })

  it('formats dates with the supplied locale', async () => {
    const period = { startsAt: Date.UTC(2027, 0, 2, 12), endsAt: Date.UTC(2027, 2, 4, 12) }
    render(<Goals port={writable(board([mine({ period })]))} t={makeTranslate(zh)} locale={formatTag('zh')} />)
    await screen.findByText('Grow adoption')
    expect(screen.getByText(new RegExp(new Date(period.startsAt).toLocaleDateString('zh-CN')))).toBeDefined()
    expect(formatTag('en')).toBe('en')
  })
})
