// @vitest-environment jsdom
/** Progress ring, status chip, and avatar stack atoms of the projects and tasks workbench. */
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AvatarStack, ProgressRing, StatusChip } from '../src/client/SpaceWorkVisuals.tsx'

afterEach(cleanup)

it('draws the ring arc in proportion to completion and names it only when labelled', () => {
  const { container, rerender } = render(<ProgressRing ratio={0.5} tone="done" label="Half done">50%</ProgressRing>)
  const arc = container.querySelector('circle:last-child')!
  const [filled, total] = arc.getAttribute('stroke-dasharray')!.split(' ').map(Number)
  expect(filled! / total!).toBeCloseTo(0.5)
  expect(screen.getByRole('img', { name: 'Half done' }).getAttribute('data-measured')).toBe('true')
  expect(screen.getByText('50%')).toBeTruthy()
  rerender(<ProgressRing ratio={null} tone="idle" />)
  expect(container.querySelector('circle:last-child')!.getAttribute('stroke-dasharray')!.startsWith('0 ')).toBe(true)
  expect(screen.queryByRole('img')).toBeNull()
  expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  expect(container.firstElementChild?.getAttribute('data-measured')).toBe('false')
})

it('renders a status chip with its tone and text', () => {
  const { container } = render(<StatusChip tone="warning">Needs attention</StatusChip>)
  expect(container.firstElementChild?.getAttribute('data-tone')).toBe('warning')
  expect(screen.getByText('Needs attention')).toBeTruthy()
})

it('stacks a bounded number of participants and counts the rest', () => {
  const people = ['Ada', 'Bo', 'Cy', 'Di'].map(name => ({ id: name, name, avatar: { kind: 'monogram' as const }, src: undefined, kind: 'human' as const }))
  const { rerender } = render(<AvatarStack people={people} limit={2} label="Ada, Bo, Cy, Di" />)
  expect(screen.getByRole('img', { name: 'Ada, Bo, Cy, Di' }).textContent).toBe('ADBO+2')
  rerender(<AvatarStack people={people.slice(0, 2)} label="Ada, Bo" />)
  expect(screen.getByRole('img', { name: 'Ada, Bo' }).textContent).toBe('ADBO')
  rerender(<AvatarStack people={[]} label="nobody" />)
  expect(screen.queryByRole('img')).toBeNull()
})
