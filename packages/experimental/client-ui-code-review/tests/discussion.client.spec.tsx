// @vitest-environment jsdom
/** Review discussion jumps, revision-sensitive context and provider-backed controls. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReviewThread } from '@moonweaveai/orsus-experimental-code-review/types'
import { DiscussionIndex, DiscussionTimeline, isReviewBot } from '../src/client/Discussion.tsx'
import { detail, files, t } from './fixtures.client.ts'

afterEach(cleanup)

const thread = files.threads[0]!
const now = Date.now()

function reviewActions() {
  return {
    comment: vi.fn(), setLabels: vi.fn(), setReviewers: vi.fn(), openSession: vi.fn(),
    reply: vi.fn(async (_id: string, _body: string) => true),
    resolve: vi.fn(), fix: vi.fn(), showChanges: vi.fn(),
  }
}

function issue(id: string, body: string, extra: Partial<ReviewThread> = {}): ReviewThread {
  return { ...thread, id, comments: [{ author: 'chatgpt-codex-connector', id, body, at: now - 600_000 }], ...extra }
}

it('indexes explicit priorities and opens the correct collapsed reviewer and resolved thread', () => {
  const threads = [
    issue('0', '**<sub><sub>![P2 Badge](https://img.shields.io/badge/P2-yellow?style=flat)</sub></sub> Check retries**\n\nRead `url`.'),
    issue('1', '[P0] First'),
    issue('2', 'P1: Second'),
    issue('3', '![Badge](https://img.shields.io/badge/priority-P3-blue) Third'),
    issue('4', 'The P1 marker in prose'),
    issue('5', 'Another report'),
    issue('id"[0]', 'Closed report', { resolved: true }),
  ]
  const props = { detail, files: { ...files, threads }, actions: reviewActions(), t, now }
  const { container } = render(<div data-discussion-root=""><DiscussionTimeline {...props} /><DiscussionIndex {...props} /></div>)
  const index = within(screen.getByRole('region', { name: 'Comments' }))
  expect(index.getByText('Check retries')).toBeTruthy()
  for (const label of ['P0', 'P1', 'P2', 'P3']) expect(index.getByText(label)).toBeTruthy()
  expect(index.queryByText('Another report')).toBeNull()
  fireEvent.click(index.getByText('Show more'))
  expect(index.getByText('Another report')).toBeTruthy()
  expect(index.queryByText('Closed report')).toBeNull()
  expect(container.querySelector('img[src*="shields"]')).toBeNull()
  expect(container.querySelector('code')?.textContent).toBe('url')
  const group = container.querySelector('details')!
  group.open = false
  fireEvent.click(index.getByText('Show resolved comments (1)'))
  const scroll = vi.fn()
  const target = container.querySelectorAll<HTMLDetailsElement>('details[data-discussion-thread]')[6]!
  target.scrollIntoView = scroll
  fireEvent.click(index.getByText('Closed report'))
  expect(scroll).toHaveBeenCalledOnce()
  expect(group.open).toBe(true)
  expect(document.activeElement?.closest('details')?.dataset.discussionThread).toBe('id"[0]')
  expect(document.activeElement?.closest('details')?.open).toBe(true)
  expect(isReviewBot('Reviewer[bot]')).toBe(true)
  expect(isReviewBot('Robotics lab')).toBe(false)
})

it('anchors deleted lines on the old side, preserves failed reply drafts and references only the selected thread when fixing', async () => {
  const actions = reviewActions()
  actions.reply.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
  const threads = [issue('first', 'Review **this**', { side: 'old' }), issue('win', 'Check path', { path: 'src\\win\\handler.ts' })]
  const { container } = render(<DiscussionTimeline {...{ detail, files: { ...files, threads }, actions, t, now }} />)
  expect(screen.getByText('handler.ts')).toBeTruthy()
  expect(container.querySelector('[data-anchor]')?.getAttribute('data-diff-line')).toBe('del')
  expect(container.querySelector('[data-anchor]')?.textContent).toContain('fetch(url)')
  fireEvent.click(screen.getAllByRole('button', { name: 'Ask Orsus to fix' })[0]!)
  expect(actions.fix).toHaveBeenCalledWith('Address review thread "first" in "src/session.ts" on line 42.')
  fireEvent.click(screen.getAllByRole('button', { name: 'Resolve' })[0]!)
  expect(actions.resolve).toHaveBeenCalledWith('first', true)
  fireEvent.click(screen.getAllByRole('button', { name: 'Reply' })[0]!)
  const input = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: '  addressed  ' } })
  fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 })
  expect(screen.getByRole('textbox')).toBe(input)
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, keyCode: 229 })
  expect(actions.reply).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(input.value).toBe('  addressed  ')
  expect(actions.reply).toHaveBeenCalledWith('first', 'addressed')
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
  await waitFor(() => { expect(screen.queryByRole('textbox')).toBeNull() })
  expect(screen.getAllByRole('button', { name: 'Reply' })).toHaveLength(2)
})

it('shows no invented context, unauthorized actions or edits on a stale revision', () => {
  const props = { detail, files, actions: reviewActions(), t, now }
  const { container, rerender } = render(<DiscussionTimeline {...props} />)
  expect(container.querySelector('[data-anchor]')?.getAttribute('data-diff-line')).toBe('add')
  const denied = { able: false }
  const abilities = { ...detail.abilities, reply: denied, resolve: denied, askAgent: denied }
  rerender(<DiscussionTimeline {...props} detail={{ ...detail, abilities }} />)
  expect(screen.queryByRole('button', { name: /Reply|Resolve|fix/ })).toBeNull()
  rerender(<DiscussionTimeline {...props} files={{ ...files, threads: [{ ...thread, outdated: true }] }} />)
  expect(screen.getByText('On an earlier version, line 42')).toBeTruthy()
  expect(container.querySelector('[data-diff-line]')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Ask Orsus to fix' })).toBeNull()
  rerender(<DiscussionTimeline {...props} files={{ ...files, head: 'different' }} />)
  expect(screen.getByRole('status').textContent).toContain('branch changed')
  expect(container.querySelector('[data-diff-line]')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull()
  rerender(<DiscussionTimeline {...props} files={undefined} />)
  expect(container.childElementCount).toBe(0)
})
