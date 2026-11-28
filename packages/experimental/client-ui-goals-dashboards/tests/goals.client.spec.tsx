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
  it.each([en, zh])('shows typed progress, nested objectives, owners, and history', async (dictionary) => {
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

  it('shows an empty tree', async () => {
    const scripted = port()
    scripted.getTree.mockResolvedValueOnce({ ok: true, value: view({ roots: [] }) })
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    await screen.findByText(en.empty)
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
  })

  it('keeps loaded content on Remote and transport failures and recovers through Retry', async () => {
    const scripted = port()
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    await screen.findByText('Grow adoption')
    scripted.getTree.mockResolvedValueOnce(failure())
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(screen.getByText('Grow adoption')).toBeDefined()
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
    await screen.findByText('Grow adoption')
    scripted.getTree.mockResolvedValueOnce({ ok: false, error: new RemoteError(code, 'private text', {}) })
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await screen.findByRole('alert')
    expect(screen.queryByText('Grow adoption')).toBeNull()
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
    await screen.findByText('Grow adoption')
    expect(rendered.asFragment()).toMatchSnapshot()
  })

  it('centers the initial spinner and retries a failed first load', async () => {
    const scripted = port()
    const pending = Promise.withResolvers<RemoteResult<GoalsView>>()
    scripted.getTree.mockReturnValueOnce(pending.promise)
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe(en.loading)
    await act(async () => { pending.resolve(failure()) })
    expect(screen.queryByText('Grow adoption')).toBeNull()
    const retry = Promise.withResolvers<RemoteResult<GoalsView>>()
    scripted.getTree.mockReturnValueOnce(retry.promise)
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(screen.getByRole('button', { name: en.retry }).hasAttribute('disabled')).toBe(true)
    await act(async () => { retry.resolve({ ok: true, value: view() }) })
    expect(screen.getByText('Grow adoption')).toBeDefined()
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
    await screen.findByText('Grow adoption')
    expect(active.aborted).toBe(true)
    await act(async () => {
      if (outcome === 'success') pending.resolve({ ok: true, value: view({ roots: [] }) })
      else if (outcome === 'failure') pending.resolve(failure())
      else pending.reject(new Error('obsolete'))
    })
    expect(screen.getByText('Grow adoption')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
    rendered.unmount()
    expect(current.getTree.mock.calls[0]![0]!.aborted).toBe(true)
  })

  it('preserves the existing view while a reload is pending', async () => {
    const scripted = port()
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    await screen.findByText('Grow adoption')
    const pending = Promise.withResolvers<RemoteResult<GoalsView>>()
    scripted.getTree.mockReturnValueOnce(pending.promise)
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    expect(screen.getByText('Grow adoption')).toBeDefined()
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

describe('Goals contributors', () => {
  const choices = [
    { kind: 'human', id: 'owner', name: 'Olive' }, { kind: 'human', id: 'peer', name: 'Pat' },
    { kind: 'agent', id: 'scout', name: 'Scout' },
  ] as const
  const DAY = 86_400_000
  const writer = (roots: GoalsView['roots'], patch: Partial<GoalsView> = {}): GoalsView => view({
    roots, viewer: 'owner', canCreate: true, participantChoices: choices,
    ownerChoices: [{ id: 'owner', name: 'Olive' }, { id: 'peer', name: 'Pat' }], ...patch,
  })
  const ok = { ok: true as const, value: { id: 'objective' } }

  function open(current: GoalsView) {
    const scripted = port()
    scripted.getTree.mockResolvedValue({ ok: true, value: current })
    const createObjective = vi.fn<NonNullable<GoalsPort['createObjective']>>(async () => ok)
    const updateObjective = vi.fn<NonNullable<GoalsPort['updateObjective']>>(async () => ok)
    render(<Goals port={{ ...scripted, createObjective, updateObjective }} t={makeTranslate(en)} />)
    return { createObjective, updateObjective }
  }

  it('shows the owner, at most five contributor avatars with the total, and the days left', async () => {
    const participants = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ kind: 'agent' as const, id, name: id.toUpperCase() }))
    const scripted = port()
    scripted.getTree.mockResolvedValue({ ok: true, value: view({ roots: [
      node({ ownerName: 'Olive', period: { startsAt: Date.now() - DAY, endsAt: Date.now() + 3 * DAY - 1000 },
        participants: [...participants, { kind: 'human', id: 'gone', name: 'Gil', former: true }] }),
      node({ id: 'past' as never, title: 'Past', owner: { kind: 'agent', resident: 'scout' as never }, ownerName: 'Scout',
        period: { startsAt: 1, endsAt: 2 } }),
    ] }) })
    render(<Goals port={scripted} t={makeTranslate(en)} />)
    const current = within((await screen.findByText('Grow adoption')).closest('summary')!)
    expect(current.getByRole('img', { name: 'Olive' }).getAttribute('data-kind')).toBe('human')
    expect(current.getByRole('group', { name: /Gil \(former\)/ })).toBeDefined()
    expect(current.getAllByRole('img')).toHaveLength(6)
    expect(current.getByText('+2')).toBeDefined()
    expect(current.getByText('7')).toBeDefined()
    expect(current.getByText('3 days left')).toBeDefined()
    const past = within(screen.getByText('Past').closest('summary')!)
    expect(past.getByRole('img', { name: 'Scout' }).getAttribute('data-kind')).toBe('agent')
    expect(past.getByText(en['card.ended'])).toBeDefined()
    expect(past.queryByText(en['card.contributors'])).toBeNull()
  })

  it('creates with the picked people and agents, offering everyone but the picked owner', async () => {
    const { createObjective } = open(writer([]))
    fireEvent.click((await screen.findAllByRole('button', { name: en.newObjective }))[0]!)
    const dialog = within(screen.getByRole('dialog', { name: en.newObjective }))
    expect(dialog.queryByRole('checkbox', { name: 'Olive' })).toBeNull()
    fireEvent.change(dialog.getByRole('combobox', { name: en.ownerField }), { target: { value: 'peer' } })
    expect(dialog.queryByRole('checkbox', { name: 'Pat' })).toBeNull()
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Olive' }))
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Scout (agent)' }))
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Scout (agent)' }))
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Scout (agent)' }))
    fireEvent.change(dialog.getByRole('textbox', { name: en.titleField }), { target: { value: 'Together' } })
    fireEvent.click(dialog.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(createObjective).toHaveBeenCalled() })
    expect(createObjective.mock.calls[0]![0]).toMatchObject({
      ownerId: 'peer', participants: [{ kind: 'human', id: 'owner' }, { kind: 'agent', id: 'scout' }],
    })
  })

  it('saves a first contributor on a goal that stored none, and creates without a known viewer', async () => {
    const mine = node({ owner: { kind: 'human', principal: 'owner' }, ownerName: 'Olive' })
    const edited = open(writer([mine]))
    fireEvent.click((await screen.findByText(mine.title)).closest('summary')!)
    fireEvent.click(screen.getAllByRole('button', { name: en.editObjective })[0]!)
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Pat' }))
    fireEvent.click(dialog.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(edited.updateObjective).toHaveBeenCalled() })
    expect(edited.updateObjective.mock.calls[0]![0]).toMatchObject({ participants: [{ kind: 'human', id: 'peer' }] })
    cleanup()
    const { viewer: _viewer, ...anonymous } = writer([])
    open(anonymous)
    fireEvent.click((await screen.findAllByRole('button', { name: en.newObjective }))[0]!)
    expect(within(screen.getByRole('dialog', { name: en.newObjective })).getByRole('checkbox', { name: 'Olive' })).toBeDefined()
  })

  it('omits an empty list when creating', async () => {
    const { createObjective } = open(writer([], { ownerChoices: [] }))
    fireEvent.click((await screen.findAllByRole('button', { name: en.newObjective }))[0]!)
    const dialog = within(screen.getByRole('dialog', { name: en.newObjective }))
    fireEvent.change(dialog.getByRole('textbox', { name: en.titleField }), { target: { value: 'Alone' } })
    fireEvent.click(dialog.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(createObjective).toHaveBeenCalled() })
    expect(createObjective.mock.calls[0]![0]).not.toHaveProperty('participants')
  })

  it('sends a changed list, keeps a former contributor selectable, and omits an unchanged one', async () => {
    const stored = node({ participants: [{ kind: 'agent', id: 'retired', name: 'Rhea', former: true }] })
    const { updateObjective } = open(writer([stored]))
    const edit = async () => {
      fireEvent.click(await screen.findByRole('button', { name: en.editObjective }))
      return within(screen.getByRole('dialog', { name: en.editObjective }))
    }
    let dialog = await edit()
    expect(dialog.getByRole('checkbox', { name: 'Rhea (agent) (former)' })).toHaveProperty('checked', true)
    fireEvent.click(dialog.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(updateObjective.mock.calls[0]![0]).not.toHaveProperty('participants')
    dialog = await edit()
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Rhea (agent) (former)' }))
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Pat' }))
    fireEvent.click(dialog.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(updateObjective).toHaveBeenCalledTimes(2) })
    expect(updateObjective.mock.calls[1]![0]).toMatchObject({ participants: [{ kind: 'human', id: 'peer' }] })
  })

  it('says when nobody else can be added', async () => {
    open(writer([], { participantChoices: [choices[0]] }))
    fireEvent.click((await screen.findAllByRole('button', { name: en.newObjective }))[0]!)
    expect(within(screen.getByRole('dialog', { name: en.newObjective })).getByText(en['participants.none'])).toBeDefined()
  })
})
