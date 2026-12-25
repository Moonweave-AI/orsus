// @vitest-environment jsdom
/** The Space directory's empty views name the reason and offer the way back. */
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SpaceList } from '../src/client/SpaceList.tsx'
import type { SpaceActions } from '../src/client/store.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('clears a search that matches no Space and names an empty tab', () => {
  render(<SpaceList spaces={[]} currentId={null} actions={{} as SpaceActions} t={key => en[key]}
    onOpen={() => {}} onSettings={() => {}} onCreate={() => {}} canRestore={false} />)
  expect(screen.getByRole('heading', { name: en['space.noActive'] })).toBeTruthy()
  const search = screen.getByRole<HTMLInputElement>('searchbox', { name: en['space.search'] })
  fireEvent.change(search, { target: { value: 'nothing' } })
  expect(screen.getByRole('heading', { name: en['space.empty'] })).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: en['space.clearSearch'] }).at(-1)!)
  expect(search.value).toBe('')
})
