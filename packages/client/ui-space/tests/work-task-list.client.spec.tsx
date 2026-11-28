// @vitest-environment jsdom
/** Task list keyboard navigation, multi-select, quick actions, bulk assignment and inline creation. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { teamTasks } from '@moonweaveai/dsh-space/types'
import { WorkTaskList } from '../src/client/SpaceWorkTaskViews.tsx'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { taskComposerFixture } from './space-api.ts'

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => { cleanup(); for (const resource of resources.splice(0)) await resource.host.dispose() })

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

async function fixture() {
  const value = await taskComposerFixture()
  resources.push(value)
  const { host, store, spaceId } = value
  const task = async (title: string) => (await host.space.createPage({ spaceId, title, kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', actorId: 'owner' })).page
  const first = await task('First')
  const second = await task('Second')
  await store.refresh()
  return { ...value, first, second, actions: createSpaceActions(store) }
}

it('moves with J and K, selects with X and Shift+Arrow, and bulk-assigns the selection', async () => {
  const f = await fixture()
  const onCreate = vi.fn(async (_title: string) => true)
  const assign = vi.spyOn(f.actions, 'assignTask')
  function List() {
    const snapshot = useSyncExternalStore(listener => f.store.subscribe(listener), () => f.store.getSnapshot()).snapshot!
    const tasks = teamTasks(snapshot, new Date().toISOString(), true)
    return <WorkTaskList tasks={tasks} snapshot={snapshot} avatars={{}} t={t} grouping="status" selected={null}
      onSelect={() => {}} actions={f.actions} onCreate={onCreate} />
  }
  render(<List />)
  const rows = screen.getAllByRole('button').filter(button => button.hasAttribute('data-work-task-row'))
  expect(rows.length).toBe(2)
  rows[0]!.focus()
  fireEvent.keyDown(rows[0]!, { key: 'j' })
  expect(document.activeElement).toBe(rows[1])
  fireEvent.keyDown(rows[1]!, { key: 'k' })
  expect(document.activeElement).toBe(rows[0])
  expect(screen.getAllByRole('group', { name: /Quick actions/ }).length).toBe(2)

  fireEvent.keyDown(rows[0]!, { key: 'x' })
  expect(screen.getByRole('toolbar', { name: t('work.list.selected', { count: 1 }) })).toBeTruthy()
  fireEvent.keyDown(rows[0]!, { key: 'ArrowDown', shiftKey: true })
  const bar = screen.getByRole('toolbar', { name: t('work.list.selected', { count: 2 }) })
  fireEvent.click(within(bar).getByRole('button', { name: t('work.list.bulkAssignee') }))
  fireEvent.click(screen.getAllByText(t('work.page.unassigned')).at(-1)!)
  await waitFor(() => { expect(assign).toHaveBeenCalledTimes(2) })
  await waitFor(() => { expect(screen.queryByRole('toolbar')).toBeNull() })

  fireEvent.keyDown(rows[1]!, { key: 'x' })
  fireEvent.click(screen.getByRole('button', { name: t('work.list.clearSelection') }))
  expect(screen.queryByRole('toolbar')).toBeNull()
})

it('creates a task from the inline row and reports a refusal', async () => {
  const f = await fixture()
  const onCreate = vi.fn(async (title: string) => title !== 'Refused')
  function List() {
    const snapshot = useSyncExternalStore(listener => f.store.subscribe(listener), () => f.store.getSnapshot()).snapshot!
    return <WorkTaskList tasks={[]} snapshot={snapshot} avatars={{}} t={t} grouping="status" selected={null}
      onSelect={() => {}} onCreate={onCreate} />
  }
  render(<List />)
  const input = screen.getByRole('textbox', { name: t('work.list.createLabel') })
  fireEvent.change(input, { target: { value: 'Refused' } })
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
  expect((await screen.findByRole('alert')).textContent).toBe(t('work.list.createFailed'))
  fireEvent.change(input, { target: { value: 'Written' } })
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
  await waitFor(() => { expect((input as HTMLInputElement).value).toBe('') })
  expect(onCreate).toHaveBeenCalledTimes(2)
})
