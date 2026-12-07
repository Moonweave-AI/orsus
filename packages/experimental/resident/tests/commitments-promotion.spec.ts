import { describe, expect, it, vi } from 'vitest'
import { ExtractionId } from '@moonweaveai/cantilune-experimental-memory'
import { SessionId, SessionSeq } from '@moonweaveai/cantilune-session'
import { commitmentDomainSpec } from '../src/commitments-schema.ts'
import { CommitmentLedger } from '../src/commitments.ts'
import { CommitmentPromotions, type CommitmentAuthority } from '../src/commitments-promotion.ts'
import { ResidentId, type ApprovalRef, type MemberRef, type ResidentView } from '../src/types.ts'
import { bootStorage, makeRoot } from './harness.ts'

const residentId = ResidentId('resident')
const now = Date.parse('2026-11-10T11:00:00Z')
const candidate = { extraction: ExtractionId('extraction'), ordinal: 0 }
const to: MemberRef = { kind: 'human', principal: 'member' }
const approval: ApprovalRef = { kind: 'human', principal: 'editor', at: new Date(now), requestId: 'request' }
const view = (state: ResidentView['state'] = 'active') => ({
  id: residentId, state, charter: { personaPage: { spaceId: 'space', pageId: 'persona' } },
}) as ResidentView
const evidence = { what: 'Send the report', due: now + 1_000, sourceSession: SessionId('work'), sourceSeq: SessionSeq(4) }

async function setup(options: {
  resident?: ResidentView | undefined
  verdict?: Awaited<ReturnType<CommitmentAuthority['verifyApproval']>>
  member?: boolean
  found?: typeof evidence | undefined
} = {}) {
  const { facility } = await bootStorage(await makeRoot())
  const domain = await facility.open(commitmentDomainSpec)
  const authority = {
    verifyApproval: vi.fn(async () => options.verdict ?? 'accepted'),
    isCurrentMember: vi.fn(async () => options.member ?? true),
  } satisfies CommitmentAuthority
  const lookup = vi.fn(async () => 'found' in options ? options.found : evidence)
  const promotions = new CommitmentPromotions({
    resident: () => 'resident' in options ? options.resident : view(),
    authority, evidence: lookup, ledger: new CommitmentLedger(domain), now: () => now,
  })
  const request = { residentId, candidate, sourceSeq: SessionSeq(4), to, approval }
  return { authority, domain, lookup, promotions, request }
}

describe('commitment promotion', () => {
  it('writes the verified obligation once for the approved candidate and recipient', async () => {
    const { authority, domain, promotions, request } = await setup()
    const first = await promotions.promote(request)
    expect(first).toMatchObject({ residentId, to, what: evidence.what, due: evidence.due, state: 'open' })
    expect(await promotions.promote(request)).toEqual(first)
    expect(domain.table('commitments').size).toBe(1)
    expect(authority.verifyApproval).toHaveBeenCalledWith(approval, { spaceId: 'space', pageId: 'persona' })
    expect(authority.isCurrentMember).toHaveBeenCalledWith(to, { spaceId: 'space', pageId: 'persona' })
  })

  it.each([
    ['unknown resident', { resident: undefined }, 'resident-unavailable'],
    ['archived resident', { resident: view('archived') }, 'resident-unavailable'],
    ['foreign or inactive recipient', { member: false }, 'recipient-not-current'],
    ['unverified evidence', { found: undefined }, 'evidence-unverified'],
    ['past deadline', { found: { ...evidence, due: now } }, 'deadline-invalid'],
    ['unsafe deadline', { found: { ...evidence, due: Number.MAX_VALUE } }, 'deadline-invalid'],
  ] as const)('keeps the candidate inert for %s', async (_name, options, reason) => {
    const { domain, promotions, request } = await setup(options)
    await expect(promotions.promote(request)).rejects.toMatchObject({ code: 'commitment-promotion-refused', reason })
    expect(domain.table('commitments').size).toBe(0)
    expect(domain.table('promotions').size).toBe(0)
  })

  it('rejects an approver that is not an editor before reading evidence or the recipient', async () => {
    const { authority, domain, lookup, promotions, request } = await setup({ verdict: 'not-an-editor' })
    await expect(promotions.promote(request)).rejects.toMatchObject({ code: 'approval-rejected', verdict: 'not-an-editor' })
    expect(authority.isCurrentMember).not.toHaveBeenCalled()
    expect(lookup).not.toHaveBeenCalled()
    expect(domain.table('commitments').size).toBe(0)
  })

  it('refuses a conflicting retry for the same candidate', async () => {
    const { promotions, request } = await setup()
    await promotions.promote(request)
    await expect(promotions.promote({ ...request, to: { kind: 'human', principal: 'other' } }))
      .rejects.toMatchObject({ code: 'commitment-promotion-conflict' })
  })
})
