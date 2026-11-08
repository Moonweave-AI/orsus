/** Public issues, discussions, commits, and releases for one selected repository. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { parse } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, text as htmlText } from './d11-html.ts'

const GITHUB = 'https://github.com'
const GITHUB_API = 'https://api.github.com'
const GITLAB = 'https://gitlab.com'
const PAGE_SIZE = '20'
const GH_REPO = '[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}'
const GH_SELECTION = new RegExp(`^/(${GH_REPO})(?:/(issues|pulls|discussions))?/?$`)
const GL_PART = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/
const GL_THREAD = /^(issues|work_items|merge_requests)\/([1-9]\d{0,12})$/

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function date(value: unknown): string | undefined {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined
}

function positiveId(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined
}

function webUrl(value: unknown, origin: string): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value, origin) : null
  return url && url.origin === origin && !url.username && !url.password && !url.search && !url.hash ? url : undefined
}

function selection(input: string, origin: string): URL | undefined {
  if (input.includes('://')) return webUrl(input, origin)
  if (!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\/?$/.test(input) || input.split('/').some(part => part === '.' || part === '..')) return undefined
  return webUrl('/' + input, origin)
}

function jsonRows(value: unknown, label: string): readonly Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error(`Invalid ${label}`)
  return value.map(object)
}

function unique(items: readonly ParsedFeedItem[]): readonly ParsedFeedItem[] {
  const seen = new Map<string, ParsedFeedItem>()
  for (const item of items) if (!seen.has(item.id)) seen.set(item.id, item)
  return [...seen.values()]
}

function withBody(value: unknown): Pick<ParsedFeedItem, 'content'> {
  const body = text(value)
  return body ? { content: { text: body, format: 'text' } } : {}
}

function githubIssues(value: unknown, repo: string, pullList: boolean): readonly ParsedFeedItem[] {
  return unique(jsonRows(value, 'GitHub repository issues').flatMap((row) => {
    const id = positiveId(row.id)
    const number = positiveId(row.number)
    const title = text(row.title)
    const url = webUrl(row.html_url, GITHUB)
    const kind = pullList || row.pull_request ? 'pull' : 'issues'
    if (!id || !number || !title || !url || url.pathname.toLowerCase() !== `/${repo}/${kind}/${number}`.toLowerCase()) {
      throw new Error('Unexpected GitHub repository issue')
    }
    const publishedAt = date(row.updated_at)
    return [{ id: `issue:${id}`, title, url: url.href, summary: `GitHub · repository ${kind === 'pull' ? 'pull request' : 'issue'}`,
      ...(publishedAt && { publishedAt }), ...withBody(row.body) }]
  }))
}

function githubDiscussions(body: string, target: URL): readonly ParsedFeedItem[] {
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const url = canonical && webUrl(attribute(canonical, 'href'), GITHUB)
  const main = element(page, node => node.tagName === 'main')
  if (!main || url?.pathname.toLowerCase() !== target.pathname.toLowerCase()) throw new Error('Invalid GitHub Discussions page')
  const prefix = target.pathname.toLowerCase() + '/'
  const rows: ParsedFeedItem[] = []
  for (const node of elements(main)) {
    if (node.tagName !== 'a' || attribute(node, 'data-hovercard-type') !== 'discussion') continue
    const link = webUrl(attribute(node, 'href'), GITHUB)
    const path = link?.pathname.toLowerCase()
    const id = path?.startsWith(prefix) ? path.slice(prefix.length) : undefined
    const title = htmlText(node)
    if (!link || !id || !/^[1-9]\d{0,12}$/.test(id) || !title) continue
    rows.push({ id: `discussion:${id}`, title, url: link.href, summary: 'GitHub · repository discussion' })
  }
  if (!rows.length && !/(?:no discussions|start a discussion)/i.test(htmlText(main))) throw new Error('GitHub Discussions list unavailable')
  return unique(rows)
}

/** Public issues and pull requests, or the selected repository’s native Discussions page. */
export const githubRepositoryCommunity: FeedInputAdapter = {
  input: 'repository', flows: ['F3'], format: 'json', accept: 'application/json, text/html',
  resolve(input, flow) {
    if (flow !== 'F3') return undefined
    const url = selection(input, GITHUB)
    const match = url && GH_SELECTION.exec(url.pathname)
    const repo = match?.[1]
    const section = match?.[2]
    if (!repo || repo.endsWith('/.') || repo.endsWith('/..')) return undefined
    if (section === 'discussions') return new URL(`/${repo}/discussions`, GITHUB)
    return new URL(`/repos/${repo}/${section === 'pulls' ? 'pulls' : 'issues'}?state=all&sort=updated&direction=desc&per_page=${PAGE_SIZE}`, GITHUB_API)
  },
  async read(url, get) {
    const body = await get(url)
    if (url.origin === GITHUB) return githubDiscussions(body, url)
    const path = /^\/repos\/(.+)\/(issues|pulls)$/.exec(url.pathname)
    if (!path?.[1]) throw new Error('Invalid GitHub repository selection')
    return githubIssues(JSON.parse(body), path[1], path[2] === 'pulls')
  },
}

