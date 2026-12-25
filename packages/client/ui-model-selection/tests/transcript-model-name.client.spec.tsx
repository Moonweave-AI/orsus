// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TranscriptModelName } from '../src/client/TranscriptModelName.tsx'

afterEach(cleanup)

it('loads the catalog and shows the listed name, or the id while unlisted', () => {
  const View = TranscriptModelName as never as React.ComponentType<Record<string, unknown>>
  const state = { groups: [{ id: 'p', name: 'P', models: [{ id: 'sonnet', name: 'Sonnet 5.6' }] }] }
  const load = vi.fn()
  const useDirectory = (select: (value: unknown) => unknown) => select(state)
  const listed = render(<View provider="p" model="sonnet" useDirectory={useDirectory} load={load} />)
  expect(listed.container.textContent).toBe('Sonnet 5.6')
  expect(load).toHaveBeenCalledOnce()
  listed.unmount()
  expect(render(<View provider="q" model="sonnet" useDirectory={useDirectory} load={load} />).container.textContent).toBe('sonnet')
})
