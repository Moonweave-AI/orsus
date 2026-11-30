// @vitest-environment jsdom
/** Team and objective choices of a project, read from the optional organization Remotes. */
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectObjectiveId, ProjectTeamId } from '@moonweaveai/dsh-space/types'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { createProjectLinkReader, goalTreeOf, projectLinkRefusal, type ProjectLinks } from '../src/client/project-links.ts'
import { SpaceProjectLinks, useProjectLinks } from '../src/client/SpaceProjectLinks.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])
const team = (id: string) => id as ProjectTeamId
const objective = (id: string) => id as ProjectObjectiveId
const ready: ProjectLinks = {
  teams: { state: 'ready', items: [{ id: team('t1'), label: 'Platform' }] },
  objectives: { state: 'ready', items: [{ id: objective('o1'), label: 'Ship' }] },
}

it('names only unknown or unverifiable links as refusals', () => {
  const refusal = (code: 'space-project-link/unknown' | 'space-project-link/unverifiable', link: 'team' | 'objective') =>
    projectLinkRefusal(new RemoteError(code, 'refused', { link, linkId: 'x1' }))
  expect(refusal('space-project-link/unknown', 'team')).toEqual({ key: 'work.links.unknownTeam', id: 'x1' })
  expect(refusal('space-project-link/unknown', 'objective')).toEqual({ key: 'work.links.unknownObjective', id: 'x1' })
  expect(refusal('space-project-link/unverifiable', 'team')).toEqual({ key: 'work.links.uncheckedTeam', id: 'x1' })
  expect(refusal('space-project-link/unverifiable', 'objective')).toEqual({ key: 'work.links.uncheckedObjective', id: 'x1' })
  expect(projectLinkRefusal(new RemoteError('space/forbidden', 'No', {}))).toBeUndefined()
})

it('lists active circles and every nested objective, reporting each provider on its own', async () => {
  const signal = new AbortController().signal
  const getChart = vi.fn(async () => ({ ok: true as const, value: { circles: [
    { id: 't1', name: 'Platform' }, { id: 'old', name: 'Retired', archivedAt: 1 }] } }))
  const getTree = vi.fn(async () => ({ ok: true as const, value: { roots: [
    { id: 'o1', title: 'Ship', children: [{ id: 'o2', title: 'Test', children: [] }] }] } }))
  expect(await createProjectLinkReader(() => ({ getChart }), () => ({ getTree }))(signal)).toEqual({
    teams: { state: 'ready', items: [{ id: 't1', label: 'Platform' }] },
    objectives: { state: 'ready', items: [{ id: 'o1', label: 'Ship' }, { id: 'o2', label: 'Test' }] },
  })
  expect(getChart).toHaveBeenCalledWith(signal)
  expect(await createProjectLinkReader(() => undefined, () => ({
    getTree: async () => ({ ok: false, error: new RemoteError('space/forbidden', 'Hidden', {}) }) }))(signal))
    .toEqual({ teams: { state: 'absent' }, objectives: { state: 'failed', message: 'Hidden' } })
  expect(await createProjectLinkReader(() => ({ getChart: async () => { throw new Error('offline') } }),
    () => ({ getTree: async () => { throw 'dropped' } }))(signal)).toEqual({
    teams: { state: 'failed', message: 'offline' }, objectives: { state: 'failed', message: 'dropped' } })
})

it('withdraws choices when the identity changes and reads again on retry', async () => {
  const pending: ((links: ProjectLinks) => void)[] = []
  const signals: AbortSignal[] = []
  const load = (signal: AbortSignal) => new Promise<ProjectLinks>((resolve) => { signals.push(signal); pending.push(resolve) })
  const view = renderHook(({ identity }) => useProjectLinks(load, identity), { initialProps: { identity: 'a' } })
  expect(view.result.current.links).toBeUndefined()
  view.rerender({ identity: 'b' })
  expect(signals[0]!.aborted).toBe(true)
  pending[0]!(ready)
  pending[1]!(ready)
  await waitFor(() => { expect(view.result.current.links).toBe(ready) })
  view.result.current.retry()
  await waitFor(() => { expect(pending).toHaveLength(3) })
  expect(view.result.current.links).toBeUndefined()
  view.unmount()
  expect(renderHook(() => useProjectLinks(undefined, 'a')).result.current.links)
    .toEqual({ teams: { state: 'absent' }, objectives: { state: 'absent' } })
})

