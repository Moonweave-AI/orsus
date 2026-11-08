/** Native package, project, and paper results and exact detail identities. */
import { expect, it } from 'vitest'
import {
  codebergReadmeDetail, crossrefAbstract, fdroidDescription, fdroidSearch, gitlabReadmeDetail, replicateSearch,
  scholarInboxAbstract, scholarInboxSearch, semanticScholarAbstract,
} from '../../src/platform-batches/wave4/d10-public-detail.ts'

it('keeps a package search result and its full provider description on the official F-Droid origin', () => {
  const [item] = fdroidSearch.parse(JSON.stringify({ apps: [
    { name: 'F-Droid', url: 'https://f-droid.org/en/packages/org.fdroid.fdroid', summary: 'Catalog' },
    { name: 'Outside', url: 'https://other.example/packages/org.other.app' },
  ] }))
  expect(item?.id).toBe('org.fdroid.fdroid')
  const canonical = 'https://f-droid.org/packages/org.fdroid.fdroid/'
  expect(fdroidDescription.resolve(item!, 'F5')?.href).toBe(canonical)
  expect(fdroidDescription.parse(`<link rel="canonical" href="${canonical}"><div class="package-description">Package description</div>`, item!))
    .toEqual({ text: 'Package description', format: 'text' })
})

it('accepts only the exact public repository README file', () => {
  const item = { id: '89', title: 'group/repo', url: 'https://gitlab.com/group/repo' }
  expect(gitlabReadmeDetail.resolve(item, 'F3')?.href).toBe('https://gitlab.com/api/v4/projects/89/repository/files/README.md?ref=HEAD')
  const content = Buffer.from('# Project').toString('base64')
  expect(gitlabReadmeDetail.parse(JSON.stringify({ content, size: 9, encoding: 'base64', file_path: 'README.md', ref: 'HEAD' }), item))
    .toEqual({ text: '# Project', format: 'text' })
  expect(codebergReadmeDetail.resolve({ ...item, url: 'https://codeberg.org/group/repo' }, 'F3')?.href)
    .toBe('https://codeberg.org/api/v1/repos/group/repo/contents/README.md')
})

it('normalizes Replicate model hits and keeps a Semantic Scholar abstract as summary coverage', () => {
  expect(replicateSearch.parse(JSON.stringify({ models: [{ username: 'owner', name: 'model' }] })))
    .toEqual([{ id: 'owner/model', title: 'owner/model', url: 'https://replicate.com/owner/model' }])
  const id = 'b'.repeat(40)
  const item = { id, title: 'Paper' }
  expect(semanticScholarAbstract.coverage).toBe('summary')
  expect(semanticScholarAbstract.parse(JSON.stringify({ paperId: id, abstract: 'Paper abstract' }), item))
    .toEqual({ text: 'Paper abstract', format: 'text' })
  expect(semanticScholarAbstract.parse(JSON.stringify({ paperId: 'c'.repeat(40), abstract: 'Other paper' }), item)).toBeUndefined()
})

it('reads only an exact member-deposited Crossref abstract as plain summary text', () => {
  const item = { id: '10.1000/Example.5', title: 'Article' }
  expect(crossrefAbstract.coverage).toBe('summary')
  expect(crossrefAbstract.resolve(item, 'F5')?.href).toBe('https://api.crossref.org/works/10.1000%2FExample.5')
  expect(crossrefAbstract.resolve({ ...item, id: 'https://elsewhere.example/' }, 'F5')).toBeUndefined()
  const response = { message: { DOI: '10.1000/example.5', abstract: '<jats:p>A &amp; B.</jats:p><jats:p>Follow-up.</jats:p>' } }
  expect(crossrefAbstract.parse(JSON.stringify(response), item))
    .toEqual({ text: 'A & B.\n\nFollow-up.', format: 'text' })
  expect(crossrefAbstract.parse(JSON.stringify(response), { ...item, id: '10.1000/other' })).toBeUndefined()
})

it('searches the public Scholar Inbox catalog and checks the returned paper and cache identities', () => {
  const paper = { paper_id: 753, cache_file_name: 'Paper_Cache.pdf', title: 'Paper', abstract: '<a href="https://example.test/">Abstract</a>' }
  const [item] = scholarInboxSearch.parse(JSON.stringify({ success: true, mode: 'text', digest_df: [paper] }))
  const canonical = 'https://www.scholar-inbox.com/paper/Paper_Cache'
  expect(item).toEqual({ id: '753', title: 'Paper', url: canonical })
  expect(scholarInboxAbstract.resolve(item!, 'F5')?.href).toBe('https://api.scholar-inbox.com/api/papers/Paper_Cache')
  expect(scholarInboxAbstract.resolve({ ...item!, url: 'https://example.test/paper/Paper_Cache' }, 'F5')).toBeUndefined()
  const response = JSON.stringify({ success: true, paper_id: 753, paper })
  expect(scholarInboxAbstract.parse(response, { ...item!, id: 'selected-collection:753' })).toEqual({ text: 'Abstract', format: 'text' })
  expect(scholarInboxAbstract.parse(response, { ...item!, id: '754' })).toBeUndefined()
})
