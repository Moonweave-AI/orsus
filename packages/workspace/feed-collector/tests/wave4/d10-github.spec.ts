/** Public GitHub detail identity and body parsing. */
import { expect, it } from 'vitest'
import { githubIssueSearch, githubItemDetail } from '../../src/platform-batches/wave4/d10-github.ts'

it('retains native issue hits and validates the issue or pull request returned by GitHub', () => {
  const row = { id: 234, title: 'Feature proposal', html_url: 'https://github.com/org/repo/pull/7', number: 7, body: 'The proposed change' }
  const [item] = githubIssueSearch.parse(JSON.stringify({ items: [row, { ...row, html_url: 'https://example.com/org/repo/pull/7' }] }))
  expect(item?.id).toBe('issue:234')
  expect(githubItemDetail.resolve(item!, 'F3')?.href).toBe('https://api.github.com/repos/org/repo/pulls/7')
  expect(githubItemDetail.parse(JSON.stringify({ ...row, number: 8 }), item!)).toBeUndefined()
  expect(githubItemDetail.parse(JSON.stringify(row), item!)).toEqual({ text: 'The proposed change', format: 'text' })
})

it('decodes the selected repository README and rejects other repository content', () => {
  const item = { id: '123', title: 'org/repo', url: 'https://github.com/org/repo' }
  const text = '# A readme'
  const row = { type: 'file', encoding: 'base64', html_url: 'https://github.com/org/repo/blob/main/README.md',
    content: Buffer.from(text).toString('base64'), size: Buffer.byteLength(text) }
  expect(githubItemDetail.resolve(item, 'F5')?.href).toBe('https://api.github.com/repos/org/repo/readme')
  expect(githubItemDetail.resolve({ ...item, url: 'https://untrusted.example/org/repo' }, 'F5')).toBeUndefined()
  expect(githubItemDetail.parse(JSON.stringify(row), item)).toEqual({ text, format: 'text' })
  expect(githubItemDetail.parse(JSON.stringify({ ...row, html_url: row.html_url.replace('/org/', '/other/') }), item)).toBeUndefined()
})
