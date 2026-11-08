/** Native commit queries and exact commit-message summaries for GitHub Atom subscriptions. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const repository = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9_.-]+'
const selection = new RegExp(`^repo:(${repository})\\s+(.+)$`, 's')
const commitPath = new RegExp(`^/(${repository})/commit/([a-f0-9]{40})$`)

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function queryRepository(query: string): string {
  const match = selection.exec(query)
  const repo = match?.[1]
  const terms = match?.[2]
  if (!repo || !terms || /(?:^|\s)(?:repo|user|org):/i.test(terms) || /\bOR\b/.test(terms)
    || repo.endsWith('/.') || repo.endsWith('/..')) throw new Error('Supply repo:owner/name followed by commit search terms')
  return repo
}

function commitIdentity(value: unknown): { repo: string; sha: string; url: string } | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : undefined
  if (url?.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) return undefined
  const match = commitPath.exec(url.pathname)
  return match?.[1] && match[2] ? { repo: match[1], sha: match[2], url: url.href } : undefined
}

/** Native GitHub commit-message search scoped by an explicit repo:owner/name query qualifier. */
export const gitAtomCommitSearch: NativeFeedSearchRoute = {
  sourceName: 'Git提交Release Atom', flow: 'F2', accept: 'application/vnd.github+json', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    queryRepository(query)
    const url = new URL('https://api.github.com/search/commits')
    url.search = new URLSearchParams({ q: query, per_page: '20', sort: 'committer-date', order: 'desc' }).toString()
    return url
  },
  parse(body, query) {
    const selected = queryRepository(query ?? '')
    const response = record(JSON.parse(body))
    if (!Array.isArray(response.items) || response.incomplete_results !== false) throw new Error('Invalid GitHub commit search')
    return response.items.map((value): ParsedFeedItem => {
      const row = record(value)
      const identity = commitIdentity(row.html_url)
      const commit = record(row.commit)
      const message = text(commit.message)
      const publishedAt = text(record(commit.committer).date)
      const repo = record(row.repository)
      if (!identity || identity.repo.toLowerCase() !== selected.toLowerCase() || identity.sha !== row.sha
        || typeof repo.full_name !== 'string' || repo.full_name.toLowerCase() !== selected.toLowerCase()
        || repo.private !== false || !message || !publishedAt || !Number.isFinite(Date.parse(publishedAt))) {
        throw new Error('GitHub returned a commit outside the selected public repository')
      }
      return { id: identity.sha, url: identity.url, title: message.split(/\r?\n/, 1).join(''), publishedAt, summary: message }
    })
  },
}

/** Commit message only; file changes, patches, and release notes are outside this reader. */
export const gitAtomCommitDetail: NativeFeedDetailRoute = {
  sourceName: 'Git提交Release Atom', coverage: 'summary', accept: 'application/vnd.github+json', userAgent: DEFAULT_USER_AGENT,
  resolve(item, flow) {
    const identity = commitIdentity(item.url)
    if (flow !== 'F2' || !identity) return undefined
    if (item.id !== identity.sha && item.id !== `tag:github.com,2008:Grit::Commit/${identity.sha}`) return undefined
    return new URL(`https://api.github.com/repos/${identity.repo}/commits/${identity.sha}`)
  },
  parse(body, item) {
    const expected = commitIdentity(item.url)
    const row = record(JSON.parse(body))
    const actual = commitIdentity(row.html_url)
    if (!expected || (item.id !== expected.sha && item.id !== `tag:github.com,2008:Grit::Commit/${expected.sha}`)
      || !actual || actual.repo.toLowerCase() !== expected.repo.toLowerCase()
      || actual.sha !== expected.sha || row.sha !== expected.sha) return undefined
    const message = text(record(row.commit).message)
    return message ? { text: message, format: 'text' } : undefined
  },
}
