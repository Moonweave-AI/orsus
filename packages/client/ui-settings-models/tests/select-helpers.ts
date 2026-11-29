/** Drives the shared react-aria Select by role: its trigger button and listbox options. */
import { fireEvent, screen, within } from '@testing-library/react'
import { vi } from 'vitest'

// jsdom has no CSS.escape, which react-aria's selection and popover code calls.
if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

/** Every Select trigger on screen whose accessible name contains `label`. */
export function selectTriggers(label: string): HTMLElement[] {
  return screen.queryAllByRole('button', { name: new RegExp(label) })
    .filter(button => button.getAttribute('aria-haspopup') === 'listbox')
}

/** @returns the one Select trigger named `label`. */
export function selectTrigger(label: string): HTMLElement {
  const [trigger, ...rest] = selectTriggers(label)
  if (trigger === undefined || rest.length > 0) throw new Error(`expected one Select named "${label}", found ${String(rest.length + (trigger === undefined ? 0 : 1))}`)
  return trigger
}

/** @returns the text the Select named `label` shows as its current value. */
export function selectValue(label: string): string {
  return selectTrigger(label).textContent ?? ''
}

/** Open the Select named `label`, choose the option named `option`. */
export function chooseOption(label: string, option: string): void {
  fireEvent.click(selectTrigger(label))
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }))
}

/** @returns the option names the Select named `label` offers; the listbox is closed again. */
export function optionNames(label: string): string[] {
  fireEvent.click(selectTrigger(label))
  const names = within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.textContent ?? '')
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
  return names
}
