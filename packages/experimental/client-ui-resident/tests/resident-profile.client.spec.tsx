// @vitest-environment jsdom
/** The two-tab agent profile and the create form. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { AgentCreateDialog } from '../src/agent/AgentCreateDialog.tsx'
import { AgentDrafts } from '../src/agent/drafts.ts'
import { en, zh } from '../src/client/locales.ts'
import { ResidentProfile, type ResidentProfileProps } from '../src/profile/ResidentProfile.tsx'
import { CATALOG, CONFIG, conflict, loadModels, ok, port, profile, resolveText, RESIDENT, rolePort } from './support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)

function open(props: Partial<ResidentProfileProps> = {}) {
  const scripted = port()
  const all: ResidentProfileProps = {
    residentId: RESIDENT, port: scripted, drafts: new AgentDrafts(), loadModels, resolveText, t, ...props,
  }
  const view = render(<ResidentProfile {...all} />)
  return { view, scripted, props: all }
}

/** Open the configure dialog, on its permissions section when asked. */
const configure = async (section: 'model' | 'permissions' = 'model'): Promise<void> => {
  fireEvent.click(await screen.findByRole('button', { name: en['config.configure'] }))
  if (section === 'permissions') fireEvent.click(await screen.findByRole('tab', { name: en['config.section.permissions'] }))
}

const prompt = () => screen.getByRole('textbox', { name: en['config.prompt'] })

