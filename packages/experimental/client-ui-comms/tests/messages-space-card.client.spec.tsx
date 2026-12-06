// @vitest-environment jsdom
/** Clickable Space Document Card rendering in group/DM message bubbles when `refs` carries `{ kind: 'page', id }`. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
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

describe('Space document reference card in ThreadBody', () => {
  it('renders a clickable Space document card for page refs and opens the referenced page', () => {
    const onOpenSpacePage = vi.fn()
    const people: readonly PersonEntity[] = [
      { id: EntityId('u1'), rev: 1, kind: 'human', name: 'Owner', status: 'active', self: true },
      { id: EntityId('c1'), rev: 1, kind: 'agent', name: 'test role C', status: 'active', self: false },
    ]
    const group: GroupEntity = {
      id: EntityId('g1'), rev: 1, kind: 'group', name: 'Chat测试', members: ['u1', 'c1'],
      lead: 'c1', left: [], trashed: false, readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false,
    }
    const msg: MessageEntity = {
      id: EntityId('m1'), rev: 1, conv: 'g1', from: 'c1', text: '已在空间生成最新成果进展表。',
      at: 1_700_000_000_000, edited: false, deleted: false, rx: {}, files: [], attachments: [],
      refs: [{ kind: 'page', id: 'page-42' }], card: false,
    }

    render(
      <ThreadBody
        t={t}
        dir={createDirectory(people)}
        self="u1"
        group={group}
        messages={[msg]}
        all={[msg]}
        editing={undefined}
        needsDm={undefined}
        onOpenConv={vi.fn()}
        onReact={vi.fn()}
        onPin={vi.fn()}
        onEdit={vi.fn()}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onDelete={vi.fn()}
        onRestore={vi.fn()}
        onThread={vi.fn()}
        onOpenSpacePage={onOpenSpacePage}
        resolveSpacePageTitle={id => id === 'page-42' ? '最新成果进展表' : undefined}
      />,
    )

    const card = screen.getByTestId('space-page-card')
    expect(card.getAttribute('data-page-id')).toBe('page-42')
    expect(card.textContent).toContain('最新成果进展表')
    expect(card.textContent).toContain('Open in Space')

    fireEvent.click(card)
    expect(onOpenSpacePage).toHaveBeenCalledWith('page-42')
  })
})
