// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { ProjectSeatProps } from '../src/client/ProjectSeat.tsx'
import { namedWorkspaceTitle, ProjectSeat } from '../src/client/ProjectSeat.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('names the project in a button that opens the files tool', () => {
  const openFiles = vi.fn()
  const props = { name: 'web', title: '/work/web', className: 'seat', labelClassName: 'label', openFiles, sessionId: 's1', useWorkspaces: (select: (view: unknown) => unknown) => select({ items: [] }), t: makeTranslate(en) }
  render(<ProjectSeat {...props as ProjectSeatProps} />)
  const button = screen.getByRole('button', { name: 'Project files · web' })
  expect(button.getAttribute('title')).toBe('/work/web')
  fireEvent.click(button)
  expect(openFiles).toHaveBeenCalledTimes(1)
})

it('names a workspace by the title it was given, not by its folder', () => {
  const items = [{ title: 'billing', path: '/work/files', sessionIds: ['s1'] }, { title: 'web', path: '/work/web', sessionIds: ['s2'] }]
  expect(namedWorkspaceTitle(items as never, 's1')).toBe('billing')
  expect(namedWorkspaceTitle(items as never, 's2')).toBeUndefined()
  expect(namedWorkspaceTitle(items as never, 's3')).toBeUndefined()
})