describe('agent profile', () => {
  it('has the two configuration and role tabs and saves only the changed part at the read revision', async () => {
    const { scripted } = open()
    await screen.findByRole('article')
    expect((await screen.findAllByRole('tab')).map(tab => tab.textContent)).toEqual([en['tab.config'], en['tab.roles']])
    await configure()
    fireEvent.change(await screen.findByDisplayValue(CONFIG.systemPrompt), { target: { value: 'New prompt' } })
    fireEvent.click(screen.getByRole('button', { name: en['config.save'] }))
    await screen.findByText(en['config.saved'])
    expect(scripted.updateAgent.mock.calls[0]?.[0]).toEqual({
      residentId: RESIDENT, expectedRevision: 3, systemPrompt: 'New prompt',
    })
  })

  it('replaces the permission map whole and shows why a plugin cannot be granted', async () => {
    const { scripted } = open()
    await configure('permissions')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'search' }))
    expect(screen.getByText(en['plugins.reason.mcp-not-connected'])).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'docs' })).toHaveProperty('disabled', true)
    const files = within(screen.getByRole('radiogroup', { name: 'Permission for files' }))
    expect(files.getByRole('radio', { name: en['permission.write'] })).toHaveProperty('disabled', true)
    fireEvent.click(files.getByRole('radio', { name: en['permission.read'] }))
    fireEvent.click(screen.getByRole('button', { name: en['config.save'] }))
    await waitFor(() => { expect(scripted.updateAgent).toHaveBeenCalledOnce() })
    expect(scripted.updateAgent.mock.calls[0]?.[0].pluginPermissions).toEqual({ files: 'read', search: 'read' })
  })

  it('closes the configure dialog and locks the permission fields while a save runs', async () => {
    const scripted = port({ updateAgent: () => new Promise(() => {}) })
    open({ port: scripted })
    await configure('permissions')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'search' }))
    fireEvent.click(screen.getByRole('button', { name: en['config.save'] }))
    await waitFor(() => { expect(scripted.updateAgent).toHaveBeenCalledOnce() })
    await waitFor(() => { expect(screen.getByRole('checkbox', { name: 'search' })).toHaveProperty('disabled', true) })
    fireEvent.click(screen.getByRole('button', { name: en['config.close'] }))
    expect(screen.queryByRole('tab', { name: en['config.section.permissions'] })).toBeNull()
  })

  it('keeps the draft through a revision conflict and an unmount', async () => {
    const scripted = port({ updateAgent: () => Promise.resolve(conflict()) })
    const first = open({ port: scripted })
    await configure()
    fireEvent.change(await screen.findByDisplayValue(CONFIG.systemPrompt), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: en['config.save'] }))
    await screen.findByRole('button', { name: en['conflict.keep'] })
    expect(prompt()).toHaveProperty('value', 'Mine')
    scripted.getProfile.mockResolvedValue(ok(profile({ revision: 4 })))
    fireEvent.click(screen.getByRole('button', { name: en['conflict.keep'] }))
    await screen.findByText(en['conflict.rebased'].replace('{revision}', '4'))
    first.view.unmount()
    render(<ResidentProfile {...first.props} />)
    await configure()
    expect(await screen.findByDisplayValue('Mine')).toBeTruthy()
  })

  it('is read-only for a member who cannot manage agents', async () => {
    const scripted = port({ getProfile: () => Promise.resolve(ok(profile({ canManage: false }))) })
    open({ port: scripted })
    await screen.findByText(en['config.readOnly'])
    expect(screen.getByText(CONFIG.systemPrompt)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['config.save'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['profile.actions'] })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(await screen.findByText('Provider · Model A', { selector: 'dd' })).toBeTruthy()
  })

  it('names the model and the plugins as their catalogs do, not by id', async () => {
    const config = { ...CONFIG, pluginPermissions: { '@moonweaveai/dsh-tool-bash': 'ask' as const, '@x/dsh-files': 'read' as const } }
    const titled = {
      ...CATALOG,
      plugins: [{
        id: '@moonweaveai/dsh-tool-bash', kind: 'preset' as const, label: '@moonweaveai/dsh-tool-bash',
        title: { en: 'Bash' }, readTools: [], writeTools: ['bash'], permissions: ['ask' as const, 'write' as const], risky: true, dataDestinations: [],
      }],
    }
    const scripted = port({
      getProfile: () => Promise.resolve(ok(profile({ config }))),
      pluginCatalog: () => Promise.resolve(ok(titled)),
    })
    open({ port: scripted })
    await configure('permissions')
    expect(await screen.findByRole('checkbox', { name: 'Bash' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'files' })).toBeTruthy()
    expect(within(screen.getByRole('radiogroup', { name: en['plugins.permissionFor'].replace('{plugin}', 'Bash') }))
      .getByRole('radio', { name: en['permission.ask'] }).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByText(CONFIG.model)).toBeNull()
    expect(screen.queryByText(/@moonweaveai/)).toBeNull()
  })

  it('says why no model can be chosen and leads to the model settings', async () => {
    const openModelSettings = vi.fn()
    render(<AgentCreateDialog port={port()} drafts={new AgentDrafts()}
      loadModels={() => Promise.resolve({ default: 'provider/model', options: [] })}
      resolveText={resolveText} openModelSettings={openModelSettings} onClose={vi.fn()} showAgent={vi.fn()} t={t} />)
    fireEvent.change(await screen.findByRole('textbox', { name: en['create.name'] }), { target: { value: 'Scout' } })
    fireEvent.click(screen.getByRole('button', { name: en['create.next'] }))
    expect(await screen.findByText(en['config.noModels'])).toBeTruthy()
    expect(screen.getByText(en['create.needsModel'])).toBeTruthy()
    expect(screen.getByRole('button', { name: en['create.next'] })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: en['config.openModelSettings'] }))
    expect(openModelSettings).toHaveBeenCalledOnce()
  })

  it('archives after confirmation, then offers restore', async () => {
    const { scripted } = open()
    fireEvent.click(await screen.findByRole('button', { name: en['profile.actions'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['archive.action'] }))
    expect(scripted.archiveAgent).not.toHaveBeenCalled()
    scripted.getProfile.mockResolvedValue(ok(profile({ status: 'archived' })))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['archive.action'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['restore.action'] }))
    await waitFor(() => { expect(scripted.restoreAgent).toHaveBeenCalledOnce() })
    expect(scripted.archiveAgent.mock.calls[0]?.[0]).toEqual({ residentId: RESIDENT })
  })

  it('unbinds a role and assigns only a vacant one', async () => {
    const roles = rolePort()
    const scripted = port({ getProfile: () => Promise.resolve(ok(profile({
      roles: [{ roleId: 'role-held', role: 'Lead', circleId: 'c', circle: 'Growth' }],
    }))) })
    open({ port: scripted, roles })
    fireEvent.click(await screen.findByRole('tab', { name: en['tab.roles'] }))
    const select = await screen.findByRole('combobox', { name: en['roles.assignLabel'] })
    await within(select).findByRole('option', { name: 'Growth · Analyst' })
    expect(within(select).queryByRole('option', { name: 'Growth · Lead' })).toBeNull()
    fireEvent.change(select, { target: { value: 'role-free' } })
    fireEvent.click(screen.getByRole('button', { name: en['roles.assign'] }))
    await waitFor(() => {
      expect(roles.assign).toHaveBeenCalledWith({ roleId: 'role-free', member: { kind: 'agent', id: RESIDENT } }, undefined)
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Unbind role Lead' }))
    await waitFor(() => { expect(roles.endAssignment).toHaveBeenCalledWith({ roleId: 'role-held' }, undefined) })
  })

  it('opens the open main session through the owner', async () => {
    const openSession = vi.fn()
    const { scripted } = open({ openSession })
    fireEvent.click(await screen.findByRole('button', { name: en['profile.openSession'] }))
    expect(openSession).toHaveBeenCalledExactlyOnceWith('sess-1')
    expect(scripted.openThread).not.toHaveBeenCalled()
  })
})

