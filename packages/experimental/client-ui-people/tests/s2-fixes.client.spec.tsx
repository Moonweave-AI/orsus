// @vitest-environment jsdom
/**
 * Regression tests for S2 client-ui-people fixes: deep-link profile,
 * permissions allowances/env, default team folding, Trash delete, and Human/Team peek cleanup.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { OrgModel } from '../src/client/controller.ts'
import { QuickDialog } from '../src/client/Dialogs.tsx'
import { Org, type ProfileOpenRequest, type ProfileOpenTrigger } from '../src/client/Org.tsx'
import { PersonPeek } from '../src/client/Peek.tsx'
import { AgentProfile } from '../src/client/Profile.tsx'
import { applied, controller, model, t, useModelOf, useSwitchOfferedOf } from './support.client.tsx'

/** A button name with or without the keyboard hint the Button appends to it. */
const hinted = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*Ctrl\\+Enter|\\s*N)?$`)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const eid = (value: string): EntityId => brandString<EntityId>(value)

describe('S2 client-ui-people fixes', () => {
  it('folds unassigned members into the default team, omits unassigned subtitle, and wires Trash to delete confirmation', async () => {
    const deleteTeam = vi.fn(async () => applied)
    const commands = controller({ deleteTeam })
    const withDefault: OrgModel = {
      ...model,
      teams: [
        { rev: 1, id: eid('team-default'), name: '默认', purpose: '', isDefault: true, nameKey: 'team.default' },
        ...model.teams,
      ],
    }
    const openMessages = vi.fn()
    render(<Org
      t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(withDefault)} commands={commands} openMessages={openMessages} />)

    expect(screen.queryByLabelText('Unassigned')).toBeNull()
    const defaultCol = screen.getByLabelText('Default')
    expect(defaultCol.textContent).toContain('Relay')
    // Header subtitle omits "unassigned" count when folded into default team
    expect(screen.queryByText(/unassigned/i)).toBeNull()

    // Switch to Teams tab and click Trash button -> opens Delete confirmation calling deleteTeam
    fireEvent.click(screen.getByRole('tab', { name: 'Teams' }))
    const deleteButtons = screen.getAllByRole('button', { name: 'Delete team' })
    fireEvent.click(deleteButtons[0]!)
    expect(await screen.findByText(/Delete team “Default”/)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete team' }).at(-1)!)
    await waitFor(() => {
      expect(deleteTeam).toHaveBeenCalledWith('team-default', undefined)
    })
  })

  it('opens AgentProfile on permissions tab via profileTrigger, displays accurate allowance scopes & environment selector, and saves atomically', async () => {
    const saveAgentProfile = vi.fn(async () => applied)
    const commands = controller({ saveAgentProfile })
    const listeners = new Set<(req: ProfileOpenRequest) => void>()
    const profileTrigger: ProfileOpenTrigger = {
      subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    }
    const richModel = {
      ...model,
      allowances: [
        { rev: 1, id: eid('al-always'), agent: 'scout', capability: 'shell.run', scope: 'always', status: 'active' as const, createdAt: 1, uses: 4 },
        { rev: 1, id: eid('al-hour'), agent: 'scout', capability: 'web.fetch', scope: 'hour', status: 'active' as const, createdAt: 1, uses: 1 },
      ],
    }
    render(<Org
      t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(richModel)} commands={commands} profileTrigger={profileTrigger} />)
    act(() => {
      listeners.forEach((fn) => { fn({ agentId: 'scout', tab: 'permissions' }) })
    })

    expect(await screen.findByText('Always allow · Used 4×')).toBeTruthy()
    expect(screen.getByText('1 hour · Used 1×')).toBeTruthy()

    // Select Local host environment and save atomically
    fireEvent.click(screen.getByText('This computer'))
    fireEvent.click(screen.getByRole('button', { name: hinted('Save changes') }))
    await waitFor(() => {
      expect(saveAgentProfile).toHaveBeenCalledWith({
        id: 'scout',
        environment: { mode: 'host' },
      })
    })
  })

  it('hides Message on self and invited humans, removes single-item Human More menu, and falls back cleanly on empty defaultTeam in QuickDialog', () => {
    const commands = controller()
    const selfModel = {
      ...model,
      people: model.people.map(p => p.id === 'yuki' ? { ...p, self: true } : p),
    }
    // Self human: no Message button, no More menu
    render(<PersonPeek t={t} id="yuki" commands={commands} worksAlone={undefined} useModel={useModelOf(selfModel)} openMessages={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
    cleanup()

    // Invited human: no Message button
    render(<PersonPeek t={t} id="jo" commands={commands} worksAlone={undefined} useModel={useModelOf(selfModel)} openMessages={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Message' })).toBeNull()
    cleanup()

    // QuickDialog with defaultTeam="" selects the default team instead of staying empty
    const teamsWithDefault = [
      { rev: 1, id: eid('t-def'), name: 'Default', purpose: '', isDefault: true },
    ]
    render(
      <QuickDialog
        t={t}
        kind="role"
        teams={teamsWithDefault}
        roles={[]}
        people={model.people}
        defaultTeam=""
        commands={commands}
        onClose={vi.fn()}
        onDone={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Team' }).textContent).toContain('Default')
    cleanup()

    // AgentProfile standalone renders SSH environment selection cleanly
    render(
      <AgentProfile
        worksAlone={undefined}
        t={t}
        agent={model.people.find(p => p.id === 'scout')!}
        people={model.people}
        allowances={[]}
        commands={commands}
        initialTab="permissions"
        onClose={vi.fn()}
        onDone={vi.fn()}
      />,
    )
    expect(screen.getByText('Agent computer')).toBeTruthy()
    expect(screen.getByText('SSH')).toBeTruthy()
  })
})
