import { expect, it } from 'vitest'
import { batch04Feeds } from '../src/feed-sources/batch-04.ts'

it('selects the signed-in reader’s notebook list for personal activity', () => {
  const source = batch04Feeds.find(entry => entry.sourceName === '微信读书')
  expect(source?.commands.F6).toMatchObject({ site: 'weread', name: 'notebooks', fields: { id: 'bookId', title: 'title' } })
})
