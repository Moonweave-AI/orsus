// @vitest-environment jsdom
/** The reads behind the agent pages, and the forms' refusal, retry, and lifecycle behaviour. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { PluginCatalog, ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import { AgentConfigEditor, AgentConfigSummary } from '../src/agent/AgentConfigEditor.tsx'
import { AgentCreateDialog, type AgentCreateDialogProps } from '../src/agent/AgentCreateDialog.tsx'
import { AgentDrafts } from '../src/agent/drafts.ts'
import { useChoices } from '../src/agent/use-choices.ts'
import { useRead } from '../src/agent/use-read.ts'
import type { AgentValues } from '../src/agent/values.ts'
import { en } from '../src/client/locales.ts'
import { loadModels as readModels } from '../src/client/models.ts'
import type { ModelChoices } from '../src/client/port.ts'
import { ResidentProfile, type ResidentProfileProps } from '../src/profile/ResidentProfile.tsx'
import { CATALOG, CONFIG, conflict, fail, loadModels, MODELS, ok, port, profile, resolveText, RESIDENT, rolePort } from './support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed })
  return { promise, resolve, reject }
}

const forbidden = () => fail(new RemoteError('resident-profile/forbidden', 'no', { reason: 'no' }))
const internal = () => fail(new RemoteError('gateway/internal', 'boom', {}))

function profileProps(props: Partial<ResidentProfileProps> = {}): ResidentProfileProps {
  return { residentId: RESIDENT, port: port(), drafts: new AgentDrafts(), loadModels, resolveText, t, ...props }
}

function openProfile(props: Partial<ResidentProfileProps> = {}) {
  const all = profileProps(props)
  return { all, view: render(<ResidentProfile {...all} />) }
}

function viewing(patch: Partial<ResidentProfileView>) {
  return port({ getProfile: () => Promise.resolve(ok(profile(patch))) })
}

/** A readable profile whose stored configuration is absent. */
function viewingWithoutConfig(patch: Partial<ResidentProfileView>) {
  const { config: _config, ...bare } = profile(patch)
  return port({ getProfile: () => Promise.resolve(ok(bare)) })
}

async function openMenu() {
  fireEvent.click(await screen.findByRole('button', { name: en['profile.actions'] }))
}

describe('cancellable reads', () => {
  it('keeps the shown value after a failed reread unless the refusal withdraws it', async () => {
    const answers: (() => Promise<RemoteResult<string>>)[] = [
      () => Promise.resolve(ok('first')),
      () => Promise.resolve(internal()),
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve(forbidden()),
    ]
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const read = () => answers.shift()!()
    const { result } = renderHook(() => useRead(read, undefined))
    await waitFor(() => { expect(result.current.value).toBe('first') })
    act(() => { result.current.reload() })
    await waitFor(() => { expect(result.current.failure?.key).toBe('error.unmapped') })
    expect(result.current.value).toBe('first')
    act(() => { result.current.reload() })
    await waitFor(() => { expect(result.current.failure?.key).toBe('error.transport') })
    expect(result.current.value).toBe('first')
    act(() => { result.current.reload() })
    await waitFor(() => { expect(result.current.failure?.key).toBe('error.forbidden') })
    expect(result.current.value).toBeUndefined()
    logged.mockRestore()
  })

  it('starts nothing under an ended access signal and drops answers that arrive after it ends', async () => {
    const ended = new AbortController()
    ended.abort()
    const idle = vi.fn(() => Promise.resolve(ok('never')))
    const first = renderHook(() => useRead(idle, ended.signal))
    expect(idle).not.toHaveBeenCalled()
    expect(first.result.current.loading).toBe(true)

    const answer = deferred<RemoteResult<string>>()
    const failing = deferred<RemoteResult<string>>()
    const access = new AbortController()
    const reads = [() => answer.promise, () => failing.promise]
    const signals: AbortSignal[] = []
    const hooks = reads.map((read) => {
      const bound = (signal: AbortSignal) => { signals.push(signal); return read() }
      return renderHook(() => useRead(bound, access.signal))
    })
    access.abort()
    await act(async () => {
      answer.resolve(ok('late'))
      failing.reject(new Error('late'))
      await Promise.allSettled([answer.promise, failing.promise])
    })
    expect(signals.every(signal => signal.aborted)).toBe(true)
    for (const hook of hooks) {
      expect(hook.result.current.value).toBeUndefined()
      expect(hook.result.current.failure).toBeUndefined()
    }
  })

  it('reads the models and the plugin catalog apart, retries the models, and drops late answers', async () => {
    let attempts = 0
    const models = () => ++attempts === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(MODELS)
    const scripted = port()
    const { result } = renderHook(() => useChoices(scripted, models, undefined))
    await waitFor(() => { expect(result.current.models.failed).toBe(true) })
    await waitFor(() => { expect(result.current.catalog.value).toEqual(CATALOG) })
    act(() => { result.current.models.retry() })
    await waitFor(() => { expect(result.current.models.value).toEqual(MODELS) })

    const late = deferred<ModelChoices>()
    const lateFailure = deferred<ModelChoices>()
    const hooks = [late, lateFailure].map((gate) => {
      const load = () => gate.promise
      return renderHook(() => useChoices(undefined as typeof scripted | undefined, load, undefined))
    })
    expect(hooks[0]!.result.current.models.value).toBeUndefined()
    const enabled = [late, lateFailure].map((gate) => {
      const load = () => gate.promise
      return renderHook(() => useChoices(scripted, load, undefined))
    })
    for (const hook of enabled) hook.unmount()
    await act(async () => {
      late.resolve(MODELS)
      lateFailure.reject(new Error('late'))
      await Promise.allSettled([late.promise, lateFailure.promise])
    })
    for (const hook of enabled) expect(hook.result.current.models).not.toHaveProperty('failed', true)
  })
})

