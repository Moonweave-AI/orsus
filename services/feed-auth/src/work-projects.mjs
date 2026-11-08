/** First-party Linear, Asana and Jira project readers for broker grants. */
const PAGE_LIMIT = 3
const ITEM_LIMIT = 30
const MAX_PROVIDER_BYTES = 1024 * 1024
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const TEAM_KEY = /^[A-Z][A-Z0-9]{1,9}$/
const GID = /^[1-9][0-9]{0,19}$/
const JIRA_PROJECT = /^[A-Z][A-Z0-9]{1,10}$/
const JIRA_ACCOUNT = /^[A-Za-z0-9:_-]{8,128}$/

function invalidResponse() {
  return new Response('Unexpected response from project provider', { status: 502 })
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function items(value) {
  if (!Array.isArray(value)) throw invalidResponse()
  return value
}

function cursor(value, previous) {
  if (value == null) return undefined
  if (!text(value) || value.length > 2048 || previous.has(value)) throw invalidResponse()
  previous.add(value)
  return value
}

function https(value, host) {
  const url = text(value) && URL.parse(value)
  return url && url.protocol === 'https:' && !url.username && !url.password && !url.port
    && (!host || url.hostname === host) ? url : undefined
}

function item(id, title, url, publishedAt, body) {
  if (!text(id) || !text(title)) throw invalidResponse()
  return {
    id, title: title.slice(0, 512), ...(url && { url: url.href }),
    ...(text(publishedAt) && { publishedAt }),
    ...(text(body) && { content: { text: body.slice(0, 8192), format: 'text', ...(body.length > 8192 && { truncated: true }) } }),
  }
}

function identity(value) {
  if (!text(value)) throw invalidResponse()
  return value
}

function newest(values, limit = ITEM_LIMIT) {
  const unique = new Map(values.map(value => [value.id, value]))
  return [...unique.values()].sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0)).slice(0, limit)
}

async function jsonResponse(response) {
  if (!response.body) throw invalidResponse()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let body = ''
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      bytes += next.value.byteLength
      if (bytes > MAX_PROVIDER_BYTES) throw invalidResponse()
      body += decoder.decode(next.value, { stream: true })
    }
    return JSON.parse(body + decoder.decode())
  } catch (error) {
    if (error instanceof SyntaxError) throw invalidResponse()
    throw error
  } finally {
    await reader.cancel().catch(error => {
      void error // An aborted stream must preserve its read failure.
    })
    reader.releaseLock()
  }
}

function requester(token, fetcher) {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'Cantilune-Feeds' }
  const signal = AbortSignal.timeout(10_000)
  return async (url, body) => {
    const response = await fetcher(url, {
      headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      redirect: 'error',
      signal,
    })
    if (!response.ok) {
      const status = [401, 402, 403, 404, 429].includes(response.status) ? response.status : 502
      const retryAfter = response.headers.get('retry-after')
      await response.body?.cancel().catch(error => {
        void error // The HTTP status owns this failure.
      })
      throw new Response('Project provider request failed', {
        status, ...(retryAfter && status === 429 && { headers: { 'retry-after': retryAfter } }),
      })
    }
    return jsonResponse(response)
  }
}

const LINEAR_URL = 'https://api.linear.app/graphql'
const LINEAR_ISSUES = `query FeedIssues($filter: IssueFilter!, $after: String) {
  issues(filter: $filter, after: $after, first: 20, orderBy: updatedAt) {
    nodes { id identifier title description url updatedAt } pageInfo { hasNextPage endCursor }
  }
}`
const LINEAR_COMMENTS = `query FeedComments($filter: CommentFilter!, $after: String) {
  comments(filter: $filter, after: $after, first: 20, orderBy: updatedAt) {
    nodes { id body url updatedAt issue { identifier } user { id } } pageInfo { hasNextPage endCursor }
  }
}`
const LINEAR_UPDATES = `query FeedUpdates($filter: ProjectUpdateFilter!, $after: String) {
  projectUpdates(filter: $filter, after: $after, first: 20, orderBy: updatedAt) {
    nodes { id body url updatedAt project { name } user { id } } pageInfo { hasNextPage endCursor }
  }
}`

async function linearQuery(request, query, variables) {
  const payload = await request(LINEAR_URL, { query, variables })
  if (payload?.errors?.length) {
    const codes = payload.errors.map(error => error?.extensions?.code)
    if (codes.includes('UNAUTHENTICATED')) throw new Response('Linear authorization expired', { status: 401 })
    if (codes.includes('FORBIDDEN')) throw new Response('Linear project access denied', { status: 403 })
    if (codes.includes('RATELIMITED')) throw new Response('Linear rate limit', { status: 429 })
    throw invalidResponse()
  }
  if (!payload?.data || typeof payload.data !== 'object') throw invalidResponse()
  return payload.data
}

