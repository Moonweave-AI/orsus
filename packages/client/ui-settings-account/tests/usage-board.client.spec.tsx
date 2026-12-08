// @vitest-environment jsdom
/** UsageBoard chat-rank readable titles and legend solo/reset interactions. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { UsageBoard } from '../src/client/UsageBoard.tsx'
import { en, zh, type AccountKey } from '../src/client/locales.ts'
import type { UsageReport } from '../src/client/usage-view.ts'

afterEach(cleanup)

const makeT = (dict: Record<AccountKey, string>) => (key: AccountKey) => dict[key]

describe('UsageBoard', () => {
  it('renders localized readable labels instead of raw UUIDs or resident-* ids in chat ranking', async () => {
    const now = Date.now()
    const residentId = 'resident-550e8400-e29b-41d4-a716-446655440000'
    const uuidId = '660e8400-e29b-41d4-a716-446655440000'
    const report: UsageReport = {
      points: [
        {
          time: now, sessionId: residentId, parentId: '', model: 'orsus',
          output: 120, plugin: 0, skill: 0, reasoning: 0, cacheRead: 20, cacheMiss: 10,
        },
        {
          time: now, sessionId: uuidId, parentId: residentId, title: uuidId, model: 'orsus',
          output: 40, plugin: 0, skill: 0, reasoning: 0, cacheRead: 0, cacheMiss: 5,
        },
        {
          time: now, sessionId: 'named-1', parentId: '', title: 'Architecture review', model: 'orsus',
          output: 80, plugin: 0, skill: 0, reasoning: 0, cacheRead: 10, cacheMiss: 5,
        },
      ],
      calls: [],
      messages: [],
    }
    render(<UsageBoard loadUsage={async () => report} t={makeT(zh)} />)
    expect(await screen.findByText('Architecture review')).toBeTruthy()
    expect(screen.getByText(zh.usageAgentChat)).toBeTruthy()
    expect(screen.getByText(zh.usageUntitledChat)).toBeTruthy()
    expect(document.body.textContent).not.toContain('resident-')
    expect(document.body.textContent).not.toContain('550e8400')
    expect(document.body.textContent).not.toContain('660e8400')
  })

  it('toggles legend solo back to show-all on double-click, guards last visible single-click, and offers a reset button', async () => {
    const now = Date.now()
    const report: UsageReport = {
      points: [{
        time: now, sessionId: 'chat-1', parentId: '', title: 'Build fix', model: 'orsus',
        output: 10, plugin: 0, skill: 0, reasoning: 0, cacheRead: 0, cacheMiss: 0,
      }],
      calls: [
        { time: now, name: 'bash', kind: 'plugin' },
        { time: now, name: 'read', kind: 'plugin' },
        { time: now, name: 'edit', kind: 'plugin' },
      ],
      messages: [
        { time: now, model: 'model-a', cache: 'hit', role: 'assistant' },
        { time: now, model: 'model-b', cache: 'miss', role: 'assistant' },
      ],
    }
    render(<UsageBoard loadUsage={async () => report} t={makeT(en)} />)
    const bashBtn = await screen.findByRole('button', { name: 'bash' })
    const readBtn = screen.getByRole('button', { name: 'read' })
    const editBtn = screen.getByRole('button', { name: 'edit' })

    expect(screen.queryByRole('button', { name: en.usageShowAll })).toBeNull()

    // Direct double-click solos bash and reveals the localized Show all button.
    fireEvent.click(bashBtn, { detail: 2 })
    expect(bashBtn.getAttribute('aria-pressed')).toBe('true')
    expect(readBtn.getAttribute('aria-pressed')).toBe('false')
    expect(editBtn.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByRole('button', { name: en.usageShowAll })).toBeTruthy()

    // Double-clicking the sole visible series again restores all series in one step.
    fireEvent.click(bashBtn, { detail: 2 })
    expect(bashBtn.getAttribute('aria-pressed')).toBe('true')
    expect(readBtn.getAttribute('aria-pressed')).toBe('true')
    expect(editBtn.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: en.usageShowAll })).toBeNull()

    // Browser click sequence (detail=1 then detail=2) on already-soloed series also restores all.
    fireEvent.click(readBtn, { detail: 1 })
    fireEvent.click(readBtn, { detail: 2 })
    expect(readBtn.getAttribute('aria-pressed')).toBe('true')
    expect(bashBtn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(readBtn, { detail: 1 })
    fireEvent.click(readBtn, { detail: 2 })
    expect(bashBtn.getAttribute('aria-pressed')).toBe('true')
    expect(readBtn.getAttribute('aria-pressed')).toBe('true')
    expect(editBtn.getAttribute('aria-pressed')).toBe('true')

    // Single-clicking the last remaining visible series restores all instead of emptying the chart.
    fireEvent.click(bashBtn, { detail: 1 })
    fireEvent.click(readBtn, { detail: 1 })
    expect(editBtn.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(editBtn, { detail: 1 })
    expect(bashBtn.getAttribute('aria-pressed')).toBe('true')
    expect(readBtn.getAttribute('aria-pressed')).toBe('true')
    expect(editBtn.getAttribute('aria-pressed')).toBe('true')

    // Explicit reset button restores all hidden series.
    fireEvent.click(bashBtn, { detail: 1 })
    const resetBtn = screen.getByRole('button', { name: en.usageShowAll })
    fireEvent.click(resetBtn)
    await waitFor(() => {
      expect(bashBtn.getAttribute('aria-pressed')).toBe('true')
      expect(screen.queryByRole('button', { name: en.usageShowAll })).toBeNull()
    })
  })

  it('supports keyboard Enter/Space toggle and Shift+Enter solo/reset on legend pills', async () => {
    const now = Date.now()
    const report: UsageReport = {
      points: [{
        time: now, sessionId: 'chat-1', parentId: '', title: 'Build fix', model: 'orsus',
        output: 10, plugin: 0, skill: 0, reasoning: 0, cacheRead: 0, cacheMiss: 0,
      }],
      calls: [
        { time: now, name: 'bash', kind: 'plugin' },
        { time: now, name: 'read', kind: 'plugin' },
        { time: now, name: 'edit', kind: 'plugin' },
      ],
      messages: [],
    }
    render(<UsageBoard loadUsage={async () => report} t={makeT(en)} />)
    const bashBtn = await screen.findByRole('button', { name: 'bash' })
    const readBtn = screen.getByRole('button', { name: 'read' })
    const editBtn = screen.getByRole('button', { name: 'edit' })

    // Enter toggles the focused series off, Space toggles it back on.
    fireEvent.keyDown(bashBtn, { key: 'Enter' })
    expect(bashBtn.getAttribute('aria-pressed')).toBe('false')
    expect(readBtn.getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(bashBtn, { key: ' ' })
    expect(bashBtn.getAttribute('aria-pressed')).toBe('true')

    // Shift+Enter solos the focused series; pressing Shift+Enter again restores all.
    fireEvent.keyDown(readBtn, { key: 'Enter', shiftKey: true })
    expect(readBtn.getAttribute('aria-pressed')).toBe('true')
    expect(bashBtn.getAttribute('aria-pressed')).toBe('false')
    expect(editBtn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.keyDown(readBtn, { key: 'Enter', shiftKey: true })
    expect(bashBtn.getAttribute('aria-pressed')).toBe('true')
    expect(readBtn.getAttribute('aria-pressed')).toBe('true')
    expect(editBtn.getAttribute('aria-pressed')).toBe('true')
  })
})