describe('Host model catalog', () => {
  it('fails when the catalog is absent or refuses, and joins provider and model names otherwise', async () => {
    await expect(readModels(new Context())).rejects.toThrow('not mounted')
    const refused = new Context()
    const error = new RemoteError('gateway/internal', 'boom', {})
    refused.provide('remote.session', { modelCatalog: () => Promise.resolve(fail(error)) } as never)
    await expect(readModels(refused)).rejects.toBe(error)
  })
})

describe('configuration editor', () => {
  function editor(patch: Partial<Parameters<typeof AgentConfigEditor>[0]> = {}) {
    const onChange = vi.fn<(next: AgentValues) => void>()
    render(<AgentConfigEditor value={{ model: 'provider/gone', systemPrompt: '', pluginPermissions: { files: 'ask' } }}
      held={{}} onChange={onChange} models={{ value: MODELS, retry: vi.fn() }} catalog={{ value: CATALOG, retry: vi.fn() }}
      agentName="  " resolveText={resolveText} t={t} {...patch} />)
    return onChange
  }

  it('marks an unlisted model, switches it, writes the prompt template, and unchecks a plugin', () => {
    const onChange = editor()
    expect(screen.getByRole('option', { name: en['config.modelUnlisted'].replace('{model}', 'provider/gone') })).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'provider/other' } })
    expect(onChange.mock.lastCall?.[0]).toMatchObject({ model: 'provider/other' })
    fireEvent.click(screen.getByRole('button', { name: en['config.usePromptTemplate'] }))
    expect(onChange.mock.lastCall?.[0].systemPrompt)
      .toBe(en['config.promptTemplate'].replace('{name}', en['config.unnamed']))
    fireEvent.click(screen.getByRole('checkbox', { name: 'files' }))
    expect(onChange.mock.lastCall?.[0].pluginPermissions).toEqual({})
  })

  it('shows the bare route while models load and names the agent in the template', () => {
    const onChange = editor({ models: { retry: vi.fn() }, agentName: 'Scout' })
    expect(screen.getByRole('option', { name: 'provider/gone' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['config.usePromptTemplate'] }))
    expect(onChange.mock.lastCall?.[0].systemPrompt).toContain('Scout')
  })

  it('retries a failed list and says a Host offers no plugins', () => {
    const retryModels = vi.fn()
    editor({
      value: { model: '', systemPrompt: 'x', pluginPermissions: {} },
      models: { failed: true, retry: retryModels },
      catalog: { value: { presetId: 'default', plugins: [], unavailable: [], presets: [] }, retry: vi.fn() },
    })
    expect(screen.getByRole('alert').textContent).toContain(en['config.modelsFailed'])
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: en['profile.retry'] }))
    expect(retryModels).toHaveBeenCalledOnce()
    expect(screen.getByText(en['plugins.none'])).toBeTruthy()
  })

  it('summarizes an empty prompt, no plugins, and sorted grants', () => {
    const view = render(<AgentConfigSummary value={{ model: 'm', systemPrompt: '', pluginPermissions: {} }}
      models={undefined} catalog={undefined} resolveText={resolveText} t={t} />)
    expect(screen.getByText(en['config.emptyPrompt'])).toBeTruthy()
    expect(screen.getByText(en['plugins.nothingSelected'])).toBeTruthy()
    view.rerender(<AgentConfigSummary value={{ model: 'm', systemPrompt: 'p', pluginPermissions: { zed: 'read', alpha: 'ask' } }}
      models={undefined} catalog={undefined} resolveText={resolveText} t={t} />)
    expect(screen.getAllByRole('listitem').map(item => item.textContent))
      .toEqual([`alpha · ${en['permission.ask']}`, `zed · ${en['permission.read']}`])
  })
})

