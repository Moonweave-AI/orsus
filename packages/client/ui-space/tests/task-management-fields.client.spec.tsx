// @vitest-environment jsdom
/** Agreement fields keep a focused edit while the saved value refreshes and commit once on blur. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AgreementField } from '../src/client/SpaceTaskManagement.tsx'

afterEach(cleanup)

it('adopts a refreshed value while idle and commits a focused edit against the revision captured at focus', () => {
  const onCommit = vi.fn()
  const field = (value: string, revision: number) => <AgreementField value={value} revision={revision} label="Objective" icon={null} onCommit={onCommit} />
  const view = render(field('First', 1))
  const input = screen.getByRole('textbox', { name: 'Objective' }) as HTMLTextAreaElement
  fireEvent.blur(input)
  expect(onCommit).not.toHaveBeenCalled()
  view.rerender(field('Second', 2))
  expect(input.value).toBe('Second')
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: 'Edited' } })
  view.rerender(field('Third', 3))
  expect(input.value).toBe('Edited')
  fireEvent.blur(input)
  expect(onCommit).toHaveBeenCalledExactlyOnceWith('Edited', 2, 'Second')
})
