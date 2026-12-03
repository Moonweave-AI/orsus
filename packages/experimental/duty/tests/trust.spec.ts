import { describe, expect, it } from 'vitest'
import { TriggerEventId, admissionTrustFor, triggerSourceKindOf, withAdmissionTrust, type TriggerEvent, type TriggerTrust } from '../src/index.ts'

const event = (kind: string, trust: TriggerTrust, principal?: string): TriggerEvent => ({
  id: TriggerEventId(`ev-${kind}`),
  kind,
  origin: { source: kind },
  trust,
  dedupeKey: kind,
  occurredAt: new Date(0),
  payload: [],
  ...principal === undefined ? {} : { principal },
})

describe('admission trust by source kind', () => {
  it.each(['webhook', 'feed', 'channel', 'page'] as const)('labels %s content untrusted whatever the producer claims', (kind) => {
    for (const claimed of ['verified', 'internal', 'untrusted'] as const) {
      expect(admissionTrustFor(kind, claimed, 'owner-1')).toBe('untrusted')
    }
  })

  it.each(['heartbeat', 'schedule', 'space-event'] as const)('labels harness-built %s events internal', (kind) => {
    for (const claimed of ['verified', 'internal', 'untrusted'] as const) {
      expect(admissionTrustFor(kind, claimed, undefined)).toBe('internal')
    }
  })

  it('never lets an automation carry verified trust and keeps a lower claim', () => {
    expect(admissionTrustFor('automation', 'verified', undefined)).toBe('internal')
    expect(admissionTrustFor('automation', 'internal', undefined)).toBe('internal')
    expect(admissionTrustFor('automation', 'untrusted', undefined)).toBe('untrusted')
  })

  it.each(['chat', 'owner'] as const)('keeps %s trust only with an authenticated principal', (kind) => {
    expect(admissionTrustFor(kind, 'verified', 'owner-1')).toBe('verified')
    expect(admissionTrustFor(kind, 'untrusted', 'owner-1')).toBe('untrusted')
    expect(admissionTrustFor(kind, 'verified', undefined)).toBe('untrusted')
    expect(admissionTrustFor(kind, 'verified', '  ')).toBe('untrusted')
  })

  it('treats a kind without a rule as untrusted', () => {
    expect(triggerSourceKindOf('signal')).toBeUndefined()
    expect(admissionTrustFor(triggerSourceKindOf('signal'), 'verified', 'owner-1')).toBe('untrusted')
  })

  it('returns the same event when the trust already matches and a relabelled copy otherwise', () => {
    const matching = event('feed', 'untrusted')
    expect(withAdmissionTrust(matching)).toBe(matching)
    const claimed = event('webhook', 'verified')
    expect(withAdmissionTrust(claimed)).toEqual({ ...claimed, trust: 'untrusted' })
    expect(claimed.trust).toBe('verified')
  })
})
