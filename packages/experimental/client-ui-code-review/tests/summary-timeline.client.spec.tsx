// @vitest-environment jsdom
/** The review summary keeps long prose, neighboring events and reviewer controls available. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReviewActivity } from '@moonweaveai/orsus-experimental-code-review/types'
import { ActivityTimeline, Description } from '../src/client/ActivityTimeline.tsx'
import { Summary } from '../src/client/Summary.tsx'
import { detail, t } from './fixtures.client.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('groups adjacent events while keeping independent reviews and commit links intact', () => {
  const entry = (id: string, kind: ReviewActivity['kind'], author: string): ReviewActivity =>
    ({ id, kind, author, body: id, at: 100 })
  const entries: ReviewActivity[] = [
    { ...entry('older', 'commit', 'Jo'), url: 'https://example.test/commit/abc123', commit: 'abc123' },
    { ...entry('newer', 'commit', 'Li'), url: 'javascript:void(0)' },
    entry('first', 'comment', 'checker[bot]'), entry('second', 'comment', 'checker[bot]'),
    { ...entry('reviewed', 'review', 'Li'), verdict: 'approve', body: '**Ready**' },
    entry('recent', 'comment', 'checker[bot]'),
  ]
  render(<ActivityTimeline entries={entries} t={t} now={150} />)
  const rows = within(screen.getByRole('list', { name: 'Activity' })).getAllByRole('listitem')
  expect(rows).toHaveLength(4)
  expect(rows[0]?.textContent).toContain('recent')
  expect(rows[1]?.textContent).toContain('approved')
  expect(screen.getByText('Ready').tagName).toBe('STRONG')
  expect(rows[2]?.textContent).toContain('checker[bot] left 2 bot comments')
  expect(rows[3]?.textContent).toContain('2 commits')
  fireEvent.click(screen.getByText('2 commits'))
  expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.test/commit/abc123')
})

it('expands long rendered prose independently from collapsing the whole description', () => {
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(480)
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(760)
  render(<Description text={'### Notes\n\nText'} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
  expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true')
  const title = screen.getByText('Description')
  fireEvent.click(title)
  expect(title.closest('details')?.open).toBe(false)
  fireEvent.click(title)
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
  expect(screen.getByRole('button', { name: 'Show more' }).getAttribute('aria-expanded')).toBe('false')
})

it('keeps server verdicts, labels and links separate from the activity', () => {
  const openSession = vi.fn()
  render(<Summary detail={{ ...detail, conflicts: ['src/demo.ts'], labels: [{ name: 'docs', color: '#00aabb' }] }}
    now={detail.item.updatedAt} busy={false} comment="" onComment={vi.fn()} onReason={vi.fn()} t={t}
    actions={{ comment: vi.fn(), setLabels: vi.fn(), setReviewers: vi.fn(), openSession }} />)
  const metadata = within(screen.getByRole('complementary', { name: 'Review information' }))
  expect(metadata.getByText('docs')).toBeTruthy()
  expect(metadata.getByText('requested')).toBeTruthy()
  expect(metadata.getByRole('status').textContent).toContain('src/demo.ts')
  fireEvent.click(metadata.getByRole('button', { name: /Fix login/ }))
  expect(openSession).toHaveBeenCalledWith('s1')
})
