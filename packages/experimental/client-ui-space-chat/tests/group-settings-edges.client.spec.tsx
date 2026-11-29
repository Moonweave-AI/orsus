// @vitest-environment jsdom
/** GroupSettings rendered directly: save success, non-creator, abort, rejection, cancel, and hop options. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { GroupSettings } from '../src/chat/GroupSettings.tsx'
import { en } from '../src/chat/locales.ts'
import type { ChatChannelView } from '../src/chat/types.ts'
import { ANALYST, BUILDER, ME, VIEWER, channel, list, port } from './support.client.ts'

// jsdom has no CSS.escape, which react-aria's popover code calls when the hop list opens.
if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

afterEach(cleanup)

const group = (patch: Parameters<typeof channel>[0] = {}): ChatChannelView => channel({
  id: 'chan-g', name: 'Release', kind: 'group', scopeKind: 'group', projection: false, members: [ME, ANALYST, BUILDER],
  group: { outcome: 'Ship', leadId: ANALYST.id, replyMode: 'lead', maxHops: 3, createdById: VIEWER }, ...patch,
})

function mountSettings(options: {
  readonly channel?: ChatChannelView
  readonly viewerId?: string
  readonly scripted?: ReturnType<typeof port>
  readonly accessSignal?: AbortSignal
  readonly maxHandoffHops?: number
} = {}) {
  const scripted = options.scripted ?? port()
  const onChanged = vi.fn()
  const onListChanged = vi.fn()
  const onClose = vi.fn()
  render(<GroupSettings channel={options.channel ?? group()} list={list({ maxHandoffHops: options.maxHandoffHops ?? 8 })}
    viewerId={options.viewerId ?? VIEWER} port={scripted} t={makeTranslate(en)} accessSignal={options.accessSignal}
    onChanged={onChanged} onListChanged={onListChanged} onClose={onClose} />)
  return { scripted, onChanged, onListChanged, onClose }
}

describe('group settings component', () => {
  it('renders nothing for a conversation without group settings', () => {
    const { onClose } = mountSettings({ channel: channel() })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('lists the current hop cap and saves a changed one, then closes', async () => {
    const { scripted, onChanged, onClose } = mountSettings({ maxHandoffHops: 2 })
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(en['settings.hops']) }))
    const options = await screen.findAllByRole('option')
    expect(options.map(option => option.textContent)).toEqual(['1', '2', '3'])
    fireEvent.click(options[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: en['details.save'] }))
    await waitFor(() => { expect(scripted.updateGroup).toHaveBeenCalledWith(expect.objectContaining({ channelId: 'chan-g', maxHops: 1 }), undefined) })
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(onChanged).toHaveBeenCalledOnce()
  })

  it('applies mute through the preference call and reports the muted group', async () => {
    const { onChanged } = mountSettings()
    fireEvent.click(screen.getByRole('switch', { name: en['settings.mute'] }))
    await waitFor(() => { expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ id: 'chan-g', muted: true })) })
  })

  it('offers no delete to a non-creator and cancels a pending leave', async () => {
    mountSettings({ viewerId: 'someone-else' })
    expect(screen.queryByRole('button', { name: en['settings.delete'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['settings.leave'] }))
    const confirm = await screen.findByRole('dialog', { name: en['settings.leaveTitle'].replace('{name}', 'Release') })
    fireEvent.click(within(confirm).getByRole('button', { name: en['action.cancel'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['settings.leaveTitle'].replace('{name}', 'Release') })).toBeNull() })
  })

  it('leaves, then reloads the list and closes after a confirmed deletion', async () => {
    const { scripted, onListChanged, onClose } = mountSettings()
    fireEvent.click(screen.getByRole('button', { name: en['settings.delete'] }))
    const confirms = await screen.findAllByRole('button', { name: en['settings.delete'] })
    fireEvent.click(confirms[confirms.length - 1] as HTMLElement)
    await waitFor(() => { expect(scripted.deleteGroup).toHaveBeenCalled() })
    await waitFor(() => { expect(onListChanged).toHaveBeenCalled() })
    expect(onClose).toHaveBeenCalled()
  })

  it('confirms leaving and updates the group, list, and dialog', async () => {
    const { scripted, onChanged, onListChanged, onClose } = mountSettings()
    fireEvent.click(screen.getByRole('button', { name: en['settings.leave'] }))
    const confirms = await screen.findAllByRole('button', { name: en['settings.leave'] })
    fireEvent.click(confirms[confirms.length - 1] as HTMLElement)
    await waitFor(() => { expect(scripted.leaveGroup).toHaveBeenCalled() })
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(onChanged).toHaveBeenCalled()
    expect(onListChanged).toHaveBeenCalled()
  })

  it('shows a generic error when the call throws and ignores results after access ends', async () => {
    const failing = port({ setPreference: () => Promise.reject(new Error('down')) })
    const first = mountSettings({ scripted: failing })
    fireEvent.click(screen.getByRole('switch', { name: en['settings.mute'] }))
    expect(await screen.findByText(en['error.generic'])).toBeTruthy()
    expect(first.onChanged).not.toHaveBeenCalled()
    cleanup()
    const lease = new AbortController()
    const late = mountSettings({
      accessSignal: lease.signal,
      scripted: port({ setPreference: () => { lease.abort(); return Promise.reject(new Error('late')) } }),
    })
    fireEvent.click(screen.getByRole('switch', { name: en['settings.mute'] }))
    await waitFor(() => { expect(late.scripted.setPreference).toHaveBeenCalled() })
    expect(screen.queryByText(en['error.generic'])).toBeNull()
    cleanup()
    const aborted = new AbortController()
    const ok = mountSettings({
      accessSignal: aborted.signal,
      scripted: port({ setPreference: () => { aborted.abort(); return Promise.resolve({ ok: true, value: { pinned: false, hidden: false,
        muted: true } }) } }),
    })
    fireEvent.click(screen.getByRole('switch', { name: en['settings.mute'] }))
    await waitFor(() => { expect(ok.scripted.setPreference).toHaveBeenCalled() })
    expect(ok.onChanged).not.toHaveBeenCalled()
  })

  it('ignores a confirmed leave while another call is still running', async () => {
    let finish: (value: { ok: true; value: { pinned: boolean; hidden: boolean; muted: boolean } }) => void = () => undefined
    const pending = new Promise<{ ok: true; value: { pinned: boolean; hidden: boolean; muted: boolean } }>((resolve) => {
      finish = resolve
    })
    const { scripted } = mountSettings({ scripted: port({ setPreference: () => pending }) })
    fireEvent.click(screen.getByRole('switch', { name: en['settings.mute'] }))
    fireEvent.click(screen.getByRole('button', { name: en['settings.leave'] }))
    const confirms = await screen.findAllByRole('button', { name: en['settings.leave'] })
    fireEvent.click(confirms[confirms.length - 1] as HTMLElement)
    expect(scripted.leaveGroup).not.toHaveBeenCalled()
    finish({ ok: true, value: { pinned: false, hidden: false, muted: true } })
    await waitFor(() => { expect(scripted.setPreference).toHaveBeenCalledOnce() })
  })
})