async function linearPages(request, query, field, filter) {
  const rows = []
  const previous = new Set()
  let after
  for (let page = 0; page < PAGE_LIMIT; page++) {
    const result = (await linearQuery(request, query, { filter, after }))[field]
    rows.push(...items(result?.nodes))
    if (result?.pageInfo?.hasNextPage === false) break
    if (result?.pageInfo?.hasNextPage !== true || !(after = cursor(result.pageInfo.endCursor, previous))) throw invalidResponse()
  }
  return rows
}

async function linear(request, flow, resource) {
  const [project, author, extra] = (resource ?? '').split('/')
  let issuesFilter
  if (flow === 'F2' && !resource) issuesFilter = { subscribers: { some: { isMe: { eq: true } } } }
  else if (flow === 'F3' && author === undefined) {
    if (UUID.test(project)) issuesFilter = { project: { id: { eq: project } } }
    else if (TEAM_KEY.test(project)) issuesFilter = { team: { key: { eq: project } } }
  }
  const projectAuthor = flow === 'F5' && extra === undefined && UUID.test(project) && UUID.test(author ?? '')
  if (!issuesFilter && !projectAuthor) throw new Response('Invalid Linear resource', { status: 400 })

  const authorFilter = { id: { eq: author } }
  const projectFilter = { id: { eq: project } }
  const commentFilter = issuesFilter ? { issue: issuesFilter } : { issue: { project: projectFilter }, user: authorFilter }
  const [issues, comments, updates] = await Promise.all([
    issuesFilter ? linearPages(request, LINEAR_ISSUES, 'issues', issuesFilter) : [],
    linearPages(request, LINEAR_COMMENTS, 'comments', commentFilter),
    projectAuthor ? linearPages(request, LINEAR_UPDATES, 'projectUpdates', { project: projectFilter, user: authorFilter }) : [],
  ])
  return newest([
    ...issues.map(row => item(`issue:${identity(row.id)}`, `${identity(row.identifier)} ${identity(row.title)}`, https(row.url, 'linear.app'), row.updatedAt, row.description)),
    ...comments.filter(row => !author || row.user?.id?.toLowerCase() === author.toLowerCase())
      .map(row => item(`comment:${identity(row.id)}`, `${row.issue?.identifier ?? 'Issue'}: ${identity(row.body)}`, https(row.url, 'linear.app'), row.updatedAt, row.body)),
    ...updates.filter(row => row.user?.id?.toLowerCase() === author.toLowerCase())
      .map(row => item(`update:${identity(row.id)}`, `${row.project?.name ?? 'Project'}: ${identity(row.body)}`, https(row.url, 'linear.app'), row.updatedAt, row.body)),
  ])
}

const ASANA_ORIGIN = 'https://app.asana.com'

async function asanaPages(request, path, fields) {
  const url = new URL(`/api/1.0${path}`, ASANA_ORIGIN)
  url.search = new URLSearchParams({ limit: '50', opt_fields: fields }).toString()
  const rows = []
  const previous = new Set()
  for (let page = 0; page < PAGE_LIMIT; page++) {
    const result = await request(url)
    rows.push(...items(result?.data))
    if (result.next_page == null) break
    const offset = cursor(result.next_page.offset, previous)
    if (!offset) throw invalidResponse()
    url.searchParams.set('offset', offset)
  }
  return rows
}

async function asanaStories(request, task, author) {
  const stories = await asanaPages(request, `/tasks/${task.gid}/stories`, 'gid,created_at,created_by.gid,resource_subtype,text')
  const taskUrl = https(task.permalink_url, 'app.asana.com')
  return stories.filter(story => !author || story?.created_by?.gid === author).map(story => {
    if (!GID.test(story?.gid ?? '')) throw invalidResponse()
    const url = taskUrl && new URL(taskUrl)
    if (url) url.hash = `story-${story.gid}`
    return item(`story:${story.gid}`, text(story.text) ?? text(story.resource_subtype) ?? 'Task activity', url, story.created_at, story.text)
  })
}

async function asanaFollowed(request, workspace) {
  const url = new URL(`/api/1.0/workspaces/${workspace}/tasks/search`, ASANA_ORIGIN)
  url.search = new URLSearchParams({
    'followers.any': 'me', sort_by: 'modified_at', sort_ascending: 'false', limit: '30',
    opt_fields: 'gid,name,notes,permalink_url,modified_at',
  }).toString()
  const rows = items((await request(url))?.data).slice(0, 30)
  const taskItems = rows.map(task => {
    if (!GID.test(task?.gid ?? '')) throw invalidResponse()
    return item(`task:${task.gid}`, task.name, https(task.permalink_url, 'app.asana.com'), task.modified_at, task.notes)
  })
  const byId = new Map(rows.map(row => [`task:${row.gid}`, row]))
  const stories = await Promise.all(newest(taskItems, 8).map(task => asanaStories(request, byId.get(task.id))))
  return newest([...taskItems, ...stories.flat()])
}

