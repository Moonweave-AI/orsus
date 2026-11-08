/** Scope validation for publisher subscriptions and full arXiv paper reads. */
import { expect, it, vi } from 'vitest'
import { scholarlySubscriptionInputs } from '../../src/platform-batches/wave4/d10-subscriptions.ts'
import { aclAnthologyAbstract, arxivPaperDetail, cvfAbstract, neuripsAbstractDetail, neuripsNativeSearch, pmlrAbstractDetail, proceedingsSubscriptionInputs } from '../../src/platform-batches/wave4/d10-proceedings.ts'

it.each([
  ['GitHub Releases', 'https://untrusted.example/owner/repo'],
  ['arXiv', 'cs.AI?next=elsewhere'],
  ['Crossref', '../../works'],
  ['ScienceDirect', '0167/739X'],
])('does not resolve an out-of-scope %s input', (source, input) => {
  expect(scholarlySubscriptionInputs.get(source)?.resolve(input, 'F2')).toBeUndefined()
})

it('keeps selected CVF workshop papers and discards papers from another workshop', async () => {
  const reader = proceedingsSubscriptionInputs.get('CVF Open Access')!
  expect(reader.resolve('CVPR2025/2025-06-31', 'F2')).toBeUndefined()
  const url = reader.resolve('CVPR2025/MAI', 'F2')!
  expect(url.href).toBe('https://openaccess.thecvf.com/CVPR2025_workshops/MAI')
  const response = new Response(`<dl>
    <dt class="ptitle"><a href="/content/CVPR2025W/MAI/html/Paper_CVPRW_2025.html">A &amp; B</a></dt>
    <dt class="ptitle"><a href="/content/CVPR2025W/OTHER/html/Paper_CVPRW_2025.html">Outside the selection</a></dt>
  </dl>`)
  await expect(reader.readFixed!(url, vi.fn<typeof fetch>().mockResolvedValue(response))).resolves.toEqual([{
    id: 'Paper_CVPRW_2025', title: 'A & B', url: 'https://openaccess.thecvf.com/content/CVPR2025W/MAI/html/Paper_CVPRW_2025.html',
    summary: 'Cantilune subscription · CVF CVPR2025 MAI',
  }])
})

it('requires an official NeurIPS search-results section and accepts a genuine empty query result', () => {
  expect(neuripsNativeSearch.resolve('paper & author').searchParams.get('q')).toBe('paper & author')
  expect(() => neuripsNativeSearch.parse('<body>Access denied</body>')).toThrow('Invalid NeurIPS')
  expect(neuripsNativeSearch.parse('<div class="search-results"><h3>Search Results</h3>No results</div>')).toEqual([])
})

it('reads only the published abstract matching the retained NeurIPS paper', () => {
  const id = 'a'.repeat(32)
  const path = 'https://proceedings.neurips.cc/paper_files/paper/2024'
  const item = { id, title: 'Paper', url: `${path}/hash/${id}-Abstract-Conference.html` }
  const page = `<meta name="citation_pdf_url" content="${path}/file/${id}-Paper-Conference.pdf">
    <section class="paper-section"><h2 class="section-label">Abstract</h2>
      <p class="paper-abstract"><p>Two variables &amp; one result.</p><p>Second paragraph.</p></p>
    </section>
    <section class="paper-section"><h2 class="section-label">DOI</h2><p>Do not include.</p></section>`
  expect(neuripsAbstractDetail.resolve(item, 'F5')?.href).toBe(item.url)
  expect(neuripsAbstractDetail.resolve({ ...item, id: 'b'.repeat(32) }, 'F5')).toBeUndefined()
  expect(neuripsAbstractDetail.parse(page, item)).toEqual({
    format: 'text', text: 'Two variables & one result.\n\nSecond paragraph.',
  })
  expect(neuripsAbstractDetail.parse(page.replace('-Paper-Conference.pdf', '-Paper-Datasets_and_Benchmarks.pdf'), item)).toBeUndefined()
})

