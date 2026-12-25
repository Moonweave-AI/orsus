// @vitest-environment jsdom
/** Status chip atom of the projects and tasks workbench. */
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { StatusChip } from '../src/client/SpaceWorkVisuals.tsx'

afterEach(cleanup)

it('renders a status chip with its tone and text', () => {
  const { container } = render(<StatusChip tone="warning">Needs attention</StatusChip>)
  expect(container.firstElementChild?.getAttribute('data-tone')).toBe('warning')
  expect(screen.getByText('Needs attention')).toBeTruthy()
})