describe('creation dialog', () => {
  function creator(props: Partial<AgentCreateDialogProps> = {}) {
    const all: AgentCreateDialogProps = {
      port: port(), drafts: new AgentDrafts(), loadModels, resolveText, showAgent: vi.fn(), onClose: vi.fn(), t, ...props,
    }
    return { all, view: render(<AgentCreateDialog {...all} />) }
  }
  const name = () => screen.findByRole('textbox', { name: en['create.name'] })
  const next = () => { fireEvent.click(screen.getByRole('button', { name: en['create.next'] })) }
  const submit = () => screen.getByRole('button', { name: en['create.submit'] })
  /** Fill the name, accept the preferred model, and reach the last step. */
  async function reachLastStep() {
    fireEvent.change(await name(), { target: { value: 'Scout' } })
    next()
    await screen.findByDisplayValue('Provider · Model A')
    next()
    await screen.findByRole('group', { name: en['plugins.preset.label'] })
  }

  it('offers a retry when the roster cannot be read', async () => {
    const scripted = port()
    scripted.listRoster.mockResolvedValueOnce(forbidden())
    creator({ port: scripted })
    expect(await screen.findByText(en['error.forbidden'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['profile.retry'] }))
    expect(await name()).toBeTruthy()
    expect(scripted.listRoster).toHaveBeenCalledTimes(2)
  })

  it('tells a non-owner that only the owner can create agents', async () => {
    const scripted = port()
    scripted.listRoster.mockResolvedValueOnce(ok({ humans: [], agents: [], canManage: false }))
    creator({ port: scripted })
    expect(await screen.findByText(en['create.ownerOnly'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['create.next'] })).toBeNull()
  })

  it('walks three steps, blocking each until its required field is set, and goes back', async () => {
    const drafts = new AgentDrafts()
    creator({ drafts, roles: rolePort(), loadModels: () => Promise.resolve({ default: 'none', options: MODELS.options }) })
    await name()
    expect(screen.getByRole('button', { name: en['create.next'] })).toHaveProperty('disabled', true)
    expect(screen.getByText(en['create.needsName'])).toBeTruthy()
    await screen.findByRole('option', { name: 'Growth · Analyst' })
    fireEvent.change(screen.getByRole('combobox', { name: en['create.role'] }), { target: { value: 'role-free' } })
    expect(drafts.creation.getSnapshot().roleId).toBe('role-free')
    fireEvent.change(await name(), { target: { value: 'Scout' } })
    next()
    expect(screen.getByText(en['create.needsModel'])).toBeTruthy()
    expect(screen.getByRole('button', { name: en['create.next'] })).toHaveProperty('disabled', true)
    await screen.findByRole('option', { name: 'Provider · Model B' })
    fireEvent.change(screen.getByRole('combobox', { name: en['config.model'] }), { target: { value: 'provider/other' } })
    expect(drafts.creation.getSnapshot().values.model).toBe('provider/other')
    next()
    expect(await screen.findByRole('group', { name: en['plugins.preset.label'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['create.submit'] })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: en['create.back'] }))
    expect(screen.getByRole('combobox', { name: en['config.model'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['create.back'] }))
    expect(await name()).toHaveProperty('value', 'Scout')
  })

  it('sets a plugin level with the dial and with presets, never above the preset or the plugin', async () => {
    const drafts = new AgentDrafts()
    creator({ drafts })
    await reachLastStep()
    const files = CATALOG.plugins[0]!
    fireEvent.click(await screen.findByRole('checkbox', { name: files.label }))
    const dial = screen.getByRole('radiogroup', { name: en['plugins.permissionFor'].replace('{plugin}', files.label) })
    expect(drafts.creation.getSnapshot().values.pluginPermissions[files.id]).toBe('ask')
    fireEvent.click(within(dial).getByRole('radio', { name: en['permission.read'] }))
    expect(drafts.creation.getSnapshot().values.pluginPermissions[files.id]).toBe('read')
    fireEvent.click(screen.getByRole('button', { name: en['plugins.preset.balanced'] }))
    expect(drafts.creation.getSnapshot().values.pluginPermissions[files.id]).toBe('ask')
    fireEvent.keyDown(within(dial).getByRole('radio', { name: en['permission.ask'] }), { key: 'ArrowLeft' })
    expect(drafts.creation.getSnapshot().values.pluginPermissions[files.id]).toBe('read')
    expect(screen.getByRole('button', { name: en['plugins.preset.careful'] }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: en['plugins.preset.handsOff'] }))
    const level = drafts.creation.getSnapshot().values.pluginPermissions[files.id]
    expect(files.permissions).toContain(level)
  })

  it('keeps a preselected role listed when the chart fails, and rereads it on retry', async () => {
    const roles = rolePort()
    roles.getChart.mockResolvedValueOnce(forbidden())
    const drafts = new AgentDrafts()
    drafts.prepare('role-free')
    creator({ drafts, roles })
    expect(await screen.findByText(en['roles.loadFailed'])).toBeTruthy()
    expect(screen.getByRole('option', { name: en['create.selectedRole'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['profile.retry'] }))
    expect(await screen.findByRole('option', { name: 'Growth · Analyst' })).toBeTruthy()
  })

  it('locks an unconfirmed creation, opens its stored agent, retries it, and starts over', async () => {
    const answer = deferred<Awaited<ReturnType<ReturnType<typeof port>['createAgent']>>>()
    const scripted = port({ createAgent: () => answer.promise })
    const showAgent = vi.fn()
    const drafts = new AgentDrafts()
    creator({ port: scripted, drafts, showAgent })
    await reachLastStep()
    fireEvent.click(submit())
    expect(await screen.findByRole('button', { name: en['create.creating'] })).toHaveProperty('disabled', true)
    expect(screen.queryByText(en['create.pending'])).toBeNull()
    await act(async () => {
      answer.resolve(fail(new RemoteError('resident-profile/role-unavailable', 'taken',
        { roleId: 'r', reason: 'occupied', residentId: 'res-7' })))
      await answer.promise
    })
    expect(screen.getByText(en['error.role.occupied.stored'])).toBeTruthy()
    expect(screen.getByText(en['create.pending'])).toBeTruthy()
    expect(screen.getByRole('button', { name: en['create.retry'] })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: en['create.openStored'] }))
    expect(showAgent).toHaveBeenCalledExactlyOnceWith('res-7')
    fireEvent.click(screen.getByRole('button', { name: en['create.startOver'] }))
    fireEvent.click(screen.getByRole('button', { name: en['create.back'] }))
    fireEvent.click(screen.getByRole('button', { name: en['create.back'] }))
    expect(await name()).toHaveProperty('disabled', false)
  })

  it('reopens an unconfirmed creation on its last step', async () => {
    const drafts = new AgentDrafts()
    const scripted = port({ createAgent: () => Promise.reject(new Error('offline')) })
    const first = creator({ port: scripted, drafts })
    await reachLastStep()
    fireEvent.click(submit())
    expect(await screen.findByText(en['error.transport'])).toBeTruthy()
    first.view.unmount()
    creator({ port: scripted, drafts })
    expect(await screen.findByRole('button', { name: en['create.retry'] })).toBeTruthy()
  })

  it('shows the created agent and does not navigate when the dialog closed first', async () => {
    const showAgent = vi.fn()
    creator({ showAgent })
    await reachLastStep()
    fireEvent.click(submit())
    await waitFor(() => { expect(showAgent).toHaveBeenCalledOnce() })
    cleanup()
    const answer = deferred<Awaited<ReturnType<ReturnType<typeof port>['createAgent']>>>()
    const later = vi.fn()
    const { view } = creator({ port: port({ createAgent: () => answer.promise }), showAgent: later })
    await reachLastStep()
    fireEvent.click(submit())
    view.unmount()
    await act(async () => {
      answer.resolve(ok({ residentId: 'res-new', personaPageId: 'p', revision: 1 }))
      await answer.promise
    })
    expect(later).not.toHaveBeenCalled()
  })
})

