// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UsageBoard, type UsageTranslate } from '../src/client/UsageBoard.tsx'
import { en, zh, type AccountKey } from '../src/client/locales.ts'
import type { UsagePoint, UsageReport } from '../src/client/usage-view.ts'

afterEach(cleanup)

const makeT = (dict: Record<AccountKey, string>): UsageTranslate => (key, params = {}) => (
  dict[key].replace(/\{(\w+)\}/gu, (_, name: string) => String(params[name] ?? ''))
)
const at = (back: number, hour = 12): number => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, back === 0 ? 0 : hour).getTime()
}
const point = (time: number, change: Partial<UsagePoint> = {}): UsagePoint => ({
  time, sessionId: 'chat-1', parentId: '', title: 'Launch', model: 'model-a', output: 100, plugin: 0, skill: 0, reasoning: 0, cacheRead: 0, cacheMiss: 0, ...change,
})
const show = (report: Partial<UsageReport>, dict: Record<AccountKey, string> = en) => render(
  <UsageBoard loadUsage={() => Promise.resolve({ points: [], calls: [], messages: [], ...report })} t={makeT(dict)} />,
)

describe('UsageBoard', () => {
  it('shows tokens, answers, tool calls and the cached share of the last seven days', async () => {
    show({
      points: [point(at(1), { cacheRead: 300, cacheMiss: 100 }), point(at(8), { output: 250 })],
      messages: [{ time: at(1), model: 'model-a', cache: 'hit', role: 'assistant' }, { time: at(1), model: '', cache: 'miss', role: 'user' }],
      calls: [{ time: at(2), name: 'bash', kind: 'plugin' }, { time: at(2), name: 'bash', kind: 'plugin' }],
    })
    const tokens = within(await screen.findByRole('region', { name: en.usageTokens }))
    expect(tokens.getByText('500')).toBeTruthy()
    expect(tokens.getByRole('img', { name: '100% more than in the range before' })).toBeTruthy()
    expect(within(screen.getByRole('region', { name: en.usageAnswers })).getByText('1')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: en.usageToolCalls })).getByText('2')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: en.usageCached })).getByText('75%')).toBeTruthy()
    expect(within(screen.getByRole('list', { name: en.usageTools })).getByText('Bash')).toBeTruthy()
  })

  it('goes back one range at a time and only as far as records reach', async () => {
    show({ points: [point(at(1)), point(at(8), { output: 70 })] })
    const tokens = within(await screen.findByRole('region', { name: en.usageTokens }))
    expect(screen.getByRole('button', { name: en.usageNext }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en.usagePrevious }))
    expect(tokens.getByText('70')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.usagePrevious }))
    expect(screen.getByText(en.usageEmpty)).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en.usageDays30 }))
    expect(within(screen.getByRole('region', { name: en.usageTokens })).getByText('170')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.usagePrevious }).hasAttribute('disabled')).toBe(true)
  })

  it('names chats in words and counts the work of helpers with their chat', async () => {
    const resident = 'resident-550e8400-e29b-41d4-a716-446655440000'
    const unnamed = '660e8400-e29b-41d4-a716-446655440000'
    show({
      points: [
        point(at(1), { sessionId: resident, title: undefined }), point(at(1), { sessionId: 'child', parentId: resident, output: 40 }),
        point(at(1), { sessionId: unnamed, title: unnamed, output: 30 }), point(at(1), { title: `Launch · automation:${unnamed}`, output: 20 }),
      ],
    }, zh)
    const chats = within(await screen.findByRole('list', { name: zh.usageChats }))
    expect(chats.getAllByRole('listitem').map(row => row.textContent)).toEqual([
      `${zh.usageAgentChat}140`, `${zh.usageUntitledChat}30`, 'Launch20',
    ])
    expect(document.body.textContent).not.toMatch(/resident-|550e8400|660e8400/u)
  })

  it('joins the smallest models so that a bar has at most four parts', async () => {
    show({ points: ['a', 'b', 'c', 'd', 'e'].map((model, index) => point(at(1), { model, output: 100 - index })) })
    const models = within(await screen.findByRole('figure', { name: en.usageByModel }))
    expect(models.getAllByRole('term').map(row => row.textContent)).toEqual(['a', 'b', 'c', en.usageOthers])
  })

  it('shows the first numbers while older sessions are still read', async () => {
    const rest = Promise.withResolvers<UsageReport>()
    const load = vi.fn<() => Promise<UsageReport>>()
      .mockResolvedValueOnce({ points: [], calls: [], messages: [], pending: 3 })
      .mockResolvedValueOnce({ points: [point(at(1), { model: 'a', output: 5 })], calls: [], messages: [], pending: 2 })
      .mockReturnValueOnce(rest.promise)
    render(<UsageBoard loadUsage={load} t={makeT(en)} />)
    expect(await screen.findByText(en.usageReading)).toBeTruthy()
    expect(screen.queryByText(en.usageEmpty)).toBeNull()
    rest.resolve({ points: [point(at(1), { model: 'a', output: 9 })], calls: [], messages: [] })
    await waitFor(() => { expect(screen.queryByText(en.usageReading)).toBeNull() })
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('stops asking when no further session could be read', async () => {
    const load = vi.fn(() => Promise.resolve({ points: [], calls: [], messages: [], pending: 1 }))
    render(<UsageBoard loadUsage={load} t={makeT(en)} />)
    expect(await screen.findByText(en.usageEmpty)).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('says when usage cannot be read and tries again', async () => {
    const load = vi.fn<() => Promise<UsageReport>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ points: [], calls: [], messages: [] })
    render(<UsageBoard loadUsage={load} t={makeT(en)} />)
    fireEvent.click(await screen.findByRole('button', { name: en.usageRetry }))
    await waitFor(() => { expect(screen.getByText(en.usageEmpty)).toBeTruthy() })
    expect(load).toHaveBeenCalledTimes(2)
  })
})
