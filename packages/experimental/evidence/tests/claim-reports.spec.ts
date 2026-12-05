import { afterEach, describe, expect, it } from 'vitest'
import { createClaimReports, hashContent } from '../src/index.ts'
import { ACTOR, bootEvidence, claimInput, overriding, urlSource, type BootedEvidence } from './support/harness.ts'

let booted: BootedEvidence | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

describe('claim reports', () => {
  it('describes claims with their status and the locators of their sources', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const web = await evidence.addSource(urlSource('page', { excerpt: 'passage', page: 2, section: 'Methods', figure: 'Figure 1' }))
    const file = await evidence.addSource({ kind: 'file', locator: 'notes/results.csv', contentHash: hashContent('f') })
    const claim = await evidence.addClaim(claimInput('Reported number.', { sources: [{ sourceId: web.id }, { sourceId: file.id, relation: 'contradicts' }] }))
    await evidence.setStatus(claim.id, 'supported', { actor: ACTOR })
    const empty = await evidence.addClaim(claimInput('Unsourced.'))

    const [reported, unsourced] = createClaimReports(evidence).describe([claim.id, empty.id])
    expect(reported).toMatchObject({ id: claim.id, text: 'Reported number.', status: 'supported' })
    expect(reported?.sources).toHaveLength(2)
    expect(reported?.sources).toEqual(expect.arrayContaining([
      { kind: 'url', locator: 'https://example.org/paper', relation: 'supports', page: 2, section: 'Methods', figure: 'Figure 1' },
      { kind: 'file', locator: 'notes/results.csv', relation: 'contradicts' },
    ]))
    expect(unsourced).toEqual({ id: empty.id, text: 'Unsourced.', status: 'unverified', sources: [] })
  })

  it('fails for an unknown claim and for a link whose source row is gone', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const source = await evidence.addSource(urlSource('page'))
    const claim = await evidence.addClaim(claimInput('Dangling.', { sources: [{ sourceId: source.id }] }))
    const reports = createClaimReports(evidence)

    expect(() => reports.describe(['claim-x'])).toThrow(expect.objectContaining({ code: 'EVIDENCE_CLAIM_NOT_FOUND' }))
    const dangling = overriding(evidence, { getSource: () => undefined })
    expect(() => createClaimReports(dangling).describe([claim.id])).toThrow(expect.objectContaining({ code: 'EVIDENCE_SOURCE_NOT_FOUND' }))
  })
})
