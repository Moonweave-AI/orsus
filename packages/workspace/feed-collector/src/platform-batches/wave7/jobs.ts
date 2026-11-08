/** Native Himalayas related-job recommendations for one explicitly selected seed listing. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import { PUBLIC_MCP_ACCEPT, publicMcpRequest, publicMcpText } from '../../routes/public-mcp.ts'
import type { ParsedFeedItem } from '../../types.ts'

const WEB = 'https://himalayas.app'
const MCP = 'https://mcp.himalayas.app/mcp'
const JOB = /^\/companies\/([a-z0-9]+(?:-[a-z0-9]+)*)\/jobs\/([a-z0-9]+(?:-[a-z0-9]+)*)$/

function listing(value: string): { url: URL; company: string; job: string } | undefined {
  const url = URL.parse(value)
  const parts = url && JOB.exec(url.pathname)
  if (!url || url.origin !== WEB || url.username || url.password || !parts?.[1] || !parts[2]) return undefined
  url.search = ''; url.hash = ''
  return { url, company: parts[1], job: parts[2] }
}
function document(body: string): string {
  const text = publicMcpText(body)
  // The current publisher serializes its Markdown line separators as literal backslash-n sequences.
  return text.includes('\n') ? text : text.replaceAll('\\n', '\n')
}
function recommendations(body: string, seed: string): readonly ParsedFeedItem[] {
  const text = document(body)
  const heading = /^Found ([1-9][0-9]*) related jobs\n\n/.exec(text)
  if (!heading) throw new Error('Himalayas related-job recommendations unavailable')
  const cards = text.slice(heading[0].length).split('\n---\n')
  if (cards.length !== Number(heading[1])) throw new Error('Incomplete Himalayas related-job page')
  const items = new Map<string, ParsedFeedItem>()
  for (const card of cards) {
    const match = /^🚀 \*\*(.+)\*\* at (.+)\n([^\n]+)\n💵 ([^\n]+)\n🔗 (https:\/\/[^\s]+)$/.exec(card.trim())
    const target = match?.[5] && listing(match[5])
    const title = match?.[1]?.trim()
    if (!target || !title || target.url.href === seed || items.has(target.url.href)) throw new Error('Invalid Himalayas related-job identity')
    items.set(target.url.href, { id: target.url.href, title, url: target.url.href,
      summary: `Himalayas related jobs · ${match[2]} · ${match[3]} · ${match[4]}` })
  }
  if (!items.size) throw new Error('Himalayas returned no related jobs')
  return [...items.values()]
}

/** Public source-native similarity recommendations; this does not invoke account check-in or personal Matches. */
export const himalayasRelatedJobs: FeedInputAdapter = {
  input: 'url', flows: ['F1'], format: 'json', fixedOrigin: 'https://mcp.himalayas.app', maxRequests: 1,
  resolve(input, flow) {
    const seed = listing(input)
    if (flow !== 'F1' || !seed || new URL(input).search || new URL(input).hash) return undefined
    const url = new URL(MCP)
    url.searchParams.set('company_slug', seed.company)
    url.searchParams.set('job_slug', seed.job)
    return url
  },
  async readFixed(target, fetcher) {
    const company = target.searchParams.get('company_slug')
    const job = target.searchParams.get('job_slug')
    const seed = company && job && listing(`${WEB}/companies/${company}/jobs/${job}`)
    if (target.origin + target.pathname !== MCP || target.searchParams.size !== 2 || !seed) throw new Error('Invalid Himalayas recommendation seed')
    const response = await fetcher(MCP, { method: 'POST', headers: { 'content-type': 'application/json', accept: PUBLIC_MCP_ACCEPT },
      body: publicMcpRequest('get_related_jobs', { company_slug: seed.company, job_slug: seed.job }) })
    if (!response.ok) throw new Error(`Himalayas related jobs returned HTTP ${response.status}`)
    return recommendations(await response.text(), seed.url.href)
  },
}

/** Full publisher description for the exact retained job; its canonical job-page link must match both ID and URL. */
export const himalayasMcpJobDetail: NativeFeedDetailRoute = {
  sourceName: 'Himalayas Jobs', accept: PUBLIC_MCP_ACCEPT,
  resolve(item) {
    const job = listing(item.id)
    return job && item.id === job.url.href && item.url === item.id ? new URL(MCP) : undefined
  },
  postJson(item) {
    const job = listing(item.id)
    if (!job || item.url !== job.url.href || item.id !== job.url.href) return undefined
    return publicMcpRequest('get_job_details', { company_slug: job.company, job_slug: job.job })
  },
  parse(body, item) {
    const expected = listing(item.id)
    if (!expected || item.url !== expected.url.href) return undefined
    const text = document(body)
    const urls = [...text.matchAll(/\*\*Job Page:\*\* (https:\/\/[^\s]+)/g)]
    const actual = urls.length === 1 && urls[0]?.[1] && listing(urls[0][1])
    const start = text.indexOf('\n## Job Description\n')
    const end = text.indexOf('\n## Links\n', start + 1)
    if (!actual || actual.url.href !== expected.url.href || start < 0) return undefined
    const description = text.slice(start + '\n## Job Description\n'.length, end < 0 ? undefined : end).trim()
    return description ? { text: description, format: 'text' } : undefined
  },
}
