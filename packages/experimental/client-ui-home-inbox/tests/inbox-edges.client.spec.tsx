// @vitest-environment jsdom
/** Inbox edge paths: refused read-all, the U key on rows it cannot act on, allowance menu dismissal, and sparse drafts and questions. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { en } from '../src/inbox/locales.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxRow } from '../src/inbox/types.ts'
import { GENERATED_AT, internal, ok } from './support.client.ts'
import { InboxUnderTest, VIEWER, disposeInboxOwners } from './support-inbox.client.ts'

afterEach(() => {
  cleanup()
  disposeInboxOwners()
})

const t = makeTranslate(en)

function row(patch: Partial<InboxRow> & { readonly id: string }): InboxRow {
  return {
    kind: 'approval', title: `Title ${patch.id}`, body: `Body ${patch.id}`, section: 'important', storedSection: 'approval',
    read: false, state: 'open', from: 'Analyst', fromAgent: true, createdAt: GENERATED_AT - 1000, basis: {}, ...patch,
  }
}

function scripted(items: readonly InboxRow[]) {
  const settled = (ids: readonly string[]) => Promise.resolve(ok({ settled: ids, failed: [] }))
  return {
    list: vi.fn<InboxPort['list']>(() => Promise.resolve(ok({ generatedAt: GENERATED_AT, viewer: VIEWER, items, truncated: false }))),
    decide: vi.fn<InboxPort['decide']>(request => settled(request.ids)),
    answer: vi.fn<NonNullable<InboxPort['answer']>>(request => settled([request.id])),
    setRead: vi.fn<NonNullable<InboxPort['setRead']>>(request => settled(request.ids)),
    markAllRead: vi.fn<NonNullable<InboxPort['markAllRead']>>(() => Promise.resolve(internal())),
  }
}

async function open(port: InboxPort, id: string) {
  render(<InboxUnderTest port={port} t={t} />)
  await screen.findByRole('tab', { name: new RegExp(en['section.priority']) })
  const queue = await screen.findByRole('group', { name: en['list.label'] })
  fireEvent.click(within(queue).getByRole('button', { name: new RegExp(`Title ${id}\\b`) }))
}

describe('read-all and the U key', () => {
  it('keeps the queue when the Host refuses to mark everything read', async () => {
    const port = scripted([row({ id: 'u' })])
    await open(port, 'u')
    fireEvent.click(await screen.findByRole('button', { name: en['read.all'] }))
    await waitFor(() => { expect(port.markAllRead).toHaveBeenCalledOnce() })
    expect(screen.getAllByRole('img', { name: en.unread })).toHaveLength(1)
  })

  it('does nothing on U for an open approval', async () => {
    const port = scripted([row({ id: 'a' })])
    await open(port, 'a')
    fireEvent.keyDown(await screen.findByRole('article'), { key: 'u' })
    expect(port.decide).not.toHaveBeenCalled()
  })

  it('does nothing on U for an acknowledged item when the port cannot reopen', async () => {
    const port = scripted([row({ id: 'n', kind: 'mention', section: 'cleared', storedSection: 'mention', state: 'done', completion: 3 })])
    render(<InboxUnderTest port={port} t={t} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(en['section.doneTab']) }))
    fireEvent.click(await screen.findByRole('button', { name: /Title n, from/ }))
    const page = await screen.findByRole('article')
    fireEvent.keyDown(page, { key: 'u' })
    expect(port.decide).not.toHaveBeenCalled()
  })
})

describe('the U key on an acknowledged item', () => {
  it('reopens it when the port can reopen', async () => {
    const reopen = vi.fn<NonNullable<InboxPort['reopen']>>(request => Promise.resolve(ok({ settled: [request.id], failed: [] })))
    const port = { ...scripted([row({ id: 'n', kind: 'mention', section: 'cleared', storedSection: 'mention', state: 'done', completion: 3 })]), reopen }
    render(<InboxUnderTest port={port} t={t} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(en['section.doneTab']) }))
    fireEvent.click(await screen.findByRole('button', { name: /Title n, from/ }))
    fireEvent.keyDown(await screen.findByRole('article'), { key: 'u' })
    await waitFor(() => { expect(reopen).toHaveBeenCalledWith({ id: 'n', completion: 3 }, expect.any(AbortSignal)) })
  })
})

describe('allowance menu', () => {
  it('closes without approving when the menu is dismissed', async () => {
    const port = scripted([row({ id: 'a', toolCall: { toolName: 'bash', arguments: '{"command":"ls"}' } })])
    await open(port, 'a')
    fireEvent.click(await screen.findByRole('button', { name: en['allow.menu'] }))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(port.decide).not.toHaveBeenCalled()
  })
})

describe('sparse detail content', () => {
  it('shows a draft without a subject', async () => {
    const port = scripted([row({ id: 'd', kind: 'draft', storedSection: 'draft', draft: { to: ['ada@example.test'], body: 'Draft text' } })])
    await open(port, 'd')
    expect(await screen.findByText('Draft text')).toBeTruthy()
    expect(screen.getByText('ada@example.test')).toBeTruthy()
  })

  it('words an approval with no sender as from someone', async () => {
    const port = scripted([row({
      id: 'p', from: '', toolCall: { toolName: 'bash', arguments: '{"command":"ls"}' },
      plain: { call: { kind: 'command', target: 'ls' }, toolName: 'bash' },
    })])
    await open(port, 'p')
    expect(await screen.findByText(en['plain.command'].replace('{from}', en['plain.someone']).replace('{target}', 'ls'))).toBeTruthy()
  })
})

describe('sparse questions', () => {
  it('lists an unanswered entry of an answered question with no selection', async () => {
    const port = scripted([row({
      id: 'q', kind: 'question', storedSection: 'question', state: 'done', section: 'cleared',
      question: { questions: [{ id: 'q1', question: 'Which region?' }], answers: [] },
    })])
    render(<InboxUnderTest port={port} t={t} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(en['section.doneTab']) }))
    fireEvent.click(await screen.findByRole('button', { name: /Title q, from/ }))
    expect(await screen.findByText(en['question.answered'])).toBeTruthy()
    expect(screen.getByText(/Which region\?/)).toBeTruthy()
  })

  it('sends a free-text answer to a question without options', async () => {
    const port = scripted([row({
      id: 'q', kind: 'question', storedSection: 'question', question: { questions: [{ id: 'q1', question: 'Which region?' }] },
    })])
    await open(port, 'q')
    fireEvent.change(await screen.findByRole('textbox', { name: `${en['question.other']}: Which region?` }), { target: { value: 'EU' } })
    fireEvent.click(screen.getByRole('button', { name: en['question.send'] }))
    await waitFor(() => { expect(port.answer).toHaveBeenCalledOnce() })
    expect(port.answer.mock.calls[0]?.[0]).toEqual({ id: 'q', answers: [{ id: 'q1', selected: [], custom: 'EU' }] })
  })
})
