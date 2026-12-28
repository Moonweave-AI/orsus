// @vitest-environment jsdom
/** Member descriptions remain editable after a conflict or a failed save. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { SpaceMembers, type SaveMemberDescription } from '../src/client/SpaceMembers.tsx'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { taskComposerFixture } from './space-api.ts'

const fixtures: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => { cleanup(); for (const fixture of fixtures.splice(0)) await fixture.host.dispose() })

function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

it('keeps the draft, lets a manager review a newer description, and retries against it', async () => {
  const fixture = await taskComposerFixture()
  fixtures.push(fixture)
  const save = vi.fn<SaveMemberDescription>().mockResolvedValueOnce({ status: 'conflict' })
    .mockResolvedValueOnce({ status: 'failed' }).mockResolvedValueOnce({ status: 'saved' })
  const member = { principalId: 'reviewer', name: 'Reviewer', role: 'member', status: 'active', human: true } as const
  const view = (roleDescription: string) => <SpaceMembers store={createSpaceActions(fixture.store)} t={t} name={null}
    spaceId={fixture.spaceId} spaceTitle="Fixture" startSso={undefined} useResource={vi.fn()}
    viewerRole="owner" viewerId="owner" credentialIds={[]} error={null} onBack={vi.fn()} initialInvite={false}
    members={[{ ...member, roleDescription }]} saveDescription={save} />
  const rendered = render(view('Initial description'))
  fireEvent.click(screen.getByRole('button', { name: t('space.memberActions', { name: member.name }) }))
  fireEvent.click(screen.getByRole('menuitem', { name: en['space.memberDescriptionEdit'] }))
  const sheet = screen.getByRole('dialog', { name: en['space.memberDescriptionEdit'] })
  const input = within(sheet).getByRole('textbox', { name: en['space.memberDescription'] })
  fireEvent.change(input, { target: { value: 'My draft' } })
  await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: en['space.save'] })) })
  rendered.rerender(view('Concurrent description'))
  expect(within(sheet).getByRole('alert').textContent).toBe(en['space.memberDescriptionConflict'])
  expect(within(sheet).getByText('Concurrent description')).toBeTruthy()
  expect((input as HTMLTextAreaElement).value).toBe('My draft')
  fireEvent.click(within(sheet).getByRole('button', { name: en['space.memberDescriptionContinue'] }))
  await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: en['space.save'] })) })
  expect(within(sheet).getByRole('alert').textContent).toBe(en['space.memberDescriptionFailed'])
  expect((input as HTMLTextAreaElement).value).toBe('My draft')
  await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: en['editor.retry'] })) })
  expect(save.mock.calls).toEqual([
    ['reviewer', 'My draft', 'Initial description'],
    ['reviewer', 'My draft', 'Concurrent description'],
    ['reviewer', 'My draft', 'Concurrent description'],
  ])
  expect(screen.queryByRole('dialog', { name: en['space.memberDescriptionEdit'] })).toBeNull()
})

it('centers member identity actions and returns focus to the same member', async () => {
  const fixture = await taskComposerFixture()
  fixtures.push(fixture)
  const member = { principalId: 'reviewer', name: 'Reviewer', role: 'member', status: 'active', human: true, roleDescription: '' } as const
  render(<SpaceMembers store={createSpaceActions(fixture.store)} t={t} name={null}
    spaceId={fixture.spaceId} spaceTitle="Fixture" startSso={undefined} useResource={vi.fn()}
    viewerRole="owner" viewerId="owner" credentialIds={[member.principalId]} error={null} onBack={vi.fn()} initialInvite={false}
    members={[member]} saveDescription={undefined} />)
  const anchor = screen.getByRole('button', { name: t('space.memberActions', { name: member.name }) })
  const remove = t('space.memberRemoveConfirm', { name: member.name })
  for (const [action, title] of [
    [en['space.memberEditName'], en['space.memberEditName']],
    [en['space.memberResetPassword'], en['space.memberResetPassword']],
    [en['member.remove'], remove],
  ] as const) {
    fireEvent.click(anchor)
    fireEvent.click(screen.getByRole('menuitem', { name: action }))
    const dialog = screen.getByRole('dialog', { name: title })
    expect(dialog.parentElement?.getAttribute('data-placement')).toBe('center')
    if (title === remove) expect(within(dialog).getByText(en['space.memberRemoveConsequences'])).toBeTruthy()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: title })).toBeNull()
    expect(document.activeElement).toBe(anchor)
  }
})

it('lets a member rename only themselves', async () => {
  const fixture = await taskComposerFixture()
  fixtures.push(fixture)
  const people = [{ principalId: 'self', name: 'Self', role: 'member', status: 'active', human: true, roleDescription: '' },
    { principalId: 'peer', name: 'Peer', role: 'member', status: 'active', human: true, roleDescription: '' }] as const
  render(<SpaceMembers store={createSpaceActions(fixture.store)} t={t} name={null}
    spaceId={fixture.spaceId} spaceTitle="Fixture" startSso={undefined} useResource={vi.fn()}
    viewerRole="member" viewerId="self" credentialIds={[]} error={null} onBack={vi.fn()} initialInvite={false}
    members={people} saveDescription={undefined} />)
  fireEvent.click(screen.getByRole('button', { name: t('space.memberActions', { name: 'Self' }) }))
  expect(screen.getByRole('menuitem', { name: en['space.memberEditName'] })).toBeTruthy()
  expect(screen.queryByRole('button', { name: t('space.memberActions', { name: 'Peer' }) })).toBeNull()
})

it('does not mislabel an owner row as You or Signed in when viewerId is null', async () => {
  const fixture = await taskComposerFixture()
  fixtures.push(fixture)
  const people = [{ principalId: 'owner', name: 'Owner', role: 'owner', status: 'active', human: true, roleDescription: '' }] as const
  render(<SpaceMembers store={createSpaceActions(fixture.store)} t={t} name={null}
    spaceId={fixture.spaceId} spaceTitle="Fixture" startSso={undefined} useResource={vi.fn()}
    viewerRole={undefined} viewerId={null} credentialIds={[]} error={null} onBack={vi.fn()} initialInvite={false}
    members={people} saveDescription={undefined} />)
  expect(screen.queryByText(en['space.wizardYou'])).toBeNull()
  expect(screen.queryByText(en['space.memberSignedIn'])).toBeNull()
  expect(screen.getByText(en['space.memberActive'])).toBeTruthy()
})

it('shows every member again from the empty member search', async () => {
  const fixture = await taskComposerFixture()
  fixtures.push(fixture)
  const member = { principalId: 'reviewer', name: 'Reviewer', role: 'member', status: 'active', human: true, roleDescription: '' } as const
  render(<SpaceMembers store={createSpaceActions(fixture.store)} t={t} name={null}
    spaceId={fixture.spaceId} spaceTitle="Fixture" startSso={undefined} useResource={vi.fn()}
    viewerRole="owner" viewerId="owner" credentialIds={[]} error={null} onBack={vi.fn()} initialInvite={false}
    members={[member]} saveDescription={undefined} />)
  const search = screen.getByRole<HTMLInputElement>('searchbox', { name: en['space.memberSearch'] })
  fireEvent.change(search, { target: { value: 'nobody' } })
  expect(screen.getByRole('heading', { name: en['space.memberEmpty'] })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['search.clearFilters'] }))
  expect(search.value).toBe('')
  expect(screen.getByText('Reviewer')).toBeTruthy()
})

it('hides Sign in for a signed-in viewer and shows Switch member only when another Space-local identity exists', async () => {
  const fixture = await taskComposerFixture()
  fixtures.push(fixture)
  const owner = { principalId: 'owner', name: 'Owner', role: 'owner', status: 'active', human: true, roleDescription: '' } as const
  const invited = { principalId: 'invited', name: 'Invited', role: 'member', status: 'active', human: true, roleDescription: '', email: 'inv@acme.co', pendingInvitation: true } as const

  // Unauthenticated visitor (viewerId === null) gets Sign in
  const view = render(<SpaceMembers store={createSpaceActions(fixture.store)} t={t} name={null}
    spaceId={fixture.spaceId} spaceTitle="Fixture" startSso={undefined} useResource={vi.fn()}
    viewerRole={undefined} viewerId={null} credentialIds={[]} error={null} onBack={vi.fn()} initialInvite={false}
    members={[owner]} saveDescription={undefined} />)
  expect(screen.getByRole('button', { name: en['member.login'] })).toBeTruthy()

  // Signed-in sole owner with no other credentialed/invited members and no SSO gets neither Sign in nor Switch member
  view.rerender(<SpaceMembers store={createSpaceActions(fixture.store)} t={t} name={null}
    spaceId={fixture.spaceId} spaceTitle="Fixture" startSso={undefined} useResource={vi.fn()}
    viewerRole="owner" viewerId="owner" credentialIds={[]} error={null} onBack={vi.fn()} initialInvite={false}
    members={[owner]} saveDescription={undefined} />)
  expect(screen.queryByRole('button', { name: en['member.login'] })).toBeNull()
  expect(screen.queryByRole('button', { name: en['space.loginSwitchMember'] })).toBeNull()
  expect(screen.getByRole('button', { name: en['space.inviteMember'] })).toBeTruthy()

  // Signed-in owner when an invited/credentialed member exists gets Switch member, never Sign in
  view.rerender(<SpaceMembers store={createSpaceActions(fixture.store)} t={t} name={null}
    spaceId={fixture.spaceId} spaceTitle="Fixture" startSso={undefined} useResource={vi.fn()}
    viewerRole="owner" viewerId="owner" credentialIds={[invited.principalId]} error={null} onBack={vi.fn()} initialInvite={false}
    members={[owner, invited]} saveDescription={undefined} />)
  expect(screen.queryByRole('button', { name: en['member.login'] })).toBeNull()
  expect(screen.getByRole('button', { name: en['space.loginSwitchMember'] })).toBeTruthy()
  expect(screen.getByText(en['space.invitePending'])).toBeTruthy()
})
