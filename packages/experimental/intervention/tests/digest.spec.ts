import { describe, expect, it } from 'vitest'
import { createRig, middling, resident, strong } from './harness.ts'

const HOUR = 3_600_000

describe('digest', () => {
  it('posts one brief per human and resident at each digest time and re-arms', async () => {
    const rig = await createRig()
    rig.service.start()
    await rig.service.notify(middling)
    await rig.service.notify({ ...middling, title: 'Receipt' })
    await rig.service.notify({ ...middling, resident: 'resident-2' as typeof resident, title: 'Other resident' })
    await rig.clock.advance(5 * HOUR)
    expect(rig.posted).toHaveLength(0)
    await rig.clock.advance(HOUR)
    await rig.service.stop()
    const briefs = rig.posted.filter(item => item.kind === 'brief')
    expect(briefs).toHaveLength(2)
    expect(briefs[0]).toMatchObject({ title: '2 notifications held for your digest', to: ['principal-owner'], from: { kind: 'agent', resident } })
    expect(briefs[0]?.body).toContain('- Newsletter: Your flight leaves an hour earlier.')
    expect(briefs[1]?.title).toBe('1 notification held for your digest')
    expect(rig.service.notifications({ outcome: 'digest' }).every(record => record.digestedAt !== undefined)).toBe(true)
  })

  it('fires again at the next digest time of the day', async () => {
    const rig = await createRig()
    rig.service.start()
    rig.service.start()
    await rig.clock.advance(6 * HOUR)
    await rig.service.notify(middling)
    await rig.clock.advance(14 * HOUR)
    expect(rig.posted.filter(item => item.kind === 'brief')).toHaveLength(1)
    await rig.service.stop()
    await rig.clock.advance(24 * HOUR)
    expect(rig.clock.pendingTimers).toBe(0)
  })

  it('lists the best entries up to the cap and leaves the rest for the next digest', async () => {
    const rig = await createRig({ config: { digestMaxEntries: 1 } })
    await rig.service.notify({ ...middling, title: 'Low', value: 0.4 })
    await rig.service.notify({ ...middling, title: 'High' })
    expect(await rig.service.runDigest()).toBe(1)
    expect(rig.posted[0]?.body).toBe('- High: Your flight leaves an hour earlier.\n(1 more wait for the next digest)')
    expect(await rig.service.runDigest()).toBe(1)
    expect(rig.posted[1]?.body).toContain('- Low:')
    expect(await rig.service.runDigest()).toBe(0)
  })

  it('shortens long bodies and drops entries whose deadline passed', async () => {
    const rig = await createRig()
    await rig.service.notify({ ...middling, body: 'y'.repeat(300) })
    const expiring = await rig.service.notify({ ...middling, title: 'Expiring', deadline: rig.clock.now().getTime() + 7 * HOUR })
    await rig.clock.advance(8 * HOUR)
    expect(await rig.service.runDigest()).toBe(1)
    expect(rig.posted[0]?.body).toBe(`- Newsletter: ${'y'.repeat(159)}…`)
    expect(rig.service.notification(expiring.id)).toMatchObject({ outcome: 'dropped', reason: 'deadline-before-digest' })
  })

  it('keeps entries pending when the inbox refuses, posts the other groups, and reports the failure', async () => {
    const rig = await createRig()
    const first = await rig.service.notify(middling)
    await rig.service.notify({ ...middling, resident: 'resident-2' as typeof resident })
    rig.post.mockRejectedValueOnce(new Error('inbox down'))
    await expect(rig.service.runDigest()).rejects.toMatchObject({ code: 'INTERVENTION_DELIVERY_FAILED' })
    expect(rig.posted).toHaveLength(1)
    expect(rig.service.notification(first.id)?.digestedAt).toBeUndefined()
    expect(await rig.service.runDigest()).toBe(1)
  })

  it('warns and keeps its schedule when a timed digest fails', async () => {
    const rig = await createRig()
    rig.service.start()
    await rig.service.notify(middling)
    rig.post.mockRejectedValueOnce(new Error('inbox down'))
    await rig.clock.advance(6 * HOUR)
    expect(rig.warn).toHaveBeenCalledWith(expect.stringContaining('digest could not be posted'), expect.anything())
    expect(rig.clock.pendingTimers).toBe(1)
    await rig.service.stop()
  })

  it('deletes finished records after the retention period but keeps pending ones', async () => {
    const rig = await createRig({ config: { retentionDays: 1 } })
    const delivered = await rig.service.notify(strong)
    const pending = await rig.service.notify(middling)
    await rig.clock.advance(3 * 24 * HOUR)
    await rig.service.runDigest()
    expect(rig.service.notification(delivered.id)).toBeUndefined()
    expect(rig.service.notification(pending.id)?.digestedAt).toBeDefined()
    await rig.service.runDigest()
    expect(rig.service.notification(pending.id)).toBeDefined()
    await rig.clock.advance(3 * 24 * HOUR)
    await rig.service.runDigest()
    expect(rig.service.notification(pending.id)).toBeUndefined()
  })
})