it('edits the owning team and objectives, keeping unreadable stored links removable', () => {
  const onChange = vi.fn()
  const retry = vi.fn()
  const view = render(<SpaceProjectLinks links={undefined} retry={retry} teamId={null} objectiveIds={[]} disabled={false}
    onChange={onChange} t={t} />)
  expect(screen.getByRole('status').textContent).toBe(en['work.links.loading'])

  view.rerender(<SpaceProjectLinks links={ready} retry={retry} teamId={team('lost')} objectiveIds={[objective('gone')]}
    disabled={false} onChange={onChange} t={t} />)
  const select = screen.getByRole<HTMLSelectElement>('combobox', { name: en['work.links.team'] })
  expect(Array.from(select.options, option => option.textContent)).toEqual(
    [en['work.links.noTeam'], 'Platform', t('work.links.unavailable', { id: 'lost' })])
  fireEvent.change(select, { target: { value: 't1' } })
  fireEvent.change(select, { target: { value: '' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Ship' }))
  fireEvent.click(screen.getByRole('checkbox', { name: t('work.links.unavailable', { id: 'gone' }) }))
  expect(onChange.mock.calls.map(call => call[0] as object)).toEqual([
    { teamId: 't1' }, { teamId: null }, { objectiveIds: ['gone', 'o1'] }, { objectiveIds: [] }])

  view.rerender(<SpaceProjectLinks links={{ teams: { state: 'failed', message: 'Teams hidden.' },
    objectives: { state: 'ready', items: [] } }} retry={retry} teamId={null} objectiveIds={[]} disabled={false}
  onChange={onChange} t={t} />)
  expect(screen.getByText(en['work.links.noObjectives'])).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('Teams hidden.')
  fireEvent.click(screen.getByRole('button', { name: en['editor.retry'] }))
  expect(retry).toHaveBeenCalledTimes(1)

  view.rerender(<SpaceProjectLinks links={{ teams: { state: 'absent' }, objectives: { state: 'absent' } }} retry={retry}
    teamId={null} objectiveIds={[]} disabled={false} onChange={onChange} t={t} />)
  expect(view.container.textContent).toBe('')
})

it('lists live goals from the workspace store and reports a failed load', async () => {
  const signal = new AbortController().signal
  expect(goalTreeOf(undefined)).toBeUndefined()
  const load = vi.fn(async () => undefined)
  const ready = { load, view: () => ({ status: 'ready', items: [
    { id: 'g1', title: 'Ship' }, { id: 'g2', title: 'Parked', archived: true as const }, { id: 'g3', title: 'Gone', trashedAt: 1 }] }) }
  expect(await createProjectLinkReader(() => undefined, () => goalTreeOf(ready))(signal)).toEqual({
    teams: { state: 'absent' }, objectives: { state: 'ready', items: [{ id: 'g1', label: 'Ship' }] } })
  expect(load).toHaveBeenCalledWith('goal')
  const failed = { load, view: () => ({ status: 'error', error: { message: 'Offline' }, items: [] }) }
  expect((await createProjectLinkReader(() => undefined, () => goalTreeOf(failed))(signal)).objectives)
    .toEqual({ state: 'failed', message: 'Offline' })
  const bare = { load, view: () => ({ status: 'error', items: [] }) }
  expect((await createProjectLinkReader(() => undefined, () => goalTreeOf(bare))(signal)).objectives)
    .toEqual({ state: 'failed', message: 'error' })
})
