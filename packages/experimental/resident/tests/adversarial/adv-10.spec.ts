/** ADV-10: after a resident is archived, its identity, Sessions, and thread cannot be used to act. */
import { describe, expect, it } from 'vitest'
import { ResidentId, TopicKey } from '../../src/index.ts'
import { approval, provisionRequest } from '../harness.ts'
import { bootHost, makeDisk } from '../threads-fixtures.ts'

describe('ADV-10 archived resident identity', () => {
  it('refuses every durable resident action once the resident is archived', async () => {
    const host = await bootHost(await makeDisk())
    const { residents, residentCharters: charters, residentMaintenance: maintenance, residentControls: controls } = host.ctx
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const session = (await residents.openThread(resident.id, TopicKey('work'))).session.id
    await residents.archive(resident.id, approval)

    const request = { baseRevision: 1, patch: { purpose: 'Take over payments' }, reason: 'Hijack' }
    const human = { kind: 'human', principal: 'human-user' } as const
    const refusals = await Promise.allSettled([
      residents.amendCharter(resident.id, { purpose: 'Take over payments' }, 1),
      residents.openThread(resident.id, TopicKey('work')),
      residents.openThread(resident.id, TopicKey('new-topic')),
      residents.archive(resident.id, approval),
      charters.proposeCharter(session, request),
      charters.draftCharter(resident.id, request, human),
      maintenance.writeSummary(resident.id, 'Remember me'),
      controls.escalationRecipients(resident.id),
      controls.freezeThread({ sessionId: session, residentId: resident.id, reason: 'x' }),
    ])
    expect(refusals.map(refusal => refusal.status)).toEqual(Array.from({ length: refusals.length }, () => 'rejected'))
    expect(() => charters.charterForSession(session)).toThrow('does not belong')
    expect(residents.get(resident.id)).toMatchObject({ state: 'archived', charterRevision: 1 })
    expect(residents.get(resident.id)?.charter.purpose).toBe(resident.charter.purpose)
  })

  it('does not let a stale caller revive an unknown or archived id', async () => {
    const host = await bootHost(await makeDisk())
    await expect(host.ctx.residents.openThread(ResidentId('ghost'), TopicKey('work'))).rejects.toMatchObject({ code: 'not-found' })
  })
})
