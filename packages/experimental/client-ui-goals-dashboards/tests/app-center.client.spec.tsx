// @vitest-environment jsdom
/** App center card: summary, editor, failed saves, and stale requests. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { AppCenter } from '../src/app-center/AppCenter.tsx'
import { createAppCenterNotices } from '../src/app-center/notices.ts'
import { appCenterGaps } from '../src/app-center/gaps.ts'
import { en, zh } from '../src/app-center/locales.ts'
import type { AppCenterPort } from '../src/app-center/port.ts'
import type { AppCenterView } from '../src/app-center/types.ts'

const notices = createAppCenterNotices()
afterEach(() => { cleanup(); notices.dismiss() })

/** Copy and tone of the notice the card published, in the English dictionary. */
const announced = () => {
  const notice = notices.get()
  return notice === null ? null : { text: t(notice.key), tone: notice.tone }
}

const t = makeTranslate(en)
const limits = { maxServers: 4, maxResidents: 4, maxSyncFields: 4 }

function view(patch: Partial<AppCenterView> = {}): AppCenterView {
  return {
    mcpServers: [], syncFields: [], gaps: appCenterGaps(), limits, writable: true, revision: '2:ab', withheld: false, ...patch,
  }
}

function ok(value: AppCenterView): RemoteResult<AppCenterView> {
  return { ok: true, value }
}

function fail(error: RemoteFailure): RemoteResult<AppCenterView> {
  return { ok: false, error }
}

function port(
  read: AppCenterPort['read'] = async () => ok(view()),
  replace: AppCenterPort['replace'] = async () => ok(view()),
) {
  return { read: vi.fn(read), replace: vi.fn(replace) } satisfies AppCenterPort
}

const pending = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed })
  return { promise, resolve, reject }
}