type GitLabSection = 'issues' | 'merge_requests' | 'repository/commits' | 'releases'

function gitlabProject(input: string): { project: string; page?: string } | undefined {
  const url = selection(input, GITLAB)
  if (!url) return undefined
  const [project, page, extra] = url.pathname.replace(/^\/|\/$/g, '').split('/-/')
  const parts = project?.split('/') ?? []
  if (!project || project.length > 512 || parts.length < 2 || !parts.every(part => GL_PART.test(part))
    || extra !== undefined) return undefined
  return { project, ...(page && { page }) }
}

function gitlabUrl(project: string, section?: GitLabSection): URL {
  const url = new URL(`/api/v4/projects/${encodeURIComponent(project)}${section ? `/${section}` : ''}`, GITLAB)
  if (section) url.searchParams.set('per_page', PAGE_SIZE)
  if (section === 'issues' || section === 'merge_requests') {
    url.searchParams.set('scope', 'all')
    url.searchParams.set('order_by', 'updated_at')
    url.searchParams.set('sort', 'desc')
  }
  return url
}

async function gitlabRows(fetcher: typeof fetch, url: URL, project: string, section: GitLabSection): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`GitLab returned HTTP ${response.status}`)
  const rows = jsonRows(await response.json(), 'GitLab project response')
  const prefix = `/${project}/-/`.toLowerCase()
  return unique(rows.flatMap((row) => {
    const isRelease = section === 'releases'
    const isCommit = section === 'repository/commits'
    if (row.confidential === true || (isRelease && row.upcoming_release === true)) return []
    const itemId = isRelease ? text(row.tag_name) : isCommit
      ? typeof row.id === 'string' && /^[a-f0-9]{40}$/.test(row.id) ? row.id : undefined
      : positiveId(row.iid)
    const title = isRelease ? text(row.name) ?? itemId : text(row.title)
    const link = webUrl(isRelease ? object(row._links).self : row.web_url, GITLAB)
    if (!link || !link.pathname.toLowerCase().startsWith(prefix) || !itemId || !title) throw new Error('Unexpected GitLab project item')
    const path = link.pathname.slice(prefix.length)
    const expected = isRelease ? `releases/${itemId}` : isCommit ? `commit/${itemId}` : `${section}/${itemId}`
    if (decodeURIComponent(path) !== expected && !(section === 'issues' && path === `work_items/${itemId}`)) {
      throw new Error('Unexpected GitLab project item')
    }
    const id = isRelease ? `release:${itemId}` : isCommit ? `commit:${itemId}` : `${section}:${itemId}`
    const publishedAt = date(isRelease ? row.released_at : isCommit ? row.committed_date : row.updated_at)
    const summary = `GitLab · project ${isRelease ? 'release' : isCommit ? 'commit' : section === 'issues' ? 'issue' : 'merge request'}`
    return [{ id, title, url: link.href, summary, ...(publishedAt && { publishedAt }),
      ...withBody(isCommit ? row.message : row.description) }]
  }))
}

