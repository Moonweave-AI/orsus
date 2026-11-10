// @vitest-environment jsdom
/** Resident Agent creation and profile editing through the mounted Space controls and SQLite. */
import { useState, useSyncExternalStore } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Modal } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceInjected } from '../src/client/index.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { MemberRole } from '../src/client/SpaceTeams.tsx'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let label = en[key]
  for (const [name, value] of Object.entries(values ?? {})) label = label.replaceAll(`{${name}}`, String(value))
  return label
}

it('discards an Agent draft and persists the next resident profile and its settings', async () => {
  const host = await api()
  const writes: Promise<boolean>[] = []
  let view: ReturnType<typeof render> | undefined
  try {
    const space = await host.space.createSpace('Field verification')
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    const actions = createSpaceActions(store)
    const tracked: typeof actions = { ...actions, saveAgent: (...args) => {
      const operation = actions.saveAgent(...args)
      writes.push(operation)
      return operation
    } }
    const loadModels: SpaceInjected['loadModels'] = async () => ({
      default: { provider: 'fixture', model: 'review' },
      routableProviders: ['fixture'],
      groups: [{ id: 'fixture', name: 'Fixture Models', models: [
        { id: 'review', name: 'Review Model' },
        { id: 'research', name: 'Research Model' },
      ] }],
      failures: [],
    })
    const loadPermissionPresets: SpaceInjected['loadPermissionPresets'] = async () => {
      const options = [
        { value: 'workspace-write', name: 'Workspace Write' },
        { value: 'read-only', name: 'Audit Access', description: 'Inspect evidence' },
      ]
      return { defaultPreset: 'workspace-write', options, defaultOptions: options }
    }
    const unused = (): never => { throw new Error('The Agent profile unexpectedly requested an unrelated surface') }
    const useStore = () => useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    function CreateDialog() {
      const state = useStore()
      const [open, setOpen] = useState(false)
      const close = () => { setOpen(false) }
      return <>
        <button type="button" onClick={() => { setOpen(true) }}>{en['agent.new']}</button>
        {open ? <Modal open title={en['agent.new']} closeLabel={en['confirm.cancel']} onClose={close}>
          <MemberRole member={null} peers={[]} screen={state} actions={tracked} t={translate}
            loadModels={loadModels} loadPermissionPresets={loadPermissionPresets}
            saveHumanResponsibility={unused} navigate={unused} onCreated={close} onCancel={close} />
        </Modal> : null}
      </>
    }
    const agents = () => host.space.snapshot(space.id).agents
    const openCreation = () => {
      fireEvent.click(screen.getByRole('button', { name: en['agent.new'] }))
      const modal = within(screen.getByRole('dialog', { name: en['agent.new'] }))
      return within(modal.getByRole('region', { name: en['teams.role'] }))
    }
    const chooseModel = async (button: HTMLElement, label: string): Promise<HTMLElement> => {
      fireEvent.click(button)
      return screen.findByRole('menuitemradio', { name: label }, { timeout: 5000 })
    }
    const save = async (change: () => void) => {
      const index = writes.length
      await act(async () => {
        change()
        const operation = writes[index]
        if (operation === undefined) throw new Error('The Agent control did not start a Store save')
        expect(await operation).toBe(true)
      })
    }
    view = render(<CreateDialog />)
    let dialog = openCreation()
    let name = dialog.getByRole('textbox', { name: en['agent.createName'] })
    fireEvent.change(name, { target: { value: 'Discarded draft' } })
    fireEvent.click(await chooseModel(dialog.getByRole('button', { name: en['agent.model'] }), 'Review Model'))
    expect(dialog.getByRole('button', { name: en['create.action'] })).toHaveProperty('disabled', false)
    fireEvent.click(dialog.getByRole('button', { name: en['confirm.cancel'] }))
    expect(screen.queryByRole('dialog', { name: en['agent.new'] })).toBeNull()
    expect(writes).toHaveLength(0)
    expect(agents()).toEqual([])

    dialog = openCreation()
    name = dialog.getByRole('textbox', { name: en['agent.createName'] })
    expect(name).toHaveProperty('value', '')
    const create = dialog.getByRole('button', { name: en['create.action'] })
    fireEvent.change(name, { target: { value: '  ' } })
    fireEvent.click(dialog.getByRole('button', { name: en['agent.model'] }))
    const search = screen.getByRole('textbox', { name: en['agent.searchModels'] })
    fireEvent.change(search, { target: { value: 'missing' } })
    expect(await screen.findByText(en['agent.noModels'], {}, { timeout: 5000 })).toBeDefined()
    fireEvent.change(search, { target: { value: 'Review' } })
    expect(screen.queryByRole('menuitemradio', { name: 'Research Model' })).toBeNull()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Review Model' }, { timeout: 5000 }))
    expect(create).toHaveProperty('disabled', true)
    fireEvent.click(create)
    expect(writes).toHaveLength(0)
    expect(agents()).toEqual([])

    fireEvent.change(name, { target: { value: 'Evidence Reviewer' } })
    fireEvent.change(dialog.getByRole('textbox', { name: en['agent.duty'] }), { target: { value: 'Verify field reports' } })
    fireEvent.change(dialog.getByRole('textbox', { name: en['agent.instructions'] }), { target: { value: 'Check the primary source.' } })
    await save(() => { fireEvent.click(create) })
    expect(screen.queryByRole('dialog', { name: en['agent.new'] })).toBeNull()
    expect(agents()).toMatchObject([{ name: 'Evidence Reviewer', duty: 'Verify field reports', modelId: 'fixture/review',
      instructions: 'Check the primary source.', toolPreset: 'workspace-write', mayOwnTasks: true }])

    let presetsUnavailable = true
    const loadSettingsPresets: SpaceInjected['loadPermissionPresets'] = async () => {
      if (presetsUnavailable) throw new Error('The permission catalog is temporarily unavailable')
      return loadPermissionPresets()
    }
    view.rerender(<SpacePage
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={unused} controlNativeProject={unused} openTeamCollaboration={unused}
      resolveContentReference={unused} loadContentReferences={unused} openGraphDataReference={unused} openContentReference={unused}
      loadDirectories={unused} pickDirectory={unused} loadPermissionPresets={loadSettingsPresets} loadModels={loadModels}
      renderSlot={unused} renderFactorySlot={unused}
      actions={tracked} t={translate} useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useStore())}
      openPage={unused} openSession={unused} startChat={unused} />)
    fireEvent.click(screen.getByRole('tab', { name: en['agent.settings'] }))
    const research = await chooseModel(screen.getByRole('button', { name: en['agent.model'] }), 'Research Model')
    expect(screen.getByRole('menuitemradio', { name: 'Review Model' }).getAttribute('aria-checked')).toBe('true')
    await save(() => { fireEvent.click(research) })
    const catalogFailure = await screen.findByRole('alert', {}, { timeout: 5000 })
    expect(catalogFailure.textContent).toContain('The permission catalog is temporarily unavailable')
    presetsUnavailable = false
    fireEvent.click(within(catalogFailure).getByRole('button', { name: en['editor.retry'] }))
    const preset = screen.getByRole('button', { name: en['agent.preset'] })
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull()
      expect(preset.textContent).toContain('Workspace Write')
    }, { timeout: 5000 })
    fireEvent.click(preset)
    fireEvent.change(screen.getByRole('textbox', { name: en['picker.search'] }), { target: { value: ' Inspect ' } })
    const audit = await screen.findByRole('menuitemradio', { name: /^Audit Access/ }, { timeout: 5000 })
    expect(screen.queryByRole('menuitemradio', { name: 'Workspace Write' })).toBeNull()
    await save(() => { fireEvent.click(audit) })
    await save(() => { fireEvent.click(screen.getByRole('switch', { name: en['agent.owner'] })) })
    const instructions = screen.getByRole('textbox', { name: en['agent.instructions'] })
    fireEvent.change(instructions, { target: { value: 'Record the source and its revision.' } })
    await save(() => { fireEvent.blur(instructions) })
    expect(agents()).toMatchObject([{ name: 'Evidence Reviewer', duty: 'Verify field reports', modelId: 'fixture/research',
      instructions: 'Record the source and its revision.', toolPreset: 'read-only', mayOwnTasks: false }])
  } finally {
    view?.unmount()
    await Promise.allSettled(writes)
    await host.dispose()
  }
}, 60_000)
