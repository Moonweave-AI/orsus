// @vitest-environment jsdom
/** The task preview edits Estimate and Start through the stored property values. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STANDARD_TASK_PROPERTY_IDS } from '@moonweaveai/cantilune-space/types'
import { StandardTaskField } from '../src/client/SpaceTaskPeek.tsx'
import type { SpaceScreen } from '../src/client/store-types.ts'

afterEach(cleanup)

const snapshot: Pick<NonNullable<SpaceScreen['snapshot']>, 'propertyValues'> = { propertyValues: [
  { id: 'v1', pageId: 'task', propertyId: STANDARD_TASK_PROPERTY_IDS.estimate, text: '5' },
  { id: 'v2', pageId: 'task', propertyId: STANDARD_TASK_PROPERTY_IDS.start, text: '2026-12-01T00:00:00.000Z' },
  { id: 'v3', pageId: 'other', propertyId: STANDARD_TASK_PROPERTY_IDS.estimate, text: '9' },
] }

function field(kind: 'number' | 'date', propertyId: string, editable: boolean, setCell = vi.fn(() => Promise.resolve(true))) {
  render(<StandardTaskField taskId="task" propertyId={propertyId} kind={kind} label="Field" unit="pts" none="None"
    editable={editable} snapshot={snapshot} actions={{ setCell }} />)
  return setCell
}

describe('standard task field', () => {
  it('shows the stored value, or the empty label, to a reader', () => {
    field('number', STANDARD_TASK_PROPERTY_IDS.estimate, false)
    expect(screen.getByText('5 pts')).toBeTruthy()
    cleanup()
    render(<StandardTaskField taskId="none" propertyId={STANDARD_TASK_PROPERTY_IDS.estimate} kind="number" label="Field" unit="pts"
      none="None" editable={false} snapshot={snapshot} actions={{ setCell: vi.fn() }} />)
    expect(screen.getByText('None')).toBeTruthy()
    cleanup()
    field('date', STANDARD_TASK_PROPERTY_IDS.start, false)
    expect(screen.getByText('2026-12-01 pts')).toBeTruthy()
  })

  it('writes a number against the loaded value only when it changed', () => {
    const setCell = field('number', STANDARD_TASK_PROPERTY_IDS.estimate, true)
    const input = screen.getByLabelText('Field') as HTMLInputElement
    fireEvent.blur(input)
    expect(setCell).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '8' } })
    fireEvent.blur(input)
    expect(setCell).toHaveBeenCalledWith('task', STANDARD_TASK_PROPERTY_IDS.estimate, '8', '5')
  })

  it('stores a chosen day as midnight UTC and clears with an empty value', () => {
    const setCell = field('date', STANDARD_TASK_PROPERTY_IDS.start, true)
    const input = screen.getByLabelText('Field') as HTMLInputElement
    fireEvent.change(input, { target: { value: '2026-12-05' } })
    fireEvent.blur(input)
    expect(setCell).toHaveBeenLastCalledWith('task', STANDARD_TASK_PROPERTY_IDS.start, '2026-12-05T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(setCell).toHaveBeenLastCalledWith('task', STANDARD_TASK_PROPERTY_IDS.start, '', '2026-12-01T00:00:00.000Z')
  })

  it('shows a stored value without a unit and starts an editor empty when nothing is stored', () => {
    render(<StandardTaskField taskId="task" propertyId={STANDARD_TASK_PROPERTY_IDS.estimate} kind="number" label="Field" unit=""
      none="None" editable={false} snapshot={snapshot} actions={{ setCell: vi.fn() }} />)
    expect(screen.getByText('5')).toBeTruthy()
    cleanup()
    const setCell = vi.fn(() => Promise.resolve(true))
    render(<StandardTaskField taskId="none" propertyId={STANDARD_TASK_PROPERTY_IDS.start} kind="date" label="Field" unit=""
      none="None" editable snapshot={null} actions={{ setCell }} />)
    const input = screen.getByLabelText('Field') as HTMLInputElement
    expect(input.value).toBe('')
    fireEvent.change(input, { target: { value: '2026-12-09' } })
    fireEvent.blur(input)
    expect(setCell).toHaveBeenCalledWith('none', STANDARD_TASK_PROPERTY_IDS.start, '2026-12-09T00:00:00.000Z', null)
  })
})
