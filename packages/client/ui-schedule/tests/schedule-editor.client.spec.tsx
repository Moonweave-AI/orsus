// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { ScheduleId, ScheduleRecord } from '@moonweaveai/orsus-schedule/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { ScheduleEditor, type CreateScheduleFromEditor } from '../src/client/ScheduleEditor.tsx'
import { en } from '../src/client/task-manager-locales.ts'

afterEach(cleanup)
const t = makeTranslate(en)
const sessionId = 'session-review' as SessionId

function fillDraft(): void {
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Weekly review' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Automation task instruction' }), { target: { value: 'Summarize interview notes' } })
}

it('creates a genuine weekday reminder with the selected conversation and task condition', async () => {
  const record: ScheduleRecord = {
    id: 'schedule-1' as ScheduleId, kind: 'weekly', title: 'Weekly review', prompt: 'Summarize interview notes',
    weekdays: [1, 2, 3, 4, 5], scheduledAt: '2026-11-26T09:00:00.000Z', time: '09:00:00.000', timeZone: 'UTC',
  }
  const onCreate = vi.fn<CreateScheduleFromEditor>().mockResolvedValue({ record })
  const onCreated = vi.fn()
  render(<ScheduleEditor sessions={[{ id: sessionId, title: 'Interview workshop' }]} onCreate={onCreate}
    onCreated={onCreated} onClose={vi.fn()} t={t} />)
  fillDraft()
  fireEvent.change(screen.getByRole('textbox', { name: 'Only when' }), { target: { value: 'Interview notes are ready' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Conversation' }), { target: { value: sessionId } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Time zone' }), { target: { value: 'UTC' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create automation' }))
  await waitFor(() => { expect(onCreated).toHaveBeenCalledWith(record.id) })
  expect(onCreate).toHaveBeenCalledExactlyOnceWith({
    title: 'Weekly review',
    prompt: 'Only carry out the following task if this condition holds: Interview notes are ready\n\nTask:\nSummarize interview notes',
    weekly: { weekdays: [1, 2, 3, 4, 5], time: '09:00:00', time_zone: 'UTC' },
  }, sessionId)
})

it('retains the draft and stops resubmission when creation could not be confirmed', async () => {
  const onCreate = vi.fn<CreateScheduleFromEditor>().mockResolvedValue({ code: 'unconfirmed' })
  render(<ScheduleEditor sessions={[]} onCreate={onCreate} onCreated={vi.fn()} onClose={vi.fn()} t={t} />)
  fillDraft()
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Frequency' }).value).toBe('weekdays')
  fireEvent.change(screen.getByRole('combobox', { name: 'Frequency' }), { target: { value: 'daily' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create automation' }))
  expect((await screen.findByRole('alert')).textContent).toContain('check the automation list')
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' }).value).toBe('Weekly review')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create automation' }).disabled).toBe(true)
  expect(onCreate).toHaveBeenCalledOnce()
})

it('switches to a rule only from a clean draft, and refuses while the draft holds input', () => {
  const onRule = vi.fn()
  render(<ScheduleEditor sessions={[]} onCreate={vi.fn()} onCreated={vi.fn()} onClose={vi.fn()} onRule={onRule} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en['editor.rule'] }))
  expect(onRule).toHaveBeenCalledOnce()
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Draft' } })
  fireEvent.click(screen.getByRole('button', { name: en['editor.rule'] }))
  expect(onRule).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toBe(en['drawer.unsaved'])
})

it('keeps an unsaved draft on dismissal, closes a clean draft, and discards only through Cancel', () => {
  const onClose = vi.fn()
  render(<ScheduleEditor sessions={[]} onCreate={vi.fn()} onCreated={vi.fn()} onClose={onClose} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en['detail.close'] }))
  expect(onClose).toHaveBeenCalledOnce()
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Draft' } })
  fireEvent.click(screen.getByRole('button', { name: en['detail.close'] }))
  expect(onClose).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toBe(en['drawer.unsaved'])
  fireEvent.click(screen.getByRole('button', { name: en['rule.cancel'] }))
  expect(onClose).toHaveBeenCalledTimes(2)
})

it('ignores Cancel and dismissal while a creation is in flight', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<CreateScheduleFromEditor>>>()
  const onClose = vi.fn()
  render(<ScheduleEditor sessions={[]} onCreate={() => pending.promise} onCreated={vi.fn()} onClose={onClose} t={t} />)
  fillDraft()
  fireEvent.click(screen.getByRole('button', { name: 'Create automation' }))
  await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: en['rule.cancel'] }).disabled).toBe(true) })
  fireEvent.click(screen.getByRole('button', { name: en['detail.close'] }))
  expect(onClose).not.toHaveBeenCalled()
  pending.resolve({ code: 'unconfirmed' })
  await screen.findByRole('alert')
})

it('re-shows validation errors after the error bar is dismissed', () => {
  const onCreate = vi.fn<CreateScheduleFromEditor>()
  render(<ScheduleEditor sessions={[]} onCreate={onCreate} onCreated={vi.fn()} onClose={vi.fn()} t={t} />)
  fillDraft()
  fireEvent.change(screen.getByRole('combobox', { name: 'Frequency' }), { target: { value: 'weekly' } })
  for (const pressedDay of screen.getAllByRole('button', { pressed: true })) {
    fireEvent.click(pressedDay)
  }
  fireEvent.click(screen.getByRole('button', { name: 'Create automation' }))
  expect(onCreate).not.toHaveBeenCalled()
  const alert = screen.getByRole('alert')
  fireEvent.click(alert.querySelector('button')!)
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Create automation' }))
  expect(screen.getByRole('alert')).toBeTruthy()
})
