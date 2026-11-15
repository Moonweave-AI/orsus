// @vitest-environment jsdom
/** Saved form. Values stay on the page until a response is fully saved. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { makeTranslate, SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import type { SpaceViewOwnerProps } from '@moonweaveai/dsh-client-ui-space/client'
import { apply, inject } from '../src/client/index.ts'
import { FormView, type FormInjected } from '../src/form/FormView.tsx'
import { en, zh } from '../src/form/locales.ts'
import type { FormClientResult, FormSubmitRequest } from '../src/form/types.ts'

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
    expect(screen.getByRole('status').textContent).toBe(en['form.invalid'])
    expect(screen.queryByRole('form')).toBeNull()
    cleanup()
    draw({ fields: [] }, vi.fn(), zh)
    expect(screen.getByRole('status').textContent).toBe(zh['form.invalid'])
  })

  it('renders policies, unavailable fields, and property names as text', () => {
    const { container } = draw(view.config, vi.fn())
    const form = screen.getByRole('form', { name: 'Form' })
    if (!(form instanceof HTMLFormElement)) throw new Error('form')
    expect(form.noValidate).toBe(true)
    expect(screen.getByText(en['form.policy.members'])).toBeTruthy()
    expect(screen.queryByText(en['form.publicLinkNote'])).toBeNull()
    expect(screen.getByText('2 fields are unavailable.')).toBeTruthy()
    expect(screen.getByText('2 automations run after a response is saved.')).toBeTruthy()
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
    expect(screen.getByText('0 automations run after a response is saved.')).toBeTruthy()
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

  it('keeps the attempt when saving does not finish and starts a new one after a conflict', async () => {
    const submit = vi.fn(async (body: FormSubmitRequest): Promise<FormClientResult> => {
      if (body.title === 'Conflict') return { ok: false, code: 'form/conflict' }
      return { ok: false, code: 'form/forbidden' }
    })
    draw(null, submit)
    await typeTitle('Keep me')
    fireEvent.submit(screen.getByRole('form'))
    await screen.findByText(en['form.forbidden'])
    fireEvent.submit(screen.getByRole('form'))
    await screen.findByText(en['form.forbidden'])
    expect(submit.mock.calls[0]?.[0].requestId).toBe(submit.mock.calls[1]?.[0].requestId)
    expect(field('Title').value).toBe('Keep me')
    await typeTitle('Conflict')
    fireEvent.submit(screen.getByRole('form'))
    await screen.findByText(en['form.conflict'])
    expect(field('Title').value).toBe('Conflict')
    fireEvent.submit(screen.getByRole('form'))
    expect(submit.mock.calls[3]?.[0].requestId).not.toBe(submit.mock.calls[2]?.[0].requestId)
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
    [{ ok: true, value: { pageId: 'p', automations: 'ran', unstored: [], aborted: false } }, en['form.saved']],
    [{ ok: true, value: { pageId: 'p', automations: 'withheld', unstored: [], aborted: false } }, en['form.withheld']],
    [{ ok: true, value: { pageId: 'p', automations: 'failed', unstored: [], aborted: false } }, en['form.automationsFailed']],
    [{ ok: true, value: { pageId: 'p', automations: 'ran', unstored: ['note'], aborted: false } }, en['form.partial']],
    [{ ok: true, value: { pageId: 'p', automations: 'ran', unstored: ['note'], aborted: true } }, en['form.cancelled']],
  ])('reports %j as %s and keeps the title unless the save finished', async (result, notice) => {
    const submit = vi.fn(async () => result)
    draw(null, submit)
    await typeTitle('Stay')
    fireEvent.submit(screen.getByRole('form'))
    await screen.findByText(notice)
    const cleared = result.ok && result.value.unstored.length === 0 && !result.value.aborted
      && (result.value.automations === 'none' || result.value.automations === 'ran')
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

  it('submits through remote.form when the user submits and says so when the port is absent', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ 'space.database.view': { kind: 'single', scope: 'root' } })
    const handle = await runtime.mount({ inject: [...inject], apply })
    expect(runtime.ctx.locale.bind('space-form')('form.submit')).toBe(en['form.submit'])
    const slot = runtime.renderSlot('space.database.view', {
      view, properties, rows: [], values: [], onOpen: () => {},
    })
    fireEvent.click(slot.view.getByRole('button', { name: 'Submit' }))
    expect(await slot.view.findByText(en['form.unavailable'])).toBeTruthy()
    const value = { pageId: 'page', automations: 'none' as const, unstored: [], aborted: false }
    runtime.ctx.provide('remote.form', { submit: async () => ({ ok: true, value }) })
    fireEvent.change(slot.view.getByLabelText('Title'), { target: { value: 'From the slot' } })
    fireEvent.click(slot.view.getByRole('button', { name: 'Submit' }))
    expect(await slot.view.findByText(en['form.saved'])).toBeTruthy()
    const title = slot.view.getByLabelText('Title')
    if (!(title instanceof HTMLInputElement)) throw new Error('title')
    expect(title.value).toBe('')
    await handle.dispose()
    expect(runtime.ctx.locale.bind('space-form')('form.submit')).toBe('form.submit')
  })
})
