import assert from 'node:assert/strict'
import test from 'node:test'
import { readNativeWorkProjects, readWorkProjects } from '../src/work-projects.mjs'

const PROJECT = 'aaaaaaaa-1234-5678-9876-aaaaaaaaaaaa'
const AUTHOR = 'bbbbbbbb-1234-5678-9876-bbbbbbbbbbbb'

function connection(field, nodes, after) {
  return Response.json({ data: { [field]: { nodes, pageInfo: { hasNextPage: !!after, endCursor: after } } } })
}

test('Linear follows the authenticated user subscription filter and opaque issue cursor', async () => {
  const calls = []
  const result = await readWorkProjects('linear', 'F2', 'mock', undefined, async (url, request) => {
    assert.equal(String(url), 'https://api.linear.app/graphql')
    assert.equal(request.redirect, 'error')
    const { query, variables } = JSON.parse(request.body)
    const subscribers = { some: { isMe: { eq: true } } }
    calls.push(variables.after ?? null)
    if (query.includes('FeedComments')) {
      assert.deepEqual(variables.filter, { issue: { subscribers } })
      return connection('comments', [{ id: 'comment', body: 'An update', url: 'https://linear.app/acme/issue/ABC-1#comment', updatedAt: '2026-11-04T00:00:00Z' }])
    }
    assert.deepEqual(variables.filter, { subscribers })
    return connection('issues', [{ id: 'issue', identifier: 'ABC-1', title: 'Project issue' }], variables.after ? undefined : 'cursor')
  })
  assert.deepEqual(calls, [null, null, 'cursor'])
  assert.deepEqual(result.map(item => item.id), ['comment:comment', 'issue:issue'])
})

test('Linear project author selector reads update and issue comment bodies by the selected author', async () => {
  const result = await readWorkProjects('linear', 'F5', 'mock', `${PROJECT}/${AUTHOR}`, async (_, request) => {
    const { query, variables } = JSON.parse(request.body)
    const project = { id: { eq: PROJECT } }
    assert.deepEqual(variables.filter.user, { id: { eq: AUTHOR } })
    const update = query.includes('FeedUpdates')
    assert.deepEqual(update ? variables.filter.project : variables.filter.issue.project, project)
    return connection(update ? 'projectUpdates' : 'comments', [
      { id: 'a', body: 'Mine', user: { id: AUTHOR } },
      { id: 'b', body: 'Different author', user: { id: PROJECT } },
    ])
  })
  assert.deepEqual(result.map(item => [item.id, item.content.text]), [['comment:a', 'Mine'], ['update:a', 'Mine']])
})

test('Asana sends only its offset to the same task stories path and preserves author matching', async () => {
  const result = await readWorkProjects('asana', 'F5', 'mock', '123/456', async url => {
    assert.equal(url.origin, 'https://app.asana.com')
    if (url.pathname === '/api/1.0/tasks/123') return Response.json({ data: { gid: '123', permalink_url: 'https://app.asana.com/0/12/123' } })
    assert.equal(url.pathname, '/api/1.0/tasks/123/stories')
    assert.ok(url.searchParams.get('opt_fields').includes('created_by.gid'))
    if (!url.searchParams.has('offset')) {
      return Response.json({ data: [{ gid: '999', created_by: { gid: '567' } }], next_page: { offset: 'continue', uri: 'https://elsewhere.example' } })
    }
    assert.equal(url.searchParams.get('offset'), 'continue')
    return Response.json({ data: [{ gid: '234', created_by: { gid: '456' }, text: 'Task update' }] })
  })
  assert.deepEqual(result, [{
    id: 'story:234', title: 'Task update', url: 'https://app.asana.com/0/12/123#story-234', content: { format: 'text', text: 'Task update' },
  }])
})

test('Jira uses project issue changelog authors and retrieves the tail from oldest-first pagination', async () => {
  const result = await readWorkProjects('jira', 'F5', 'mock', 'ABC/abcd1234', async url => {
    assert.equal(url.origin, 'https://api.atlassian.com')
    if (url.pathname === '/oauth/token/accessible-resources') {
      return Response.json([{ id: PROJECT, url: 'https://acme.atlassian.net', scopes: ['read:jira-work'] }])
    }
    if (url.pathname.endsWith('/search/jql')) {
      assert.equal(url.searchParams.get('jql'), 'project = "ABC" ORDER BY updated DESC')
      return Response.json({ issues: [{ id: '123', key: 'ABC-1', fields: { project: { key: 'ABC' } } }] })
    }
    assert.equal(url.pathname, `/ex/jira/${PROJECT}/rest/api/3/issue/123/changelog`)
    if (!url.searchParams.has('startAt')) return Response.json({ total: 150, values: [] })
    assert.equal(url.searchParams.get('startAt'), '100')
    return Response.json({ values: [
      { id: '124', author: { accountId: 'someone-else' } },
      { id: '125', author: { accountId: 'abcd1234' }, items: [{ field: 'status', fromString: 'Open', toString: 'Done' }] },
    ] })
  })
  assert.deepEqual(result.map(item => [item.id, item.url, item.content.text]), [
    ['change:123:125', 'https://acme.atlassian.net/browse/ABC-1', 'status: Open → Done'],
  ])
})

