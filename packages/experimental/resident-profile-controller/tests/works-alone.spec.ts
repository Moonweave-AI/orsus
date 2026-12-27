/** The "Works on its own" setting survives the charter it is stored in. */
import { heartbeatDuty, WORKS_ALONE_DUTY_ID } from '@moonweaveai/orsus-experimental-heartbeat'
import type { Charter } from '@moonweaveai/orsus-experimental-resident'
import { describe, expect, it } from 'vitest'
import { charterDraft } from '../../resident/tests/harness.ts'
import type { WorksAloneSettings } from '../src/types.ts'
import { assertWorksAlone } from '../src/index.ts'
import { readWorksAlone, writeWorksAlone } from '../src/works-alone.ts'

const settings: WorksAloneSettings = {
  enabled: true, instructions: 'Watch due tasks\nAnswer open comments', everyMinutes: 60, events: ['task'],
  hours: { start: '09:00', end: '18:00' }, timeZone: 'Asia/Shanghai', allow: 'act', dailyLimit: 3,
}
const charter = { ...charterDraft(), residentId: 'a', revision: 1 } as Charter

describe('works-alone charter mapping', () => {
  it('reads back what was stored and keeps the other duties', () => {
    const next = { ...charter, ...writeWorksAlone(charter, settings) } as Charter
    expect(readWorksAlone(next)).toEqual(settings)
    expect(next.duties.slice(1)).toEqual(charter.duties)
    expect(heartbeatDuty(next)?.id).toBe(WORKS_ALONE_DUTY_ID)
    expect(heartbeatDuty(next)?.maxActivationsPerDay).toBe(3)
  })

  it('goes before a role duty that also beats, and keeps fields the form does not show', () => {
    const role = { ...writeWorksAlone(charter, settings).duties![0]!, id: 'patrol' as Charter['duties'][number]['id'] }
    const before = { ...charter, duties: [role], heartbeat: { idleBudgetShare: 0.5 } } as Charter
    const next = { ...before, ...writeWorksAlone(before, settings) } as Charter
    expect(heartbeatDuty(next)?.id).toBe(WORKS_ALONE_DUTY_ID)
    expect(next.heartbeat?.idleBudgetShare).toBe(0.5)
    const off = { ...next, ...writeWorksAlone(next, { ...settings, enabled: false }) } as Charter
    expect(heartbeatDuty(off)).toBeUndefined()
  })

  it('shows a role duty that already looks around as switched on, with what is in force', () => {
    const own = writeWorksAlone(charter, settings).duties![0]!
    const role = { ...own, id: 'patrol' as Charter['duties'][number]['id'], autonomy: 1 as const, maxActivationsPerDay: 2 }
    const before = { ...charter, duties: [role], heartbeat: {} } as Charter
    expect(readWorksAlone(before, { intervalMinutes: 30, timeZone: 'Europe/Paris' })).toEqual({
      enabled: true, instructions: role.procedure, everyMinutes: 30, events: ['task'], hours: null, timeZone: 'Europe/Paris',
      allow: 'tell', dailyLimit: 2,
    })
    expect(readWorksAlone({ ...before, heartbeat: undefined }).enabled).toBe(false)
  })

  it('keeps the text while switched off', () => {
    const next = { ...charter, ...writeWorksAlone(charter, { ...settings, enabled: false }) } as Charter
    expect(readWorksAlone(next)).toMatchObject({ enabled: false, instructions: settings.instructions })
    expect(heartbeatDuty({ ...next, duties: next.duties.filter(duty => duty.id === WORKS_ALONE_DUTY_ID) })).toBeUndefined()
  })

  it('validates IANA time zones and wire fields before persisting settings', () => {
    expect(() =>{  assertWorksAlone(settings) }).not.toThrow()
    expect(() =>{  assertWorksAlone({ ...settings, hours: null, timeZone: 'UTC' }) }).not.toThrow()
    expect(() =>{  assertWorksAlone({ ...settings, timeZone: 'China Standard Time' }) }).toThrow(/IANA time zone/u)
    expect(() =>{  assertWorksAlone({ ...settings, timeZone: '' }) }).toThrow(/IANA time zone/u)
    expect(() =>{  assertWorksAlone({ ...settings, allow: 'sudo' as WorksAloneSettings['allow'] }) }).toThrow(/allow/u)
    expect(() =>{  assertWorksAlone({ ...settings, events: ['deploy' as WorksAloneSettings['events'][number]] }) }).toThrow(/events/u)
  })
})
