// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** The org change log: rows, filters, paging, and its failure and empty surfaces. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { Activity, activityText, ago } from '../src/client/Activity.tsx'
import { controller, people, t } from './support.client.tsx'

afterEach(cleanup)

const row = (id: string, over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id, at: Date.now() - 3 * 3_600_000, actor: { kind: 'human', id: 'yuki' }, op: 'createAgent', kind: 'routine', result: 'applied',
  target: { kind: 'person', id: 'x', label: 'x' }, text: { key: 'people.agent-created', params: { name: 'Scout' } }, undoable: true, ...over,
} as ActivityEntry)

describe('activityText and ago', () => {
  it('renders a known key, localizes known Space/Doc/Org op names, and never prints raw camelCase op names', () => {
    expect(activityText(t, row('a'))).toBe('Created agent Scout')
    expect(activityText(t, row('w', { op: 'writeDoc', text: { key: 'space.doc-written' } }))).toBe('Edited a document')
    expect(activityText(t, row('b', { text: { key: 'other.thing' } }))).toBe('Created an agent')
    expect(activityText(t, row('c', { op: 'setAutonomy', text: { key: 'other.thing' } }))).toBe('Updated permission mode')
    expect(activityText(t, row('d', { op: 'bindSessionAgent', text: { key: 'other.thing' } }))).not.toContain('bindSessionAgent')
  })
  it('describes minutes, hours, and days', () => {
    expect(ago(Date.now() - 5 * 60_000)).toMatch(/5 minutes ago/)
    expect(ago(Date.now() - 3 * 3_600_000)).toMatch(/3 hours ago/)
    expect(ago(Date.now() - 2 * 86_400_000)).toMatch(/2 days ago/)
  })
})

describe('Activity', () => {
  it('lists rows, filters them, and pages on request', async () => {
    const entries = [
      row('1'),
      row('2', { result: 'pending', actor: { kind: 'agent', id: 'scout' } }),
      row('3', { result: 'denied', actor: { kind: 'system', id: 'sys' } }),
      row('4', { actor: { kind: 'human', id: 'ghost' } }),
    ]
    const activity = vi.fn(async (_id?: string, cursor?: string) => cursor === undefined ? { ok: true as const, items: entries, nextCursor: 'c1' } : { ok: true as const, items: [row('5')], nextCursor: null })
    render(<Activity t={t} commands={controller({ activity })} people={people} />)
    await waitFor(() => { expect(screen.getAllByText('Yuki Lin').length).toBeGreaterThan(0) })
    expect(screen.getByText('System')).toBeTruthy()
    expect(screen.getByText('ghost')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Pending' }))
    expect(screen.queryByText('System')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Agent changes' }))
    expect(screen.getByText('Scout', { selector: 'span span' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => { expect(activity).toHaveBeenLastCalledWith(undefined, 'c1') })
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull() })
  })

  it('keeps member telemetry out of the organization log and pages past it', async () => {
    const noise = row('n', { op: 'reportPresence', target: { kind: 'proactive', id: 'yuki' } as ActivityEntry['target'], text: { key: 'proactive.presence-updated' } })
    const chat = row('m', { actor: { kind: 'agent', id: 'scout' }, op: 'sendMessage', target: { kind: 'message', id: 'm' } as ActivityEntry['target'], text: { key: 'comms.message-sent' } })
    const activity = vi.fn(async (_id?: string, cursor?: string) => cursor === undefined
      ? { ok: true as const, items: [noise, chat], nextCursor: 'c1' }
      : { ok: true as const, items: [row('1'), row('2', { actor: { kind: 'agent', id: 'scout' }, target: { kind: 'goal', id: 'g' } as ActivityEntry['target'], op: 'createGoal', text: { key: 'goals.created' } })], nextCursor: null })
    render(<Activity t={t} commands={controller({ activity })} people={people} />)
    await waitFor(() => { expect(screen.getByText('Created agent Scout')).toBeTruthy() })
    expect(screen.getAllByText('Created agent Scout')).toHaveLength(1)
    expect(screen.getByText('Scout', { selector: 'span span' })).toBeTruthy()
    expect(screen.queryByText('reportPresence')).toBeNull()
    expect(screen.queryByText('Sent a message')).toBeNull()
    expect(activity).toHaveBeenLastCalledWith(undefined, 'c1')
  })

  it('shows the empty state, and the compact empty and error lines', async () => {
    const empty = controller()
    const { unmount } = render(<Activity t={t} commands={empty} people={people} />)
    expect(screen.getByLabelText('Loading the activity')).toBeTruthy()
    await waitFor(() => { expect(screen.getByText('No changes recorded yet')).toBeTruthy() })
    unmount()
    render(<Activity t={t} commands={empty} people={people} entityId="scout" compact />)
    await waitFor(() => { expect(screen.getByText('No changes yet.')).toBeTruthy() })
    expect(empty.activity).toHaveBeenCalledWith('scout', undefined)
  })

  it('reports a failed read and retries it', async () => {
    const activity = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, items: [row('1')], nextCursor: null })
    const { unmount } = render(<Activity t={t} commands={controller({ activity })} people={people} />)
    await waitFor(() => { expect(screen.getByText('Could not read the activity')).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => { expect(screen.getAllByText('Yuki Lin').length).toBeGreaterThan(0) })
    unmount()
    render(<Activity t={t} commands={controller({ activity: vi.fn(async () => ({ ok: false })) })} people={people} compact />)
    await waitFor(() => { expect(screen.getByText('Could not read the activity')).toBeTruthy() })
  })

  it('surfaces undo success and failure via onNotice and standalone Toast', async () => {
    const undo = vi.fn()
      .mockResolvedValueOnce({ ok: false, key: 'reason.undo.changed-since' as const })
      .mockResolvedValueOnce({ ok: true, value: null })
    const activity = vi.fn(async () => ({ ok: true as const, items: [row('1')], nextCursor: null }))
    const { unmount } = render(<Activity t={t} commands={controller({ activity, undo })} people={people} />)
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy() })

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Cannot undo because later changes were made.')).toBeTruthy()
    expect(activity).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Undone')).toBeTruthy()
    await waitFor(() => { expect(activity).toHaveBeenCalledTimes(2) })
    unmount()

    const onNotice = vi.fn()
    const undo2 = vi.fn().mockResolvedValueOnce({ ok: false, key: 'reason.undo.blocked' as const })
    render(<Activity t={t} commands={controller({ activity, undo: undo2 })} people={people} onNotice={onNotice} />)
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => {
      expect(onNotice).toHaveBeenCalledWith({ ok: false, key: 'reason.undo.blocked' }, 'Undone')
    })
  })
})
