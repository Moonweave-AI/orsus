import { describe, expect, it } from 'vitest'
import { DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { resident, watchDuty } from './harness.ts'
import { dutyKey, parseSubscription, scanSubscriptions, subscriptionMatches } from '../src/subscribe.ts'

describe('signal subscriptions', () => {
  it('rejects a trigger config that is not two string lists', () => {
    expect(parseSubscription({})).toEqual({ entities: [], objectives: [] })
    expect(parseSubscription({ entities: [' Acme '], objectives: ['Goal'] })).toEqual({
      entities: ['acme'],
      objectives: ['goal'],
    })
    expect(parseSubscription({ extra: true })).toEqual({ error: 'unknown key "extra"' })
    expect(parseSubscription({ entities: 'acme' })).toEqual({ error: 'entities must be a list of strings' })
    expect(parseSubscription({ objectives: [1] })).toEqual({ error: 'objectives must be a list of strings' })
    expect(parseSubscription({ entities: ['  '] })).toEqual({ error: 'entities contains a blank tag' })
  })

  it('reads watch duties and skips archived residents, other kinds, and other triggers', () => {
    const scan = scanSubscriptions([
      resident({ id: 'old', state: 'archived', duties: [watchDuty('old', { entities: ['acme'] })] }),
      resident({ id: 'ada', duties: [
        watchDuty('patrol', { entities: ['acme'] }, 'patrol'),
        {
          ...watchDuty('other', {}),
          triggers: [{ kind: 'heartbeat', config: {} }],
        },
        watchDuty('bad', { extra: true }),
        watchDuty('good', { entities: ['Acme'], objectives: ['Goal'] }),
      ] }),
    ])
    expect(scan.invalid).toEqual([{
      residentId: ResidentId('ada'),
      dutyId: DutyId('bad'),
      reason: 'unknown key "extra"',
    }])
    expect(scan.subscriptions).toEqual([{
      residentId: ResidentId('ada'),
      dutyId: DutyId('good'),
      entities: ['acme'],
      objectives: ['goal'],
    }])
  })

  it('matches an entity or a scored objective', () => {
    const subscription = {
      residentId: ResidentId('ada'),
      dutyId: DutyId('good'),
      entities: ['acme'],
      objectives: ['goal'],
    }
    expect(dutyKey('ada', 'good')).toBe('ada\u001fgood')
    expect(subscriptionMatches(subscription, ['acme'], [])).toBe(true)
    expect(subscriptionMatches({ ...subscription, entities: [] }, ['other'], ['goal'])).toBe(true)
    expect(subscriptionMatches({ ...subscription, entities: ['nope'] }, ['other'], ['else'])).toBe(false)
  })
})
