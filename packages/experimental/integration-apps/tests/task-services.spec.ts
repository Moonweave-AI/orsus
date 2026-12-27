/** Local HTTP checks for project service authentication and work item reads. */
import { expect, it } from 'vitest'
import { taskApps } from '../src/apps/task-services.ts'
import { appContext, appServer, run, runLimited } from './support/app-server.ts'

const basic = 'Basic ' + Buffer.from('ada@example.test:secret').toString('base64')
const named = { id: '42', name: 'Launch' }
const page = { id: '42', title: 'Launch', status: 'current', spaceId: '22' }
const sites = [
  {
    app: 'trello', header: 'OAuth oauth_consumer_key="key", oauth_token="secret"',
    check: '/1/members/me', person: { username: 'ada' },
    home: '/1/members/me/boards', list: [named],
    endpoint: '/1/boards/42/cards/open', query: 'fields', param: 'name,idList,due,dueComplete', input: { board: '42' },
    answer: [{ ...named, idList: 'abc', due: '2026-11-06T00:00:00Z', dueComplete: false }],
    result: [{ title: 'Launch', due: '2026-11-06T00:00:00Z', status: 'open' }],
  },
  {
    app: 'jira', header: basic, check: '/ex/jira/site/rest/api/3/myself', person: { accountId: 'ada' },
    home: '/ex/jira/site/rest/api/3/project/search', list: { values: [{ ...named, key: 'OPS' }], isLast: true },
    endpoint: '/ex/jira/site/rest/api/3/search/jql', query: 'jql', param: 'project = 42 AND resolution = Unresolved ORDER BY due ASC', input: { project: '42', unresolved: true },
    answer: { issues: [{ key: 'OPS-1', fields: { summary: 'Fix', duedate: '2026-11-06', status: { name: 'Open' } } }] },
    result: [{ id: 'OPS-1', status: 'Open', due: '2026-11-06' }],
  },
  {
    app: 'confluence', header: basic, check: '/ex/confluence/site/wiki/rest/api/user/current', person: { accountId: 'ada' },
    home: '/ex/confluence/site/wiki/api/v2/pages', list: { results: [page] },
    endpoint: '/ex/confluence/site/wiki/api/v2/pages/42', query: 'body-format', param: 'storage', input: { page: '42' },
    answer: { ...page, body: { storage: { value: '<p>Guide</p>' } } },
    result: { id: '42', text: '<p>Guide</p>' },
  },
  {
    app: 'todoist', header: 'Bearer secret', check: '/api/v1/user', person: { id: 'ada' },
    home: '/api/v1/projects', list: { results: [named] },
    endpoint: '/api/v1/tasks', query: 'project_id', param: '42', input: { project: '42' },
    answer: { results: [{ id: 'a', content: 'Fix', project_id: '42', deadline: { date: '2026-11-06' } }], next_cursor: 'more' },
    result: [{ title: 'Fix', due: null, deadline: '2026-11-06', cursor: 'more' }],
  },
  {
    app: 'clickup', header: 'secret', check: '/api/v2/user', person: { user: { id: 3 } },
    home: '/api/v2/team', list: { teams: [named] },
    endpoint: '/api/v2/team/42/task', query: 'order_by', param: 'due_date', input: { workspace: '42' },
    answer: { tasks: [{ ...named, status: { status: 'Review' }, due_date: '1000' }] },
    result: [{ status: 'Review', due: '1970-01-01T00:00:01.000Z' }],
  },
]

it.each(sites)('authenticates $app, opens the default view and reads project details', async (site) => {
  const app = taskApps.find(item => item.id === site.app)!
  const server = await appServer(({ headers, path, query, method }) => {
    if (method !== 'GET' || headers['authorization'] !== site.header) return { status: 401, json: {} }
    if (path === site.check) return { json: site.person }
    if (path === site.home) return { json: site.list }
    if (path === site.endpoint && query.get(site.query) === site.param) return { json: site.answer }
    return undefined
  })
  const context = (token: string) => appContext(app, { baseUrl: server.url, values: { email: 'ada@example.test', cloudId: 'site', key: 'key', token } })
  await expect(app.check(context('invalid'))).rejects.toMatchObject({ problem: 'signed-out' })
  const ctx = context('secret')
  expect((await app.check(ctx)).account).toBe(site.app === 'clickup' ? '3' : 'ada')
  const view = app.presentation!.views[0]!
  expect((await run(app, view.operation, view.input, ctx)).data).toMatchObject([{ id: '42', title: 'Launch' }])
  expect((await run(app, app.operations[1]!.id, site.input, ctx)).data).toMatchObject(site.result)
  await expect(runLimited(app, app.operations[1]!.id, site.input, ctx, ['other'])).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  await expect(run(app, app.operations[1]!.id, { ...site.input, origin: 'https://example.test' }, ctx)).rejects.toThrow()
})
