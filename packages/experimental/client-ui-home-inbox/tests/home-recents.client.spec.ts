// @vitest-environment jsdom
/** The persisted list of opened pages behind Home's "Recently opened" section. */
import { describe, expect, it } from 'vitest'
import { createRecentPages, RECENT_PAGES_MAX } from '../src/home/recents.ts'

describe('opened pages', () => {
  it('keeps the newest first per member, bounded, without Home or Conversation', () => {
    const pages = createRecentPages()
    pages.track('ada', { to: '#/home', label: 'Home' })
    pages.track('ada', { to: '#/session', label: 'Chat' })
    for (let index = 0; index <= RECENT_PAGES_MAX; index += 1) pages.track('ada', { to: `#/docs/${String(index)}`, label: 'Doc' })
    pages.track('ada', { to: '#/docs/3', label: 'Plan' })
    const mine = pages.source.getSnapshot()['ada'] ?? []
    expect(mine).toHaveLength(RECENT_PAGES_MAX)
    expect(mine[0]).toEqual({ to: '#/docs/3', label: 'Plan' })
    expect(mine.filter(page => page.to === '#/docs/3')).toHaveLength(1)
    pages.set('ada', [])
    expect(pages.source.getSnapshot()['ada']).toEqual([])
  })
})

it('keeps the list as it is when the newest page is opened again under the same name', () => {
  const pages = createRecentPages()
  pages.track('again', { to: '#/docs', label: 'Docs' })
  const before = pages.source.getSnapshot()
  pages.track('again', { to: '#/docs', label: 'Docs' })
  expect(pages.source.getSnapshot()).toBe(before)
  pages.track('again', { to: '#/docs', label: 'Documents' })
  expect(pages.source.getSnapshot().again).toEqual([{ to: '#/docs', label: 'Documents' }])
})
