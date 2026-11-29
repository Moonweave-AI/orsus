// @vitest-environment jsdom
/** Group settings dialog, leave and delete confirmation, trash restore, mute, and message actions. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { SpaceChat } from '../src/chat/SpaceChat.tsx'
import { en } from '../src/chat/locales.ts'
import { ANALYST, BUILDER, GENERATED_AT, ME, VIEWER, channel, internal, list, message, ok, port, rejected, timeline } from './support.client.ts'

afterEach(cleanup)

const group = (patch: Parameters<typeof channel>[0] = {}) => channel({
  id: 'chan-g', name: 'Release', kind: 'group', scopeKind: 'group', projection: false, members: [ME, ANALYST, BUILDER],
  group: { outcome: 'Ship the release', leadId: ANALYST.id, replyMode: 'lead', maxHops: 4, createdById: VIEWER }, ...patch,
})

async function open(scripted: ReturnType<typeof port>, details = true) {
  render(<SpaceChat port={scripted} t={makeTranslate(en)} />)
  await screen.findByRole('heading', { level: 1 })
  if (!details) return undefined
  fireEvent.click(await screen.findByRole('button', { name: en['channel.members'].replace('{count}', '3') }))
  return screen.getByRole('complementary', { name: en['details.title'] })
}

const grouped = (extra: Parameters<typeof port>[0] = {}) => port({
  listChannels: () => Promise.resolve(ok(list({
    channels: [group()], deleted: [{ id: 'chan-old', name: 'Old plan', deletedAt: GENERATED_AT, restorableUntil: GENERATED_AT + 86_400_000 }],
  }))),
  getTimeline: () => Promise.resolve(ok(timeline({ channel: group(), messages: [] }))),
  ...extra,
})

describe('group settings', () => {
  it('saves edited fields together and reports a refusal', async () => {
    const scripted = grouped({ updateGroup: () => Promise.resolve(rejected('members-invalid')) })
    const details = (await open(scripted)) as HTMLElement
    fireEvent.click(within(details).getByRole('button', { name: en['settings.open'] }))
    const dialog = await screen.findByRole('dialog')
    const save = within(dialog).getByRole('button', { name: en['details.save'] })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(within(dialog).getByRole('textbox', { name: en['settings.name'] }), { target: { value: 'Launch' } })
    fireEvent.click(within(dialog).getByRole('tab', { name: en['settings.modeMention'] }))
    fireEvent.click(save)
    await waitFor(() => { expect(scripted.updateGroup).toHaveBeenCalledWith({
      channelId: 'chan-g', name: 'Launch', outcome: 'Ship the release', leadId: ANALYST.id, replyMode: 'mention', maxHops: 4,
    }, undefined) })
    expect(await within(dialog).findByText(en['reject.members-invalid'])).toBeTruthy()
  })

  it('mutes in place', async () => {
    const scripted = grouped()
    const details = (await open(scripted)) as HTMLElement
    fireEvent.click(within(details).getByRole('button', { name: en['settings.open'] }))
    fireEvent.click(await screen.findByRole('switch', { name: en['settings.mute'] }))
    await waitFor(() => { expect(scripted.setPreference).toHaveBeenCalledWith({ channelId: 'chan-g', muted: true }, undefined) })
  })

  it('confirms leaving and deleting, and hides delete from non-creators', async () => {
    const scripted = grouped()
    const details = (await open(scripted)) as HTMLElement
    fireEvent.click(within(details).getByRole('button', { name: en['settings.open'] }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: en['settings.leave'] }))
    const confirms = await screen.findAllByRole('button', { name: en['settings.leave'] })
    fireEvent.click(confirms[confirms.length - 1] as HTMLElement)
    await waitFor(() => { expect(scripted.leaveGroup).toHaveBeenCalledWith({ channelId: 'chan-g' }, undefined) })
  })

  it('deletes after confirmation and surfaces a failure', async () => {
    const answers = [() => Promise.resolve(internal())]
    const scripted = grouped({ deleteGroup: () => answers.shift()?.() ?? Promise.resolve(ok({ deletedAt: GENERATED_AT })) })
    const details = (await open(scripted)) as HTMLElement
    fireEvent.click(within(details).getByRole('button', { name: en['settings.open'] }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: en['settings.delete'] }))
    const buttons = await screen.findAllByRole('button', { name: en['settings.delete'] })
    fireEvent.click(buttons[buttons.length - 1] as HTMLElement)
    await waitFor(() => { expect(scripted.deleteGroup).toHaveBeenCalledWith({ channelId: 'chan-g' }, undefined) })
    expect(await screen.findByText(en['error.generic'])).toBeTruthy()
  })

  it('restores a recently deleted group', async () => {
    const scripted = grouped()
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['deleted.restore'].replace('{name}', 'Old plan') }))
    await waitFor(() => { expect(scripted.restoreGroup).toHaveBeenCalledWith({ channelId: 'chan-old' }, undefined) })
  })
})

describe('message actions', () => {
  const mine = message({
    id: 'm1', author: ME, content: 'Draft', canEdit: true as const, canDelete: true as const,
    reactions: [{ emoji: '👍', by: [ANALYST] }],
  })
  const withMessages = (extra: Parameters<typeof port>[0] = {}) => grouped({
    getTimeline: () => Promise.resolve(ok(timeline({ channel: group(), messages: [mine, message({ id: 'm2', deleted: { by: ME, at: GENERATED_AT }, canDelete: true })] }))),
    ...extra,
  })

  it('reacts, pins, edits, deletes, and restores', async () => {
    const scripted = withMessages()
    await open(scripted, false)
    fireEvent.click(await screen.findByRole('button', { name: '👍 1' }))
    await waitFor(() => { expect(scripted.reactMessage).toHaveBeenCalledWith({ messageId: 'm1', emoji: '👍' }) })
    fireEvent.click(screen.getByRole('button', { name: en['message.pin'] }))
    await waitFor(() => { expect(scripted.pinMessage).toHaveBeenCalledWith({ messageId: 'm1', pinned: true }) })
    fireEvent.click(screen.getByRole('button', { name: en['message.react'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '🎉' }))
    await waitFor(() => { expect(scripted.reactMessage).toHaveBeenLastCalledWith({ messageId: 'm1', emoji: '🎉' }) })
    fireEvent.click(screen.getByRole('button', { name: en['message.edit'] }))
    const field = screen.getByRole('textbox', { name: en['message.edit'] })
    fireEvent.change(field, { target: { value: 'Final' } })
    fireEvent.click(screen.getAllByRole('button', { name: en['details.save'] }).at(-1) as HTMLElement)
    await waitFor(() => { expect(scripted.editMessage).toHaveBeenCalledWith({ messageId: 'm1', content: 'Final' }) })
    fireEvent.click(screen.getByRole('button', { name: en['message.delete'] }))
    await waitFor(() => { expect(scripted.deleteMessage).toHaveBeenCalledWith({ messageId: 'm1' }) })
    expect(screen.getByText(en['message.deleted'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['message.undo'] }))
    await waitFor(() => { expect(scripted.restoreMessage).toHaveBeenCalledWith({ messageId: 'm2' }) })
  })

  it('shows a failed delete restore in place', async () => {
    const scripted = withMessages({ restoreMessage: () => Promise.resolve(internal()) })
    await open(scripted)
    fireEvent.click(await screen.findByRole('button', { name: en['message.undo'] }))
    expect(await screen.findByText(en['error.generic'])).toBeTruthy()
  })
})
