// @vitest-environment jsdom
/** Anonymous publisher rankings and exact retained article summaries. */
import { afterEach, expect, it, vi } from 'vitest'
import { academicBrowserFeeds } from '../../src/feed-sources/wave4/d10-academic.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const id = '/articles/d41586-026-03205-w'
const url = 'https://www.nature.com' + id

function browser(canonical = url) {
  const document = new DOMParser().parseFromString(
    `<meta property="og:url" content="${canonical}"><meta property="og:description" content="Publisher summary"><h1>Article title</h1>`, 'text/html')
  vi.stubGlobal('document', document)
  const goto = vi.fn(async (target: string) => { vi.stubGlobal('location', new URL(target)) })
  return { goto, page: feedPageFixture({ goto, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) }) }
}

afterEach(() => vi.unstubAllGlobals())

it('reads a publisher summary only for the retained Nature article', async () => {
  const command = academicBrowserFeeds.find(source => source.sourceName === 'Nature News')?.detail?.command
  if (command?.driver !== 'local') throw new Error('Missing Nature article reader')
  const valid = browser()
  await expect(command.read({ page: valid.page, args: { url }, fetch: vi.fn() })).resolves
    .toEqual([{ id, title: 'Article title', url, summary: 'Publisher summary' }])
  const wrong = browser(url + '-different')
  await expect(command.read({ page: wrong.page, args: { url }, fetch: vi.fn() })).resolves.toEqual([])
  wrong.goto.mockClear()
  await expect(command.read({ page: wrong.page, args: { url: 'https://example.org' + id }, fetch: vi.fn() })).rejects
    .toThrow('Invalid Nature News article')
  expect(wrong.goto).not.toHaveBeenCalled()
})

it('reads DBLP publication-count rankings and preserves the provider’s tied authors', async () => {
  const command = academicBrowserFeeds.find(source => source.sourceName === 'DBLP')?.commands.F4
  if (command?.driver !== 'local') throw new Error('Missing DBLP author ranking')
  const row = (count: number, names: string[]) => `<li class="entry">${count} publications: ${names
    .map(name => `<a href="https://dblp.org/search/author?q=${name}%24">${name}</a>`).join(', ')}</li>`
  const rankPage = (rows: string) => {
    const document = new DOMParser().parseFromString(`<h1>Most prolific dblp authors</h1><ul id="scroll">${rows}</ul>`, 'text/html')
    vi.stubGlobal('document', document)
    const goto = vi.fn(async (target: string) => { vi.stubGlobal('location', new URL(target)) })
    return feedPageFixture({ goto, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  }
  const rows = [row(50, ['First']), row(45, ['Second', 'Third']), row(31, ['Fourth'])]
  await expect(command.read({ page: rankPage(rows.join('')), args: {}, fetch: vi.fn() })).resolves
    .toMatchObject([
      { title: 'First', summary: '#1 · 50 publications indexed by DBLP' },
      { title: 'Second', summary: '#2 · 45 publications indexed by DBLP' },
      { title: 'Third', summary: '#2 · 45 publications indexed by DBLP' },
      { title: 'Fourth', summary: '#4 · 31 publications indexed by DBLP' },
    ])
  await expect(command.read({ page: rankPage(rows.reverse().join('')), args: {}, fetch: vi.fn() })).rejects
    .toThrow('Invalid DBLP Most prolific authors list')
})
