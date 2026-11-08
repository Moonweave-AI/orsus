/** Crossref rankings and title search retain the originating deposit identity. */
import { expect, it } from 'vitest'
import { academicNativeDetail, academicNativeSearch, osfPreprintCitations } from '../../src/platform-batches/wave4/d10-academic.ts'
import { ssrnCrossrefDetail, ssrnCrossrefSearch } from '../../src/platform-batches/wave4/d10-ssrn.ts'

function osfDeposit(id: string, citations: number, version = id + '_v1') {
  return {
    DOI: '10.31219/osf.io/' + id, title: ['OSF paper'], 'is-referenced-by-count': citations,
    resource: { primary: { URL: 'https://osf.io/' + version } }, 'group-title': 'Open Science Framework',
    type: 'posted-content', abstract: '<jats:p>Deposited abstract</jats:p>',
  }
}

function osfResponse(items: ReturnType<typeof osfDeposit>[]) {
  return JSON.stringify({ status: 'ok', message: { items } })
}

function osfRecord(id: string, extra: Record<string, unknown> = {}) {
  return {
    data: {
      id, type: 'preprints', links: { html: `https://osf.io/${id}/`, self: `https://api.osf.io/v2/preprints/${id}/` },
      attributes: { title: 'OSF paper', public: true, is_published: true, date_withdrawn: null, is_latest_version: true,
        description: 'Public OSF abstract', ...extra },
    },
  }
}

it('ranks exact central OSF DOI deposits using Crossref counts', () => {
  const route = osfPreprintCitations
  const query = new URL(route.url).searchParams
  expect(query.get('filter')).toBe('group-title:Open Science Framework,type:posted-content')
  expect(query.get('sort')).toBe('is-referenced-by-count')
  const first = osfDeposit('8dn4w', 71)
  const second = osfDeposit('9ge8m', 64)
  expect(route.parse!(osfResponse([first, second]))[0]).toEqual({
    id: 'preprint:8dn4w_v1', title: 'OSF paper', url: 'https://osf.io/8dn4w_v1',
    summary: '#1 · Crossref · 71 indexed citations · OSF Preprints DOI deposits\n\nDeposited abstract',
  })
  expect(() => route.parse!(osfResponse([second, first]))).toThrow('Invalid Crossref OSF Preprints citation ranking')
  expect(() => route.parse!(osfResponse([osfDeposit('8dn4w', 71, '9ge8m_v1')]))).toThrow('Invalid Crossref OSF Preprints citation ranking')
  expect(() => route.parse!(osfResponse([{ ...first, DOI: '10.31234/osf.io/8dn4w', 'group-title': 'PsyArXiv' }]))).toThrow()
})

it('reads short OSF preprint URLs without treating them as project IDs or returning the wrong version', () => {
  const detail = academicNativeDetail.find(route => route.sourceName === 'OSF')!
  const [current] = osfPreprintCitations.parse!(osfResponse([osfDeposit('8dn4w', 71, '8dn4w')]))
  expect(detail.resolve(current!, 'F4')?.href).toBe('https://api.osf.io/v2/preprints/8dn4w/')
  expect(detail.parse(JSON.stringify(osfRecord('8dn4w_v2')), current!)).toEqual({ text: 'Public OSF abstract', format: 'text' })
  expect(detail.parse(JSON.stringify(osfRecord('8dn4w_v2', { is_latest_version: false })), current!)).toBeUndefined()
  expect(detail.parse(JSON.stringify(osfRecord('9ge8m_v2')), current!)).toBeUndefined()
  const [exact] = osfPreprintCitations.parse!(osfResponse([osfDeposit('8dn4w', 71)]))
  expect(detail.parse(JSON.stringify(osfRecord('8dn4w_v2')), exact!)).toBeUndefined()
  const search = academicNativeSearch.find(route => route.sourceName === 'OSF' && route.flow === 'F4')!
  expect(search.parse(JSON.stringify({ data: [osfRecord('8dn4w_v2').data] }))[0]?.id).toBe('preprint:8dn4w_v2')
})

it('searches SSRN deposits and uses the abstract attached to the same SSRN paper ID', () => {
  const item = {
    DOI: '10.2139/ssrn.5440097', title: ['From Law and Economics to Law, Economics, and Behavior'],
    resource: { primary: { URL: 'https://www.ssrn.com/abstract=5440097' } }, type: 'posted-content',
    abstract: '<jats:p>Publisher-deposited abstract</jats:p>',
  }
  expect(ssrnCrossrefSearch.resolve('Law and economics').searchParams.get('query.bibliographic')).toBe('Law and economics')
  const response = JSON.stringify({ message: { items: [item] } })
  const [result] = ssrnCrossrefSearch.parse(response, 'Law and economics')
  expect(ssrnCrossrefSearch.parse(response, 'zz-cantilune-no-match-8f304ea9948b2')).toEqual([])
  expect(result?.id).toBe('5440097')
  expect(ssrnCrossrefDetail.resolve(result!, 'F5')?.href).toBe('https://api.crossref.org/works/10.2139%2Fssrn.5440097')
  expect(ssrnCrossrefDetail.parse(JSON.stringify({ message: item }), result!)).toEqual({ text: 'Publisher-deposited abstract', format: 'text' })
  expect(ssrnCrossrefDetail.parse(JSON.stringify({ message: { ...item, DOI: '10.2139/ssrn.54' } }), result!)).toBeUndefined()
})
