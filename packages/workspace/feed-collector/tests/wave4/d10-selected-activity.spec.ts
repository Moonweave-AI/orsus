/** Selected developer and paper streams preserve the provider resource and item identity. */
import { expect, it, vi } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'
import type { FeedFlow } from '../../src/types.ts'

function select(source: string, flow: FeedFlow, input: string) {
  const adapter = getInputAdapter(source, flow)
  const url = adapter?.resolve(input, flow)
  if (!adapter || !url) throw new Error('Missing selected feed adapter')
  return { adapter, url }
}

it('reads GitHub issues and actual Discussions for the selected repository', async () => {
  const { adapter, url } = select('GitHub', 'F3', 'https://github.com/owner/repo')
  expect(url.origin + url.pathname).toBe('https://api.github.com/repos/owner/repo/issues')
  const issue = { id: 100, number: 8, html_url: 'https://github.com/owner/repo/issues/8', title: 'A repository issue', body: 'Issue text' }
  await expect(adapter.read?.(url, async () => JSON.stringify([issue]))).resolves.toMatchObject([
    { id: 'issue:100', url: issue.html_url, content: { text: 'Issue text', format: 'text' } },
  ])
  await expect(adapter.read?.(url, async () => JSON.stringify([{ ...issue, html_url: 'https://github.com/other/repo/issues/8' }])))
    .rejects.toThrow('Unexpected GitHub repository issue')
  const discussion = select('GitHub', 'F3', 'owner/repo/discussions').url
  const page = `<link rel="canonical" href="${discussion.href}"><main><h2>Discussions</h2>
    <a data-hovercard-type="discussion" href="/owner/repo/discussions/7">Native discussion</a>
    <a data-hovercard-type="discussion" href="/other/repo/discussions/7">Elsewhere</a></main>`
  await expect(adapter.read?.(discussion, async () => page)).resolves.toMatchObject([{ id: 'discussion:7', title: 'Native discussion' }])
  expect(adapter.resolve('https://other.example/owner/repo', 'F3')).toBeUndefined()
  expect(getInputAdapter('GitHub', 'F5')?.input).toBe('account')
})

it('merges GitLab issues and merge requests while keeping one selected public discussion', async () => {
  const { adapter, url } = select('GitLab', 'F3', 'owner/subgroup/repo')
  const project = 'https://gitlab.com/owner/subgroup/repo/-/'
  const issue = { iid: 7, title: 'A work item', web_url: project + 'work_items/7', updated_at: '2026-10-03T00:00:00Z' }
  const merge = { iid: 7, title: 'A merge request', web_url: project + 'merge_requests/7', updated_at: '2026-10-04T00:00:00Z' }
  const lists = vi.fn<typeof fetch>(async input => Response.json([requestUrl(input).includes('merge_requests') ? merge : issue]))
  await expect(adapter.readFixed?.(url, lists)).resolves.toMatchObject([
    { id: 'merge_requests:7', url: merge.web_url }, { id: 'issues:7', url: issue.web_url },
  ])
  expect(lists.mock.calls.map(([target]) => new URL(requestUrl(target)).pathname)).toEqual([
    '/api/v4/projects/owner%2Fsubgroup%2Frepo/issues', '/api/v4/projects/owner%2Fsubgroup%2Frepo/merge_requests',
  ])
  const selected = select('GitLab', 'F3', project + 'work_items/7').url
  expect(selected.href).toBe(project + 'issues/7/discussions.json')
  const note = { id: '42', noteable_iid: 7, noteable_type: 'Issue', noteable_note_url: issue.web_url + '#note_42',
    note: 'Visible comment', author: { username: 'writer' } }
  const read = (value: unknown) => adapter.readFixed?.(selected, async () => Response.json([{ notes: [value, { internal: true }] }]))
  await expect(read(note)).resolves.toMatchObject([{ id: 'note:42', content: { text: 'Visible comment', format: 'text' } }])
  await expect(read({ ...note, noteable_iid: 9 })).rejects.toThrow('Unexpected GitLab discussion note')
})

it('distinguishes GitLab default-branch commits from published releases', async () => {
  const { adapter, url } = select('GitLab', 'F5', 'owner/repo')
  expect(url.pathname).toBe('/api/v4/projects/owner%2Frepo/repository/commits')
  const hash = 'a'.repeat(40)
  const path = 'https://gitlab.com/owner/repo/-/'
  await expect(adapter.readFixed?.(url, async () => Response.json([
    { id: hash, title: 'A commit', web_url: path + 'commit/' + hash, committed_date: '2026-10-03T00:00:00Z' },
  ]))).resolves.toMatchObject([{ id: `commit:${hash}`, title: 'A commit' }])
  const release = select('GitLab', 'F5', path + 'releases').url
  await expect(adapter.readFixed?.(release, async () => Response.json([
    { tag_name: 'v1.0', _links: { self: path + 'releases/v1.0' }, description: 'Release notes' },
    { upcoming_release: true, tag_name: 'v2.0' },
  ]))).resolves.toMatchObject([{ id: 'release:v1.0', title: 'v1.0', content: { text: 'Release notes', format: 'text' } }])
})

it('reads versions displayed on the exact Replicate model page', async () => {
  const { adapter, url } = select('Replicate', 'F5', 'owner/model')
  const id = 'a'.repeat(64)
  const page = `<link rel="canonical" href="${url.href}">
    <script type="application/json" id="react-component-props-fixture">{"version":{"id":"${id}","created_at":"2026-10-03T00:00:00Z"}}</script>
    <h3 data-version-id><a href="${url.pathname}/${id}">${id.slice(0, 8)}</a></h3>`
  await expect(adapter.readFixed?.(url, async () => new Response(page))).resolves.toMatchObject([
    { id, url: url.href + '/' + id, publishedAt: '2026-10-03T00:00:00Z' },
  ])
  await expect(adapter.readFixed?.(url, async () => new Response(page.replace('/owner/model/versions', '/other/model/versions'))))
    .rejects.toThrow('Invalid Replicate model versions page')
  expect(adapter.resolve('owner/../other/model', 'F5')).toBeUndefined()
})

it('reads actual Scholar Inbox papers and rejects same-name authors with other IDs', async () => {
  const { adapter, url } = select('Scholar Inbox', 'F5', 'A Researcher #77')
  const paper = { paper_id: 123, title: 'A paper', cache_file_name: 'Author2026ARXIV_A_paper.pdf', publication_date: '2026-10-03',
    authors: 'A Researcher, Other', author_details: [{ author_name: 'A Researcher', author_id: 77 }] }
  const upstream = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    success: true, mode: 'text', digest_df: [paper, { ...paper, paper_id: 456, author_details: [{ author_name: 'A Researcher', author_id: 88 }] }],
  }))
  await expect(adapter.readFixed?.(url, upstream)).resolves.toMatchObject([{
    id: '123', url: 'https://www.scholar-inbox.com/paper/Author2026ARXIV_A_paper', publishedAt: '2026-10-03',
  }])
  expect(jsonValue(upstream.mock.calls[0]?.[1]?.body)).toMatchObject({
    q: 'A Researcher', searchIn: ['authors'], orderBy: 'publication date',
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function jsonValue(body: RequestInit['body']): unknown {
  return JSON.parse(requestBody(body))
}

function requestBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a captured text request body')
  return body
}
