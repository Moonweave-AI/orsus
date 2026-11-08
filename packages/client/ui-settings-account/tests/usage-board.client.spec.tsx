// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { UsageBoard } from '../src/client/UsageBoard.tsx'
import { en, type AccountKey } from '../src/client/locales.ts'
import type { UsageReport } from '../src/client/usage-view.ts'

const t = (key: AccountKey) => en[key]
const report: UsageReport = {
  points: [{
    time: Date.now() - 3_600_000, sessionId: 'chat', parentId: '', title: 'Chat', model: 'cantilune',
    output: 2, plugin: 3, skill: 1, reasoning: 4, cacheRead: 5, cacheMiss: 6,
  }, {
    time: Date.now() - 3_600_000, sessionId: 'scout', parentId: 'chat', title: 'Scout', model: 'cantilune',
    output: 1, plugin: 0, skill: 0, reasoning: 0, cacheRead: 0, cacheMiss: 0,
  }, {
    time: Date.now() - 3_600_000, sessionId: 'zero', parentId: '', title: 'Zero', model: 'cantilune',
    output: 0, plugin: 0, skill: 0, reasoning: 0, cacheRead: 0, cacheMiss: 0,
  }],
  calls: [{ time: Date.now() - 3_600_000, name: 'read', kind: 'plugin' }, { time: Date.now() - 3_600_000, name: 'skill', kind: 'skill' }],
  messages: [
    { time: Date.now() - 3_600_000, model: 'cantilune', cache: 'hit', role: 'assistant' },
    { time: Date.now() - 3_600_000, model: '', cache: 'miss', role: 'user' },
  ],
}

it('charts usage, follows a day, and retries a failed read', async () => {
  const loadUsage = vi.fn<() => Promise<UsageReport>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(report)
  render(<UsageBoard loadUsage={loadUsage} t={t} />)
  expect(await screen.findByRole('alert')).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.usageRetry })) })
  expect(await screen.findByRole('region', { name: en.usageHistory })).toBeTruthy()
  expect(screen.getByText(/Tool calls:/)).toBeTruthy()
  expect(screen.getByText(/Messages:/)).toBeTruthy()
  expect(screen.getByRole('region', { name: en.usageTools }).querySelectorAll('text').length).toBeGreaterThan(0)
  const read = screen.getByRole('button', { name: 'read' })
  const skill = screen.getByRole('button', { name: 'skill' })
  const toolLines = () => screen.getByRole('region', { name: en.usageTools }).querySelectorAll('polyline').length
  expect(toolLines()).toBe(2)
  fireEvent.click(read, { detail: 1 })
  expect(read.getAttribute('aria-pressed')).toBe('false')
  expect(toolLines()).toBe(1)
  fireEvent.click(read, { detail: 1 })
  expect(read.getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(read, { detail: 2 })
  expect(skill.getAttribute('aria-pressed')).toBe('false')
  expect(toolLines()).toBe(1)
  const historyMode = () => screen.getAllByRole('button', { name: en.usageByModel })[0] ?? screen.getByRole('button', { name: en.usageByCache })
  fireEvent.click(screen.getAllByRole('button', { name: en.usageByModel })[0]!)
  fireEvent.click(screen.getAllByRole('button', { name: en.usageByModel })[0]!)
  fireEvent.click(screen.getAllByRole('button', { name: en.usageByModel })[0]!)
  fireEvent.click(screen.getByRole('menuitem', { name: en.usageByCache }))
  fireEvent.click(screen.getByRole('button', { name: en.usageByCache }))
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: en.usageByCache }))
  fireEvent.click(screen.getByRole('menuitem', { name: en.usageByPurpose }))
  fireEvent.click(screen.getByRole('button', { name: en.usageByPurpose }))
  fireEvent.click(screen.getByRole('menuitem', { name: en.usageByModel }))
  const day = screen.getAllByRole('button').find(button => button.hasAttribute('data-muted'))
  if (day !== undefined) {
    fireEvent.mouseEnter(day)
    fireEvent.focus(day)
    fireEvent.mouseLeave(day)
    fireEvent.blur(day)
  }
  fireEvent.click(screen.getByRole('button', { name: en.usagePrevious }))
  fireEvent.click(screen.getByRole('button', { name: en.usageNext }))
  fireEvent.click(screen.getAllByRole('tab', { name: en.usageDays30 })[0]!)
  fireEvent.click(screen.getAllByRole('tab', { name: en.usageDays7 })[0]!)
  fireEvent.click(screen.getAllByRole('tab', { name: en.usageDays30 }).at(-1)!)
  fireEvent.click(screen.getAllByRole('tab', { name: en.usageDays7 }).at(-1)!)
  fireEvent.click(screen.getByRole('button', { name: /Chat/ }))
  fireEvent.click(screen.getByRole('button', { name: /Chat/ }))
  fireEvent.click(screen.getByRole('button', { name: /Scout/ }))
  fireEvent.click(screen.getByRole('button', { name: /Zero/ }))
  fireEvent.click(screen.getAllByRole('button', { name: en.usageGrainDay })[0]!)
  fireEvent.click(screen.getByRole('menuitem', { name: en.usageGrainHour }))
  fireEvent.click(screen.getAllByRole('button', { name: en.usageGrainHour })[0]!)
  fireEvent.click(screen.getByRole('menuitem', { name: en.usageGrainMinute }))
  fireEvent.click(screen.getAllByRole('button', { name: en.usageGrainMinute })[0]!)
  fireEvent.click(screen.getByRole('menuitem', { name: en.usageGrainDay }))
  fireEvent.click(screen.getAllByRole('button', { name: en.usageByModel }).at(-1)!)
  fireEvent.click(screen.getByRole('menuitem', { name: en.usageByCache }))
  fireEvent.click(screen.getByRole('button', { name: en.usageByCache }))
  fireEvent.click(screen.getByRole('menuitem', { name: en.usageByModel }))
  expect(historyMode()).toBeTruthy()
  expect(screen.getByRole('region', { name: en.usageMessages })).toBeTruthy()
})

it('ignores a usage read that finishes after the board unmounts', async () => {
  const pending = Promise.withResolvers<UsageReport>()
  const view = render(<UsageBoard loadUsage={() => pending.promise} t={t} />)
  view.unmount()
  await act(async () => { pending.resolve(report) })
  const failed = Promise.withResolvers<UsageReport>()
  const again = render(<UsageBoard loadUsage={() => failed.promise} t={t} />)
  again.unmount()
  await act(async () => { failed.reject(new Error('offline')) })
})

it('shows an empty range', async () => {
  render(<UsageBoard loadUsage={async () => ({ points: [], calls: [], messages: [] })} t={t} />)
  expect(await screen.findByText(en.usageEmpty)).toBeTruthy()
})