it('validates both volume and paper identity before reading a PMLR abstract', () => {
  const item = { id: 'v258/paper25a', title: 'Paper', url: 'https://proceedings.mlr.press/v258/paper25a.html' }
  const page = `<meta name="citation_abstract_html_url" content="${item.url}">
    <div id="abstract" class="abstract">The authors’ summary &amp; findings.</div><div class="reference">Citation details</div>`
  expect(pmlrAbstractDetail.resolve(item, 'F2')?.href).toBe(item.url)
  expect(pmlrAbstractDetail.resolve({ ...item, id: 'v259/paper25a' }, 'F2')).toBeUndefined()
  expect(pmlrAbstractDetail.resolve(item, 'F5')).toBeUndefined()
  expect(pmlrAbstractDetail.parse(page, item)).toEqual({ text: 'The authors’ summary & findings.', format: 'text' })
  expect(pmlrAbstractDetail.parse(page.replace('/v258/', '/v259/'), item)).toBeUndefined()
})

it('keeps arXiv abstracts separate from converted paper bodies', () => {
  const item = { id: 'oai:arXiv.org:2502.18864v1', title: 'Paper' }
  expect(arxivPaperDetail.resolve(item, 'F2')?.href).toBe('https://arxiv.org/html/2502.18864v1')
  expect(arxivPaperDetail.resolve({ ...item, id: 'https://untrusted.example/abs/2502.18864' }, 'F2')).toBeUndefined()
  expect(arxivPaperDetail.parse('<article class="ltx_document"><div class="ltx_abstract">Only an abstract</div></article>', item)).toBeUndefined()
  const body = 'Paper method and observations. '.repeat(20).trim()
  expect(arxivPaperDetail.parse(`<article class="ltx_document"><div class="ltx_abstract"><p>Abstract.</p></div>
      <section class="ltx_section"><h2>Methods</h2><p>${body}</p></section></article>`, item))
    .toEqual({ format: 'text', text: `Abstract.\n\nMethods\n\n${body}` })
})

it('requires ACL Anthology canonical paper identity and reads the abstract body', () => {
  const id = '2025.acl-demo.1'
  const item = { id, title: 'Paper', url: `https://aclanthology.org/${id}/` }
  const page = `<link rel="canonical" href="${item.url}"><div class="card-body acl-abstract"><h5>Abstract</h5><span>A &amp; B.</span></div>`
  expect(aclAnthologyAbstract.resolve(item, 'F2')?.href).toBe(item.url)
  expect(aclAnthologyAbstract.parse(page, item)).toEqual({ format: 'text', text: 'A & B.' })
  expect(aclAnthologyAbstract.parse(page.replace('.1/', '.2/'), item)).toBeUndefined()
})

it('requires the CVF paper citation to match the retained conference and workshop', () => {
  const origin = 'https://openaccess.thecvf.com/content/CVPR2025W/MAI'
  const item = { id: 'Paper_CVPRW_2025', title: 'Paper', url: `${origin}/html/Paper_CVPRW_2025.html` }
  const page = `<meta name="citation_pdf_url" content="${origin}/papers/Paper_CVPRW_2025.pdf"><div id="abstract">A &amp; B.</div>`
  expect(cvfAbstract.resolve(item, 'F2')?.href).toBe(item.url)
  expect(cvfAbstract.parse(page, item)).toEqual({ format: 'text', text: 'A & B.' })
  expect(cvfAbstract.parse(page.replace('/MAI/', '/Other/'), item)).toBeUndefined()
})

it('subscribes to an exact ACL Anthology author page and validates the returned author', async () => {
  const adapter = proceedingsSubscriptionInputs.get('ACL Anthology')!
  const author = adapter.resolve('person:graham-neubig', 'F2')!
  expect(author.href).toBe('https://aclanthology.org/people/graham-neubig/')
  expect(adapter.resolve('https://other.example/people/graham-neubig/', 'F2')).toBeUndefined()
  const body = `<link rel="canonical" href="${author.href}">
    <a class="align-middle" href="/2026.tacl-1.19/">MERLIN</a><a class="align-middle" href="/P19-1001/">Earlier work</a>
    <a class="align-middle" href="/2026.tacl-1/">Volume title</a>`
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body))
  await expect(adapter.readFixed!(author, fetcher)).resolves.toMatchObject([
    { id: '2026.tacl-1.19', summary: 'Cantilune subscription · ACL Anthology author graham-neubig' },
    { id: 'P19-1001', title: 'Earlier work' },
  ])
  await expect(adapter.readFixed!(author, vi.fn<typeof fetch>().mockResolvedValue(new Response(body.replace(author.href, 'https://aclanthology.org/people/other/')))))
    .rejects.toThrow('Invalid ACL Anthology author page')
})