async function gitlabDiscussion(fetcher: typeof fetch, url: URL, project: string, kind: string,
  iid: string): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(url, { headers: {
    accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT, 'x-requested-with': 'XMLHttpRequest',
  } })
  if (!response.ok) throw new Error(`GitLab returned HTTP ${response.status}`)
  const groups = jsonRows(await response.json(), 'GitLab discussion')
  const items: ParsedFeedItem[] = []
  const expectedType = kind === 'merge_requests' ? 'MergeRequest' : 'Issue'
  for (const group of groups) {
    if (group.confidential === true) continue
    for (const note of jsonRows(group.notes, 'GitLab discussion notes')) {
      if (note.system === true || note.confidential === true || note.internal === true) continue
      const id = text(note.id) ?? positiveId(note.id)
      const body = text(note.note)
      const link = typeof note.noteable_note_url === 'string' ? URL.parse(note.noteable_note_url) : null
      const paths = [`/${project}/-/${kind}/${iid}`, ...(kind === 'issues' ? [`/${project}/-/work_items/${iid}`] : [])]
      if (!id || !/^[1-9]\d{0,15}$/.test(id) || note.noteable_type !== expectedType || String(note.noteable_iid) !== iid
        || !link || link.origin !== GITLAB || link.username || link.password || link.search || link.hash !== `#note_${id}`
        || !paths.some(path => path.toLowerCase() === link.pathname.toLowerCase())) throw new Error('Unexpected GitLab discussion note')
      if (!body) continue
      const author = text(object(note.author).username)
      const publishedAt = date(note.updated_at) ?? date(note.created_at)
      items.push({
        id: `note:${id}`, title: author ? `Comment by @${author}` : 'GitLab discussion comment', url: link.href,
        summary: 'GitLab · selected discussion', content: { text: body, format: 'text' }, ...(publishedAt && { publishedAt }),
      })
    }
  }
  return unique(items).slice().sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
}

/** Public project issues and merge requests, exact discussion comments, commits, or releases. */
export const gitlabRepositoryActivity: FeedInputAdapter = {
  input: 'repository', flows: ['F3', 'F5'], format: 'json', fixedOrigin: GITLAB, maxRequests: 2,
  resolve(input, flow) {
    const selected = gitlabProject(input)
    if (!selected) return undefined
    const { project, page } = selected
    if (flow === 'F3') {
      if (page === undefined || page === 'issues' || page === 'merge_requests') return gitlabUrl(project, page)
      const thread = GL_THREAD.exec(page)
      if (thread) return new URL(`/${project}/-/${thread[1] === 'work_items' ? 'issues' : thread[1]}/${thread[2]}/discussions.json`, GITLAB)
    }
    if (flow === 'F5' && (!page || page === 'commits' || page === 'releases')) {
      return gitlabUrl(project, page === 'releases' ? 'releases' : 'repository/commits')
    }
    return undefined
  },
  async readFixed(url, fetcher) {
    const thread = /^\/(.+)\/-\/(issues|merge_requests)\/([1-9]\d{0,12})\/discussions\.json$/.exec(url.pathname)
    if (thread?.[1] && thread[2] && thread[3]) return gitlabDiscussion(fetcher, url, thread[1], thread[2], thread[3])
    const path = /^\/api\/v4\/projects\/([^/]+)(?:\/(issues|merge_requests|repository\/commits|releases))?$/.exec(url.pathname)
    if (!path?.[1]) throw new Error('Invalid GitLab project selection')
    const project = decodeURIComponent(path[1])
    const section = path[2]
    if (section === 'issues' || section === 'merge_requests' || section === 'repository/commits' || section === 'releases') {
      return gitlabRows(fetcher, url, project, section)
    }
    const lists = await Promise.all((['issues', 'merge_requests'] as const).map(kind => gitlabRows(fetcher, gitlabUrl(project, kind), project, kind)))
    return lists.flat().sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
  },
}
