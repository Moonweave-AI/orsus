// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ProfileHome } from '../src/client/ProfileHome.tsx'
import { en, zh, type AccountKey } from '../src/client/locales.ts'
import type { UsageReport } from '../src/client/usage-view.ts'

const t = (copy: Record<AccountKey, string>) => (key: AccountKey) => copy[key]
const today = new Date()
const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
const report: UsageReport = {
  points: [], calls: [], messages: [], longestTaskMs: 30 * 60_000,
  days: [{ time: start, tokens: 1200 }, { time: start - 86_400_000, tokens: 2_000_000_000 }],
}

it('shows lifetime totals, edits the local name, and switches the heatmap', async () => {
  const updateProfile = vi.fn(async () => {})
  const loadUsage = vi.fn(async () => report)
  render(<ProfileHome loadUsage={loadUsage} name="Ada" contact="ada@example.com" avatar={undefined}
    avatarFailed={() => {}} updateProfile={updateProfile} t={t(en)} />)
  expect((await screen.findAllByText('2.0B')).length).toBeGreaterThan(0)
  expect(screen.getByText('@ada')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Weekly' }))
  const weekly = screen.getByRole('img', { name: en.usageWeeklyChart })
  expect(weekly.querySelectorAll('circle')).toHaveLength(5)
  expect(weekly.textContent?.replaceAll(',', '')).toContain('1200')
  fireEvent.click(screen.getByRole('button', { name: 'Cumulative' }))
  const cumulative = screen.getByRole('list', { name: en.usageCumulativeChart })
  expect(cumulative.textContent).toContain(en.usageUnattributed)
  expect(cumulative.textContent).toContain('2,000,001,200')
  fireEvent.click(screen.getByRole('button', { name: 'Daily' }))
  const cells = [...document.querySelectorAll('button[data-level]')] as HTMLButtonElement[]
  expect(cells.length).toBeGreaterThan(0)
  const cell = cells[0]!
  expect(cells.some(item => item.getAttribute('data-level') === '5')).toBe(true)
  expect(cells.some(item => item.getAttribute('data-level') === '0')).toBe(true)
  expect(cells.every(item => item.getAttribute('style') === null)).toBe(true)
  fireEvent.mouseEnter(cell)
  expect(screen.getByRole('status')).toBeTruthy()
  fireEvent.mouseLeave(cell.parentElement!.parentElement!.parentElement!)
  fireEvent.focus(cell)
  fireEvent.blur(cell)
  fireEvent.click(screen.getByRole('button', { name: 'Ada' }))
  const input = screen.getByRole('textbox', { name: en.usageEditName })
  fireEvent.change(input, { target: { value: '  ' } })
  fireEvent.blur(input)
  expect(updateProfile).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Ada' }))
  fireEvent.change(screen.getByRole('textbox', { name: en.usageEditName }), { target: { value: 'Ada' } })
  fireEvent.blur(screen.getByRole('textbox', { name: en.usageEditName }))
  expect(updateProfile).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Ada' }))
  fireEvent.keyDown(screen.getByRole('textbox', { name: en.usageEditName }), { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: 'Ada' }))
  fireEvent.change(screen.getByRole('textbox', { name: en.usageEditName }), { target: { value: 'Orsus' } })
  fireEvent.keyDown(screen.getByRole('textbox', { name: en.usageEditName }), { key: 'Enter' })
  expect(updateProfile).toHaveBeenCalledWith({ name: 'Orsus' })
  const picker = screen.getByLabelText(en.usageEditAvatar)
  await act(async () => { fireEvent.change(picker) })
  expect(updateProfile).toHaveBeenCalledTimes(1)

}, 15_000)

const PORTRAIT = 'https://lh3.example.com/ada.png'

