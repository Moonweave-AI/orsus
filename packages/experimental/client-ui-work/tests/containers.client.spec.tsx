// @vitest-environment jsdom
/** Containers request kinds, run actions, and turn results into notices with undo. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { CalendarContainer, ProjectsContainer } from '../src/client/containers.tsx'
import { containerProps } from './support.client.ts'

afterEach(cleanup)


describe('containers before any kind is cached', () => {
  it('render the loading state', () => {
    for (const Container of [ProjectsContainer, CalendarContainer]) {
      render(<Container {...containerProps({})} />)
      expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
      cleanup()
    }
  })
})
