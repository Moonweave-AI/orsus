// @vitest-environment jsdom
/** Revision restore, conflict resolution, disabling, bindings, and the detail tabs of the automation editor. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { Automations, type AutomationsDetail, type AutomationsProps } from '../src/automations/Automations.tsx'
import { en } from '../src/automations/locales.ts'
import type { AutomationsPort } from '../src/automations/port.ts'
import type { AutomationCard, AutomationList, AutomationRevisionView } from '../src/automations/types.ts'
import { card, draft, fail, list, ok, port } from './automations.support.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t = makeTranslate(en)
const fill = (key: keyof typeof en, values: Record<string, string | number>): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])
const conflict = (): RemoteResult<never> => ({ ok: false, error: new RemoteError('automationsPage/conflict', 'no', { reason: 'revision' }) })
const stored = card()
const snapshots: readonly AutomationRevisionView[] = [
  { revision: 2, savedAt: 5, savedBy: 'user', name: 'Stored', enabled: true },
  { revision: 1, savedAt: 1, savedBy: 'user', name: 'Earlier', enabled: false },
]

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed })
  return { promise, resolve, reject }
}

function scriptedPort(rules: readonly AutomationCard[] = [stored], patch: Partial<AutomationList> = {}) {
  return {
    ...port(async () => ok(list({ rules, ...patch }))),
    disable: vi.fn<NonNullable<AutomationsPort['disable']>>(async () => ok(card({ enabled: false, revision: 3 }))),
    listRevisions: vi.fn<NonNullable<AutomationsPort['listRevisions']>>(async () => ok(snapshots)),
    restoreRevision: vi.fn<NonNullable<AutomationsPort['restoreRevision']>>(async () =>
      ok(card({ name: 'Earlier', revision: 3, draft: draft({ name: 'Earlier' }) }))),
  }
}

function pane(ruleId: string | undefined) {
  return {
    ruleId, onClose: vi.fn<AutomationsDetail['onClose']>(), onChanged: vi.fn<AutomationsDetail['onChanged']>(),
    onDirtyChange: vi.fn<(dirty: boolean) => void>(),
  } satisfies AutomationsDetail
}

async function open(scripted: AutomationsPort, props: Partial<AutomationsProps> = {}) {
  const shared = pane('rule-1')
  const rendered = render(<Automations port={scripted} t={t} detail={shared} {...props} />)
  await screen.findAllByRole('heading', { level: 2 })
  return { shared, rendered }
}

const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name })
const press = async (name: string): Promise<void> => { await act(async () => { fireEvent.click(button(name)) }) }
const tab = (name: string): void => { fireEvent.click(screen.getByRole('tab', { name })) }
const status = (): string => screen.getByRole('status').textContent ?? ''
const rename = (value: string): void => { fireEvent.change(screen.getByRole('textbox', { name: en.name }), { target: { value } }) }

async function holdRestore(revision = 1): Promise<void> {
  const hold = button(fill('revision.restore', { revision }))
  vi.useFakeTimers()
  fireEvent.keyDown(hold, { key: 'Enter' })
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  vi.useRealTimers()
}

describe('resolving a revision conflict', () => {
  async function conflicted(latest: Awaited<ReturnType<AutomationsPort['list']>> | 'reject') {
    const scripted = scriptedPort()
    scripted.save.mockResolvedValueOnce(conflict())
    await open(scripted)
    rename('Mine')
    await press(en.save)
    if (latest === 'reject') scripted.list.mockRejectedValueOnce(new Error('socket'))
    else scripted.list.mockResolvedValueOnce(latest)
    await press(en['revision.keepMine'])
    return scripted
  }

  it('saves the kept edits over the latest revision', async () => {
    const scripted = await conflicted(ok(list({ rules: [card({ revision: 7 })] })))
    expect(scripted.save.mock.calls[1]?.[0]).toMatchObject({ id: 'rule-1', expectedRevision: 7, draft: { name: 'Mine' } })
    expect(status()).toBe(en.saved)
  })

  it.each([
    ['the rule is gone', ok(list()), en['error.notFound']],
    ['editing was withdrawn', ok(list({ rules: [card({ editable: false })] })), en['error.forbidden']],
    ['the authorizer lapsed', ok(list({ rules: [card({ authorizerActive: false })] })), en['error.forbidden']],
    ['the read is refused', fail('automationsPage/not-found'), en['error.notFound']],
    ['the read rejects', 'reject' as const, en['error.generic']],
  ])('keeps the edits unsaved when %s', async (_label, latest, message) => {
    const scripted = await conflicted(latest)
    expect(scripted.save).toHaveBeenCalledOnce()
    expect(status()).toBe(message)
    expect(screen.getByDisplayValue('Mine')).toBeDefined()
  })

  it('has nothing to keep when creating the rule conflicted', async () => {
    const scripted = scriptedPort([])
    scripted.save.mockResolvedValueOnce(conflict())
    await open(scripted, { detail: pane(undefined) })
    rename('Mine')
    fireEvent.change(screen.getByRole('textbox', { name: en['field.propertyId'] }), { target: { value: 'status' } })
    fireEvent.change(screen.getByRole('textbox', { name: en['field.value'] }), { target: { value: 'done' } })
    await press(en.save)
    await press(en['revision.keepMine'])
    expect(scripted.list).toHaveBeenCalledOnce()
  })
})

describe('revision history', () => {
  it('restores an earlier revision as a new one', async () => {
    const scripted = scriptedPort()
    const { shared } = await open(scripted)
    tab(en['tabs.history'])
    expect(await screen.findByText(en['revision.current'])).toBeDefined()
    await holdRestore()
    expect(scripted.restoreRevision.mock.calls[0]?.[0]).toEqual({ id: 'rule-1', revision: 1, expectedRevision: 2 })
    expect(status()).toBe(en['revision.restored'])
    expect(screen.getByRole('heading', { level: 2, name: 'Earlier' })).toBeDefined()
    expect(shared.onChanged).toHaveBeenCalledOnce()
  })

  it.each([
    ['a refusal', async () => fail('automationsPage/not-found'), en['error.notFound']],
    ['a rejection', async () => { throw new Error('socket') }, en['error.generic']],
  ])('reports %s of a restore and reloads on retry', async (_label, answer, message) => {
    const scripted = scriptedPort()
    scripted.restoreRevision.mockImplementationOnce(answer)
    await open(scripted)
    tab(en['tabs.history'])
    await screen.findByText(en['revision.current'])
    await holdRestore()
    expect(screen.getByRole('alert').textContent).toContain(message)
    await press(en.retry)
    expect(scripted.list).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['a refusal', async () => fail('automationsPage/forbidden'), en['error.forbidden']],
    ['a rejection', async () => { throw new Error('socket') }, en['error.generic']],
  ])('reports %s of the revision read', async (_label, answer, message) => {
    const scripted = scriptedPort()
    scripted.listRevisions.mockImplementation(answer)
    await open(scripted)
    await act(async () => { tab(en['tabs.history']) })
    expect(screen.getByRole('alert').textContent).toContain(message)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows loading, then an empty history, on the standalone editor', async () => {
    const pending = deferred<RemoteResult<readonly AutomationRevisionView[]>>()
    const scripted = scriptedPort()
    scripted.listRevisions.mockReturnValue(pending.promise)
    render(<Automations port={scripted} t={t} />)
    fireEvent.change(await screen.findByRole('combobox', { name: en.chooseRule }), { target: { value: 'rule-1' } })
    expect(screen.queryByRole('tabpanel')).toBeNull()
    const section = screen.getByRole('heading', { name: en['tabs.history'] }).closest('section') as HTMLElement
    expect(within(section).getByRole('status').textContent).toBe(en.loading)
    await act(async () => { pending.resolve(ok([])) })
    expect(within(section).getByText(en['revision.empty'])).toBeDefined()
  })

  it.each([
    ['the rule is read-only', scriptedPort([card({ editable: false })])],
    ['the port cannot restore', { ...scriptedPort(), restoreRevision: undefined }],
  ])('offers no restore when %s', async (_label, scripted) => {
    await open(scripted as AutomationsPort)
    tab(en['tabs.history'])
    await screen.findByText('Earlier')
    expect(screen.queryByRole('button', { name: fill('revision.restore', { revision: 1 }) })).toBeNull()
  })

  it('offers no history tab when the port cannot list revisions, and switches to runs', async () => {
    await open({ ...scriptedPort(), listRevisions: undefined } as never)
    expect(screen.queryByRole('tab', { name: en['tabs.history'] })).toBeNull()
    await act(async () => { tab(en['tabs.runs']) })
    expect(screen.getByRole('tabpanel').textContent).toContain(en.historyEmpty)
    expect(screen.queryByRole('textbox', { name: en.name })).toBeNull()
  })
})

describe('disabling a rule with a retired trigger', () => {
  const retired = card({ draft: draft({ triggerKind: 'signal' }) })

  it('turns the rule off without rewriting it', async () => {
    const scripted = scriptedPort([retired])
    const { shared } = await open(scripted)
    await press(en.disableRule)
    expect(scripted.disable.mock.calls[0]?.[0]).toEqual({ id: 'rule-1', expectedRevision: 2 })
    expect(scripted.save).not.toHaveBeenCalled()
    expect(status()).toBe(en.saved)
    expect(shared.onChanged).toHaveBeenCalledOnce()
  })

  it.each([
    ['a refusal', async () => fail('automationsPage/forbidden'), en['error.forbidden']],
    ['a rejection', async () => { throw new Error('socket') }, en['error.generic']],
  ])('reports %s', async (_label, answer, message) => {
    const scripted = scriptedPort([retired])
    scripted.disable.mockImplementationOnce(answer)
    await open(scripted)
    await press(en.disableRule)
    expect(status()).toBe(message)
  })

  it('is not offered by a port without that command', async () => {
    await open({ ...scriptedPort([retired]), disable: undefined } as never)
    expect(screen.queryByRole('button', { name: en.disableRule })).toBeNull()
  })
})

describe('writes that outlive the access signal', () => {
  const outcomes = ['resolves', 'rejects'] as const
  it.each(outcomes.flatMap(outcome => (['disable', 'restore', 'keep'] as const).map(command => [command, outcome] as const)))(
    'ignores a %s that %s late', async (command, outcome) => {
      const pending = deferred<never>()
      const scripted = scriptedPort([command === 'disable' ? card({ draft: draft({ triggerKind: 'signal' }) }) : stored])
      const access = new AbortController()
      scripted.save.mockResolvedValueOnce(conflict())
      await open(scripted, { accessSignal: access.signal })
      if (command === 'disable') {
        scripted.disable.mockReturnValueOnce(pending.promise)
        await press(en.disableRule)
      } else if (command === 'restore') {
        scripted.restoreRevision.mockReturnValueOnce(pending.promise)
        tab(en['tabs.history'])
        await screen.findByText(en['revision.current'])
        await holdRestore()
      } else {
        await press(en.save)
        scripted.list.mockReturnValueOnce(pending.promise)
        await press(en['revision.keepMine'])
        await press(en['revision.keepMine'])
        expect(scripted.list).toHaveBeenCalledTimes(2)
      }
      act(() => { access.abort() })
      const before = document.body.textContent
      await act(async () => {
        if (outcome === 'resolves') pending.resolve(ok(card({ name: 'Late' })) as never)
        else pending.reject(new Error('late'))
      })
      expect(document.body.textContent).toBe(before)
    })

  it.each(outcomes)('ignores a revision read that %s late', async (outcome) => {
    const pending = deferred<RemoteResult<readonly AutomationRevisionView[]>>()
    const scripted = scriptedPort()
    scripted.listRevisions.mockReturnValue(pending.promise)
    const access = new AbortController()
    await open(scripted, { accessSignal: access.signal })
    tab(en['tabs.history'])
    act(() => { access.abort() })
    await act(async () => {
      if (outcome === 'resolves') pending.resolve(ok(snapshots))
      else pending.reject(new Error('late'))
    })
    expect(screen.queryByText('Earlier')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the detail pane', () => {
  it('states that the requested rule is unavailable', async () => {
    await open(scriptedPort([]), { detail: pane('gone') })
    expect(screen.getByRole('alert').textContent).toBe(en['error.notFound'])
    expect(screen.queryByRole('textbox', { name: en.name })).toBeNull()
  })

  it('closes when an unsaved new rule is discarded', async () => {
    const shared = pane(undefined)
    await open(scriptedPort([]), { detail: shared })
    rename('Draft')
    expect(shared.onDirtyChange).toHaveBeenLastCalledWith(true)
    await press(en.discard)
    expect(shared.onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(shared.onClose).toHaveBeenCalledOnce()
  })

  it.each([
    [0, undefined], [1, en['preview.conditions.one']], [2, fill('preview.conditions', { count: 2 })],
  ])('summarizes a rule with %i conditions', async (count, text) => {
    const conditions = Array.from({ length: count }, () => ({ kind: 'label', fields: { mode: 'any', labels: 'a' } }))
    await open(scriptedPort([card({ draft: draft({ conditions }) })]))
    const preview = screen.getByRole('region', { name: en.preview })
    expect(preview.textContent).toContain(en['action.set-property'])
    if (text === undefined) expect(preview.textContent).not.toContain('condition')
    else expect(preview.textContent).toContain(text)
  })

  it('closes the delete confirmation without deleting, but not while a delete is pending', async () => {
    const scripted = scriptedPort()
    const pending = deferred<RemoteResult<{ readonly removed: true }>>()
    scripted.deleteRule.mockReturnValueOnce(pending.promise)
    await open(scripted)
    const dismiss = (): void => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['delete.cancel'] })) }
    await press(en.remove)
    dismiss()
    expect(screen.queryByRole('dialog')).toBeNull()
    await press(en.remove)
    vi.useFakeTimers()
    fireEvent.keyDown(button(en['delete.hold']), { key: 'Enter' })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    vi.useRealTimers()
    dismiss()
    expect(screen.getByRole('dialog')).toBeDefined()
    await act(async () => { pending.resolve(ok({ removed: true })) })
  })
})

describe('bindings and executors', () => {
  const teams = [{ id: 'core', name: 'Core' }]
  const channels = [{ id: 'launch', name: 'Launch' }]
  const select = (name: string): HTMLSelectElement => screen.getByRole('combobox', { name })

  it('binds a rule to a team or channel and unbinds it', async () => {
    const scripted = scriptedPort([stored], { teams, channels })
    await open(scripted)
    for (const [value, binding] of [
      ['channel:launch', { kind: 'channel', id: 'launch' }], ['team:core', { kind: 'team', id: 'core' }], ['', undefined],
    ] as const) {
      fireEvent.change(select(en.binding), { target: { value } })
      await press(en.save)
      expect(scripted.save.mock.calls.at(-1)?.[0].draft.binding).toEqual(binding)
      fireEvent.change(select(en.binding), { target: { value } })
    }
  })

  it('names a stored binding that is no longer offered, even without any directory', async () => {
    await open(scriptedPort([card({ draft: draft({ binding: { kind: 'team', id: 'gone' } }) })]))
    expect(select(en.binding).selectedOptions[0]?.textContent).toBe(en['binding.unavailable'])
  })

  it('offers only channels when no organization is composed', async () => {
    await open(scriptedPort([stored], { channels }))
    expect([...select(en.binding).options].map(option => option.textContent))
      .toEqual([en['binding.none'], fill('binding.channelNamed', { name: 'Launch' })])
  })

  it.each([
    [undefined, ''], ['ada', 'Ada'], ['gone', fill('executor.unavailable', { id: 'gone' })],
  ])('chooses the agent that runs an ask-resident action when %s is stored', async (resident, shown) => {
    const actions = [{ kind: 'ask-resident', fields: resident === undefined ? {} as Record<string, string> : { resident } }]
    const scripted = scriptedPort([card({ draft: draft({ actions }) })], { executors: [{ id: 'ada', name: 'Ada' }] })
    await open(scripted)
    const field = select(en['field.resident'])
    expect(field.selectedOptions[0]?.textContent).toBe(shown === '' ? en['executor.choose'] : shown)
    fireEvent.change(field, { target: { value: 'ada' } })
    expect(field.value).toBe('ada')
  })
})
