/** Native related-job recommendations and exact retained listing bodies from public Himalayas MCP. */
import { expect, it, vi } from 'vitest'
import { himalayasMcpJobDetail, himalayasRelatedJobs } from '../../src/platform-batches/wave7/jobs.ts'

const seed = 'https://himalayas.app/companies/micro1/jobs/principal-lead-systems-engineer'
const other = 'https://himalayas.app/companies/parsons-corporation/jobs/rail-transit-technical-director'
const related = 'Found 1 related jobs\\n\\n🚀 **Rail & Transit Technical Director** at Parsons Corporation\\nFull Time • United States\\n💵 $176,900 - $332,400 USD\\n🔗 ' + other + '?utm_source=mcp&utm_medium=api&utm_campaign=get_related_jobs'
const detail = '# Rail & Transit Technical Director\\n🏢 **Parsons Corporation**\\n\\n## Job Description\\nLead the team.\\n## Requirements\\nEngineering experience.\\n## Links\\n📄 **Job Page:** ' + other + '?utm_source=mcp'
function mcp(text: string, isError = false) {
  return `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }], ...(isError && { isError: true }) } })}\n\n`
}

it('collects the publisher native related-job page for the selected seed without account check-in', async () => {
  const target = himalayasRelatedJobs.resolve(seed, 'F1')!
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(mcp(related)))
  expect(await himalayasRelatedJobs.readFixed!(target, fetcher)).toEqual([
    { id: other, url: other, title: 'Rail & Transit Technical Director', summary: 'Himalayas related jobs · Parsons Corporation · Full Time • United States · $176,900 - $332,400 USD' },
  ])
  const [url, init] = fetcher.mock.calls[0]!
  expect(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).toBe('https://mcp.himalayas.app/mcp')
  if (typeof init?.body !== 'string') throw new Error('Expected JSON request body')
  expect(JSON.parse(init.body)).toEqual({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_related_jobs', arguments: { company_slug: 'micro1', job_slug: 'principal-lead-systems-engineer' } } })
  expect(himalayasRelatedJobs.resolve('https://other.example/companies/micro1/jobs/job', 'F1')).toBeUndefined()
  expect(himalayasRelatedJobs.resolve(seed + '?token=value', 'F1')).toBeUndefined()
})

it('rejects errors, empty or incomplete recommendation pages and wrong-origin identities', async () => {
  const target = himalayasRelatedJobs.resolve(seed, 'F1')!
  const fetcher = vi.fn<typeof fetch>()
  for (const body of [mcp('Authentication required', true), mcp('Found 0 related jobs'), mcp(related.replace('Found 1', 'Found 2')),
    mcp(related.replace('https://himalayas.app/', 'https://evil.example/')), mcp(related.replace(other, seed))]) {
    fetcher.mockResolvedValue(new Response(body))
    await expect(himalayasRelatedJobs.readFixed!(target, fetcher)).rejects.toThrow()
  }
  fetcher.mockResolvedValue(new Response(null, { status: 429 }))
  await expect(himalayasRelatedJobs.readFixed!(target, fetcher)).rejects.toThrow('HTTP 429')
})

it('reads the complete job description including requirements only when the publisher exact job link matches the retained identity', () => {
  const item = { id: other, title: 'Rail & Transit Technical Director', url: other }
  expect(himalayasMcpJobDetail.resolve(item, 'F1')?.href).toBe('https://mcp.himalayas.app/mcp')
  expect(JSON.parse(himalayasMcpJobDetail.postJson!(item)!)).toMatchObject({ params: { name: 'get_job_details', arguments: { company_slug: 'parsons-corporation', job_slug: 'rail-transit-technical-director' } } })
  expect(himalayasMcpJobDetail.parse(mcp(detail), item)).toEqual({ text: 'Lead the team.\n## Requirements\nEngineering experience.', format: 'text' })
  expect(himalayasMcpJobDetail.parse(mcp(detail.replace(other, seed)), item)).toBeUndefined()
  expect(himalayasMcpJobDetail.resolve({ ...item, url: seed }, 'F1')).toBeUndefined()
})
