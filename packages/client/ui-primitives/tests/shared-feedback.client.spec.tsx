// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { ErrorBar } from '../src/ErrorBar.tsx'
import { NoticeCard } from '../src/NoticeCard.tsx'
import { IconValue, parseIconValue } from '../src/IconPicker.tsx'
import { ICON_CATALOG, ICON_GROUP_IDS } from '../src/icon-catalog.ts'

afterEach(cleanup)

describe('ErrorBar', () => {
  it('stays closed for the same report and returns for a different one', () => {
    const onDismiss = vi.fn()
    const bar = (text: string) => <ErrorBar onDismiss={onDismiss}><span>{text}</span></ErrorBar>
    const view = render(bar('Could not save'))
    fireEvent.click(view.getByRole('button', { name: 'Dismiss error' }))
    expect(onDismiss).toHaveBeenCalledOnce()
    view.rerender(bar('Could not save'))
    expect(view.queryByRole('alert')).toBeNull()
    view.rerender(bar('Could not load'))
    expect(view.getByRole('alert').textContent).toContain('Could not load')
  })
})

describe('NoticeCard', () => {
  it('always offers a close button when the owner can drop the notice', () => {
    const onClose = vi.fn()
    const view = render(<NoticeCard title="Saved" onClose={onClose} />)
    fireEvent.click(view.getByRole('button', { name: /dismiss/i }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('icon catalog', () => {
  it('has at least 150 distinct icons, each in a group and named in both languages', () => {
    const icons = ICON_GROUP_IDS.flatMap(group => ICON_CATALOG[group])
    expect(new Set(icons.map(icon => icon[0])).size).toBe(icons.length)
    expect(icons.length).toBeGreaterThanOrEqual(150)
    expect(icons.every(([, , en, zh]) => en.trim() !== '' && /\p{Script=Han}/u.test(zh))).toBe(true)
  })

  it('draws stored values and falls back for an unknown name', () => {
    const [first] = ICON_CATALOG[ICON_GROUP_IDS[0]]
    expect(parseIconValue(`icon:lucide:${first![0]}:blue`)).toMatchObject({ name: first![0] })
    expect(render(<IconValue value={`icon:lucide:${first![0]}:blue`} />).container.querySelector('svg')).not.toBeNull()
    expect(render(<IconValue value="icon:lucide:no-such-icon:blue" fallback="none" />).container.textContent).toBe('none')
  })
})