test('request failures and malformed or repeated pages cannot become a successful empty snapshot', async () => {
  await assert.rejects(
    readWorkProjects('asana', 'F5', 'mock', '123/456', async () => new Response('', { status: 429, headers: { 'retry-after': '30' } })),
    error => error.status === 429 && error.headers.get('retry-after') === '30',
  )
  await assert.rejects(
    readWorkProjects('linear', 'F2', 'mock', undefined, async (_, request) => {
      const { query } = JSON.parse(request.body)
      return connection(query.includes('FeedComments') ? 'comments' : 'issues', [], 'same-cursor')
    }),
    error => error.status === 502,
  )
  await assert.rejects(
    readWorkProjects('asana', 'F5', 'mock', '123/../../other', async () => assert.fail('must not fetch')),
    error => error.status === 400,
  )
  await assert.rejects(
    readWorkProjects('asana', 'F5', 'mock', '123/456', async () => new Response(' '.repeat(1024 * 1024 + 1))),
    error => error.status === 502,
  )
})

test('Asana F2 selects tasks followed by the authenticated user in one workspace', async () => {
  const paths = []
  const result = await readWorkProjects('asana', 'F2', 'mock', '987', async (url, request) => {
    assert.equal(request.headers.authorization, 'Bearer mock')
    paths.push(url.pathname)
    if (url.pathname.endsWith('/search')) {
      assert.equal(url.searchParams.get('followers.any'), 'me')
      assert.equal(url.searchParams.get('sort_by'), 'modified_at')
      assert.equal(url.searchParams.has('assignee.any'), false)
      return Response.json({ data: [{ gid: '123', name: 'Followed task', notes: 'Task notes', permalink_url: 'https://app.asana.com/0/987/123' }] })
    }
    return Response.json({ data: [{ gid: '234', text: 'Task story' }] })
  })
  assert.deepEqual(paths, ['/api/1.0/workspaces/987/tasks/search', '/api/1.0/tasks/123/stories'])
  assert.deepEqual(result.map(value => [value.id, value.content.text]), [['task:123', 'Task notes'], ['story:234', 'Task story']])
  await assert.rejects(readWorkProjects('asana', 'F2', 'mock', '987', async () => new Response(null, { status: 402 })),
    error => error.status === 402)
})

test('Linear searches with searchIssues and fetches an authorized issue body by its exact ID', async () => {
  const issue = { id: PROJECT, identifier: 'ENG-1', title: 'Native result', url: 'https://linear.app/acme/issue/ENG-1/native-result' }
  const fetcher = async (url, request) => {
    assert.equal(url, 'https://api.linear.app/graphql')
    assert.equal(request.headers.authorization, 'Bearer current-linear-token')
    const { query, variables } = JSON.parse(request.body)
    if (query.includes('searchIssues')) {
      assert.deepEqual(variables, { term: 'test phrase' })
      assert.ok(query.includes('includeComments: true'))
      return Response.json({ data: { searchIssues: { nodes: [issue] } } })
    }
    assert.deepEqual(variables, { id: PROJECT })
    return Response.json({ data: { issue: { ...issue, description: 'Body from Linear' } } })
  }
  const search = await readNativeWorkProjects('linear', 'search', 'test phrase', 'current-linear-token', fetcher)
  assert.deepEqual(search, [{ id: 'issue:' + PROJECT, title: 'ENG-1 Native result', url: issue.url }])
  const detail = await readNativeWorkProjects('linear', 'detail', search[0].id, 'current-linear-token', fetcher)
  assert.deepEqual(detail[0].content, { text: 'Body from Linear', format: 'text' })
  await assert.rejects(readNativeWorkProjects('linear', 'detail', 'issue:' + PROJECT, 'current-linear-token',
    async () => Response.json({ data: { issue: { ...issue, id: AUTHOR } } })), error => error.status === 502)
})

test('Jira native search escapes JQL and detail uses the same authorized site', async () => {
  const fetcher = async (url, request) => {
    assert.equal(url.origin, 'https://api.atlassian.com')
    assert.equal(request.headers.authorization, 'Bearer current-jira-token')
    if (url.pathname === '/oauth/token/accessible-resources') {
      return Response.json([{ id: PROJECT, url: 'https://acme.atlassian.net', scopes: ['read:jira-work'] }])
    }
    const issue = { key: 'ABC-1', fields: { summary: 'Native Jira issue' } }
    if (url.pathname.endsWith('/search/jql')) {
      const { jql } = JSON.parse(request.body)
      assert.equal(jql, 'text ~ "before\\" OR x=\\"after" ORDER BY updated DESC')
      return Response.json({ issues: [issue] })
    }
    assert.equal(url.pathname, `/ex/jira/${PROJECT}/rest/api/3/issue/ABC-1`)
    return Response.json({ ...issue, fields: { ...issue.fields, description: {
      type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body from Jira' }] }],
    } } })
  }
  const [search] = await readNativeWorkProjects('jira', 'search', 'before" OR x="after', 'current-jira-token', fetcher)
  assert.deepEqual(search, { id: 'ABC-1', title: 'Native Jira issue', url: 'https://acme.atlassian.net/browse/ABC-1' })
  const [detail] = await readNativeWorkProjects('jira', 'detail', search.id, 'current-jira-token', fetcher)
  assert.deepEqual(detail.content, { text: 'Body from Jira', format: 'text' })
  await assert.rejects(readNativeWorkProjects('jira', 'search', 'query', 'current-jira-token',
    async () => Response.json([{ id: PROJECT, url: 'https://acme.atlassian.net', scopes: ['read:me'] }])),
  error => error.status === 403)
})
