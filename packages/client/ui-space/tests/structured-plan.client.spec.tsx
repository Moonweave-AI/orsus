// @vitest-environment jsdom
/** Formal plans keep their editable contents, projected stage counts, and acceptance basis. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { PlanApplyRequest, StructuredPlanState } from '@moonweaveai/orsus-space/types'
import { SpaceStructuredPlan } from '../src/client/SpaceStructuredPlan.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(cleanup)
if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
type Props = Parameters<typeof SpaceStructuredPlan>[0]

const plan = {
  goal: 'Release the report', acceptanceRules: ['Signed'],
  phases: [{ id: 'collect', title: 'Collect', dependsOn: [], acceptance: [], taskIds: ['known', 'gone'] },
    { id: 'publish', title: 'Publish', dependsOn: ['collect'], acceptance: [], taskIds: [] }],
  milestones: [{ id: 'sources', title: 'Sources checked', phaseId: 'collect', acceptance: ['Two reviewers'], taskIds: [] }],
  taskBlueprints: [{ id: 'blueprint', title: 'Draft summary', objective: 'Summarize', acceptance: [] }],
}
const state = { revision: 4, activeVersion: 1, draftVersion: null, milestoneAcceptances: [],
  versions: [{ version: 1, source: 'person', plan }] } as object as StructuredPlanState

function mount(overrides: Partial<Props> = {}, result: () => boolean = () => true) {
  const applyTeamPlan = vi.fn(async (_request: Omit<PlanApplyRequest, 'actorId'>) => result())
  render(<SpaceStructuredPlan ownerPageId="project" defaultGoal="Release the report" state={state} editable t={t}
    actions={{ applyTeamPlan } as object as Props['actions']} tasks={[{ id: 'known', title: 'Check sources' }]} {...overrides} />)
  return applyTeamPlan
}

it('shows projected stage task counts and retains the same acceptance request after a refused save', async () => {
  let accepted = false
  const counts = { total: 1, accepted: 0 }
  const overview = { progress: { accepted: 0 },
    phases: [{ id: 'collect', title: 'Collect', state: 'in_progress', taskCounts: counts },
      { id: 'publish', title: 'Publish', state: 'not_started', taskCounts: { total: 2, accepted: 0 } }],
    milestones: [{ id: 'sources', state: 'needs_attention', taskCounts: { total: 3, accepted: 1 } }],
  } as object as NonNullable<Props['overview']>
  const apply = mount({ overview }, () => accepted)
  expect(screen.getByText(t('workbench.stageTasks.one', counts), { exact: false })).toBeTruthy()
  expect(screen.getByText(t('workbench.stageTasks', { total: 2, accepted: 0 }), { exact: false })).toBeTruthy()
  const toggle = screen.getByRole('button', { name: /Sources checked/ })
  expect(toggle.textContent).toContain(en['workbench.stage.needs_attention'])
  fireEvent.click(toggle)
  expect(screen.getByText(t('workbench.stageTasks', { total: 3, accepted: 1 }))).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['native.manualAcceptance'] }))
  const form = screen.getByRole('form', { name: en['workbench.acceptMilestone'] })
  fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Both reviewers signed' } })
  fireEvent.submit(form)
  expect((await screen.findByRole('alert')).textContent).toBe(en['teams.saveFailed'])
  accepted = true
  await waitFor(() => { expect(within(form).getByRole('button').hasAttribute('disabled')).toBe(false) })
  fireEvent.submit(form)
  await waitFor(() => { expect(screen.queryByRole('form', { name: en['workbench.acceptMilestone'] })).toBeNull() })
  expect(apply.mock.calls[1]?.[0]).toEqual(apply.mock.calls[0]?.[0])
  expect(apply.mock.calls[0]?.[0]).toMatchObject({ action: 'accept_milestone', milestoneId: 'sources',
    basis: 'Both reviewers signed', expectedRevision: 4 })
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
})

it('saves edited phases, milestones, blueprints, and completion criteria as one draft', async () => {
  let accepted = false
  const apply = mount({}, () => accepted)
  fireEvent.click(screen.getByRole('button', { name: en['workbench.planEdit'] }))
  // The narrow-width padding is set on the overlay itself.
  expect(screen.getByRole('dialog').parentElement?.className).toContain('overlay')
  const dialog = within(screen.getByRole('dialog'))
  const type = (label: string, value: string): void => {
    fireEvent.change(dialog.getByLabelText(label), { target: { value } })
  }
  type(en['workbench.planGoal'], 'Release the audited report')
  // Phase mappings name readable tasks, disclose an unavailable one, and allow removal.
  fireEvent.click(dialog.getByRole('button', { name: /^CollectMilestones/ }))
  expect(dialog.getByText('Check sources')).toBeTruthy()
  expect(dialog.getByText(en['workbench.unavailableTask'])).toBeTruthy()
  fireEvent.click(dialog.getAllByRole('button', { name: en['workbench.removeMappedTask'] })[1]!)
  type(en['workbench.phaseTitle'], 'Gather')
  type(en['workbench.planAcceptance'], 'Sources listed\n\n Reviewed ')
  fireEvent.click(dialog.getByRole('button', { name: /^PublishMilestones/ }))
  const dependency = dialog.getByRole('checkbox', { name: 'Gather' })
  fireEvent.click(dependency)
  fireEvent.click(dependency)
  fireEvent.click(dependency)
  fireEvent.click(dialog.getByRole('button', { name: /^PublishMilestones/ }))
  fireEvent.click(dialog.getByRole('button', { name: /Sources checked/ }))
  type(en['workbench.milestoneTitle'], 'Sources audited')
  expect(dialog.getByText(en['workbench.inheritPhaseTasks'])).toBeTruthy()
  const phase = (option: string): void => {
    fireEvent.click(dialog.getByRole('button', { name: label => label.endsWith(en['workbench.milestonePhase']) }))
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }))
  }
  phase(en['workbench.noPhase'])
  phase('Gather')
  type(en['workbench.planAcceptance'], 'Three reviewers')
  fireEvent.click(dialog.getByRole('button', { name: /Draft summary/ }))
  type(en['workbench.blueprintTitle'], 'Draft digest')
  type(en['workbench.blueprintObjective'], 'Digest the sources')
  type(en['workbench.planAcceptance'], 'One page')
  const criteria = dialog.getByRole('button', { name: new RegExp(en['workbench.planCompletion']) })
  fireEvent.click(criteria)
  type(en['workbench.planAcceptance'], 'Published')
  fireEvent.click(criteria)
  // Removing a phase releases its milestones and dependencies.
  fireEvent.click(dialog.getByRole('button', { name: /^GatherMilestones/ }))
  fireEvent.click(dialog.getByRole('button', { name: en['workbench.removePhase'] }))
  // Added entries start untitled and block saving until removed.
  for (const [add, remove] of [['workbench.addPhase', 'workbench.removePhase'],
    ['workbench.addMilestone', 'workbench.removeMilestone'], ['workbench.addBlueprint', 'workbench.removeBlueprint']] as const) {
    fireEvent.click(dialog.getByRole('button', { name: en[add] }))
    expect(dialog.getByRole('button', { name: en['workbench.planSave'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(dialog.getByRole('button', { name: en[remove] }))
  }
  fireEvent.click(dialog.getByRole('button', { name: en['workbench.planSave'] }))
  expect((await dialog.findByRole('alert')).textContent).toBe(en['teams.saveFailed'])
  accepted = true
  await waitFor(() => { expect(dialog.getByRole('button', { name: en['workbench.planSave'] }).hasAttribute('disabled')).toBe(false) })
  fireEvent.click(dialog.getByRole('button', { name: en['workbench.planSave'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(apply.mock.calls[1]?.[0]).toEqual(apply.mock.calls[0]?.[0])
  expect(apply.mock.calls[0]?.[0]).toMatchObject({ action: 'create_draft', expectedRevision: 4, plan: {
    goal: 'Release the audited report', acceptanceRules: ['Published'],
    phases: [{ id: 'publish', dependsOn: [] }],
    milestones: [{ title: 'Sources audited', phaseId: null, acceptance: ['Three reviewers'] }],
    taskBlueprints: [{ title: 'Draft digest', objective: 'Digest the sources', acceptance: ['One page'] }],
  } })
})

it('reveals later milestones eight at a time and lists those outside any phase', () => {
  const many = { ...state, versions: [{ version: 1, source: 'person', plan: { ...plan, milestones: Array.from({ length: 10 },
    (_, index) => ({ id: `m${index}`, title: `Milestone ${index}`, phaseId: null, acceptance: [], taskIds: [] })) } }],
  milestoneAcceptances: [{ version: 1, milestoneId: 'm0', basis: 'Checked by owner' }] } as object as StructuredPlanState
  mount({ state: many, editable: false })
  expect(screen.getByRole('heading', { name: en['workbench.planMilestones'] })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Milestone 9/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['teams.more'] }))
  expect(screen.getByRole('button', { name: /Milestone 9/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Milestone 0/ }))
  expect(screen.getByText('Checked by owner')).toBeTruthy()
  expect(screen.queryByRole('button', { name: en['native.manualAcceptance'] })).toBeNull()
})