describe('agent creation', () => {
  it('refuses a member who cannot manage agents', async () => {
    const scripted = port({ listRoster: () => Promise.resolve(ok({ humans: [], agents: [], canManage: false })) })
    render(<AgentCreateDialog port={scripted} drafts={new AgentDrafts()} loadModels={loadModels} resolveText={resolveText}
      onClose={vi.fn()} showAgent={vi.fn()} t={t} />)
    expect(await screen.findByText(en['create.ownerOnly'])).toBeTruthy()
  })

  it('creates with the default model and a preselected vacant role, then shows the agent', async () => {
    const scripted = port()
    const drafts = new AgentDrafts()
    drafts.prepare('role-free')
    const showAgent = vi.fn()
    render(<AgentCreateDialog port={scripted} roles={rolePort()} drafts={drafts} loadModels={loadModels}
      resolveText={resolveText} onClose={vi.fn()} showAgent={showAgent} t={t} />)
    fireEvent.change(await screen.findByRole('textbox', { name: en['create.name'] }), { target: { value: 'Scout' } })
    fireEvent.click(screen.getByRole('button', { name: en['create.next'] }))
    await screen.findByDisplayValue('Provider · Model A')
    fireEvent.click(screen.getByRole('button', { name: en['create.next'] }))
    fireEvent.click(screen.getByRole('button', { name: en['create.submit'] }))
    await waitFor(() => { expect(showAgent).toHaveBeenCalledExactlyOnceWith('res-new') })
    expect(scripted.createAgent.mock.calls[0]?.[0]).toMatchObject({
      name: 'Scout', roleId: 'role-free', model: 'provider/model', systemPrompt: '', pluginPermissions: {},
    })
  })
})

describe('copy and styles', () => {
  it('keeps both dictionaries on one key set', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })

  it('styles with design tokens: no literal radius, font size, or font weight above medium', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../src/profile/ResidentProfile.module.css'), 'utf8')
    expect(css).not.toMatch(/(?:border-radius|font-size):\s*\d/)
    expect(css).not.toMatch(/font-weight: (6|7|8|9)00/)
  })
})