describe('agent profile states', () => {
  it('shows loading, then a retryable failure, then the profile', async () => {
    const scripted = port()
    scripted.getProfile.mockResolvedValueOnce(forbidden())
    openProfile({ port: scripted })
    expect(screen.getByText(en['profile.loading'])).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: en['profile.retry'] }))
    expect(await screen.findByRole('article')).toBeTruthy()
  })

  it('keeps the read profile with a failed reread beside it', async () => {
    const scripted = port()
    const drafts = new AgentDrafts()
    openProfile({ port: scripted, drafts })
    await screen.findByRole('article')
    scripted.getProfile.mockRejectedValueOnce(new Error('offline'))
    act(() => { drafts.changed() })
    expect(await screen.findByText(en['error.transport'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['profile.retry'] }))
    await waitFor(() => { expect(screen.queryByText(en['error.transport'])).toBeNull() })
  })

  it('names the agent upward, goes back, and shows it in the organization chart', async () => {
    const goBack = vi.fn()
    const showInOrganization = vi.fn()
    const onName = vi.fn()
    openProfile({ goBack, showInOrganization, onName, extraActions: <span>extra</span> })
    fireEvent.click(await screen.findByRole('button', { name: en['profile.organization'] }))
    expect(goBack).toHaveBeenCalledOnce()
    expect(onName).toHaveBeenCalledWith('Analyst')
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: en['profile.inOrganization'] }))
    expect(showInOrganization).toHaveBeenCalledOnce()
    await openMenu()
    await openMenu()
    await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })
    await openMenu()
    fireEvent.keyDown(screen.getAllByRole('menuitem')[0]!, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })
  })

  it('cancels the archive confirmation without calling the Host', async () => {
    const scripted = port()
    openProfile({ port: scripted })
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: en['archive.action'] }))
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en['archive.cancel'] }).at(-1)!)
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: en['archive.action'] }))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(scripted.archiveAgent).not.toHaveBeenCalled()
  })

  it('starts the main session when none is open, runs one command at a time, and reports refusals', async () => {
    const answer = deferred<RemoteResult<{ sessionId: string }>>()
    const scripted = port({
      getProfile: () => Promise.resolve(ok(profile({ threads: [] }))),
      openThread: () => answer.promise,
    })
    const openSession = vi.fn()
    openProfile({ port: scripted, workspaceSession: openSession })
    const start = await screen.findByRole('button', { name: en['profile.openSession'] })
    // Two clicks before React redraws the disabled button still open one thread.
    act(() => { start.click(); start.click() })
    expect(screen.getByRole('button', { name: en['sessions.opening'] })).toHaveProperty('disabled', true)
    await act(async () => { answer.resolve(ok({ sessionId: 'sess-9' })); await answer.promise })
    expect(openSession).toHaveBeenCalledExactlyOnceWith('sess-9')
    expect(scripted.openThread).toHaveBeenCalledOnce()
    scripted.openThread.mockResolvedValueOnce(forbidden())
    fireEvent.click(screen.getByRole('button', { name: en['profile.openSession'] }))
    expect(await screen.findByText(en['error.forbidden'])).toBeTruthy()
    scripted.openThread.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: en['profile.openSession'] }))
    expect(await screen.findByText(en['error.transport'])).toBeTruthy()
  })

  it.each([
    ['answer', (gate: ReturnType<typeof deferred<RemoteResult<{ sessionId: string }>>>) => { gate.resolve(ok({ sessionId: 's' })) }],
    ['failure', (gate: ReturnType<typeof deferred<RemoteResult<{ sessionId: string }>>>) => { gate.reject(new Error('late')) }],
  ])('ignores a late %s after the page closed', async (_label, settle) => {
    const answer = deferred<RemoteResult<{ sessionId: string }>>()
    const openSession = vi.fn()
    const { view } = openProfile({
      port: port({ getProfile: () => Promise.resolve(ok(profile({ threads: [] }))), openThread: () => answer.promise }),
      openSession,
    })
    fireEvent.click(await screen.findByRole('button', { name: en['profile.openSession'] }))
    view.unmount()
    await act(async () => { settle(answer); await Promise.allSettled([answer.promise]) })
    expect(openSession).not.toHaveBeenCalled()
  })

  it('pauses and resumes, and warns when admission stays paused after a resume', async () => {
    const scripted = viewing({ canSetPaused: true })
    const { all } = openProfile({ port: scripted })
    fireEvent.click(await screen.findByRole('button', { name: en['profile.pause'] }))
    await waitFor(() => { expect(scripted.setPaused.mock.calls[0]?.[0]).toEqual({ residentId: RESIDENT, paused: true }) })
    scripted.getProfile.mockResolvedValue(ok(profile({ canSetPaused: true, paused: true })))
    act(() => { all.drafts.changed() })
    expect(await screen.findByText(en['profile.paused'])).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: en['profile.resume'] }))
    expect(await screen.findByText(en['error.pauseStillActive'])).toBeTruthy()
    expect(scripted.setPaused.mock.lastCall?.[0]).toEqual({ residentId: RESIDENT, paused: false })
  })

  it('finishes an unfinished archive and an unfinished restore', async () => {
    const archiving = viewing({ status: 'archiving', roles: [] })
    openProfile({ port: archiving })
    fireEvent.click(await screen.findByRole('button', { name: en['archive.finish'] }))
    await waitFor(() => { expect(archiving.archiveAgent.mock.calls[0]?.[0]).toEqual({ residentId: RESIDENT }) })
    cleanup()
    const restoring = viewing({ status: 'restoring' })
    openProfile({ port: restoring })
    fireEvent.click(await screen.findByRole('button', { name: en['restore.finish'] }))
    await waitFor(() => { expect(restoring.restoreAgent).toHaveBeenCalledOnce() })
  })

  it('says an agent without a stored configuration has none, to a reader and to its manager', async () => {
    openProfile({ port: viewingWithoutConfig({ canManage: false }) })
    expect(await screen.findByText(en['config.none'])).toBeTruthy()
    cleanup()
    openProfile({ port: viewingWithoutConfig({ status: 'creating' }) })
    expect(await screen.findByText(en['config.incomplete'])).toBeTruthy()
    expect(screen.getByText(en['config.lockedByStatus'])).toBeTruthy()
  })

  it('lets a manager open the permissions of an agent without a stored configuration', async () => {
    openProfile({ port: viewingWithoutConfig({}) })
    fireEvent.click(await screen.findByRole('button', { name: en['config.configure'] }))
    fireEvent.click(await screen.findByRole('tab', { name: en['config.section.permissions'] }))
    expect(await screen.findByRole('checkbox', { name: 'search' })).toBeTruthy()
  })

  it('discards a conflicted or an unsaved draft and shows a refused save', async () => {
    const scripted = port({ updateAgent: () => Promise.resolve(conflict()) })
    openProfile({ port: scripted })
    const type = async (value: string) => {
      fireEvent.change(await screen.findByRole('textbox', { name: en['config.prompt'] }), { target: { value } })
    }
    fireEvent.click(await screen.findByRole('button', { name: en['config.configure'] }))
    await screen.findByDisplayValue(CONFIG.systemPrompt)
    await type('Mine')
    fireEvent.click(screen.getByRole('button', { name: en['config.discard'] }))
    expect(await screen.findByDisplayValue(CONFIG.systemPrompt)).toBeTruthy()
    await type('Mine')
    fireEvent.click(screen.getByRole('button', { name: en['config.save'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['conflict.discard'] }))
    expect(await screen.findByDisplayValue(CONFIG.systemPrompt)).toBeTruthy()
    scripted.updateAgent.mockResolvedValueOnce(forbidden())
    await type('Again')
    fireEvent.click(screen.getByRole('button', { name: en['config.save'] }))
    expect(await screen.findByText(en['error.forbidden'])).toBeTruthy()
  })

  it('draws no editor for a manager until the draft owner holds the stored configuration', async () => {
    const drafts = new AgentDrafts()
    vi.spyOn(drafts, 'adopt').mockImplementation(() => {})
    openProfile({ drafts })
    await screen.findByRole('article')
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})

describe('roles and work sessions', () => {
  const held = { roles: [{ roleId: 'role-held', role: 'Lead', circleId: 'c', circle: 'Growth' }] }

  async function openRoles(props: Partial<ResidentProfileProps>) {
    const opened = openProfile(props)
    fireEvent.click(await screen.findByRole('tab', { name: en['tab.roles'] }))
    return opened
  }

  async function pickFreeRole() {
    const select = await screen.findByRole('combobox', { name: en['roles.assignLabel'] })
    await within(select).findByRole('option', { name: 'Growth · Analyst' })
    fireEvent.change(select, { target: { value: 'role-free' } })
    return screen.getByRole('button', { name: en['roles.assign'] })
  }

  it('lists a reader the visible roles and sessions as text', async () => {
    await openRoles({ port: viewing({ canManage: false, threads: [] }) })
    expect(screen.getByText(en['sessions.empty'])).toBeTruthy()
    expect(screen.getByRole('tabpanel').textContent).toContain(en['roles.noneVisible'])
    expect(screen.queryByRole('combobox')).toBeNull()
    cleanup()
    await openRoles({})
    expect(screen.getByText(en['roles.none'])).toBeTruthy()
    expect(screen.getByText('main').closest('button')).toBeNull()
  })

  it('opens a listed session and starts the main one', async () => {
    const openSession = vi.fn()
    await openRoles({ openSession })
    fireEvent.click(screen.getByRole('button', { name: 'main' }))
    expect(openSession).toHaveBeenLastCalledWith('sess-1')
    fireEvent.click(screen.getByRole('button', { name: en['sessions.start'] }))
    expect(openSession).toHaveBeenCalledTimes(2)
  })

  it('offers a chart retry and says when no role is vacant', async () => {
    const roles = rolePort()
    roles.getChart.mockResolvedValueOnce(forbidden())
    roles.getChart.mockResolvedValue(ok({ circles: [] }))
    await openRoles({ roles })
    expect(await screen.findByText(en['roles.loadFailed'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['profile.retry'] }))
    expect(await screen.findByRole('option', { name: en['roles.noVacancy'] })).toBeTruthy()
  })

  it('assigns only a role that is still vacant when written, and reports refusals', async () => {
    const roles = rolePort()
    await openRoles({ roles, port: viewing(held) })
    const assign = await pickFreeRole()
    roles.getChart.mockResolvedValueOnce(ok({ circles: [] }))
    fireEvent.click(assign)
    expect(await screen.findByText(en['error.role.occupied'])).toBeTruthy()
    expect(roles.assign).not.toHaveBeenCalled()
    roles.getChart.mockResolvedValueOnce(forbidden())
    fireEvent.click(await pickFreeRole())
    expect(await screen.findByText(en['error.forbidden'])).toBeTruthy()
    roles.endAssignment.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(await screen.findByRole('button', { name: 'Unbind role Lead' }))
    expect(await screen.findByText(en['error.transport'])).toBeTruthy()
    expect(roles.assign).not.toHaveBeenCalled()
  })

  it('runs one role change at a time', async () => {
    const roles = rolePort()
    const answer = deferred<RemoteResult<unknown>>()
    roles.endAssignment.mockImplementation(() => answer.promise)
    await openRoles({ roles, port: viewing(held) })
    const unbind = await screen.findByRole('button', { name: 'Unbind role Lead' })
    act(() => { unbind.click(); unbind.click() })
    await act(async () => { answer.resolve(ok({})); await answer.promise })
    expect(roles.endAssignment).toHaveBeenCalledOnce()
  })
})

describe('plugin catalog failure', () => {
  it('leaves the model list usable', async () => {
    const catalog: PluginCatalog = CATALOG
    const scripted = port()
    scripted.pluginCatalog.mockResolvedValueOnce(forbidden())
    openProfile({ port: scripted })
    fireEvent.click(await screen.findByRole('button', { name: en['config.configure'] }))
    expect(await screen.findByRole('option', { name: 'Provider · Model A' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en['config.section.permissions'] }))
    expect(await screen.findByText(en['plugins.failed'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['profile.retry'] }))
    expect(await screen.findByRole('checkbox', { name: catalog.plugins[0]!.label })).toBeTruthy()
  })
})
