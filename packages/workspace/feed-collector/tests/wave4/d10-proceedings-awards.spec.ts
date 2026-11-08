/** Official proceedings awards and exact paper joins. */
import { expect, it, vi } from 'vitest'
import { aclVolumeAwards, cvfAwardPaperSearch, cvfBestPapers, neuripsBestPapers, pmlrIcmlAwards } from '../../src/platform-batches/wave4/d10-proceedings-awards.ts'
import { cvfAbstract, neuripsAbstractDetail, pmlrAbstractDetail } from '../../src/platform-batches/wave4/d10-proceedings.ts'

it('collects the selected ACL volume’s award annotations and rejects a different volume', async () => {
  const scope = '2026.acl-srw'
  const url = aclVolumeAwards.resolve(scope, 'F4')!
  const row = (id: string, name = 'SRW Best Paper Award') => `<div class="d-sm-flex align-items-stretch">
    <span title="${name}" aria-label="${name}"><i class="fas fa-award"></i></span>
    <strong><a class="align-middle" href="/${id}/">An ACL paper</a></strong></div>`
  const bib = `<a href="/volumes/${scope}.bib">BibTeX</a>`
  const fetcher = vi.fn<typeof fetch>()
  fetcher.mockResolvedValueOnce(new Response(bib + row(scope + '.22')))
  expect(await aclVolumeAwards.readFixed!(url, fetcher)).toEqual([{
    id: '2026.acl-srw.22', url: 'https://aclanthology.org/2026.acl-srw.22/', title: 'An ACL paper',
    summary: 'ACL Anthology · 2026.acl-srw · SRW Best Paper Award',
  }])
  fetcher.mockResolvedValueOnce(new Response(bib + row('2026.acl-long.22')))
  await expect(aclVolumeAwards.readFixed!(url, fetcher)).rejects.toThrow('Invalid ACL Anthology awarded paper')
})

it('reads the latest edition’s official NeurIPS awards and opens the exact conference paper abstract', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL((typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))
    if (url.pathname === '/') return new Response(`<a href="/paper_files/paper/2025/vol38-main-conference">Advances in Neural Information Processing Systems 38</a>
      <a href="/paper_files/paper/2024">Advances in Neural Information Processing Systems 37</a>`)
    expect(url.pathname).toBe('/virtual/2025/awards_detail')
    return new Response(`<title>NeurIPS 2025 Awards</title><table><tr><td>Test of Time Award</td><td>Long-term award</td></tr>
      <tr><td>Best Paper</td><td><div class="displaycards" id="event-121">
      <a href="/virtual/2025/poster/121">Why Models Don’t Memorize</a></div></td></tr></table>`)
  })
  const [item] = await neuripsBestPapers.read!.collect(fetcher)
  expect(item).toEqual({
    id: 'poster:2025:121', url: 'https://neurips.cc/virtual/2025/poster/121',
    title: 'Why Models Don’t Memorize', summary: 'NeurIPS 2025 · Best Paper · conference paper awards',
  })
  expect(fetcher).toHaveBeenCalledTimes(2)
  const abstract = (url: string) => `<link rel="canonical" href="${url}"><div id="abstractText">Publisher abstract</div>`
  expect(neuripsAbstractDetail.resolve(item!, 'F4')?.href).toBe(item?.url)
  expect(neuripsAbstractDetail.parse(abstract(item!.url!), item!)).toEqual({ text: 'Publisher abstract', format: 'text' })
  expect(neuripsAbstractDetail.parse(abstract('https://neurips.cc/virtual/2024/poster/121'), item!)).toBeUndefined()
})

function cvprPage(title: string, path = '/content/CVPR2026/html/X_Paper_2.0.html') {
  return `<form action="/CVPR2026"></form><p><i>Results for "${title}".</i></p>
    <dl><dt class="ptitle"><a href="${path}">${title}</a></dt></dl>`
}

it('matches official CVPR winners to exact papers within the named edition', async () => {
  const body = `<section><h1>CVPR Best Paper Award</h1><p>Best papers</p><table>
    <tr><td>2026</td><td>“Paper 2.0”</td><td>Author</td></tr>
    <tr><td>2025</td><td>“Earlier paper”</td><td>Author</td></tr></table></section>`
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(body))
    .mockResolvedValueOnce(new Response(cvprPage('Paper 2.0')))
  const [item] = await cvfBestPapers.read!.collect(fetcher)
  expect(item?.summary).toBe('CVPR 2026 · Best Paper Award')
  expect(cvfAbstract.resolve(item!, 'F4')?.href).toBe(item?.url)
  const wrongEdition = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(body))
    .mockResolvedValueOnce(new Response(cvprPage('Paper 2.0', '/content/CVPR2025/html/X_Paper_2.0.html')))
  await expect(cvfBestPapers.read!.collect(wrongEdition)).rejects.toThrow('CVPR award lacks an exact open access paper')
  expect(cvfAwardPaperSearch.parse(cvprPage('Paper 2.0'), 'Paper 2.0')[0]?.id).toBe('X_Paper_2.0')
  expect(() => cvfAwardPaperSearch.parse(cvprPage('Paper 2.0'), 'Other query')).toThrow('Unexpected CVPR paper search page')
})

it('reads ICML award posters from the latest PMLR-published ICML year', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL((typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))
    if (url.origin === 'https://proceedings.mlr.press') return new Response(`
      <ul><li><a href="v306">Volume 306</a> Proceedings of ICML 2026</li>
      <li><a href="v315">Volume 315</a> Proceedings of Another Venue 2027</li></ul>`)
    expect(url.href).toBe('https://icml.cc/virtual/2026/awards_detail')
    return new Response(`<title>ICML 2026 Awards</title><table>
      <tr><td>Outstanding Paper Award</td><td><div class="displaycards" id="event-42">
      <a href="/virtual/2026/poster/42">ICML Paper</a><details><summary>Abstract</summary><div>Paper excerpt</div></details>
      </div></td></tr></table>`)
  })
  const [item] = await pmlrIcmlAwards.read!.collect(fetcher)
  expect(item?.summary).toBe('ICML 2026 · Outstanding Paper Award · conference paper awards\n\nPaper excerpt')
  expect(pmlrAbstractDetail.resolve(item!, 'F4')?.href).toBe('https://icml.cc/virtual/2026/poster/42')
  expect(pmlrAbstractDetail.parse(`<link rel="canonical" href="https://ICML.cc/virtual/2026/poster/42">
    <div id="abstractText">Published ICML abstract</div>`, item!)).toEqual({ text: 'Published ICML abstract', format: 'text' })
  expect(pmlrAbstractDetail.resolve({ ...item!, id: 'poster:2025:42' }, 'F4')).toBeUndefined()
})