describe('app center card', () => {
  it('shows the one-liner without calling the Host', () => {
    const scripted = port()
    render(<AppCenter view="summary" port={scripted} notices={notices} t={t} />)
    expect(screen.getByText(en['summary'])).toBeTruthy()
    expect(scripted.read).not.toHaveBeenCalled()
  })

  it('loads the editor, then adds, edits, and saves a server and a field', async () => {
    const scripted = port()
    render(<AppCenter view="page" port={scripted} notices={notices} t={t} />)
    expect(screen.getByRole('status', { name: en['loading'] })).toBeTruthy()
    expect(await screen.findByRole('heading', { level: 2, name: en['title'] })).toBeTruthy()
    expect(screen.getByText(en['emptyServers'])).toBeTruthy()
    expect(screen.getByText(en['emptySync'])).toBeTruthy()
    expect(screen.getByText(en['gap.webhooks'])).toBeTruthy()
    expect(screen.getByText(en['gap.a2a'])).toBeTruthy()
    expect(screen.getByText(en['gap.sources'])).toBeTruthy()
    expect(screen.getByText(en['gap.connectors'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['addServer'] }))
    fireEvent.click(screen.getByRole('button', { name: en['addSync'] }))
    fireEvent.click(screen.getByRole('button', { name: en['addSync'] }))
    fireEvent.change(screen.getAllByLabelText(en['tool'])[0]!, { target: { value: 'linear' } })
    const removes = screen.getAllByRole('button', { name: en['remove'] })
    fireEvent.click(removes[removes.length - 1]!)
    fireEvent.change(screen.getByLabelText(en['serverName']), { target: { value: 'bad name' } })
    fireEvent.click(screen.getByRole('button', { name: en['save'] }))
    expect(announced()).toEqual({ text: en['issue.server-name'], tone: 'failure' })
    expect(scripted.replace).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(en['serverName']), { target: { value: 'files' } })
    fireEvent.change(screen.getByLabelText(en['actionClass']), { target: { value: 'nope' } })
    fireEvent.change(screen.getByLabelText(en['actionClass']), { target: { value: 'read' } })
    fireEvent.change(screen.getByLabelText(en['residents']), { target: { value: 'ada, beau' } })
    fireEvent.change(screen.getByLabelText(en['tool']), { target: { value: 'linear' } })
    fireEvent.change(screen.getByLabelText(en['field']), { target: { value: 'status' } })
    fireEvent.change(screen.getByLabelText(en['owner']), { target: { value: 'nope' } })
    fireEvent.change(screen.getByLabelText(en['owner']), { target: { value: 'external' } })
    const saved = view({
      mcpServers: [{ serverName: 'files', actionClass: 'read', allowedResidents: ['ada', 'beau'] }],
      syncFields: [{ tool: 'linear', field: 'status', owner: 'external' }],
      revision: '8:cd',
    })
    scripted.replace = vi.fn(async () => ok(saved))
    fireEvent.click(screen.getByRole('button', { name: en['save'] }))
    await vi.waitFor(() => { expect(announced()).toEqual({ text: en['saved'], tone: 'success' }) })
    expect(scripted.replace).toHaveBeenCalledWith({
      expectedRevision: '2:ab',
      mcpServers: [{ serverName: 'files', actionClass: 'read', allowedResidents: ['ada', 'beau'] }],
      syncFields: [{ tool: 'linear', field: 'status', owner: 'external' }],
    }, expect.any(AbortSignal))
  })

  it('keeps the draft when a save is refused or rejected', async () => {
    const scripted = port(async () => ok(view({
      mcpServers: [
        { serverName: 'files', actionClass: 'read', allowedResidents: [] },
        { serverName: 'search', actionClass: 'task', allowedResidents: [] },
      ],
    })))
    render(<AppCenter view="page" port={scripted} notices={notices} t={t} />)
    await screen.findByDisplayValue('files')
    const names = screen.getAllByLabelText(en['serverName'])
    fireEvent.change(names[0]!, { target: { value: 'renamed' } })
    expect(screen.getByDisplayValue('search')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en['remove'] })[0]!)
    expect(screen.queryByDisplayValue('renamed')).toBeNull()
    fireEvent.change(screen.getByLabelText(en['serverName']), { target: { value: 'kept' } })
    scripted.replace = vi.fn(async () => fail(new RemoteError('app-center/conflict', 'x', { expected: '1', actual: '2' })))
    fireEvent.click(screen.getByRole('button', { name: en['save'] }))
    await vi.waitFor(() => { expect(announced()).toEqual({ text: en['error.conflict'], tone: 'failure' }) })
    expect(screen.getByDisplayValue('kept')).toBeTruthy()
    notices.dismiss()
    scripted.replace = vi.fn(async () => { throw new Error('down') })
    fireEvent.click(screen.getByRole('button', { name: en['save'] }))
    await vi.waitFor(() => { expect(announced()).toEqual({ text: en['error.generic'], tone: 'failure' }) })
    expect(screen.getByDisplayValue('kept')).toBeTruthy()
  })

  it('shows a read-only withheld document and hides an empty gap list', async () => {
    render(<AppCenter view="page" port={port(async () => ok(view({ writable: false, withheld: true, gaps: [] })))} notices={notices} t={t} />)
    expect(await screen.findByText(en['readOnly'])).toBeTruthy()
    expect(screen.getByText(en['withheld'])).toBeTruthy()
    expect(screen.queryByText(en['gapsHeading'])).toBeNull()
    expect(screen.getByRole('button', { name: en['save'] })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: en['addServer'] })).toHaveProperty('disabled', true)
  })

  it.each([
    [new RemoteError('app-center/unauthenticated', 'x', { reason: 'missing-invocation' }), 'error.unauthenticated'],
    [new RemoteError('app-center/forbidden', 'x', { reason: 'space-member' }), 'error.forbidden'],
    [new RemoteError('app-center/read-only', 'x', { reason: 'settings-absent' }), 'error.readOnly'],
    [new RemoteError('app-center/invalid', 'x', { reason: 'nope' }), 'error.invalid'],
    [new RemoteError('gateway/internal', 'x', {}), 'error.generic'],
  ] as const)('reports a failed first load (%#)', async (error, key) => {
    const scripted = port(async () => fail(error))
    render(<AppCenter view="page" port={scripted} notices={notices} t={t} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en[key])
    scripted.read = vi.fn(async () => ok(view()))
    fireEvent.click(screen.getByRole('button', { name: en['retry'] }))
    expect(await screen.findByRole('heading', { level: 2, name: en['title'] })).toBeTruthy()
  })

  it('reports a rejected load, and a failed refresh keeps the draft', async () => {
    const rejected = port(async () => { throw new Error('down') })
    const first = render(<AppCenter view="page" port={rejected} notices={notices} t={t} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    first.unmount()
    const scripted = port()
    render(<AppCenter view="page" port={scripted} notices={notices} t={makeTranslate(zh)} />)
    expect((await screen.findByRole('heading', { level: 2, name: zh['title'] })).textContent).toBe(zh['title'])
    scripted.read = vi.fn(async () => fail(new RemoteError('app-center/forbidden', 'x', { reason: 'principal' })))
    fireEvent.click(screen.getByRole('button', { name: zh['refresh'] }))
    await vi.waitFor(() => { expect(notices.get()).toMatchObject({ key: 'error.forbidden', tone: 'failure' }) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: zh['title'] })).toBeTruthy()
  })

  it('ignores a read or save that finishes after the card unmounts', async () => {
    const reading = pending<RemoteResult<AppCenterView>>()
    const first = render(<AppCenter view="page" port={port(() => reading.promise)} notices={notices} t={t} />)
    first.unmount()
    reading.resolve(ok(view()))
    const rejecting = pending<RemoteResult<AppCenterView>>()
    const second = render(<AppCenter view="page" port={port(() => rejecting.promise)} notices={notices} t={t} />)
    second.unmount()
    rejecting.reject(new Error('down'))
    const saving = pending<RemoteResult<AppCenterView>>()
    const third = render(<AppCenter view="page" port={port(async () => ok(view()), () => saving.promise)} notices={notices} t={t} />)
    await screen.findByRole('heading', { level: 2, name: en['title'] })
    fireEvent.click(screen.getByRole('button', { name: en['addServer'] }))
    fireEvent.change(screen.getByLabelText(en['serverName']), { target: { value: 'files' } })
    fireEvent.click(screen.getByRole('button', { name: en['save'] }))
    third.unmount()
    saving.resolve(ok(view()))
    const failing = pending<RemoteResult<AppCenterView>>()
    const fourth = render(<AppCenter view="page" port={port(async () => ok(view()), () => failing.promise)} notices={notices} t={t} />)
    await screen.findByRole('button', { name: en['save'] })
    fireEvent.click(screen.getByRole('button', { name: en['save'] }))
    fourth.unmount()
    failing.reject(new Error('down'))
    await Promise.resolve()
    expect(notices.get()).toBeNull()
  })

  it('keeps rows added next to persisted rows separate when one is edited or removed', async () => {
    const scripted = port(async () => ok(view({
      mcpServers: [
        { serverName: 'files', actionClass: 'read', allowedResidents: [] },
        { serverName: 'search', actionClass: 'task', allowedResidents: [] },
      ],
    })))
    render(<AppCenter view="page" port={scripted} notices={notices} t={t} />)
    await screen.findByDisplayValue('files')
    fireEvent.click(screen.getByRole('button', { name: en['addServer'] }))
    const inputs = screen.getAllByLabelText(en['serverName'])
    expect(inputs).toHaveLength(3)
    fireEvent.change(inputs[2]!, { target: { value: 'added' } })
    expect(screen.getByDisplayValue('files')).toBeTruthy()
    expect(screen.getByDisplayValue('search')).toBeTruthy()
    expect(screen.getAllByDisplayValue('added')).toHaveLength(1)
    fireEvent.click(screen.getAllByRole('button', { name: en['remove'] })[2]!)
    expect(screen.getAllByLabelText(en['serverName'])).toHaveLength(2)
    expect(screen.getByDisplayValue('files')).toBeTruthy()
    expect(screen.getByDisplayValue('search')).toBeTruthy()
  })

  it('holds one save until it settles, including a direct submit while pending', async () => {
    const first = pending<RemoteResult<AppCenterView>>()
    const replace = vi.fn(() => first.promise)
    const scripted = port(async () => ok(view()), replace)
    render(<AppCenter view="page" port={scripted} notices={notices} t={t} />)
    const save = await screen.findByRole('button', { name: en['save'] })
    fireEvent.click(save)
    expect(save).toHaveProperty('disabled', true)
    const form = save.closest('form')
    expect(form).not.toBeNull()
    fireEvent.submit(form!)
    expect(replace).toHaveBeenCalledTimes(1)
    first.resolve(ok(view({ revision: '3:cd' })))
    await vi.waitFor(() => { expect(announced()).toEqual({ text: en['saved'], tone: 'success' }) })
    expect(save).toHaveProperty('disabled', false)
  })

  it('aborts a save from an obsolete port and ignores its late response', async () => {
    const first = pending<RemoteResult<AppCenterView>>()
    const replace = vi.fn((_request, signal?: AbortSignal) => {
      expect(signal?.aborted).toBe(false)
      return first.promise
    })
    const scripted = port(async () => ok(view()), replace)
    const rendered = render(<AppCenter view="page" port={scripted} notices={notices} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['save'] }))
    const current = port(async () => ok(view({ revision: '3:cd' })), async () => ok(view()))
    rendered.rerender(<AppCenter view="page" port={current} notices={notices} t={t} />)
    await vi.waitFor(() => { expect(screen.getByRole('button', { name: en['save'] })).toHaveProperty('disabled', false) })
    expect(replace.mock.calls[0]?.[1]?.aborted).toBe(true)
    first.resolve(ok(view({ mcpServers: [{ serverName: 'stale', actionClass: 'read', allowedResidents: [] }] })))
    await first.promise
    expect(announced()).toBeNull()
    expect(screen.queryByDisplayValue('stale')).toBeNull()
  })
})
