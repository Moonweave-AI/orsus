import { describe, expect, it } from 'vitest'
import { AutonomyServiceImpl, DEFAULT_MERGE_DEPLOY_PATTERNS } from '@moonweaveai/orsus-experimental-autonomy'
import { createAutomationAutonomy, type ExternalAutonomyRequest } from '../src/index.ts'

const http = { kind: 'http' as const, method: 'POST' as const, url: 'https://example.com/hook' }

function request(extra: Partial<ExternalAutonomyRequest> = {}): ExternalAutonomyRequest {
  return { authorizer: 'ada', action: http, trust: 'internal', standingApproval: true, freshApproval: false, ...extra }
}

const residentsWithLevel = (level: 0 | 1 | 2 | 3 | 4) => () => ({
  get: () => ({ charter: { autonomy: { read: level, 'external-send': level } } }),
})

describe('automation autonomy gate', () => {
  it('denies the action when ctx.autonomy is missing or returns nothing usable', async () => {
    const missing = createAutomationAutonomy(() => undefined, residentsWithLevel(1))
    await expect(missing.decide(request())).resolves.toMatchObject({ outcome: 'deny', detail: 'ctx.autonomy is not available' })
    const blank = createAutomationAutonomy(() => ({}), residentsWithLevel(1))
    await expect(blank.decide(request())).resolves.toMatchObject({ outcome: 'deny' })
    const malformed = createAutomationAutonomy(() => ({ decideExternal: () => ({ outcome: 'maybe' }) }), residentsWithLevel(1))
    await expect(malformed.decide(request())).resolves.toMatchObject({ outcome: 'deny', detail: 'ctx.autonomy returned no decision' })
    const empty = createAutomationAutonomy(() => ({ decideExternal: () => 'no' }), residentsWithLevel(1))
    await expect(empty.decide(request())).resolves.toMatchObject({ outcome: 'deny' })
    const numeric = createAutomationAutonomy(() => ({ decideExternal: () => ({ outcome: 'allow', detail: 1 }) }), residentsWithLevel(1))
    await expect(numeric.decide(request())).resolves.toEqual({ outcome: 'allow' })
    const held = createAutomationAutonomy(() => ({ decideExternal: () => ({ outcome: 'approval', detail: 'wait' }) }), residentsWithLevel(1))
    await expect(held.decide(request())).resolves.toEqual({ outcome: 'approval', detail: 'wait' })
  })

  it('passes the authorizer level, fails closed on lookup failure (Q02-03), and follows the autonomy decision', async () => {
    const seen: unknown[] = []
    const gate = createAutomationAutonomy(
      () => ({
        decideExternal: (input: unknown) => {
          seen.push(input)
          return { outcome: 'allow', detail: 'ok' }
        },
      }),
      () => ({
        get: (id: string) => {
          if (id === 'missing') throw new Error('gone')
          if (id === 'human') return undefined
          if (id === 'bad') return { charter: { autonomy: { 'external-send': 9 } } }
          if (id === 'partial') return { charter: {} }
          if (id === 'uncharted') return { charter: 1 }
          if (id === 'text') return 'no'
          return { charter: { autonomy: { 'external-send': 0 } } }
        },
      }),
    )
    await expect(gate.decide(request())).resolves.toEqual({ outcome: 'allow', detail: 'ok' })
    expect(seen[0]).toMatchObject({ actionClass: 'external-send', authorizerLevel: 0, standingApproval: true })
    for (const authorizer of ['missing', 'human', 'bad', 'partial', 'text', 'uncharted']) {
      await expect(gate.decide(request({ authorizer }))).resolves.toMatchObject({ outcome: 'deny' })
    }
    // Never invokes decideExternal with undefined authorizerLevel when lookup fails.
    expect(seen).toHaveLength(1)

    const absent = createAutomationAutonomy(
      () => ({ decideExternal: () => ({ outcome: 'allow' as const }) }),
      () => undefined,
    )
    await expect(absent.decide(request())).resolves.toMatchObject({ outcome: 'deny' })
    const noGet = createAutomationAutonomy(
      () => ({ decideExternal: () => ({ outcome: 'allow' as const }) }),
      () => ({ get: 'no' }),
    )
    await expect(noGet.decide(request())).resolves.toMatchObject({ outcome: 'deny' })

    for (const level of [1, 2, 3, 4]) {
      const leveled = createAutomationAutonomy(
        () => ({ decideExternal: (input: { authorizerLevel?: number }) => ({ outcome: 'allow' as const, detail: String(input.authorizerLevel) }) }),
        () => ({ get: () => ({ charter: { autonomy: { 'external-send': level } } }) }),
      )
      await expect(leveled.decide(request())).resolves.toEqual({ outcome: 'allow', detail: String(level) })
    }

    const real = createAutomationAutonomy(
      () => new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true),
      () => ({ get: () => ({ charter: { autonomy: { 'external-send': 0 } } }) }),
    )
    await expect(real.decide(request())).resolves.toMatchObject({ outcome: 'deny' })

    // Q02-03 regression: real AutonomyServiceImpl denies BOTH POST and mcp-call (with args) on failed lookup with standing approval.
    const realLookupFail = createAutomationAutonomy(
      () => new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true),
      () => ({ get: () => { throw new Error('resident store offline') } }),
    )
    await expect(realLookupFail.decide(request({
      action: { kind: 'http', method: 'POST', url: 'https://example.com/hook' },
      standingApproval: true,
      freshApproval: false,
    }))).resolves.toMatchObject({ outcome: 'deny', detail: 'authorizer autonomy level lookup failed' })
    await expect(realLookupFail.decide(request({
      action: { kind: 'mcp-call', server: 'srv', tool: 'send', args: { target: 'ext' } },
      standingApproval: true,
      freshApproval: false,
    }))).resolves.toMatchObject({ outcome: 'deny', detail: 'authorizer autonomy level lookup failed' })

    // A person has no charter. Their own approval decides, and nothing runs before it.
    const forPeople = createAutomationAutonomy(
      () => new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true),
      () => ({ get: () => undefined }),
      principal => principal === 'human',
    )
    await expect(forPeople.decide(request({ authorizer: 'human', standingApproval: false }))).resolves.toMatchObject({ outcome: 'approval' })
    await expect(forPeople.decide(request({ authorizer: 'human' }))).resolves.toEqual({ outcome: 'allow' })
    await expect(forPeople.decide(request({ authorizer: 'human', standingApproval: false, freshApproval: true }))).resolves.toEqual({ outcome: 'allow' })
    await expect(forPeople.decide(request({ authorizer: 'someone' }))).resolves.toMatchObject({ outcome: 'deny' })

    const seenByKind: unknown[] = []
    const classified = createAutomationAutonomy(
      () => ({
        decideExternal: (input: unknown) => {
          seenByKind.push(input)
          return { outcome: 'allow' }
        },
      }),
      () => ({ get: () => ({ charter: { autonomy: { read: 4, 'external-send': 1 } } }) }),
    )
    await classified.decide(request({ action: { kind: 'http', method: 'GET', url: 'https://example.com/status' } }))
    await classified.decide(request({ action: { kind: 'http', method: 'POST', url: 'https://example.com/hook' } }))
    await classified.decide(request({
      action: { kind: 'mcp-call', server: 'srv', tool: 'send', args: {} },
    }))
    expect(seenByKind[0]).toMatchObject({ actionClass: 'read', authorizerLevel: 4 })
    expect(seenByKind[1]).toMatchObject({ actionClass: 'external-send', authorizerLevel: 1 })
    expect(seenByKind[2]).toMatchObject({ actionClass: 'external-send', authorizerLevel: 1 })
  })
})
