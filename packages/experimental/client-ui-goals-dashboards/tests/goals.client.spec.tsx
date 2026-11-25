// @vitest-environment jsdom
/** Goals reading, truthful history, reload failures, and obsolete request cancellation. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate, registerDomSnapshotSerializer } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { Goals } from '../src/goals/Goals.tsx'
import { en, zh } from '../src/goals/locales.ts'
import type { GoalsPort } from '../src/goals/port.ts'
import type { GoalsView } from '../src/goals/types.ts'
import { node, port, result, view } from './goals.support.client.ts'

registerDomSnapshotSerializer()
afterEach(cleanup)

const failure = () => ({ ok: false as const, error: new RemoteError('gateway/internal', 'private stack', {}) })

describe('Goals reading', () => {
  it.each([en, zh])('shows the north star, typed progress, nested objectives, owners, and history', async (dictionary) => {
    const scripted = port()
    scripted.getTree.mockResolvedValueOnce({ ok: true, value: view({ roots: [node({
      children: [node({ id: 'child' as never, title: 'Child', keyResults: [], owner: { kind: 'circle', circle: 'team' as never } })],
      keyResults: [
        result(),
        result({ id: 'bound' as never, title: 'Bound data', state: 'source-missing' }),
        result({ id: 'empty' as never, title: 'Empty history', state: 'no-data', history: [] }),
      ],
    })] }) })
    render(<Goals port={scripted} t={makeTranslate(dictionary)} />)
    await screen.findByRole('heading', { level: 1, name: dictionary.panel })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Useful work')
    expect(screen.getByText('Child')).toBeDefined()
    expect(screen.getByRole('progressbar', { name: 'Adoption' }).getAttribute('value')).toBe('0.5')
    expect(screen.getByText(dictionary['measurement.source-missing'])).toBeDefined()
    const history = screen.getByText(makeTranslate(dictionary)('history', { title: 'Adoption' }))
    fireEvent.click(history)
    expect(screen.getAllByText(/50/).length).toBeGreaterThan(0)
    const root = screen.getByText('Grow adoption').closest('details')!
    fireEvent.click(root.querySelector('summary')!)
    expect(scripted.getTree).toHaveBeenCalledTimes(1)
  })

  it('adds a bound result inside the editor and keeps the unsaved objective title', async () => {
    const scripted = port()
    const owned = view({ canCreate: true, viewer: 'owner' })
    scripted.getTree.mockResolvedValue({ ok: true, value: owned })
    const updateObjective = vi.fn<NonNullable<GoalsPort['updateObjective']>>()
    const addKeyResult = vi.fn<NonNullable<GoalsPort['addKeyResult']>>(async () => {
      scripted.getTree.mockResolvedValue({ ok: true, value: view({ ...owned, roots: [node({ keyResults: [
        result({ title: 'Shared tasks', target: { kind: 'task-rate' }, measurementSource: 'resolver' }),
      ] })] }) })
      return { ok: true, value: { id: 'new-result' } }
    })
    render(<Goals port={{ ...scripted, updateObjective, addKeyResult }} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('button', { name: en.editObjective }))
    const editor = within(screen.getByRole('dialog', { name: en.editObjective }))
    const objective = editor.getByRole('textbox', { name: en.titleField })
    fireEvent.change(objective, { target: { value: 'Unsaved wording' } })
    fireEvent.change(editor.getByRole('textbox', { name: en.resultTitle }), { target: { value: 'Shared tasks' } })
    fireEvent.click(editor.getByRole('radio', { name: en['source.resolver'] }))
    expect(editor.queryByRole('spinbutton')).toBeNull()
    fireEvent.click(editor.getByRole('button', { name: en.newResult }))
    await editor.findByRole('heading', { name: 'Shared tasks' })
    expect(addKeyResult).toHaveBeenCalledWith({ objectiveId: 'objective', title: 'Shared tasks', source: 'shared-task-rate' }, expect.any(AbortSignal))
    expect(objective).toHaveProperty('value', 'Unsaved wording')
    expect(updateObjective).not.toHaveBeenCalled()
  })

  it('shows an empty tree without inventing a north star', async () => {
    const scripted = port()
    scripted.getTree.mockResolvedValueOnce({ ok: true, value: { roots: [] } })
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    await screen.findByText(en.empty)
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
  })

  it('keeps loaded content on Remote and transport failures and recovers through Retry', async () => {
    const scripted = port()
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    await screen.findByText('Useful work')
    scripted.getTree.mockResolvedValueOnce(failure())
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(screen.getByText('Useful work')).toBeDefined()
    scripted.getTree.mockRejectedValueOnce(new Error('private stack'))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(scripted.getTree).toHaveBeenCalledTimes(3) })
    await waitFor(() => { expect(screen.getByRole('button', { name: en.retry }).hasAttribute('disabled')).toBe(false) })
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it.each(['goals/unauthenticated', 'goals/forbidden'] as const)('withdraws retained goals after %s', async (code) => {
    const scripted = port()
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    await screen.findByText('Useful work')
    scripted.getTree.mockResolvedValueOnce({ ok: false, error: new RemoteError(code, 'private text', {}) })
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await screen.findByRole('alert')
    expect(screen.queryByText('Useful work')).toBeNull()
  })

  it('records the localized target tree output without browser-specific timestamps', async () => {
    const scripted = port()
    scripted.getTree.mockResolvedValueOnce({ ok: true, value: view({ roots: [node({ keyResults: [
      result({ history: [] }),
      result({ id: 'money' as never, title: 'Revenue', target: { kind: 'currency', start: 0, goal: 100, currency: 'USD' },
        history: [] }),
      result({ id: 'done' as never, title: 'Launch', target: { kind: 'boolean' }, current: 1, progress: 1, history: [] }),
      result({ id: 'rate' as never, title: 'Tasks', target: { kind: 'task-rate' }, current: 0.5, history: [] }),
    ] })] }) })
    const rendered = render(<Goals port={scripted} t={makeTranslate(en)} />)
    await screen.findByText('Useful work')
    expect(rendered.asFragment()).toMatchSnapshot()
  })

  it('centers the initial spinner and retries a failed first load', async () => {
    const scripted = port()
    const pending = Promise.withResolvers<RemoteResult<GoalsView>>()
    scripted.getTree.mockReturnValueOnce(pending.promise)
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe(en.loading)
    await act(async () => { pending.resolve(failure()) })
    expect(screen.queryByText('Useful work')).toBeNull()
    const retry = Promise.withResolvers<RemoteResult<GoalsView>>()
    scripted.getTree.mockReturnValueOnce(retry.promise)
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(screen.getByRole('button', { name: en.retry }).hasAttribute('disabled')).toBe(true)
    await act(async () => { retry.resolve({ ok: true, value: view() }) })
    expect(screen.getByText('Useful work')).toBeDefined()
  })

  it('reports first-load transport failures without exposing their text', async () => {
    const scripted = port()
    scripted.getTree.mockRejectedValueOnce(new Error('private stack'))
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(screen.queryByText('private stack')).toBeNull()
  })

  it.each(['success', 'failure', 'rejection'] as const)('ignores an obsolete %s after the port changes', async (outcome) => {
    const old = port()
    const pending = Promise.withResolvers<RemoteResult<GoalsView>>()
    old.getTree.mockReturnValueOnce(pending.promise)
    const rendered = render(<Goals port={old} t={makeTranslate(en)} />)
    const active = old.getTree.mock.calls[0]![0]!
    const current = port()
    rendered.rerender(<Goals port={current} t={makeTranslate(en)} />)
    await screen.findByText('Useful work')
    expect(active.aborted).toBe(true)
    await act(async () => {
      if (outcome === 'success') pending.resolve({ ok: true, value: { roots: [] } })
      else if (outcome === 'failure') pending.resolve(failure())
      else pending.reject(new Error('obsolete'))
    })
    expect(screen.getByText('Useful work')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
    rendered.unmount()
    expect(current.getTree.mock.calls[0]![0]!.aborted).toBe(true)
  })

  it('preserves the existing view while a reload is pending', async () => {
    const scripted = port()
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    await screen.findByText('Useful work')
    const pending = Promise.withResolvers<RemoteResult<GoalsView>>()
    scripted.getTree.mockReturnValueOnce(pending.promise)
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    expect(screen.getByText('Useful work')).toBeDefined()
    expect(screen.getByRole('button', { name: en.refresh }).hasAttribute('disabled')).toBe(true)
    await act(async () => { pending.resolve({ ok: true, value: view() }) })
  })

  it('keeps narrow tree padding, wrapping, focus, and platform inset rules', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../src/goals/Goals.module.css'), 'utf8')
    expect(css).toContain('overflow-wrap: anywhere')
    expect(css).toContain('.node .node')
    expect(css).toContain('summary:focus-visible')
    expect(css).toContain("[data-platform='darwin']")
    expect(css).toContain('var(--dsh-frame-top-clearance, 0px)')
  })
})
