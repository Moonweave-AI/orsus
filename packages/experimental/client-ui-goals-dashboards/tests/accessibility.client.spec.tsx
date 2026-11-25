// @vitest-environment jsdom
/** Keyboard, labels, and long-list behavior of the Dashboards, Goals, and Automations pages. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Automations } from '../src/automations/Automations.tsx'
import { en as automationsEn, zh as automationsZh } from '../src/automations/locales.ts'
import { Dashboards } from '../src/dashboards/Dashboards.tsx'
import { en as dashboardsEn } from '../src/dashboards/locales.ts'
import { Goals } from '../src/goals/Goals.tsx'
import { en as goalsEn } from '../src/goals/locales.ts'
import {
  DEFAULT_LONG_LIST_THRESHOLD, GoalsDashboardsConfigError, longAttribute, resolveLongListThreshold,
} from '../src/client/long-list.ts'
import { card, draft, history, list, ok, port as automationsPort } from './automations.support.client.ts'
import { node, port as goalsPort, view as goalsView } from './goals.support.client.ts'
import { port as dashboardsPort } from './support.client.ts'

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

describe('Dashboards', () => {
  it('labels the card group and each card, and gives line charts a text alternative', async () => {
    render(<Dashboards port={dashboardsPort()} t={makeTranslate(dashboardsEn)} longListThreshold={3} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Operations' }))
    const group = await screen.findByRole('region', { name: dashboardsEn.cards })
    expect(group.getAttribute('data-long')).toBe('true')
    const card = screen.getByRole('region', { name: 'Open tasks' })
    expect(card.getAttribute('aria-label')).toBeNull()
    expect(card.getAttribute('aria-labelledby')).toBe(card.querySelector('h2')?.id)
    expect(screen.getByRole('img', { name: dashboardsEn['chart.line'].replace('{title}', 'Trend') })).toBeTruthy()
  })

  it('does not mark a short list and rejects an invalid threshold', async () => {
    render(<Dashboards port={dashboardsPort()} t={makeTranslate(dashboardsEn)} longListThreshold={1000} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Operations' }))
    expect((await screen.findByRole('region', { name: dashboardsEn.cards })).hasAttribute('data-long')).toBe(false)
    cleanup()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const bad = <Dashboards port={dashboardsPort()} t={makeTranslate(dashboardsEn)} longListThreshold={0} />
    expect(() => render(bad)).toThrow(/positive integer/)
    quiet.mockRestore()
  })
})

describe('Goals', () => {
  it('labels the tree and marks long root lists', async () => {
    const scripted = goalsPort()
    scripted.getTree.mockResolvedValue({
      ok: true,
      value: goalsView({ roots: [node({ id: 'a' as never }), node({ id: 'b' as never, title: 'Second' })] }),
    })
    render(<Goals port={scripted} t={makeTranslate(goalsEn)} longListThreshold={1} />)
    const tree = await screen.findByRole('list', { name: goalsEn.tree })
    expect(tree.getAttribute('data-long')).toBe('true')
    cleanup()
    render(<Goals port={scripted} t={makeTranslate(goalsEn)} />)
    expect((await screen.findByRole('list', { name: goalsEn.tree })).hasAttribute('data-long')).toBe(false)
  })

  it('rejects an invalid threshold', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(() => render(<Goals port={goalsPort()} t={makeTranslate(goalsEn)} longListThreshold={-1} />)).toThrow(GoalsDashboardsConfigError)
    quiet.mockRestore()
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
    expect(sheet('dashboards/Dashboards.module.css')).toContain('content-visibility: auto')
    expect(sheet('goals/Goals.module.css')).toContain('content-visibility: auto')
    const automations = sheet('automations/Automations.module.css')
    expect(automations).toContain('content-visibility: auto')
    expect(automations).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/)
    for (const file of ['dashboards/Dashboards', 'goals/Goals', 'automations/Automations']) {
      expect(sheet(`${file}.module.css`)).toMatch(/@(?:container|media) \(max-width/)
    }
  })
})
