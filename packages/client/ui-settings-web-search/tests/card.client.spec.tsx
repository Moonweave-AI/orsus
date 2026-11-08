// @vitest-environment jsdom
/** The web-search page as the Plugins page renders it: the SearXNG address and its reset. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@moonweaveai/dsh-client-test-runtime'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { SettingsFieldState, SettingsFormShell } from '@moonweaveai/dsh-client-ui-primitives'
import { WebSearchCard, type WebSearchCardProps } from '../src/client/WebSearchCard.tsx'
import type { WebSearchCardState } from '../src/client/web-search-card-controller.ts'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: keyof typeof en) => en[key]

const settled: SettingsFormShell = { available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false }

function field(text: string, rest: Partial<SettingsFieldState> = {}): SettingsFieldState {
  return { text, overridden: false, invalid: false, ...rest }
}

function cardActions() {
  return { edit: vi.fn(), resetField: vi.fn(), save: vi.fn(), discard: vi.fn() }
}

describe('WebSearchCard', () => {
  function renderWebSearch(state: Partial<WebSearchCardState> = {}) {
    const store = createSnapshotStore<WebSearchCardState>({
      ...settled,
      baseURL: field(''),
      ...state,
    })
    const actions = cardActions()
    const props = { ...actions, view: 'page', t, useWebSearchCard: bindSnapshotSelector(store) } as WebSearchCardProps
    render(<WebSearchCard {...props} />)
    return actions
  }

  it('renders its one-liner alone in the summary view', () => {
    const store = createSnapshotStore<WebSearchCardState>({ ...settled, baseURL: field('') })
    const props = { ...cardActions(), view: 'summary', t, useWebSearchCard: bindSnapshotSelector(store) } as WebSearchCardProps
    render(<WebSearchCard {...props} />)
    expect(document.body.textContent).toBe(en.description)
    expect(screen.queryByLabelText(en.baseUrl)).toBeNull()
  })

  it('stages the instance address and its reset', () => {
    const actions = renderWebSearch({ baseURL: field('http://search.test', { overridden: true }) })
    fireEvent.change(screen.getByLabelText(en.baseUrl), { target: { value: 'http://other.test' } })
    fireEvent.click(screen.getByRole('button', { name: en.reset }))
    expect(actions.edit).toHaveBeenCalledWith('baseURL', 'http://other.test')
    expect(actions.resetField).toHaveBeenCalledWith('baseURL')
    expect(screen.getByText(en.baseUrlHint)).toBeTruthy()
    expect(zh.description).toBe('设置 SearXNG 的实例地址。')
  })

  it('disables the address while the page is read-only or saving', () => {
    renderWebSearch({ writable: false })
    expect(screen.getByLabelText(en.baseUrl)).toHaveProperty('disabled', true)
    cleanup()
    renderWebSearch({ saving: true })
    expect(screen.getByLabelText(en.baseUrl)).toHaveProperty('disabled', true)
  })

  it('offers no reset before an override', () => {
    renderWebSearch()
    expect(screen.getByLabelText(en.baseUrl)).toHaveProperty('value', '')
    expect(screen.queryByRole('button', { name: en.reset })).toBeNull()
  })
})
