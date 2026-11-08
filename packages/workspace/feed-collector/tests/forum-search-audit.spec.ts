/** Git Atom queries preserve repository and SHA identity and declare message-only coverage. */
import { expect, it } from 'vitest'
import { gitAtomCommitDetail, gitAtomCommitSearch } from '../src/platform-batches/wave6/forum-search-audit.ts'

const sha = '7fd1a60b01f91b314f59955a4e4d4e80d8edf11d'
const url = `https://github.com/octocat/Hello-World/commit/${sha}`
const item = { id: sha, title: 'Merge', url }
const row = {
  sha, html_url: url, repository: { full_name: 'octocat/Hello-World', private: false },
  commit: { message: 'Merge\n\nCommit body', committer: { date: '2012-03-06T15:06:50-08:00' } },
}
const response = (value = row) => JSON.stringify({ incomplete_results: false, items: [value] })

it('queries the selected repository and reads only the matching commit message', () => {
  const request = gitAtomCommitSearch.resolve('repo:octocat/Hello-World Merge')
  expect(request.origin + request.pathname).toBe('https://api.github.com/search/commits')
  expect(request.searchParams.get('q')).toBe('repo:octocat/Hello-World Merge')
  expect(gitAtomCommitSearch.parse(response(), 'repo:octocat/Hello-World Merge')).toEqual([
    { ...item, publishedAt: row.commit.committer.date, summary: row.commit.message },
  ])
  expect(gitAtomCommitDetail.coverage).toBe('summary')
  expect(gitAtomCommitDetail.resolve(item, 'F2')?.href).toBe(`https://api.github.com/repos/octocat/Hello-World/commits/${sha}`)
  expect(gitAtomCommitDetail.resolve({ ...item, id: `tag:github.com,2008:Grit::Commit/${sha}` }, 'F2')).toBeDefined()
  expect(gitAtomCommitDetail.parse(JSON.stringify(row), item)).toEqual({ text: row.commit.message, format: 'text' })
})

it('refuses query scope escapes, incomplete searches, private records, and foreign commits', () => {
  for (const query of ['Merge', 'repo:o/r Merge repo:other/repo', 'repo:o/r Merge OR other', 'repo:o/.. Merge']) {
    expect(() => gitAtomCommitSearch.resolve(query)).toThrow()
  }
  expect(() => gitAtomCommitSearch.parse('{"incomplete_results":true,"items":[]}', 'repo:octocat/Hello-World Merge')).toThrow()
  expect(() => gitAtomCommitSearch.parse('{"message":"API rate limit exceeded"}', 'repo:octocat/Hello-World Merge')).toThrow()
  for (const changed of [
    { ...row, sha: 'a'.repeat(40) },
    { ...row, html_url: url.replace('Hello-World', 'other') },
    { ...row, repository: { full_name: 'octocat/Hello-World', private: true } },
  ]) expect(() => gitAtomCommitSearch.parse(response(changed), 'repo:octocat/Hello-World Merge')).toThrow()
  expect(gitAtomCommitDetail.parse(JSON.stringify({ ...row, sha: 'a'.repeat(40) }), item)).toBeUndefined()
  expect(gitAtomCommitDetail.parse(JSON.stringify({ ...row, html_url: url.replace('Hello-World', 'other') }), item)).toBeUndefined()
  expect(gitAtomCommitDetail.parse(JSON.stringify(row), { ...item, id: 'other' })).toBeUndefined()
  expect(gitAtomCommitDetail.resolve({ ...item, id: 'other' }, 'F2')).toBeUndefined()
  expect(gitAtomCommitDetail.resolve(item, 'F5')).toBeUndefined()
  expect(gitAtomCommitDetail.resolve({ ...item, url: url + '?redirect=1' }, 'F2')).toBeUndefined()
})
