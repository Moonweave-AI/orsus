// @vitest-environment jsdom
/** An organisation chart with 300 free agents draws only the cards near the window. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Org } from '../src/client/Org.tsx'
import type { OrgModel } from '../src/client/controller.ts'
import { controller, model, people, t, useModelOf, useSwitchOfferedOf } from './support.client.tsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
})

const { roleId: _roleId, title: _title, ...agent } = people.find(person => person.kind === 'agent') as OrgModel['people'][number]
const crowd: OrgModel = {
  ...model,
  people: Array.from({ length: 300 }, (_, i) => ({
    ...agent, id: `crowd${i}` as typeof agent.id, name: `Crowd ${i}`,
  })),
  teams: [],
  roles: [],
}

describe('large organisation', () => {
  it('draws part of the cards and tells each its place', () => {
    const { container } = render(
      <Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(crowd)} commands={controller()} />,
    )
    const cards = container.querySelectorAll('[data-window-row]')
    expect(cards.length).toBeGreaterThan(10)
    expect(cards.length).toBeLessThan(60)
    expect(cards[0]?.getAttribute('aria-setsize')).toBe('300')
    expect(cards[0]?.getAttribute('role')).toBe('listitem')
    expect(screen.getByRole('button', { name: 'Crowd 0' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Crowd 299' })).toBeNull()
  })
})
