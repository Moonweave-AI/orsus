// @vitest-environment jsdom
/** Visibility tracking of linked content and the member sign-in dialog. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceSignInOverlay } from '../src/client/SpaceSignInOverlay.tsx'
import { observeNearViewport } from '../src/client/near-viewport.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])

it('loads linked content when it nears the viewport, or at once when the platform cannot observe', () => {
  const element = document.createElement('div')
  const seen: boolean[] = []
  vi.stubGlobal('IntersectionObserver', undefined)
  expect(observeNearViewport(element, value => seen.push(value))).toBeUndefined()
  expect(seen).toEqual([true])
  let notify!: (entries: { isIntersecting: boolean }[]) => void
  const observe = vi.fn()
  let options: object | undefined
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof notify, init: object) { notify = callback; options = init }
    observe = observe
  })
  expect(observeNearViewport(element, value => seen.push(value))).toBeDefined()
  expect(observe).toHaveBeenCalledWith(element)
  expect(options).toEqual({ rootMargin: '240px' })
  notify([{ isIntersecting: false }, { isIntersecting: true }])
  notify([{ isIntersecting: false }])
  expect(seen).toEqual([true, true, false])
})

it('shows the member sign-in dialog only while requested, naming the selected Space', () => {
  const close = vi.fn()
  const render_ = (open: boolean, spaces: object[]) => {
    const props = { t, actions: {}, startSso: undefined, close, useResource: () => ({ status: 'none' }),
      useSpace: (select: (screen: object) => unknown) => select({ spaceId: 'space', spaces, error: null }),
      useSignInOpen: (select: (value: boolean) => unknown) => select(open) } as object
    return render(<SpaceSignInOverlay {...props as Parameters<typeof SpaceSignInOverlay>[0]} />)
  }
  expect(render_(false, []).container.textContent).toBe('')
  expect(screen.queryByRole('dialog')).toBeNull()
  render_(true, [{ id: 'space', title: 'Field notes' }])
  expect(screen.getByRole('dialog').textContent).toContain('Field notes')
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(close).toHaveBeenCalled()
  cleanup()
  render_(true, [])
  expect(screen.getByRole('dialog').textContent).toContain(en['space.label'])
})
