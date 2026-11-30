// @vitest-environment jsdom
/** Keyboard, labels, and long-list behavior of the Goals and Automations pages. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Automations } from '../src/automations/Automations.tsx'
import { en as automationsEn, zh as automationsZh } from '../src/automations/locales.ts'
import {
  DEFAULT_LONG_LIST_THRESHOLD, GoalsDashboardsConfigError, longAttribute, resolveLongListThreshold,
} from '../src/client/long-list.ts'
import { card, draft, history, list, ok, port as automationsPort } from './automations.support.client.ts'

afterEach(cleanup)

const sheet = (file: string) => readFileSync(resolve(import.meta.dirname, '../src', file), 'utf8')

describe('long-list threshold', () => {
  it('defaults, accepts positive integers, and marks only longer lists', () => {
    expect(resolveLongListThreshold(undefined)).toBe(DEFAULT_LONG_LIST_THRESHOLD)
    expect(resolveLongListThreshold(7)).toBe(7)
    expect(longAttribute(8, 7)).toBe('true')
    expect(longAttribute(7, 7)).toBeUndefined()
  })

  it.each([0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects %s with a typed error', (value) => {
    expect(() => resolveLongListThreshold(value)).toThrow(GoalsDashboardsConfigError)
  })

  it('names the error class', () => {
    expect(new GoalsDashboardsConfigError('x').name).toBe('GoalsDashboardsConfigError')
  })
})

describe('Automations', () => {
  const runs = history({
    runs: [
      { id: 'r1', outcome: 'succeeded', startedAt: 0, receipts: [] },
      { id: 'r2', outcome: 'succeeded', startedAt: 1, receipts: [] },
    ],
  })

  it('names each condition and action row, and marks long run history', async () => {
    const form = draft({ conditions: [{ kind: 'property-equals', fields: {} }] })
    const scripted = automationsPort(() => Promise.resolve(ok(list({ rules: [card({ draft: form })] }))))
    scripted.history.mockImplementation(() => Promise.resolve(ok(runs)))
    render(<Automations port={scripted} t={makeTranslate(automationsEn)} longListThreshold={1} />)
    await screen.findByRole('heading', { level: 1, name: automationsEn.panel })
    fireEvent.change(screen.getAllByLabelText(automationsEn.chooseRule)[0]!, { target: { value: 'rule-1' } })
    expect(await screen.findByRole('group', { name: 'Action 1' })).toBeTruthy()
    expect(screen.getAllByRole('group', { name: /^Condition \d$/ }).length).toBeGreaterThan(0)
    const runList = await screen.findByRole('list', { name: automationsEn.history })
    expect(runList.getAttribute('data-long')).toBe('true')
  })

  it('uses Chinese row names and rejects an invalid threshold', () => {
    expect(automationsZh['condition.row']).toContain('{index}')
    expect(automationsZh['action.row']).toContain('{index}')
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const bad = <Automations port={automationsPort()} t={makeTranslate(automationsEn)} longListThreshold={0} />
    expect(() => render(bad)).toThrow(/positive integer/)
    quiet.mockRestore()
  })
})

describe('stylesheets', () => {
  it('skip off-screen layout for long lists and show focus rings', () => {
    expect(sheet('goals/Goals.module.css')).toContain('content-visibility: auto')
    const automations = sheet('automations/Automations.module.css')
    expect(automations).toContain('content-visibility: auto')
    expect(automations).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/)
    for (const file of ['goals/Goals', 'automations/Automations']) {
      expect(sheet(`${file}.module.css`)).toMatch(/@(?:container|media) \(max-width/)
    }
  })
})
