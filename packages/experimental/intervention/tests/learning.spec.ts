import { describe, expect, it } from 'vitest'
import { createRig, resident, strong } from './harness.ts'

/** Deliver one strong message and return its notification id. */
async function deliver(rig: Awaited<ReturnType<typeof createRig>>, patch: Partial<typeof strong> = {}) {
  const result = await rig.service.notify({ ...strong, ...patch })
  expect(result.outcome).toBe('delivered')
  return result.id
}

describe('feedback learning', () => {
  it('moves the threshold of one resident and class by a bounded step per rating', async () => {
    const config = { baseThreshold: 0.2, thresholdMin: 0.1, thresholdMax: 0.3, thresholdStep: 0.04, sentCost: 0, dailyInterruptions: 50 }
    const rig = await createRig({ config })
    const dismissed = await rig.service.feedback(await deliver(rig), 'dismiss')
    expect(dismissed.threshold).toBeCloseTo(0.22, 5)
    const useless = await rig.service.feedback(await deliver(rig), 'not-useful')
    expect(useless.threshold).toBeCloseTo(0.26, 5)
    const snoozed = await rig.service.feedback(await deliver(rig), 'snooze')
    expect(snoozed.threshold).toBeCloseTo(0.28, 5)
    const capped = await rig.service.feedback(await deliver(rig), 'not-useful')
    expect(capped.threshold).toBe(0.3)
    const accepted = await rig.service.feedback(await deliver(rig), 'accept')
    expect(accepted.threshold).toBeCloseTo(0.26, 5)
    expect(accepted).toMatchObject({ accepts: 1, dismisses: 1, snoozes: 1, notUseful: 2 })
    for (let index = 0; index < 4; index++) await rig.service.feedback(await deliver(rig), 'accept')
    expect(rig.service.threshold(resident, 'other').threshold).toBe(0.1)
  })

  it('keeps each class and each resident apart', async () => {
    const rig = await createRig({ config: { sentCost: 0 } })
    await rig.service.feedback(await deliver(rig, { agendaClass: 'check' }), 'not-useful')
    expect(rig.service.threshold(resident, 'check').threshold).toBeCloseTo(0.05, 5)
    expect(rig.service.threshold(resident, 'prepare').threshold).toBe(0)
    expect(rig.service.threshold('resident-2' as typeof resident, 'check').threshold).toBe(0)
  })

  it('holds back a message that used to pass once the human keeps rejecting this class', async () => {
    const rig = await createRig({ config: { sentCost: 0, thresholdMax: 0.6, thresholdStep: 0.1 } })
    const borderline = { value: 0.8, urgency: 0.8, confidence: 0.8 }
    expect((await rig.service.notify({ ...strong, ...borderline })).outcome).toBe('delivered')
    for (let index = 0; index < 3; index++) await rig.service.feedback(await deliver(rig), 'not-useful')
    const held = await rig.service.notify({ ...strong, ...borderline })
    expect(held).toMatchObject({ outcome: 'digest', reason: 'below-threshold' })
    expect(held.threshold).toBeCloseTo(0.3, 5)
  })

  it('calibrates the acceptance cost from ratings', async () => {
    const rig = await createRig({ config: { sentCost: 0 } })
    const before = (await rig.service.notify(strong)).score
    for (let index = 0; index < 4; index++) await rig.service.feedback(await deliver(rig), 'accept')
    const after = (await rig.service.notify(strong)).score
    expect(after).toBeGreaterThan(before)
  })

  it('refuses unknown, repeated, and unseen ratings', async () => {
    const rig = await createRig()
    const id = await deliver(rig)
    await rig.service.feedback(id, 'accept')
    await expect(rig.service.feedback(id, 'accept')).rejects.toMatchObject({ code: 'INTERVENTION_FEEDBACK_RECORDED' })
    await expect(rig.service.feedback('missing' as typeof id, 'accept')).rejects.toMatchObject({ code: 'INTERVENTION_UNKNOWN_NOTIFICATION' })
    const dropped = await rig.service.notify({ ...strong, value: 0.1 })
    await expect(rig.service.feedback(dropped.id, 'dismiss')).rejects.toMatchObject({ code: 'INTERVENTION_NOT_SHOWN' })
    const pending = await rig.service.notify({ ...strong, value: 0.5, urgency: 0.5, confidence: 0.6 })
    await expect(rig.service.feedback(pending.id, 'dismiss')).rejects.toMatchObject({ code: 'INTERVENTION_NOT_SHOWN' })
  })

  it('queues a snoozed notification for the next digest', async () => {
    const rig = await createRig()
    const id = await deliver(rig)
    await rig.service.feedback(id, 'snooze')
    expect(rig.service.notification(id)).toMatchObject({ outcome: 'digest', feedback: { verdict: 'snooze' } })
    expect(await rig.service.runDigest()).toBe(1)
    expect(rig.posted.at(-1)).toMatchObject({ kind: 'brief' })
    expect(rig.service.notification(id)?.digestedAt).toBeDefined()
  })
})