it('keeps the picture until another one is chosen, and restores that of the sign-in account', async () => {
  cleanup()
  const updateProfile = vi.fn(async () => {})
  render(<ProfileHome loadUsage={async () => report} name="Ada" contact={null} avatar={undefined} providers={['google', 'email']}
    accountAvatarUrl={PORTRAIT} avatarFailed={() => {}} updateProfile={updateProfile} t={t(en)} />)
  fireEvent.click(screen.getByRole('button', { name: en.usageEditAvatar }))
  const dialog = screen.getByRole('dialog', { name: en.pictureDialogTitle })
  const save = within(dialog).getByRole<HTMLButtonElement>('button', { name: en.pictureSave })
  expect(save.disabled).toBe(true)
  const google = within(dialog).getByRole('button', { name: 'Google' })
  fireEvent.click(google)
  expect(google.getAttribute('aria-pressed')).toBe('true')
  expect(dialog.querySelector('img')?.getAttribute('src')).toBe(PORTRAIT)
  await act(async () => { fireEvent.click(save) })
  expect(updateProfile).toHaveBeenCalledExactlyOnceWith({ avatar: null })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('saves another picture, keeps the old one on cancel and keeps the choice when saving fails', async () => {
  cleanup()
  const updateProfile = vi.fn(async () => {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: vi.fn(), fillText: vi.fn() } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,bGV0dGVy')
  try {
    // Two linked accounts leave open whose picture it is, so the source has a general name.
    render(<ProfileHome loadUsage={async () => report} name={null} contact="ada@example.com" avatar={undefined} providers={['google', 'github']}
      accountAvatarUrl={PORTRAIT} avatarFailed={() => {}} updateProfile={updateProfile} t={t(en)} />)
    const open = (): HTMLElement => {
      fireEvent.click(screen.getByRole('button', { name: en.usageEditAvatar }))
      return screen.getByRole('dialog', { name: en.pictureDialogTitle })
    }
    expect(within(open()).getByRole('button', { name: en.pictureAccount })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(updateProfile).not.toHaveBeenCalled()
    const dialog = open()
    fireEvent.click(within(dialog).getByRole('button', { name: en.pictureLetter }))
    fireEvent.click(within(dialog).getByRole('radio', { name: en.pictureGreen }))
    updateProfile.mockRejectedValueOnce(new Error('offline'))
    const save = within(dialog).getByRole('button', { name: en.pictureSave })
    await act(async () => { fireEvent.click(save) })
    expect(within(dialog).getByRole('alert').textContent).toBe(en.profileSaveFailed)
    expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: en.pictureGreen }).checked).toBe(true)
    await act(async () => { fireEvent.click(save) })
    expect(updateProfile).toHaveBeenLastCalledWith({ avatar: 'data:image/png;base64,bGV0dGVy' })
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally {
    vi.restoreAllMocks()
  }
})

it('uses Chinese units, a handle without an at-sign, and an empty report', async () => {
  const updateProfile = vi.fn(async () => {})
  render(<ProfileHome loadUsage={async () => { throw new Error('offline') }} name={null} contact="ada" avatar={undefined}
    avatarFailed={() => {}} t={t(zh)} />)
  expect(await screen.findByText(zh.signedIn)).toBeTruthy()
  expect(screen.getAllByText('ada').length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button', { name: zh.signedIn }))
  fireEvent.keyDown(screen.getByRole('textbox', { name: zh.usageEditName }), { key: 'Escape' })
  const ignored = screen.getAllByLabelText(zh.usageEditAvatar).at(-1) as HTMLInputElement
  Object.defineProperty(ignored, 'files', { configurable: true, value: [new File(['x'], 'a.png')] })
  await act(async () => { fireEvent.change(ignored) })
  expect(updateProfile).not.toHaveBeenCalled()
  cleanup()
  render(<ProfileHome loadUsage={async () => ({ points: [], calls: [], messages: [], longestTaskMs: 5 * 3_600_000,
    days: [{ time: start, tokens: 10_000_000_000 }] })}
  name="贝" contact="" avatar={undefined} avatarFailed={() => {}} updateProfile={async () => {}} t={t(zh)} />)
  expect(await screen.findByText(/小时/)).toBeTruthy()
  expect(screen.getAllByText('100亿').length).toBeGreaterThan(0)
  cleanup()
  render(<ProfileHome loadUsage={async () => ({ points: [], calls: [], messages: [], longestTaskMs: 0,
    days: [{ time: start, tokens: 100_000_000_000 }] })}
  name="A" contact={null} avatar={undefined} avatarFailed={() => {}} t={t(en)} />)
  expect((await screen.findAllByText('100B')).length).toBeGreaterThan(0)
  cleanup()
  const pending = Promise.withResolvers<UsageReport>()
  const view = render(<ProfileHome loadUsage={() => pending.promise} name="A" contact={null} avatar={undefined} avatarFailed={() => {}} t={t(en)} />)
  view.unmount()
  await act(async () => { pending.resolve(report) })
  const failing = Promise.withResolvers<UsageReport>()
  const late = render(<ProfileHome loadUsage={() => failing.promise} name="A" contact={null} avatar={undefined} avatarFailed={() => {}} t={t(en)} />)
  late.unmount()
  await act(async () => { failing.reject(new Error('late')) })
})

it('renders the optional Space member profile card with rename and sign-out', async () => {
  const onRename = vi.fn()
  const onSignOut = vi.fn()
  render(<ProfileHome
    loadUsage={async () => ({ points: [], calls: [], messages: [] })}
    name="Chika"
    contact="chika@acme.dev"
    avatar={undefined}
    avatarFailed={() => {}}
    spaceMember={{ name: 'Chika Komari', email: 'chika@acme.dev', verified: true, role: 'Owner', onRename, onSignOut }}
    t={t(en)}
  />)
  expect(screen.getByText(en.verified)).toBeTruthy()
  expect(screen.getByText('Owner')).toBeTruthy()
  const input = screen.getByRole('textbox', { name: en.displayName })
  fireEvent.change(input, { target: { value: 'Chika K.' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onRename).toHaveBeenCalledWith('Chika K.')
  fireEvent.change(input, { target: { value: '   ' } })
  fireEvent.blur(input)
  expect(onRename).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: en.signOut }))
  expect(onSignOut).toHaveBeenCalledOnce()
  cleanup()

  render(<ProfileHome
    loadUsage={async () => ({ points: [], calls: [], messages: [] })}
    name="Guest User"
    contact="guest@acme.dev"
    avatar={undefined}
    avatarFailed={() => {}}
    spaceMember={{ name: 'Guest User', email: 'guest@acme.dev', role: 'Guest' }}
    t={t(en)}
  />)
  expect(screen.queryByRole('textbox', { name: en.displayName })).toBeNull()
  expect(screen.queryByText(en.verified)).toBeNull()
  expect(screen.getAllByText('Guest User').length).toBeGreaterThanOrEqual(2)
  expect(screen.getByText('Guest')).toBeTruthy()
})

it('uses perceptual OKLCH color-mix ramp across all heatmap levels in CSS', () => {
  const css = readFileSync(resolve(import.meta.dirname, '../src/client/ProfileHome.module.css'), 'utf8')
  const fill = (level: number): string | undefined =>
    new RegExp(`\\.heatSwatch\\[data-level='${level}'\\]\\s*\\{\\s*background:\\s*([^;]+);`, 'u').exec(css)?.[1]
  const mix = (share: number): string => `color-mix(in oklch, var(--dsw-accent) ${share}%, var(--dsw-bg-surface))`
  expect([0, 1, 2, 3, 4, 5].map(fill))
    .toEqual(['var(--dsw-control-fill)', mix(22), mix(42), mix(62), mix(82), 'var(--dsw-accent)'])
})

it('renders compact heatmap legend and aligns week columns to data-week-start', async () => {
  cleanup()
  document.documentElement.dataset.weekStart = 'monday'
  try {
    render(<ProfileHome loadUsage={async () => report} name="Ada" contact="ada@example.com" avatar={undefined}
      avatarFailed={() => {}} t={t(en)} />)
    expect(await screen.findByText(en.usageHeatLess)).toBeTruthy()
    expect(screen.getByText(en.usageHeatMore)).toBeTruthy()
    const legendSwatches = [...document.querySelectorAll('i[data-level]')]
    expect(legendSwatches.map(el => el.getAttribute('data-level'))).toEqual(['0', '1', '2', '3', '4', '5'])

    const firstDayOfWeekInGrid = () => {
      const firstCell = document.querySelector('button[data-level]') as HTMLButtonElement | null
      expect(firstCell).toBeTruthy()
      fireEvent.focus(firstCell!)
      const datePart = screen.getByRole('status').firstChild?.textContent?.trim() ?? ''
      const parsed = new Date(datePart)
      expect(Number.isNaN(parsed.getTime())).toBe(false)
      return parsed.getDay()
    }
    expect(firstDayOfWeekInGrid()).toBe(1)

    await act(async () => {
      document.documentElement.dataset.weekStart = 'sunday'
      await Promise.resolve()
    })
    expect(firstDayOfWeekInGrid()).toBe(0)
    expect(document.querySelector('[data-week-start="sunday"]')).toBeTruthy()
  } finally {
    delete document.documentElement.dataset.weekStart
  }
})

it('keeps the heatmap to one tab stop and moves between days with the arrow keys', async () => {
  cleanup()
  render(<ProfileHome loadUsage={async () => report} name="Ada" contact="ada@example.com" avatar={undefined}
    avatarFailed={() => {}} t={t(en)} />)
  await screen.findByText(en.usageHeatLess)
  const cells = [...document.querySelectorAll<HTMLButtonElement>('button[data-level]')]
  const stops = cells.filter(cell => cell.tabIndex === 0)
  expect(stops).toHaveLength(1)
  const start = cells.indexOf(stops[0]!)
  stops[0]!.focus()
  fireEvent.keyDown(stops[0]!, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(cells[start - 7])
  fireEvent.keyDown(cells[start - 7]!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(cells[start - 6])
  expect(cells[start - 6]!.tabIndex).toBe(0)
  expect(cells[start - 6]!.getAttribute('aria-label')).toContain(en.usageHeatLevel)
})

it('offers a retry when usage cannot be read', async () => {
  cleanup()
  const loadUsage = vi.fn(() => Promise.resolve(report)).mockRejectedValueOnce(new Error('offline'))
  render(<ProfileHome loadUsage={loadUsage} name="Ada" contact="ada@example.com" avatar={undefined}
    avatarFailed={() => {}} t={t(en)} />)
  expect((await screen.findByRole('alert')).textContent).toContain(en.usageActivityFailed)
  fireEvent.click(screen.getByRole('button', { name: en.usageRetry }))
  expect(await screen.findByText(en.usageHeatLess)).toBeTruthy()
  expect(loadUsage).toHaveBeenCalledTimes(2)
})

it.each([
  ['saved', () => Promise.resolve(), en.nameUpdated],
  ['failed', () => Promise.reject(new Error('offline')), en.profileSaveFailed],
])('reports a %s rename', async (_case, updateProfile, message) => {
  cleanup()
  render(<ProfileHome loadUsage={async () => report} name="Ada" contact="ada@example.com" avatar={undefined}
    avatarFailed={() => {}} updateProfile={updateProfile} t={t(en)} />)
  fireEvent.click(screen.getByRole('button', { name: 'Ada' }))
  const input = screen.getByRole('textbox', { name: en.usageEditName })
  fireEvent.change(input, { target: { value: 'Grace' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(await screen.findByText(message)).toBeTruthy()
})

it('leaves other keys on the heatmap to the page', async () => {
  cleanup()
  render(<ProfileHome loadUsage={async () => report} name="Ada" contact="ada@example.com" avatar={undefined}
    avatarFailed={() => {}} t={t(en)} />)
  await screen.findByText(en.usageHeatLess)
  const stop = document.querySelector<HTMLButtonElement>('button[data-level][tabindex="0"]')!
  expect(fireEvent.keyDown(stop, { key: 'Tab' })).toBe(true)
})
