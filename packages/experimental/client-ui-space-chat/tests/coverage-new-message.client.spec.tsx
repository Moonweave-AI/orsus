// @vitest-environment jsdom
/** NewMessage rendered directly: direct and group submission, limits, lead choice, and in-flight teardown. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { NewMessage } from '../src/chat/NewMessage.tsx'
import { en } from '../src/chat/locales.ts'
import { ANALYST, BUILDER, channel, internal, list, ok, port } from './support.client.ts'

afterEach(cleanup)

const PAT = { kind: 'human' as const, id: 'principal-pat', name: 'Pat' }
const QUINN = { kind: 'human' as const, id: 'principal-quinn', name: 'Quinn' }

function mountNew(scripted: ReturnType<typeof port>, options: { maxGroupRecipients?: number } = {}) {
  const callbacks = { onClose: vi.fn(), onCreated: vi.fn(), onOpenDirect: vi.fn() }
  const rendered = render(<NewMessage
    list={list({ candidates: [ANALYST, BUILDER, PAT, QUINN], maxGroupRecipients: options.maxGroupRecipients ?? 6 })}
    port={scripted} t={makeTranslate(en)} {...callbacks} />)
  return { ...callbacks, ...rendered }
}

const sheet = (): HTMLElement => screen.getByRole('dialog', { name: en['new.title'] })
const pick = (name: string): void => {
  fireEvent.click(within(sheet()).getByRole('button', { name: new RegExp(`^${name}`) }))
}
const fillGroup = (): void => {
  fireEvent.change(within(sheet()).getByLabelText(en['new.outcome'], { exact: false }), { target: { value: 'Ship' } })
}
const create = (): HTMLElement => within(sheet()).getByRole('button', { name: en['new.createGroup'] })

describe('new message submission', () => {
  it('does nothing when submitted without a recipient and opens a direct message for one', () => {
    const { onOpenDirect } = mountNew(port())
    fireEvent.submit(sheet().querySelector('form') as HTMLFormElement)
    expect(onOpenDirect).not.toHaveBeenCalled()
    pick('Analyst')
    fireEvent.submit(sheet().querySelector('form') as HTMLFormElement)
    expect(onOpenDirect).toHaveBeenCalledWith(ANALYST)
  })

  it('creates a group with the chosen lead and reports the created channel', async () => {
    const created = channel({ id: 'chan-made' })
    const scripted = port({ createGroup: () => Promise.resolve(ok(created)) })
    const { onCreated } = mountNew(scripted)
    pick('Analyst')
    pick('Builder')
    fillGroup()
    fireEvent.change(within(sheet()).getByRole('combobox', { name: en['new.lead'] }), { target: { value: BUILDER.id } })
    fireEvent.click(create())
    await waitFor(() => { expect(onCreated).toHaveBeenCalledWith(created) })
    expect(scripted.createGroup).toHaveBeenCalledWith(expect.objectContaining({ leadId: BUILDER.id, outcome: 'Ship' }), expect.any(AbortSignal))
  })

  it('warns when more recipients than the Host allows are chosen', () => {
    mountNew(port(), { maxGroupRecipients: 2 })
    pick('Analyst')
    pick('Builder')
    pick('Pat')
    expect(within(sheet()).getByText(en['new.tooMany'].replace('{count}', '2'))).toBeTruthy()
    expect((create() as HTMLButtonElement).disabled).toBe(true)
  })

  it('says a group of people has no lead to choose, keeps a typed name, and filters candidates by kind', () => {
    mountNew(port())
    fireEvent.click(within(sheet()).getByRole('tab', { name: en['new.kind.agent'] }))
    expect(within(sheet()).queryByRole('button', { name: /^Pat/ })).toBeNull()
    fireEvent.click(within(sheet()).getByRole('tab', { name: en['new.kind.all'] }))
    pick('Pat')
    pick('Quinn')
    expect(within(sheet()).getByText(en['new.leadNone'])).toBeTruthy()
    const name = within(sheet()).getByLabelText(en['new.name'], { exact: false }) as HTMLInputElement
    expect(name.value).toBe('Pat, Quinn')
    fireEvent.change(name, { target: { value: 'Humans' } })
    expect(name.value).toBe('Humans')
    expect((create() as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(sheet()).getByRole('button', { name: en['new.remove'].replace('{name}', 'Quinn') }))
    expect(within(sheet()).queryByText(en['new.leadNone'])).toBeNull()
  })

  it('reports a failed or thrown creation, and blocks closing while it runs', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof internal>>()
    const answers = [() => pending.promise, () => Promise.reject(new Error('down'))]
    const scripted = port({ createGroup: () => (answers.shift() as () => ReturnType<typeof pending.promise.then>)() as never })
    const { onClose } = mountNew(scripted)
    pick('Analyst')
    pick('Builder')
    fillGroup()
    fireEvent.click(create())
    const closers = within(sheet()).getAllByRole('button', { name: en['action.cancel'] })
    for (const button of closers) fireEvent.click(button)
    expect(onClose).not.toHaveBeenCalled()
    pending.resolve(internal())
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    fireEvent.click(create())
    await waitFor(() => { expect(scripted.createGroup).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect((create() as HTMLButtonElement).disabled).toBe(false) })
    expect(screen.getByRole('alert').textContent).toBe(en['error.generic'])
  })

  it('ignores a result, a failure, and the cleanup of a creation that outlives the sheet', async () => {
    const late = Promise.withResolvers<ReturnType<typeof internal>>()
    const lateFailure = Promise.withResolvers<ReturnType<typeof internal>>()
    const answers = [late, lateFailure]
    const scripted = port({ createGroup: () => answers.shift()?.promise as never })
    const first = mountNew(scripted)
    pick('Analyst')
    pick('Builder')
    fillGroup()
    fireEvent.click(create())
    first.unmount()
    late.resolve(ok(channel()) as never)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(first.onCreated).not.toHaveBeenCalled()
    cleanup()
    const second = mountNew(scripted)
    pick('Analyst')
    pick('Builder')
    fillGroup()
    fireEvent.click(create())
    second.unmount()
    lateFailure.reject(new Error('late'))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(second.onCreated).not.toHaveBeenCalled()
  })
})
