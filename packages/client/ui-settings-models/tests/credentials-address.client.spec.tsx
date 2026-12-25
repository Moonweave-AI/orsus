// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { credentialsAddress } from '../src/client/credentials-address.ts'
import { ModelsSection, type ModelsSectionProps } from '../src/client/ModelsSection.tsx'

afterEach(() => { window.location.hash = '' })

function registry(ids: string[]) {
  const listeners = new Set<() => void>()
  return {
    ids,
    changed: () => { for (const listener of listeners) listener() },
    listeners,
    slots: {
      entries: () => ids.map(id => ({ options: { id } })),
      subscribe: (_name: string, listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    } as never,
  }
}

it('follows the credentials address while a plugin provides the list', () => {
  const footer = registry([])
  const view = credentialsAddress(footer.slots)
  const changed = vi.fn()
  const stop = view.subscribe(changed)
  window.location.hash = '#/settings/credentials'
  expect(view.getSnapshot()).toBe(false)
  footer.ids.push('credentials')
  footer.changed()
  expect(changed).toHaveBeenCalled()
  expect(view.getSnapshot()).toBe(true)
  window.location.hash = '#/settings/models'
  expect(view.getSnapshot()).toBe(false)
  changed.mockClear()
  window.dispatchEvent(new Event('hashchange'))
  expect(changed).toHaveBeenCalledTimes(1)
  stop()
  expect(footer.listeners.size).toBe(0)
  window.dispatchEvent(new Event('hashchange'))
  expect(changed).toHaveBeenCalledTimes(1)
})

it('shows only the credential list at that address', () => {
  const renderSlot = vi.fn(() => <p>credential list</p>)
  const props = {
    controller: {}, operations: {}, schema: {}, t: (key: string) => key, renderSlot,
    useSnapshot: () => { throw new Error('the providers must not be read') },
    useCredentialsOnly: (select: (value: boolean) => unknown) => select(true),
  } as never as ModelsSectionProps
  render(<ModelsSection {...props} />)
  expect(screen.getByText('credential list')).toBeTruthy()
  expect(renderSlot).toHaveBeenCalledWith('settings.models.footer', {}, { only: 'credentials' })
})
