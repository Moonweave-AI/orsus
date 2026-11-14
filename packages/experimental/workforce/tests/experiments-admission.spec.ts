import { describe, expect, it } from 'vitest'
import { TriggerEventId, type TriggerEvent } from '@moonweaveai/dsh-experimental-duty'
import { DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ExperimentTrigger } from '../src/experiments-types.ts'
import { experimentAdmissionHook } from '../src/experiments-admission.ts'

function event(id: string, at: Date): TriggerEvent {
  return {
    id: TriggerEventId(id), kind: 'feed', origin: { source: 'test' }, trust: 'verified',
    dedupeKey: id, occurredAt: at, payload: [],
  }
}

describe('experiment admission hook', () => {
  it('records the event id and a usable event time', async () => {
    const seen: ExperimentTrigger[] = []
    const hook = experimentAdmissionHook({
      noteTrigger: async (trigger) => {
        seen.push(trigger)
        return undefined
      },
    })
    await hook({
      residentId: ResidentId('resident-1'), dutyId: DutyId('duty-1'), event: event('event-1', new Date(5)),
    })
    expect(seen).toEqual([{
      residentId: ResidentId('resident-1'), dutyId: DutyId('duty-1'), triggerId: 'event-1', at: 5,
    }])
  })

  it('omits an invalid event time', async () => {
    const seen: ExperimentTrigger[] = []
    const hook = experimentAdmissionHook({
      noteTrigger: async (trigger) => {
        seen.push(trigger)
        return undefined
      },
    })
    const trigger = { residentId: ResidentId('resident-1'), dutyId: DutyId('duty-1') }
    await hook({ ...trigger, event: event('event-nan', new Date(Number.NaN)) })
    await hook({ ...trigger, event: event('event-early', new Date(-5)) })
    expect(seen).toEqual([
      { ...trigger, triggerId: 'event-nan' },
      { ...trigger, triggerId: 'event-early' },
    ])
  })
})
