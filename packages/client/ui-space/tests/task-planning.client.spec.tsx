// @vitest-environment jsdom
/** Per-step review keeps the visible draft separate from the commit. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceTaskDraftKickoff, SpaceTaskDraftReview } from '../src/client/SpaceTaskPlanning.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(cleanup)

function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let value = en[key]
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.replaceAll(`{${name}}`, String(replacement))
  return value
}

it('commits selected draft steps in order after review and keeps the discarded step out', async () => {
  const commit = vi.fn(() => Promise.resolve(true))
  render(<SpaceTaskDraftReview editable t={t} commit={commit} draft={{ version: 1, source: 'task_agent', status: 'draft', createdBy: 'owner',
    createdAt: '2026-11-25T00:00:00.000Z', plan: { goal: 'Inspect captured results', milestones: [], taskBlueprints: [], acceptanceRules: [],
      phases: ['Extract samples', 'Repeat all experiments', 'Verify reported values'].map((title, index) => ({
        id: `step-${index + 1}`, title, dependsOn: [], taskIds: [], acceptance: [],
      })) } }} />)
  const review = (title: string, decision: 'Adopt' | 'Discard') => {
    const step = screen.getByRole('group', { name: `Review step: ${title}` })
    fireEvent.click(within(step).getByRole('button', { name: decision }))
  }
  const apply = screen.getByRole('button', { name: 'Adopt selected steps' })
  expect(apply).toHaveProperty('disabled', true)
  review('Verify reported values', 'Adopt')
  review('Repeat all experiments', 'Discard')
  review('Extract samples', 'Adopt')
  await act(async () => { fireEvent.click(apply) })
  expect(commit).toHaveBeenCalledWith(['step-1', 'step-3'])
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard draft' })) })
  expect(commit).toHaveBeenLastCalledWith([])
})

it('retries the same kickoff and links to the native Session returned by the Host', async () => {
  const start = vi.fn().mockRejectedValueOnce(new Error('try again')).mockResolvedValue({ sessionId: 'bound-task-planning' })
  const openSession = vi.fn()
  render(<SpaceTaskDraftKickoff taskId="task" plannerId="planner" revision={0} canStart t={t} start={start} openSession={openSession} />)
  fireEvent.click(screen.getByRole('button', { name: 'Draft with Agent' }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: 'Draft with Agent' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Open planning conversation' }))
  expect(start).toHaveBeenNthCalledWith(2, start.mock.calls[0]?.[0])
  expect(openSession).toHaveBeenCalledWith('bound-task-planning')
})
