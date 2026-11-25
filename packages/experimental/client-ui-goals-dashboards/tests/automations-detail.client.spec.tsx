// @vitest-environment jsdom
/** Automation editor inside the shared Automations page: one rule, no chooser, and change notices. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Automations, type AutomationsDetail } from '../src/automations/Automations.tsx'
import { en } from '../src/automations/locales.ts'
import { confirmDeletion, card, draft, fail, list, ok, port } from './automations.support.client.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(en)

function detail(ruleId: string | undefined) {
  const onClose = vi.fn<AutomationsDetail['onClose']>()
  const onChanged = vi.fn<AutomationsDetail['onChanged']>()
  return { ruleId, onClose, onChanged } satisfies AutomationsDetail
}

const stored = card({ id: 'rule-1', name: 'Stored rule', draft: draft({ name: 'Stored rule' }) })

describe('detail mode', () => {
  it('opens the chosen rule under its own name without the title, summary, or chooser', async () => {
    const shared = detail('rule-1')
    render(<Automations port={port(() => Promise.resolve(ok(list({ rules: [stored] }))))} t={t} detail={shared} />)
    await screen.findByRole('heading', { level: 2, name: 'Stored rule' })
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(screen.queryByText(en.pluginSummary)).toBeNull()
    expect(screen.queryByRole('combobox', { name: en.chooseRule })).toBeNull()
    expect(screen.getByDisplayValue('Stored rule')).toBeTruthy()
  })

  it('opens a blank rule under the new-rule title', async () => {
    render(<Automations port={port()} t={t} detail={detail(undefined)} />)
    await screen.findByRole('heading', { level: 2, name: en.newRule })
    expect(screen.getByRole('textbox', { name: en.name })).toHaveProperty('value', '')
  })

  it('reports a saved rule and keeps the pane open', async () => {
    const shared = detail(undefined)
    const scripted = port(() => Promise.resolve(ok(list())))
    scripted.save.mockResolvedValueOnce(ok(stored))
    render(<Automations port={scripted} t={t} detail={shared} />)
    fireEvent.change(await screen.findByRole('textbox', { name: en.name }), { target: { value: 'Stored rule' } })
    fireEvent.change(screen.getByRole('textbox', { name: en['field.propertyId'] }), { target: { value: 'status' } })
    fireEvent.change(screen.getByRole('textbox', { name: en['field.value'] }), { target: { value: 'done' } })
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await screen.findByRole('heading', { level: 2, name: 'Stored rule' })
    expect(shared.onChanged).toHaveBeenCalledTimes(1)
    expect(shared.onClose).not.toHaveBeenCalled()
  })

  it('reports a deleted rule and asks the page to close the pane', async () => {
    const shared = detail('rule-1')
    const scripted = port(() => Promise.resolve(ok(list({ rules: [stored] }))))
    render(<Automations port={scripted} t={t} detail={shared} />)
    await confirmDeletion(await screen.findByRole('button', { name: en.remove }))
    await waitFor(() => { expect(shared.onClose).toHaveBeenCalledTimes(1) })
    expect(shared.onChanged).toHaveBeenCalledTimes(1)
  })

  it('reports no change when a save or delete fails', async () => {
    const shared = detail('rule-1')
    const scripted = port(() => Promise.resolve(ok(list({ rules: [stored] }))))
    scripted.save.mockResolvedValueOnce(fail('automationsPage/invalid'))
    scripted.deleteRule.mockResolvedValueOnce(fail('automationsPage/forbidden'))
    render(<Automations port={scripted} t={t} detail={shared} />)
    fireEvent.click(await screen.findByRole('button', { name: en.save }))
    await screen.findByText(en['error.invalid'])
    await confirmDeletion(screen.getByRole('button', { name: en.remove }))
    await screen.findByText(en['error.forbidden'])
    expect(shared.onChanged).not.toHaveBeenCalled()
    expect(shared.onClose).not.toHaveBeenCalled()
  })
})
