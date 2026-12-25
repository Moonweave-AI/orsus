// @vitest-environment jsdom
/** Exact-change cards in the Inbox approval card. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en as approvalEn } from '@moonweaveai/orsus-client-ui-approval/src/client/locales.ts'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { InboxEntity } from '../src/inbox/kinds.ts'
import { ApprovalCard } from '../src/inbox/ApprovalCard.tsx'
import { en as inboxEn } from '../src/inbox/locales.ts'
import type { ApprovalCards } from '../src/inbox/approval-cards.ts'

afterEach(cleanup)

const cardT: ApprovalCards['t'] = (key, params) => approvalEn[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name]))

function entry(toolName: string, args: Record<string, unknown> | undefined, freshApproval = true): InboxEntity {
  return {
    id: EntityId('in-1'), rev: 1, kind: 'approval', agent: 'scout', title: `Run ${toolName}`, body: 'Scout asks', status: 'open', at: 1000,
    unread: true, later: false, repeatable: false, dismissed: false, questions: [], actions: 0,
    ...args === undefined ? {} : { toolCall: { sessionId: 'sess', toolName, arguments: JSON.stringify(args), freshApproval } },
  }
}

describe('Inbox approval card', () => {
  const t = makeTranslate(inboxEn)
  function inbox(current: InboxEntity, cards: ApprovalCards | undefined): void {
    render(<ApprovalCard item={current} agent={undefined} approver="Alice" t={t} globalKeys={false} onAllow={() => undefined}
      onDeny={() => undefined} cards={cards} />)
  }

  it('shows the card with the complete arguments one disclosure away, and opens the takeover', () => {
    const current = entry('environment', { action: 'request_change', change: 'add_gpu', gpus: 2, note: 'extra' })
    const onOpenTakeover = vi.fn()
    inbox(current, { t: cardT, onOpenTakeover })
    expect(screen.getByText('gpus: 2')).toBeTruthy()
    expect(screen.getByText('note')).toBeTruthy()
    expect(document.querySelector('[data-approval-raw] pre')?.textContent).toBe(current.toolCall?.arguments)
    expect(document.querySelectorAll('pre')).toHaveLength(1)
    cleanup()
    const checkout = entry('checkout', { merchant: 'Shop', total: '9' })
    inbox(checkout, { t: cardT, onOpenTakeover })
    fireEvent.click(screen.getByRole('button', { name: approvalEn['card.takeover'] }))
    expect(onOpenTakeover).toHaveBeenCalledWith(checkout)
  })

  it('keeps the raw arguments when no card applies', () => {
    inbox(entry('read', { path: 'a.txt' }, false), { t: cardT })
    expect(screen.getByText(/a\.txt/)).toBeTruthy()
    expect(document.querySelector('[data-approval-card]')).toBeNull()
    cleanup()
    inbox(entry('checkout', { merchant: 'Shop' }), { t: cardT })
    expect(screen.queryByRole('button', { name: approvalEn['card.takeover'] })).toBeNull()
    inbox(entry('environment', { action: 'request_change', change: 'add_gpu', gpus: 2 }), undefined)
    expect(screen.getByText(/add_gpu/)).toBeTruthy()
  })

  it('lists the values of a workspace request below its headline', () => {
    const current = entry('workspace_act', { id: 'atlas', prompt: 'Reply in French.' })
    inbox({ ...current, title: "Change Atlas's instructions", request: { action: 'updateAgent', text: { key: 'persona.edit', params: { name: 'Atlas' } } } }, { t: cardT })
    expect(screen.getByText("Change Atlas's instructions")).toBeTruthy()
    expect(document.querySelector('pre')?.textContent).toBe('id: atlas\nprompt: Reply in French.')
  })
})