async function asana(request, flow, resource) {
  const [selected, author, extra] = (resource ?? '').split('/')
  if (!GID.test(selected) || extra !== undefined) throw new Response('Invalid Asana resource', { status: 400 })
  if (flow === 'F2' && author === undefined) return asanaFollowed(request, selected)
  if (flow === 'F5' && GID.test(author ?? '')) {
    const url = new URL(`/api/1.0/tasks/${selected}`, ASANA_ORIGIN)
    url.searchParams.set('opt_fields', 'gid,permalink_url')
    const task = (await request(url))?.data
    if (task?.gid !== selected) throw invalidResponse()
    return newest(await asanaStories(request, task, author))
  }
  if (flow !== 'F3' || author !== undefined) throw new Response('Invalid Asana resource', { status: 400 })
  const tasks = await asanaPages(request, `/projects/${selected}/tasks`, 'gid,name,permalink_url,modified_at')
  const taskItems = tasks.map(task => {
    if (!GID.test(task?.gid ?? '')) throw invalidResponse()
    return item(`task:${task.gid}`, task.name, https(task.permalink_url, 'app.asana.com'), task.modified_at)
  })
  const taskById = new Map(tasks.map(task => [`task:${task.gid}`, task]))
  const stories = await Promise.all(newest(taskItems, 8).map(task => asanaStories(request, taskById.get(task.id))))
  return newest([...taskItems, ...stories.flat()])
}

const JIRA_ORIGIN = 'https://api.atlassian.com'

async function jiraChanges(request, root, web, issue, author) {
  const url = new URL(`${root}/issue/${encodeURIComponent(issue.id)}/changelog`, JIRA_ORIGIN)
  url.searchParams.set('maxResults', '50')
  let body = await request(url)
  if (!Number.isSafeInteger(body?.total) || body.total < 0) throw invalidResponse()
  const firstPage = items(body.values)
  // Jira returns oldest changes first. Read the tail when it exceeds one page.
  if (body.total > firstPage.length) {
    url.searchParams.set('startAt', String(Math.max(0, body.total - 50)))
    body = await request(url)
  }
  const issueUrl = new URL(`/browse/${encodeURIComponent(issue.key)}`, web)
  return items(body?.values).filter(change => change?.author?.accountId === author).map(change => {
    const changes = items(change.items).map(field =>
      `${text(field?.field) ?? 'Field'}: ${text(field?.fromString) ?? ''} → ${text(field?.toString) ?? ''}`)
    const summary = changes.join('\n')
    return item(`change:${issue.id}:${identity(change.id)}`, `${issue.key}: ${changes[0] ?? 'Issue changed'}`, issueUrl, change.created, summary)
  })
}

async function jiraSite(request) {
  const sites = items(await request(new URL('/oauth/token/accessible-resources', JIRA_ORIGIN)))
    .filter(site => UUID.test(site?.id ?? '') && https(site?.url) && site.scopes?.includes('read:jira-work'))
  if (sites.length !== 1) throw new Response('Select one Jira site when connecting the project account', { status: sites.length ? 409 : 403 })
  return { root: `/ex/jira/${sites[0].id}/rest/api/3`, web: sites[0].url }
}

async function jiraAuthor(request, resource) {
  const [project, author, extra] = (resource ?? '').split('/')
  if (!JIRA_PROJECT.test(project) || !JIRA_ACCOUNT.test(author ?? '') || extra !== undefined) {
    throw new Response('Invalid Jira resource', { status: 400 })
  }
  const { root, web } = await jiraSite(request)
  const search = new URL(`${root}/search/jql`, JIRA_ORIGIN)
  search.search = new URLSearchParams({
    jql: `project = "${project}" ORDER BY updated DESC`, maxResults: '8', fields: 'project',
  }).toString()
  const issues = items((await request(search))?.issues)
  if (issues.some(issue => !GID.test(issue?.id ?? '') || issue.fields?.project?.key !== project
    || !new RegExp(`^${project}-[1-9][0-9]*$`).test(issue.key))) throw invalidResponse()
  const changes = await Promise.all(issues.slice(0, 8).map(issue => jiraChanges(request, root, web, issue, author)))
  return newest(changes.flat())
}

/** Read a bounded, authorized project snapshot. The caller owns the OAuth session.
 * @param {string} providerId - Broker provider id.
 * @param {string} flow - Source flow id.
 * @param {string} token - Provider access token.
 * @param {string | undefined} resource - Validated project or task selector.
 * @param {typeof fetch} fetcher - Transport for fixed provider origins.
 * @returns {Promise<object[]>} Feed items with author-filtered activity where requested.
 */
