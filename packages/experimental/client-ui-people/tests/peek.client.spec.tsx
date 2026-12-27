/* oxlint-disable @stylistic/max-len -- one-line fixtures */
// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** Side peek of a person, an agent, and a vacant role, with the agent profile it opens. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { brandString } from '@moonweaveai/orsus-brand'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { PersonPeek } from '../src/client/Peek.tsx'
import { WorksAlone, type WorksAloneApi, type WorksAloneView } from '../src/client/WorksAlone.tsx'
import { en, zh } from '../src/client/locales.ts'
import { applied, controller, model, t, useModelOf } from './support.client.tsx'

/** A button name with or without the keyboard hint the Button appends to it. */
const hinted = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*Ctrl\\+Enter|\\s*N)?$`)

afterEach(() => {
  cleanup()
  kit.clearAgentActivity('scout')
})

const peek = (id: string, commands = controller(), value = model, extra: { openMessages?: (personId?: string) => void; openPeek?: (id: string) => void } = {}) => render(
  <PersonPeek t={t} id={id} commands={commands} worksAlone={undefined} useModel={useModelOf(value)} openMessages={extra.openMessages} openPeek={extra.openPeek} />,
)

describe('PersonPeek', () => {
  it('sets up an agent that works on its own from the details beside the page', async () => {
    const value: WorksAloneView = {
      available: true, canManage: true, enabled: false, instructions: 'Watch the queue', everyMinutes: 60, events: [], hours: null,
      timeZone: 'UTC', allow: 'ask', dailyLimit: 6,
    }
    const getWorksAlone = vi.fn(async () => ({ ok: true as const, value }))
    const worksAlone: WorksAloneApi = {
      openSession: vi.fn(),
      remote: () => ({ getWorksAlone, setWorksAlone: vi.fn(async () => ({ ok: true as const, value })), tryWorksAlone: vi.fn() }),
    }
    const id = String(model.people.find(row => row.kind === 'agent' && row.status === 'active')!.id)
    render(<PersonPeek t={t} id={id} commands={controller()} useModel={useModelOf(model)} worksAlone={worksAlone} />)
    fireEvent.click(screen.getByRole('button', { name: en['configure'] }))
    fireEvent.click(await screen.findByRole('tab', { name: en['tab.alone'] }))
    expect(await screen.findByDisplayValue('Watch the queue')).toBeTruthy()
    expect(getWorksAlone).toHaveBeenCalledWith({ residentId: id })
  })

  it('opens the computer of an agent from its profile, saying what state it is in', async () => {
    const id = model.people.find(person => person.kind === 'agent' && person.status !== 'retired')!.id
    const openComputer = vi.fn(async (): Promise<string | undefined> => 'The computer could not start.')
    const running = { ...model, people: model.people.map(person => person.id === id ? { ...person, computer: 'running' as const } : person) }
    render(<PersonPeek t={t} id={id} commands={controller()} worksAlone={undefined} useModel={useModelOf(running)} openComputer={openComputer} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open computer · running' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Terminal' }))
    expect(openComputer).toHaveBeenCalledWith(id, 'terminal')
    expect(await screen.findByText('The computer could not start.')).toBeTruthy()
  })

  it('shows a notice when the entity is gone', () => {
    peek('missing')
    expect(screen.getByText('This item no longer exists.')).toBeTruthy()
  })

  it('leads back to the organization from the page of a missing entity', () => {
    const back = vi.fn()
    render(<PersonPeek t={t} id="missing" commands={controller()} worksAlone={undefined} useModel={useModelOf(model)} fullPage onBackToOrg={back} />)
    expect(screen.getByRole('heading', { name: 'Item not found' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Org & agents' }))
    expect(back).toHaveBeenCalledOnce()
  })

  it('asks for a cluster view of the shown agent when the host supplies no launcher of its own', () => {
    const launched = vi.fn()
    const listener = (event: Event) => { launched((event as CustomEvent).detail) }
    window.addEventListener('orsus:launch-org-swarm', listener)
    peek('scout')
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cluster view' }))
    window.removeEventListener('orsus:launch-org-swarm', listener)
    expect(launched).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'observatory', agentIds: ['scout'] }))
  })

  it('shows a member with email, owned teams, and role title', () => {
    peek('yuki')
    expect(screen.getByText('yuki@acme.co')).toBeTruthy()
    expect(screen.getByText('Product, Growth')).toBeTruthy()
    expect(screen.getByText('Founder')).toBeTruthy()
    cleanup()
    peek('ming')
    expect(screen.getByText('Designer')).toBeTruthy()
    cleanup()
    peek('jo')
    expect(screen.getByText('Invited, pending')).toBeTruthy()
    expect(screen.getByText('Not active')).toBeTruthy()
    cleanup()
    peek('gone-human', controller(), {
      ...model,
      people: [...model.people, { rev: 1, id: brandString<EntityId>('gone-human'), kind: 'human', name: 'Ex Member', status: 'removed', email: 'ex@acme.co' }],
    })
    expect(screen.getAllByText('Removed').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('Active')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Message' })).toBeNull()
  })

  it('reflects live session activity in Agent Peek instead of hardcoded Idle', () => {
    peek('scout')
    expect(screen.getByText('Idle')).toBeTruthy()
    act(() => { kit.setAgentActivity('scout', 'tool') })
    expect(screen.getByText('Working')).toBeTruthy()
    expect(document.querySelector('[data-k="agent"]')?.getAttribute('data-act')).toBe('tool')
  })

  it('shows an agent with its profile and permission mode source', async () => {
    peek('scout')
    expect(screen.getByText('p/sonnet')).toBeTruthy()
    expect(screen.getByText('Checks prices')).toBeTruthy()
    expect(screen.queryByText('Weekly brief')).toBeNull()
    expect(screen.getByText('Full access')).toBeTruthy()
    cleanup()
    peek('relay')
    expect(screen.getByText('workspace default', { exact: false })).toBeTruthy()
    expect(screen.getByText('No role yet')).toBeTruthy()
  })

  it('assigns a vacant role and offers undo on the toast', async () => {
    const undo = vi.fn(async () => applied)
    const commands = controller({ assign: vi.fn(async () => ({ ok: true, value: null, undo })) })
    peek('role:r-release', commands)
    expect(screen.getByText('Nobody holds this role, so its work is not assigned.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Holder' }))
    fireEvent.click(await screen.findByRole('option', { name: /Jo/ }))
    await waitFor(() => { expect(commands.assign).toHaveBeenCalledWith('r-release', 'jo') })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => { expect(undo).toHaveBeenCalled() })
    expect(await screen.findByText('Undone')).toBeTruthy()
  })

  it('shows a vacant role with nobody to assign and no purpose', () => {
    peek('role:r-release', controller(), { ...model, people: [], roles: [{ ...model.roles[2]!, desc: '' }] })
    expect(screen.getByText('Not set')).toBeTruthy()
  })

  it('shows a refusal as a notice', async () => {
    const commands = controller({ assign: vi.fn(async () => ({ ok: false, key: 'reason.generic' })) })
    peek('role:r-release', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Holder' }))
    fireEvent.click(await screen.findByRole('option', { name: /Jo/ }))
    expect(await screen.findByText('The action did not complete. Try again.')).toBeTruthy()
  })

  it('opens Retire from the agent menu and reports the retirement', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Retire…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Retire' }))
    expect(await screen.findByText('Scout retired')).toBeTruthy()
    expect(commands.retire).toHaveBeenCalled()
  })

  it('duplicates, pauses, resumes, and unassigns an agent from its menu', async () => {
    const commands = controller()
    const full = {
      ...model,
      people: model.people.map(row => row.id === 'scout' ? { ...row, avatar: 'bot:1', prompt: 'Be brief' } : row),
    }
    const choose = async (item: string): Promise<void> => {
      fireEvent.click(screen.getByRole('button', { name: 'More' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: item }))
    }
    peek('scout', commands, full)
    await choose('Duplicate')
    expect(commands.createAgent).toHaveBeenCalledWith({
      name: 'Scout 2', model: 'p/sonnet', about: 'Checks prices', avatar: 'bot:1', prompt: 'Be brief',
      autonomy: 'full',
    })
    expect(await screen.findByText('Duplicated Scout', { exact: false })).toBeTruthy()
    await choose('Unassign role')
    expect(commands.assign).toHaveBeenCalledWith('r-research', null)
    cleanup()

    // An agent with none of the optional fields copies only the model the workspace would use for it.
    const bare = {
      ...model,
      people: [{ rev: 1, id: model.people[4]!.id, kind: 'agent' as const, name: 'Bare', status: 'active' as const, avatar: '', prompt: '', paused: true }],
    }
    const { defaultModel: _default, ...noDefault } = bare
    for (const [value, expected] of [[bare, 'p/sonnet'], [noDefault, 'p/sonnet'], [{ ...noDefault, modelOptions: [] }, '']] as const) {
      const next = controller()
      peek('relay', next, value)
      await choose('Duplicate')
      expect(next.createAgent).toHaveBeenCalledWith({ name: 'Bare 2', model: expected, about: '' })
      await choose('Resume')
      expect(next.updateAgent).toHaveBeenCalledWith('relay', { paused: false })
      cleanup()
    }
  })

  it('names an unset model, an unknown harness, and the creator of an agent', () => {
    const { defaultModel: _default, ...noDefault } = model
    const agent = { rev: 1, id: model.people[4]!.id, kind: 'agent' as const, name: 'Bare', status: 'active' as const }
    peek('relay', controller(), { ...noDefault, people: [...model.people.slice(0, 1), { ...agent, harnessId: 'other-runtime', by: 'yuki' }] as never })
    expect(screen.getByText('Not set')).toBeTruthy()
    expect(screen.getByText('Yuki Lin')).toBeTruthy()
    cleanup()
    peek('relay', controller(), { ...model, people: [{ ...agent, createdBy: 'gone-member' }] as never })
    expect(screen.getByText('Former member')).toBeTruthy()
  })

  it('restores and deletes a retired agent from its menu', async () => {
    const commands = controller()
    peek('pixel', commands)
    expect(screen.queryByRole('button', { name: 'Configure' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Restore…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }))
    expect(await screen.findByText('Pixel restored (configuration only)')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete permanently…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete permanently' }))
    expect(await screen.findByText('Pixel deleted')).toBeTruthy()
  })

  it('closes after a running save instead of asking to discard what is being saved', async () => {
    let finish = (): void => {}
    const saveAgentProfile = vi.fn(() => new Promise<{ ok: true; value: null }>((done) => { finish = () => { done({ ok: true, value: null }) } }))
    peek('scout', controller({ saveAgentProfile }))
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    fireEvent.change(await screen.findByLabelText('About', { exact: false }), { target: { value: 'New about' } })
    fireEvent.click(screen.getByRole('button', { name: hinted('Save changes') }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Discard unsaved changes?' })).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
    finish()
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('holds edits in a transactional draft without blur auto-save, supports discard, and commits atomically on Save changes', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    const dlg = await screen.findByRole('dialog')
    expect(screen.getByText('All changes synced')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: hinted('Save changes') }).disabled).toBe(true)

    const about = await screen.findByLabelText('About', { exact: false })
    fireEvent.change(about, { target: { value: 'New about' } })
    fireEvent.blur(about)
    expect(commands.updateAgent).not.toHaveBeenCalled()
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: hinted('Save changes') }).disabled).toBe(false)

    // Discard reverts without calling RPCs
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect((about as HTMLTextAreaElement).value).toBe('Checks prices')
    expect(screen.getByText('All changes synced')).toBeTruthy()
    expect(commands.updateAgent).not.toHaveBeenCalled()

    // Edit across multiple tabs: About, Model, Permission mode
    fireEvent.change(about, { target: { value: 'Updated brief' } })
    fireEvent.click(screen.getByRole('button', { name: 'Model' }))
    fireEvent.click(await screen.findByRole('option', { name: 'p/opus' }))
    expect(commands.updateAgent).not.toHaveBeenCalled()

    expect(screen.queryByRole('tab', { name: 'Access' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Allowances' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Permission mode' }))
    fireEvent.click(screen.getByText('Ask for approval'))
    expect(commands.setAutonomy).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: hinted('Save changes') }))
    await waitFor(() => {
      expect(commands.saveAgentProfile).toHaveBeenCalledWith({ id: 'scout', about: 'Updated brief', model: 'p/opus', autonomy: 'ask' })
    })
    expect(await screen.findByText('All changes synced')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => { expect(commands.activity).toHaveBeenCalledWith('scout', undefined) })
    expect(dlg).toBeTruthy()
  })

  it('displays space defaultAutonomy on inherited agents', async () => {
    const commands = controller()
    // Inherited null autonomy resolves from model.defaultAutonomy ('ask'), not hardcoded 'auto'
    peek('relay', commands, { ...model, defaultAutonomy: 'ask' })
    expect(screen.getByText('Ask for approval')).toBeTruthy()
    expect(screen.getByText(/workspace default/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Works on its own' }))
    expect(screen.getByText('Agents cannot work on their own here.')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Permission mode' }))
    expect(screen.getAllByText('Ask for approval').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Approve for me').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Full access').length).toBeGreaterThan(0)
    expect(screen.getByText(/Following workspace default \(Ask for approval\)/)).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Allowances' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('tab', { name: 'Permission mode' })).toBeNull()
  })

  it('covers paused agents, missing team, unassigned active human, vacant role description, and toast dismiss', async () => {
    const commands = controller()
    const extraModel = {
      ...model,
      people: [
        ...model.people,
        { rev: 1, id: 'sam' as never, kind: 'human' as const, name: 'Sam', status: 'active' as const },
        { rev: 1, id: 'paused-bot' as never, kind: 'agent' as const, name: 'PausedBot', status: 'active' as const, roleId: 'r-orphan', paused: true, perms: { web: 'ask' as const } },
      ],
      roles: [
        ...model.roles.map(r => r.id === 'r-release' ? { ...r, desc: 'Ships releases' } : r),
        { rev: 1, id: 'r-orphan' as never, name: 'Orphan', team: 'no-team', desc: '', holder: 'paused-bot' },
      ],
    }
    peek('sam', commands, extraModel)
    expect(screen.getByText('Sam')).toBeTruthy()
    cleanup()
    peek('role:r-release', commands, extraModel)
    expect(screen.getByText('Ships releases')).toBeTruthy()
    cleanup()
    kit.setAgentActivity('paused-bot', 'paused')
    peek('paused-bot', commands, extraModel)
    expect(screen.getByText('Paused')).toBeTruthy()
    expect(screen.getByText('Orphan ·')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    const about = await screen.findByLabelText('About', { exact: false })
    fireEvent.blur(about)
    expect(commands.updateAgent).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: 'Permission mode' }))
    expect(screen.getAllByText('Approve for me').length).toBeGreaterThan(0)
  })

  it('never renders raw @moonweaveai/orsus-* strings and shows only the 3 unified permission modes without per-plugin toggles', async () => {
    const commands = controller()
    const rawPermsModel = {
      ...model,
      people: model.people.map(person => person.id === 'scout'
        ? {
          ...person,
          perms: {
            '@moonweaveai/orsus-tool-fs': 'write' as const,
            '@moonweaveai/orsus-tool-bash': 'ask' as const,
            '@moonweaveai/orsus-tool-custom-analytics': 'read' as const,
          },
        }
        : person),
    }
    peek('scout', commands, rawPermsModel)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Permission mode' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).not.toContain('@moonweaveai/orsus-')
    expect(screen.queryByRole('tab', { name: 'Access' })).toBeNull()
    expect(screen.getAllByText('Ask for approval').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Approve for me').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Full access').length).toBeGreaterThan(0)
    expect(screen.queryByRole('group', { name: 'Bash' })).toBeNull()
  })

  it('commits rename, avatar, and role atomically on Save changes, confirms before discarding on close, and preserves draft on error', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    const titleInput = await screen.findByLabelText('Rename agent')
    fireEvent.change(titleInput, { target: { value: 'Scout X' } })
    fireEvent.blur(titleInput)
    expect(commands.renameAgent).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('tab', { name: /Classic/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Crown' }))
    expect(commands.updateAgent).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Role' }))
    fireEvent.click(await screen.findByRole('option', { name: /Release captain/ }))
    expect(commands.updateAgent).not.toHaveBeenCalled()

    // Attempting to close while dirty prompts confirmation instead of stealth-saving
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(await screen.findByText('Discard unsaved changes?')).toBeTruthy()
    expect(commands.renameAgent).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByText('Discard unsaved changes?')).toBeNull()

    // Save commits all changed fields atomically
    fireEvent.click(screen.getByRole('button', { name: hinted('Save changes') }))
    await waitFor(() => {
      const crownAvatar: unknown = expect.stringMatching(/^crown:/)
      expect(commands.saveAgentProfile).toHaveBeenCalledWith(expect.objectContaining({
        id: 'scout',
        name: 'Scout X',
        avatar: crownAvatar,
        roleId: 'r-release',
      }))
    })
    cleanup()

    // Failure shows inline error alert and retains unsaved draft
    const failCommands = controller({
      saveAgentProfile: vi.fn(async () => ({ ok: false as const, key: 'reason.generic' as const, message: 'Save rejected' })),
    })
    peek('scout', failCommands)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    const about = await screen.findByLabelText('About', { exact: false })
    fireEvent.change(about, { target: { value: 'Keep my draft' } })
    fireEvent.click(screen.getByRole('button', { name: hinted('Save changes') }))
    const dialog = screen.getByRole('dialog')
    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect((about as HTMLTextAreaElement).value).toBe('Keep my draft')
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
  })

  it('passes exact entity id into openMessages from both Agent and Human peeks, and renders Team peek details', async () => {
    const openMessages = vi.fn()
    const commands = controller()
    peek('scout', commands, model, { openMessages })
    fireEvent.click(screen.getByRole('button', { name: 'Message' }))
    expect(openMessages).toHaveBeenCalledWith('scout')
    // Zero Pin/Fullscreen buttons in Peek chrome
    expect(screen.queryByRole('button', { name: /Pin|Fullscreen/i })).toBeNull()
    cleanup()

    peek('ming', commands, model, { openMessages })
    fireEvent.click(screen.getByRole('button', { name: 'Message' }))
    expect(openMessages).toHaveBeenCalledWith('ming')
    cleanup()

    const openPeek = vi.fn()
    peek('team:product', commands, model, { openPeek })
    expect(screen.getByText('Product')).toBeTruthy()
    expect(screen.getByText('Designer')).toBeTruthy()
    expect(screen.getByText('Release captain')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Designer/ }))
    expect(openPeek).toHaveBeenCalledWith('ming')
  })

  it('agrees the team header counts in number for one and several roles and members', () => {
    const single = {
      ...model,
      roles: [...model.roles.filter(role => role.team !== 'product'), { rev: 1, id: 'r-solo' as never, name: 'Solo', team: 'product', desc: '', holder: 'yuki' }],
    }
    peek('team:product', controller(), single)
    expect(screen.getByText('1 role · 1 member')).toBeTruthy()
    cleanup()
    const pair = {
      ...single,
      roles: [...single.roles, { rev: 1, id: 'r-pair' as never, name: 'Pair', team: 'product', desc: '', holder: 'ming' }],
    }
    peek('team:product', controller(), pair)
    expect(screen.getByText('2 roles · 2 members')).toBeTruthy()
  })

  it('edits a localized default team, links its parent and names it in the merge confirmation', async () => {
    const commands = controller()
    const openPeek = vi.fn()
    const defaultTeam = { ...model.teams[0]!, name: '默认', nameKey: 'team.default', isDefault: true, parent: 'growth' } as const
    peek('team:product', commands, { ...model, teams: [defaultTeam, model.teams[1]!] }, { openPeek })

    const name = screen.getByRole('textbox', { name: 'Team name' })
    expect(name.textContent).toBe('Default')
    expect(screen.getAllByText('Default')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Growth' }))
    expect(openPeek).toHaveBeenCalledWith('team:growth')
    for (const next of ['', '默认', 'Default ']) {
      fireEvent.focus(name)
      name.textContent = next
      fireEvent.blur(name)
    }
    expect(commands.renameTeam).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Coordinator' }))
    fireEvent.click(await screen.findByRole('option', { name: /Ming/ }))
    expect(await screen.findByText('Updated team Default')).toBeTruthy()
    expect(commands.setTeamOwner).toHaveBeenCalledWith('product', 'ming')

    fireEvent.focus(name)
    name.textContent = ' Platform '
    fireEvent.blur(name)
    expect(await screen.findByText('Updated team Platform')).toBeTruthy()
    expect(commands.renameTeam).toHaveBeenCalledExactlyOnceWith('product', 'Platform')

    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete team' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete team “Default”?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move roles (2) to' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Growth' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete team' }))
    expect(await screen.findByText('Deleted team Default')).toBeTruthy()
    expect(commands.deleteTeam).toHaveBeenCalledWith('product', 'growth')
    expect(screen.queryByRole('dialog', { name: 'Delete team “Default”?' })).toBeNull()
  })

  it('shows the default badge on a renamed team', () => {
    peek('team:product', controller(), {
      ...model, teams: [{ ...model.teams[0]!, name: 'Platform', isDefault: true }, model.teams[1]!],
    })
    expect(screen.getByRole('textbox', { name: 'Team name' }).textContent).toBe('Platform')
    expect(screen.getByText('Default')).toBeTruthy()
  })

  it('offers Delete permanently in active agent More menu and Danger Zone Deactivate/Delete in AgentProfile', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(screen.getByRole('menuitem', { name: 'Delete permanently…' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete permanently…' }))
    expect(await screen.findByText('Delete Scout permanently?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    expect(await screen.findByText('Danger zone')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Delete Scout permanently?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    await waitFor(() => { expect(commands.purge).toHaveBeenCalledWith('scout', true) })
  })
})

describe('PersonPeek Undo and the next action', () => {
  it('takes its notice away when another action starts', async () => {
    let started: () => void = () => undefined
    const commands = controller({
      assign: vi.fn(async () => ({ ok: true, value: null, undo: vi.fn(async () => applied) })),
      onPersonAction: vi.fn((listener: () => void) => { started = listener; return () => undefined }),
    })
    peek('role:r-release', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Holder' }))
    fireEvent.click(await screen.findByRole('option', { name: /Jo/ }))
    await screen.findByRole('button', { name: 'Undo' })
    act(() => { started() })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('surfaces a localized notice when openComputer rejects and handles WorksAlone failures, viewer locks, and zh copy', async () => {
    // 1. Chinese locale strings use 智能体 instead of raw English "Agent".
    for (const key of ['autonomy.hint.auto', 'alone.unavailable', 'alone.refused.paused'] as const) {
      expect(zh[key]).toContain('智能体')
      expect(zh[key]).not.toMatch(/\bAgent\b/)
    }

    // 2. Rejected openComputer RPC shows a localized notice instead of failing silently.
    const id = model.people.find(person => person.kind === 'agent' && person.status !== 'retired')!.id
    const openComputer = vi.fn(async (): Promise<string | undefined> => { throw new Error('transport closed') })
    const running = { ...model, people: model.people.map(person => person.id === id ? { ...person, computer: 'running' as const } : person) }
    render(<PersonPeek t={t} id={id} commands={controller()} worksAlone={undefined} useModel={useModelOf(running)} openComputer={openComputer} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open computer · running' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Terminal' }))
    expect(await screen.findByText(en['reason.unavailable'])).toBeTruthy()
    cleanup()

    // 3. WorksAlone catches rejected getWorksAlone, retries cleanly, and disables viewer controls when canManage is false.
    const viewerView: WorksAloneView = {
      available: true,
      canManage: false,
      enabled: true,
      instructions: 'Watch CI health',
      everyMinutes: 60,
      events: ['task'],
      hours: null,
      timeZone: 'UTC',
      allow: 'tell',
      dailyLimit: 6,
    }
    const getWorksAlone = vi.fn<() => Promise<{ readonly ok: true; readonly value: WorksAloneView }>>()
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValue({ ok: true, value: viewerView })
    render(
      <WorksAlone
        t={t}
        agentId="scout"
        api={{
          remote: () => ({
            getWorksAlone,
            setWorksAlone: vi.fn(async () => ({ ok: true as const, value: viewerView })),
            tryWorksAlone: vi.fn(async () => ({ ok: true as const, value: { started: true } })),
          }),
          openSession: vi.fn(),
        }}
      />,
    )
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(en['alone.failed.load'])
    fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
    const field = await screen.findByLabelText<HTMLTextAreaElement>(en['alone.what'])
    expect(field.disabled).toBe(true)
    for (const key of ['alone.every', 'alone.allow', 'alone.limit'] as const) {
      const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${en[key]}"]`)
      expect(trigger?.disabled).toBe(true)
    }
  })
})
