// @vitest-environment jsdom
/** Dragging a Work board task starts it only into lanes its human actions allow. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { TeamTask } from '@moonweaveai/dsh-space/types'
import { WorkBoard } from '../src/client/SpaceWorkBoard.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { taskComposerFixture } from './space-api.ts'

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => { cleanup(); for (const resource of resources.splice(0)) await resource.host.dispose() })
const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

it('starts a dragged task only in a lane that accepts it and ignores drops elsewhere', async () => {
  const resource = await taskComposerFixture()
  resources.push(resource)
  const snapshot = resource.store.getSnapshot().snapshot!
  const task = { id: 'draggable', title: 'Draft report', status: 'queued', human: true, humanActions: ['start'],
    assigneeId: null } as object as TeamTask
  const onStart = vi.fn(async () => {})
  render(<WorkBoard tasks={[task]} allTasks={[task]} snapshot={{ ...snapshot, creatableParentPageIds: ['draggable'] }} avatars={{}} t={t}
    canCreate={false} canManage={false} error={null} onSelect={() => {}} onAdd={() => {}} onStart={onStart}
    onSaveLimits={async () => true} />)
  const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
  const lane = (key: SpaceKey): HTMLElement => screen.getByRole('region', { name: en[key] })
  const card = screen.getByRole('button', { name: 'Draft report' }).closest('article')!
  fireEvent.dragStart(card, { dataTransfer: transfer })
  expect(transfer.setData).toHaveBeenCalledWith('text/plain', 'draggable')
  fireEvent.dragOver(lane('work.page.taskStatus.todo'), { dataTransfer: transfer })
  fireEvent.drop(lane('work.page.taskStatus.todo'), { dataTransfer: transfer })
  fireEvent.dragOver(lane('work.page.taskStatus.active'), { dataTransfer: transfer })
  expect(transfer.dropEffect).toBe('move')
  expect(lane('work.page.taskStatus.active').getAttribute('data-drop-ready')).toBe('true')
  fireEvent.dragLeave(lane('work.page.taskStatus.active'), { relatedTarget: null })
  expect(lane('work.page.taskStatus.active').getAttribute('data-drop-ready')).toBeNull()
  expect(onStart).not.toHaveBeenCalled()
  fireEvent.dragOver(lane('work.page.taskStatus.active'), { dataTransfer: transfer })
  fireEvent.drop(lane('work.page.taskStatus.active'), { dataTransfer: transfer })
  expect(onStart).toHaveBeenCalledExactlyOnceWith('draggable')
  fireEvent.dragEnd(card)
})