export async function readWorkProjects(providerId, flow, token, resource, fetcher = fetch) {
  const request = requester(token, fetcher)
  if (providerId === 'linear') return linear(request, flow, resource)
  if (providerId === 'asana') return asana(request, flow, resource)
  if (providerId === 'jira' && flow === 'F5') return jiraAuthor(request, resource)
  throw new Response('Unsupported project flow', { status: 400 })
}

const LINEAR_SEARCH = `query NativeFeedIssueSearch($term: String!) {
  searchIssues(term: $term, first: 30, includeComments: true) { nodes { id identifier title url updatedAt } }
}`
const LINEAR_DETAIL = `query NativeFeedIssue($id: String!) {
  issue(id: $id) { id identifier title description url updatedAt }
}`
const JIRA_KEY = /^[A-Z][A-Z0-9]{1,10}-[1-9][0-9]{0,11}$/

function linearIssue(row, includeDescription) {
  const id = identity(row?.id)
  if (!UUID.test(id)) throw invalidResponse()
  return item(`issue:${id}`, `${identity(row.identifier)} ${identity(row.title)}`,
    https(row.url, 'linear.app'), row.updatedAt, includeDescription ? row.description : undefined)
}

function adfText(document) {
  const values = []
  const nodes = [document]
  let bytes = 0
  for (let visited = 0; nodes.length > 0 && visited < 2_000; visited++) {
    const node = nodes.pop()
    if (node?.type === 'text' && typeof node.text === 'string') {
      values.push(node.text)
      bytes += node.text.length
      if (bytes > 8192) break
    } else if (node?.type === 'hardBreak') values.push('\n')
    else if (Array.isArray(node?.content)) {
      if (['paragraph', 'heading', 'codeBlock'].includes(node.type) && values.length > 0) values.push('\n')
      for (const child of node.content.slice(0, 2_000).reverse()) nodes.push(child)
    }
  }
  return { text: values.join('').trim(), truncated: nodes.length > 0 }
}

function jiraIssue(row, web, includeDescription) {
  if (!JIRA_KEY.test(row?.key ?? '')) throw invalidResponse()
  const body = includeDescription ? adfText(row.fields.description) : undefined
  const issue = item(row.key, identity(row.fields?.summary), new URL('/browse/' + row.key, web), row.fields.updated, body?.text)
  if (issue.content && body?.truncated) issue.content.truncated = true
  return issue
}

/** Execute one authenticated native project search or issue detail read with the existing scope.
 * @param {string} providerId - Linear or Jira issuer.
 * @param {'search' | 'detail'} operation - Native operation.
 * @param {string} value - Bounded search text or an issued feed item ID.
 * @param {string} token - Existing OAuth access token.
 * @param {typeof fetch} fetcher - Guarded transport for provider origins.
 * @returns {Promise<object[]>} Search metadata or one verified issue detail.
 */
export async function readNativeWorkProjects(providerId, operation, value, token, fetcher) {
  if ((operation !== 'search' && operation !== 'detail') || typeof value !== 'string' || !value.trim() || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Response('Invalid project query', { status: 400 })
  }
  const request = requester(token, fetcher)
  if (providerId === 'linear') {
    if (operation === 'search') {
      const result = await linearQuery(request, LINEAR_SEARCH, { term: value })
      return items(result.searchIssues?.nodes).slice(0, 30).map(row => linearIssue(row, false))
    }
    const id = value.startsWith('issue:') ? value.slice(6) : ''
    if (operation !== 'detail' || !UUID.test(id)) throw new Response('Invalid Linear issue reference', { status: 400 })
    const result = await linearQuery(request, LINEAR_DETAIL, { id })
    if (result.issue?.id !== id) throw invalidResponse()
    return [linearIssue(result.issue, true)]
  }
  if (providerId !== 'jira') throw new Response('Unsupported project operation', { status: 400 })
  if (operation === 'detail' && !JIRA_KEY.test(value)) throw new Response('Invalid Jira issue reference', { status: 400 })
  const { root, web } = await jiraSite(request)
  if (operation === 'search') {
    const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    const url = new URL(root + '/search/jql', JIRA_ORIGIN)
    const response = await request(url, {
      jql: `text ~ "${escaped}" ORDER BY updated DESC`, maxResults: 30, fields: ['summary', 'updated'],
    })
    return items(response?.issues).slice(0, 30).map(row => jiraIssue(row, web, false))
  }
  const url = new URL(root + '/issue/' + value, JIRA_ORIGIN)
  url.searchParams.set('fields', 'summary,description,updated')
  const response = await request(url)
  if (response?.key !== value) throw invalidResponse()
  return [jiraIssue(response, web, true)]
}
