// @vitest-environment jsdom
/** Saved form. Values stay on the page until a response is fully saved. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { unstable_batchedUpdates } from 'react-dom'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { makeTranslate, SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import type { SpaceViewOwnerProps } from '@moonweaveai/orsus-client-ui-space/client'
import { registerViews as apply, inject } from '../src/client/views.ts'
import { FormView, type FormInjected } from '../src/form/FormView.tsx'
import { en, zh } from '../src/form/locales.ts'
import type { FormClientResult, FormEditor, FormSettings, FormSubmitRequest, SaveFormRequest } from '../src/form/types.ts'

const properties: SpaceViewOwnerProps['properties'] = [
  { id: 'note', name: '<script>', type: 'text' },
  { id: 'done', name: 'Done', type: 'checkbox' },
  { id: 'count', name: 'Count', type: 'number' },
  { id: 'calc', name: 'Calc', type: 'formula' },
]

function field(name: string): HTMLInputElement | HTMLTextAreaElement {
  const element = screen.getByLabelText(name)
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return element
  throw new Error(name)
}

function button(): HTMLButtonElement {
  const element = screen.getByRole('button')
  if (element instanceof HTMLButtonElement) return element
  throw new Error('button')
}

const view: SpaceViewOwnerProps['view'] = {
  id: 'view-1', spaceId: 'space', databasePageId: 'database', name: 'Form', kind: 'form',
  config: { fields: ['note', 'done', 'count', 'calc', 'missing'], submitter: 'members', onSubmit: ['rule-a', 'rule-b'] },
  titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
  filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
}

const saved: FormClientResult = {
  ok: true, value: { pageId: 'page', automations: 'none', unstored: [], aborted: false },
}

afterEach(cleanup)

// jsdom has no CSS.escape, which the shared Select's listbox calls.
if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

function draw(config: unknown, submit: FormInjected['submit'], copy: Record<string, string> = en) {
  const selected = Object.assign({ ...view }, { config })
  return render(<FormView view={selected} properties={properties} t={makeTranslate(copy)} submit={submit} />)
}

async function typeTitle(value: string): Promise<void> {
  fireEvent.change(field('Title'), { target: { value } })
}

it('uses the same keys in English and Chinese', () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
})

describe('FormView', () => {
  it('shows a notice and no fields when the saved configuration cannot be applied', () => {
    draw({ fields: [] }, vi.fn())
    expect(screen.getByRole('status').textContent).toBe(`${en['form.invalidTitle']}${en['form.invalid']}`)
    expect(screen.queryByRole('form')).toBeNull()
    cleanup()
    draw({ fields: [] }, vi.fn(), zh)
    expect(screen.getByRole('status').textContent).toBe(`${zh['form.invalidTitle']}${zh['form.invalid']}`)
  })

  it('renders policies, unavailable fields, and property names as text', () => {
    const { container } = draw(view.config, vi.fn())
    const form = screen.getByRole('form', { name: 'Form' })
    if (!(form instanceof HTMLFormElement)) throw new Error('form')
    expect(form.noValidate).toBe(true)
    expect(screen.getByText(en['form.policy.members'])).toBeTruthy()
    expect(screen.queryByText(en['form.publicLinkNote'])).toBeNull()
    expect(screen.getByText('2 fields are unavailable.')).toBeTruthy()
    expect(screen.getByText('2 automations are configured.')).toBeTruthy()
    expect(container.querySelector('script')).toBeNull()
    expect(screen.getByLabelText('<script>').tagName).toBe('TEXTAREA')
    expect(screen.getByLabelText('Count').tagName).toBe('INPUT')
    const done = screen.getByRole('checkbox', { name: 'Done' })
    fireEvent.click(done)
    fireEvent.click(done)
    expect(done).toBeTruthy()
    cleanup()
    draw({ fields: [], submitter: 'guests', onSubmit: [] }, vi.fn())
    expect(screen.getByText(en['form.policy.guests'])).toBeTruthy()
    cleanup()
    draw({ fields: ['note', 'note'], submitter: 'public-link', onSubmit: [] }, vi.fn())
    expect(screen.getByText(en['form.policy.publicLink'])).toBeTruthy()
    expect(screen.getByText(en['form.publicLinkNote'])).toBeTruthy()
    expect(screen.getAllByLabelText('<script>')).toHaveLength(1)
    cleanup()
    draw(null, vi.fn())
    expect(screen.getByText(en['form.policy.members'])).toBeTruthy()
    expect(screen.getByText('0 automations are configured.')).toBeTruthy()
    expect(screen.queryByLabelText('<script>')).toBeNull()
  })

  it('sends plain text, blocks a second submit, and clears the form only after a full save', async () => {
    let release: ((value: FormClientResult) => void) | undefined
    const submit = vi.fn((_request: FormSubmitRequest, _signal: AbortSignal) => new Promise<FormClientResult>((resolve) => {
      release = resolve
    }))
    draw(view.config, submit)
    fireEvent.change(field('<script>'), { target: { value: '  <img alt="x">  ' } })
    fireEvent.change(field('Count'), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Done' }))
    await typeTitle('<script>alert(1)</script>')
    const form = screen.getByRole('form', { name: 'Form' })
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(button().disabled).toBe(true)
    expect(button().textContent).toBe(en['form.submitting'])
    const first = submit.mock.calls[0]?.[0]
    expect(first).toMatchObject({
      viewId: 'view-1',
      title: '<script>alert(1)</script>',
      fields: [
        { propertyId: 'note', text: '  <img alt="x">  ' },
        { propertyId: 'done', text: 'true' },
      ],
    })
    expect(first?.fields.some(field => field.propertyId === 'count')).toBe(false)
    await act(async () => { release?.(saved) })
    expect(screen.getByRole('status').textContent).toBe(en['form.saved'])
    expect(field('Title').value).toBe('')
    expect(field('<script>').value).toBe('')
    const done = screen.getByRole('checkbox', { name: 'Done' })
    if (!(done instanceof HTMLInputElement)) throw new Error('done')
    expect(done.checked).toBe(false)
    fireEvent.submit(screen.getByRole('form', { name: 'Form' }))
    expect(submit.mock.calls[1]?.[0].requestId).not.toBe(first?.requestId)
  })

  it('authors a field subset, submitter policy, and one of the Host’s rule options', async () => {
    const initial: FormSettings = { fields: [], submitter: 'members', onSubmit: [] }
    const load = vi.fn(async () => ({ settings: initial, rules: [{ id: 'submit', name: 'Notify reviewer' }] }))
    const save = vi.fn(async (request: SaveFormRequest) => request.settings)
    render(<FormView view={{ ...view, config: null }} properties={properties} t={makeTranslate(en)}
      submit={vi.fn()} loadEditor={load} saveSettings={save} />)
    fireEvent.click(screen.getByRole('button', { name: en['form.editSettings'] }))
    const rule = await screen.findByRole('checkbox', { name: 'Notify reviewer' })
    fireEvent.click(rule)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Done' }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['form.submitter']) }))
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: en['form.policy.guests'] }))
    fireEvent.click(screen.getByRole('button', { name: en['form.saveSettings'] }))
    await screen.findByText(en['form.settingsSaved'])
    expect(load).toHaveBeenCalledWith(view.id, undefined)
    expect(save).toHaveBeenCalledWith({
      viewId: view.id, settings: { fields: ['done'], submitter: 'guests', onSubmit: ['submit'] },
    }, undefined)
    expect(screen.getByRole('checkbox', { name: 'Done' })).toBeDefined()
    expect(screen.getByText(en['form.policy.guests'])).toBeDefined()
    expect(screen.queryByLabelText('<script>')).toBeNull()
  })

  it('drops saved responses and pending settings when Space access changes', async () => {
    let resolveEditor: ((value: null) => void) | undefined
    const loadEditor = vi.fn(() => new Promise<null>((resolve) => { resolveEditor = resolve }))
    const lifetime = new AbortController()
    let access: { signal: AbortSignal | undefined; revision: number } = { signal: lifetime.signal, revision: 0 }
    const listeners = new Set<() => void>()
    const lifecycle = { getSnapshot: () => access, subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    } }
    render(<FormView view={{ ...view, config: null }} properties={properties} t={makeTranslate(en)}
      submit={async () => saved} onOpen={vi.fn()} access={lifecycle} loadEditor={loadEditor} saveSettings={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: en['form.submit'] }))
    await screen.findByRole('button', { name: en['form.openResponse'] })
    fireEvent.click(screen.getByRole('button', { name: en['form.editSettings'] }))
    expect(loadEditor).toHaveBeenCalledWith(view.id, lifetime.signal)
    await act(async () => {
      lifetime.abort()
      access = { signal: undefined, revision: 1 }
      for (const listener of listeners) listener()
      resolveEditor?.(null)
    })
    expect(screen.getByText(en['form.signIn'])).toBeDefined()
    expect(screen.queryByRole('button', { name: en['form.openResponse'] })).toBeNull()
    await act(async () => {
      access = { signal: new AbortController().signal, revision: 2 }
      for (const listener of listeners) listener()
    })
    expect(screen.getByRole('button', { name: en['form.editSettings'] })).toBeDefined()
    expect(screen.queryByText(en['form.settingsUnavailable'])).toBeNull()
    expect(screen.queryByText(en['form.saved'])).toBeNull()
  })

  it('shows a busy surface without sign-in text while the member is not yet known', () => {
    const snapshot = { signal: undefined, revision: 0, pending: true as const }
    const access = { getSnapshot: () => snapshot, subscribe: () => () => {} }
    render(<FormView view={view} properties={properties} t={makeTranslate(en)} submit={async () => saved} access={access} />)
    expect(screen.getByLabelText(kit.en.pageLoading).getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByText(en['form.signIn'])).toBeNull()
  })

  it('retries a lost outcome with the exact input and stops after an unknown durable result', async () => {
    const submit = vi.fn<(body: FormSubmitRequest) => Promise<FormClientResult>>()
      .mockRejectedValueOnce(new Error('disconnected'))
      .mockResolvedValueOnce({ ok: false, code: 'form/outcome-unknown' })
    draw(null, submit)
    await typeTitle('Keep me')
    fireEvent.submit(screen.getByRole('form'))
    await screen.findByText(en['form.interrupted'])
    expect(field('Title').matches(':disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['form.submit'] }))
    await screen.findByText(en['form.outcomeUnknown'])
    expect(submit.mock.calls[1]?.[0]).toEqual(submit.mock.calls[0]?.[0])
    expect(screen.getByRole('button', { name: en['form.submit'] })).toHaveProperty('disabled', true)
  })

  it.each<[FormClientResult, string]>([
    [{ ok: false, code: 'form/invalid', reason: 'limit' }, en['form.limit']],
    [{ ok: false, code: 'form/invalid', reason: 'config' }, en['form.invalid']],
    [{ ok: false, code: 'form/invalid', reason: 'title' }, en['form.invalidRequest']],
    [{ ok: false, code: 'form/invalid', reason: 'fields' }, en['form.invalidRequest']],
    [{ ok: false, code: 'form/invalid', reason: 'request' }, en['form.invalidRequest']],
    [{ ok: false, code: 'form/unauthenticated' }, en['form.signIn']],
    [{ ok: false, code: 'form/not-found' }, en['form.notFound']],
    [{ ok: false, code: 'form/cancelled' }, en['form.cancelled']],
    [{ ok: false, code: 'form/rate-limited' }, en['form.rateLimited']],
    [{ ok: false, code: 'form/unavailable' }, en['form.unavailable']],
    [{ ok: true, value: { pageId: 'p', automations: 'succeeded', unstored: [], aborted: false } }, en['form.saved']],
    [{ ok: true, value: { pageId: 'p', automations: 'pending-approval', unstored: [], aborted: false } }, en['form.pendingApproval']],
    [{ ok: true, value: { pageId: 'p', automations: 'unknown', unstored: [], aborted: false } }, en['form.automationsUnknown']],
    [{ ok: true, value: { pageId: 'p', automations: 'succeeded', unstored: ['note'], aborted: false } }, en['form.partial']],
    [{ ok: true, value: { pageId: 'p', automations: 'succeeded', unstored: ['note'], aborted: true } }, en['form.partial']],
  ])('reports %j as %s and keeps the title unless the save finished', async (result, notice) => {
    const submit = vi.fn(async () => result)
    draw(null, submit)
    await typeTitle('Stay')
    fireEvent.submit(screen.getByRole('form'))
    await screen.findByText(notice)
    const cleared = result.ok
    expect(field('Title').value).toBe(cleared ? '' : 'Stay')
  })

  it('shows an interruption when the port rejects and ignores a late result after unmount', async () => {
    const submit = vi.fn(async () => { throw new Error('socket') })
    draw(null, submit)
    await typeTitle('Stay')
    fireEvent.submit(screen.getByRole('form'))
    await screen.findByText(en['form.interrupted'])
    expect(field('Title').value).toBe('Stay')
    let release: ((value: FormClientResult) => void) | undefined
    const pending = vi.fn(() => new Promise<FormClientResult>((resolve) => { release = resolve }))
    const drawn = draw(null, pending)
    const forms = screen.getAllByRole('form')
    const second = forms[1]
    if (second === undefined) throw new Error('form')
    fireEvent.submit(second)
    drawn.unmount()
    await act(async () => { release?.(saved) })
    let reject: ((error: Error) => void) | undefined
    const failing = vi.fn(() => new Promise<FormClientResult>((_resolve, fail) => { reject = fail }))
    const late = draw(null, failing)
    const third = screen.getAllByRole('form').at(-1)
    if (third === undefined) throw new Error('form')
    fireEvent.submit(third)
    late.unmount()
    await act(async () => { reject?.(new Error('late')) })
  })
})

describe('switching forms', () => {
  it('starts the other form empty with its own attempt and ignores a pending save of the first', async () => {
    let release: ((value: FormClientResult) => void) | undefined
    const submit = vi.fn((_body: FormSubmitRequest) => new Promise<FormClientResult>((resolve) => { release = resolve }))
    const config = { fields: ['note'], submitter: 'members', onSubmit: [] }
    const first = Object.assign({ ...view }, { config })
    const second = Object.assign({ ...view }, { id: 'view-2', config })
    const props = { properties, t: makeTranslate(en), submit }
    const drawn = render(<FormView view={first} {...props} />)
    await typeTitle('First draft')
    fireEvent.submit(screen.getByRole('form'))
    drawn.rerender(<FormView view={second} {...props} />)
    expect(field('Title').value).toBe('')
    expect(button().disabled).toBe(false)
    await act(async () => { release?.({ ok: true, value: { pageId: 'p', automations: 'none', unstored: ['note'], aborted: false } }) })
    expect(screen.queryByText(en['form.partial'])).toBeNull()
    await typeTitle('Second')
    fireEvent.submit(screen.getByRole('form'))
    expect(submit.mock.calls[1]?.[0].viewId).toBe('view-2')
    expect(submit.mock.calls[1]?.[0].requestId).not.toBe(submit.mock.calls[0]?.[0].requestId)
  })
})

describe('form registration', () => {
  const runtimes: SlotTestRuntime[] = []

  afterEach(async () => {
    for (const runtime of runtimes.splice(0)) await runtime.dispose()
  })

  it('waits for its Remote and submits a response through the Slot', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const locale = new LocaleRuntime(runtime.ctx)
    const access = { signal: new AbortController().signal, revision: 0 }
    runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => {} })
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ 'space.database.view': { kind: 'single', scope: 'root' } })
    const handle = await runtime.mount({ inject: [...inject], apply })
    expect(runtime.ctx.locale.bind('space-form')('form.submit')).toBe(en['form.submit'])
    const slot = runtime.renderSlot('space.database.view', {
      view, properties, rows: [], values: [], onOpen: () => {},
    })
    expect(slot.view.queryByRole('button', { name: en['form.submit'] })).toBeNull()
    const value = { pageId: 'page', automations: 'none' as const, unstored: [], aborted: false }
    await act(async () => { runtime.ctx.provide('remote.form', { submit: async () => ({ ok: true, value }) }) })
    const submit = await slot.view.findByRole('button', { name: en['form.submit'] })
    fireEvent.change(slot.view.getByLabelText('Title'), { target: { value: 'From the slot' } })
    fireEvent.click(submit)
    expect(await slot.view.findByText(en['form.saved'])).toBeTruthy()
    const title = slot.view.getByLabelText('Title')
    if (!(title instanceof HTMLInputElement)) throw new Error('title')
    expect(title.value).toBe('')
    await handle.dispose()
    expect(runtime.ctx.locale.bind('space-form')('form.submit')).toBe('form.submit')
  })
})

describe('FormView notices', () => {
  const failures = [
    ['form/forbidden', 'form.forbidden'],
    ['form/conflict', 'form.conflict'],
    ['form/not-found', 'form.notFound'],
    ['form/unauthenticated', 'form.signIn'],
  ] as const

  it.each(failures)('shows the notice for %s', async (code, key) => {
    draw(null, vi.fn(async (): Promise<FormClientResult> => ({ ok: false, code })))
    await typeTitle('Hello')
    fireEvent.submit(screen.getByRole('form'))
    await screen.findByText(en[key])
  })

  it('tells the member when automations did not finish', async () => {
    draw(null, vi.fn(async (): Promise<FormClientResult> => ({
      ok: true, value: { pageId: 'page', automations: 'incomplete', unstored: [], aborted: false },
    })))
    await typeTitle('Hello')
    fireEvent.submit(screen.getByRole('form'))
    await screen.findByText(en['form.automationsIncomplete'])
  })

  it('opens the saved response', async () => {
    const onOpen = vi.fn()
    render(<FormView view={{ ...view, config: null }} properties={properties} t={makeTranslate(en)}
      submit={async () => saved} onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: en['form.submit'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['form.openResponse'] }))
    expect(onOpen).toHaveBeenCalledWith('page')
  })
})

describe('FormSettingsEditor', () => {
  const initial: FormSettings = { fields: ['done'], submitter: 'members', onSubmit: ['submit'] }
  const editor: FormEditor = { settings: initial, rules: [{ id: 'submit', name: 'Notify reviewer' }] }

  function open(load: () => Promise<FormEditor | null>, save: (request: SaveFormRequest) => Promise<FormSettings | null>) {
    render(<FormView view={{ ...view, config: null }} properties={properties} t={makeTranslate(en)}
      submit={vi.fn()} loadEditor={load} saveSettings={save} />)
    fireEvent.click(screen.getByRole('button', { name: en['form.editSettings'] }))
  }

  it('reports settings that cannot be opened', async () => {
    open(async () => null, vi.fn())
    await screen.findByText(en['form.settingsUnavailable'])
    cleanup()
    open(async () => { throw new Error('down') }, vi.fn())
    await screen.findByText(en['form.settingsUnavailable'])
  })

  it('removes an unchecked field and rule, lists no rules for an empty rule set, and closes without saving', async () => {
    const save = vi.fn(async (request: SaveFormRequest) => request.settings)
    open(async () => ({ settings: initial, rules: [{ id: 'submit', name: 'Notify reviewer' }] }), save)
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Done' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Notify reviewer' }))
    fireEvent.click(screen.getByRole('button', { name: en['form.saveSettings'] }))
    await screen.findByText(en['form.settingsSaved'])
    expect(save).toHaveBeenCalledWith({ viewId: view.id, settings: { fields: [], submitter: 'members', onSubmit: [] } }, undefined)
    cleanup()
    open(async () => ({ settings: initial, rules: [] }), save)
    await screen.findByText(en['form.noRules'])
    fireEvent.click(screen.getByRole('button', { name: en['form.closeSettings'] }))
    expect(screen.getByRole('button', { name: en['form.editSettings'] })).toBeDefined()
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('reports a refused or failed save and keeps the editor open', async () => {
    open(async () => editor, async () => null)
    fireEvent.click(await screen.findByRole('button', { name: en['form.saveSettings'] }))
    await screen.findByText(en['form.settingsFailed'])
    cleanup()
    open(async () => editor, async () => { throw new Error('down') })
    fireEvent.click(await screen.findByRole('button', { name: en['form.saveSettings'] }))
    await screen.findByText(en['form.settingsFailed'])
    expect(screen.getByRole('form', { name: en['form.editSettings'] })).toBeDefined()
  })

  it('ignores a second submit while a save is pending', async () => {
    let finish: ((value: FormSettings) => void) | undefined
    const save = vi.fn(() => new Promise<FormSettings>((resolve) => { finish = resolve }))
    open(async () => editor, save)
    await screen.findByRole('button', { name: en['form.saveSettings'] })
    const form = screen.getByRole('form', { name: en['form.editSettings'] })
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(save).toHaveBeenCalledTimes(1)
    await act(async () => { finish?.(initial) })
    await screen.findByText(en['form.settingsSaved'])
  })

  it('discards an edit that arrives after the editor closed in the same update', async () => {
    open(async () => editor, vi.fn())
    const policy = await screen.findByRole('button', { name: new RegExp(en['form.submitter']) })
    const close = screen.getByRole('button', { name: en['form.closeSettings'] })
    fireEvent.click(policy)
    const guests = within(screen.getByRole('listbox')).getByRole('option', { name: en['form.policy.guests'] })
    act(() => {
      unstable_batchedUpdates(() => {
        fireEvent.click(close)
        fireEvent.click(guests)
      })
    })
    expect(screen.getByRole('button', { name: en['form.editSettings'] })).toBeDefined()
  })
})
