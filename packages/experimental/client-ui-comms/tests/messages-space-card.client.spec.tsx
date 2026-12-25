// @vitest-environment jsdom
/** Polymorphic entity card and chip rendering in ThreadBody for message `refs`, `sessionLinks`, and `runs`. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntitySurfaceContext, type EntitySurfaceHost, type EntitySurfaceRef } from '@moonweaveai/orsus-client-ui-primitives'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { createDirectory } from '../src/messages/model.ts'
import { en } from '../src/messages/locales.ts'
import { ThreadBody } from '../src/messages/Thread.tsx'
import type { GroupEntity, MessageEntity, PersonEntity } from '../src/messages/entities.ts'
import type { MessagesT } from '../src/messages/types.ts'

afterEach(cleanup)

const t: MessagesT = (key, params) => {
  let out = en[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

describe('Polymorphic entity cards and chips in ThreadBody', () => {
  it('renders Space document page refs and inline entity refs via EntitySurfaceContext with zero callback prop-drilling', () => {
    const opened: { readonly ref: EntitySurfaceRef; readonly mode?: 'peek' | 'main' | undefined }[] = []
    const host: EntitySurfaceHost = {
      renderChip: props => (
        <button
          type="button"
          data-testid={`entity-chip-${props.kind}-${props.id}`}
          onClick={() => { opened.push({ ref: props, mode: 'peek' }) }}
        >
          {props.kind === 'session' ? 'Launch review session' : props.id}
        </button>
      ),
      renderEmbed: props => (
        <button
          type="button"
          data-testid="space-page-card"
          data-entity-kind={props.kind}
          data-page-id={props.id}
          onClick={() => { opened.push({ ref: props, mode: 'peek' }) }}
        >
          {props.id === 'page-42' ? '最新成果进展表' : props.label}
        </button>
      ),
      open: (ref, mode) => { opened.push({ ref, mode }) },
    }
    const people: readonly PersonEntity[] = [
      { id: EntityId('u1'), rev: 1, kind: 'human', name: 'Owner', status: 'active', self: true },
      { id: EntityId('c1'), rev: 1, kind: 'agent', name: 'test role C', status: 'active', self: false },
    ]
    const group: GroupEntity = {
      id: EntityId('g1'), rev: 1, kind: 'group', name: 'Chat测试', members: ['u1', 'c1'],
      lead: 'c1', left: [], trashed: false, readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false,
      sessionLinks: [{ sessionId: 'ses-99887766', linkedAt: 1_700_000_000_000, linkedBy: 'u1' }],
    }
    const msg: MessageEntity = {
      id: EntityId('m1'), rev: 1, conv: 'g1', from: 'c1', text: '已在空间生成最新成果进展表。',
      at: 1_700_000_000_000, edited: false, deleted: false, rx: {}, files: [], attachments: [],
      runs: [{ resident: 'c1', sessionId: 'ses-run-4455', via: 'direct' }],
      refs: [{ kind: 'page', id: 'page-42' }, { kind: 'task', id: 'CAN-7' }],
      card: false,
    }

    const { container } = render(
      <EntitySurfaceContext.Provider value={host}>
        <ThreadBody
          t={t}
          dir={createDirectory(people)}
          self="u1"
          group={group}
          messages={[msg]}
          all={[msg]}
          editing={undefined}
          needing={[]} onOpenNeed={vi.fn()}
          onReact={vi.fn()}
          onPin={vi.fn()}
          onEdit={vi.fn()}
          onSaveEdit={vi.fn()}
          onCancelEdit={vi.fn()}
          onDelete={vi.fn()}
          onRestore={vi.fn()}
          onQuote={vi.fn()}
          onThread={vi.fn()}
        />
      </EntitySurfaceContext.Provider>,
    )

    // Raw sessionIds never leak into visible text.
    expect(container.textContent).not.toContain('ses-99887766')
    expect(container.textContent).not.toContain('ses-run-4455')

    const linkedChip = screen.getByTestId('entity-chip-session-ses-99887766')
    expect(linkedChip.textContent).toBe('Launch review session')
    fireEvent.click(linkedChip)

    // Expand execution trace bar on Agent reply and verify run.sessionId renders as EntityChip rather than raw ID.
    fireEvent.click(screen.getByRole('button', { name: en['trace.toggleAria'] }))
    expect(container.textContent).not.toContain('ses-run-4455')
    const runChip = screen.getByTestId('entity-chip-session-ses-run-4455')
    fireEvent.click(runChip)

    const card = screen.getByTestId('space-page-card')
    expect(card.getAttribute('data-entity-kind')).toBe('doc')
    expect(card.getAttribute('data-page-id')).toBe('page-42')
    expect(card.textContent).toContain('最新成果进展表')
    fireEvent.click(card)

    const taskChip = screen.getByTestId('entity-chip-task-CAN-7')
    fireEvent.click(taskChip)

    expect(opened.map(entry => `${entry.ref.kind}:${entry.ref.id}`)).toEqual([
      'session:ses-99887766',
      'session:ses-run-4455',
      'doc:page-42',
      'task:CAN-7',
    ])
  })
})
