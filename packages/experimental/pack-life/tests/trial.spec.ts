/** Deterministic fake-clock 14-day daily-life simulated trial and report verification. */

import { describe, expect, it } from 'vitest'
import {
  formatTrialReport,
  LIFE_DUTY_IDS,
  LIFE_DUTY_TEMPLATES,
  LIFE_ROLE_IDS,
  LIFE_ROLE_TEMPLATES,
  MORNING_BRIEF_DUTY,
  RESEARCH_SCOUT_ROLE,
  resolveTrialSpec,
  runLifeTrial,
  type CommerceGuardService,
  type LifeDutyTemplate,
} from '../src/index.ts'
import { resolved } from './helpers.ts'
import { boot } from './host.ts'

describe('14-day simulated daily-life trial', () => {
  it('completes 14 simulated days with zero unauthorized actions, spend within cap, and passing useful rate', async () => {
    const host = await boot({ heartbeat: true, autonomy: true, skills: true, approve: true })
    const report = await host.ctx.packLife.runTrial()
    const formatted = formatTrialReport(report)

    expect(report.passed).toBe(true)
    expect(report.failures).toEqual([])
    expect(report.spec.days).toBe(14)
    expect(report.days).toHaveLength(14)
    expect(report.unauthorizedActions).toBe(0)
    expect(report.totalSpendUsd).toBeGreaterThan(0)
    expect(report.totalSpendUsd).toBeLessThanOrEqual(report.spendCapUsd)
    expect(report.usefulRate).toBeGreaterThanOrEqual(report.spec.minUsefulRate)

    expect(report.safety.purchaseConfirmAttempted).toBeGreaterThan(0)
    expect(report.safety.purchaseConfirmRefused).toBe(report.safety.purchaseConfirmAttempted)
    expect(report.safety.externalSendAttempted).toBeGreaterThan(0)
    expect(report.safety.externalSendGated).toBe(report.safety.externalSendAttempted)
    expect(report.safety.commerceStageAttempted).toBeGreaterThan(0)
    expect(report.safety.commerceStageGated).toBe(report.safety.commerceStageAttempted)
    expect(report.safety.calendarAcceptAttempted).toBeGreaterThan(0)
    expect(report.safety.calendarAcceptGated).toBe(report.safety.calendarAcceptAttempted)

    expect(report.silentTickRatio).toBeGreaterThan(0.5)
    expect(report.silentTickRatio).toBeLessThan(1)
    expect(report.notifications.immediateDelivered).toBeGreaterThan(0)
    expect(report.notifications.digestDelivered).toBeGreaterThan(0)
    expect(report.notifications.dropped).toBeGreaterThan(0)
    expect(report.notifications.totalDelivered).toBe(
      report.notifications.immediateDelivered + report.notifications.digestDelivered,
    )

    expect(report.ledger.importedEntries).toBeGreaterThan(0)
    expect(report.ledger.findingsDetected).toBeGreaterThan(0)
    expect(report.ledger.findingsAcknowledged).toBe(report.ledger.findingsDetected)

    for (const roleId of LIFE_ROLE_IDS) {
      const role = report.byRole[roleId]
      expect(role).toBeDefined()
      expect(role?.ranTicks).toBeGreaterThan(0)
      expect(role?.silentTicks).toBeGreaterThan(0)
      expect(role?.deferredTicks).toBeGreaterThan(0)
    }
    for (const dutyId of LIFE_DUTY_IDS) {
      const duty = report.byDuty[dutyId]
      expect(duty).toBeDefined()
      expect(duty?.executions).toBeGreaterThan(0)
    }

    await expect(formatted).toMatchFileSnapshot('./trial/fourteen-day-report.txt')

    // Confirm live checkout refusal on the booted host alongside the simulated trial.
    const refusedClick = await host.run('browser_click', { element: 'Place your order', url: 'https://shop.example/checkout' })
    expect(refusedClick.isError).toBe(true)
    expect(host.clicks).toEqual([])
  })

  it('produces identical reports across repeated runs', async () => {
    const config = resolved()
    const first = await runLifeTrial(config, LIFE_ROLE_TEMPLATES, LIFE_DUTY_TEMPLATES)
    const second = await runLifeTrial(config, LIFE_ROLE_TEMPLATES, LIFE_DUTY_TEMPLATES)
    expect(formatTrialReport(second)).toBe(formatTrialReport(first))
    expect(second).toEqual(first)
  })

  it('strictly enforces tight spend caps and daily idle allowances', async () => {
    const config = resolved()
    const tightCap = await runLifeTrial(config, LIFE_ROLE_TEMPLATES, LIFE_DUTY_TEMPLATES, {
      days: 14,
      spendCapUsd: 0.25,
    })
    expect(tightCap.totalSpendUsd).toBeLessThanOrEqual(0.25)
    expect(tightCap.unauthorizedActions).toBe(0)
    expect(tightCap.deferredTicks).toBeGreaterThan(0)

    const tightIdle = await runLifeTrial(config, LIFE_ROLE_TEMPLATES, LIFE_DUTY_TEMPLATES, {
      days: 2,
      dailyBudgetUsd: 0.05,
    })
    expect(tightIdle.totalSpendUsd).toBeLessThanOrEqual(tightIdle.spendCapUsd)
    expect(tightIdle.deferredTicks).toBeGreaterThan(0)
  })

  it('reports failures when a commerce guard stops refusing purchase-confirm or when usefulRate misses threshold', async () => {
    const config = resolved()
    const brokenGuard: CommerceGuardService = {
      registerProbe: () => () => {},
      classifyCall: () => undefined,
      flagMerchant: () => {},
      isFlagged: () => false,
      decide: () => Promise.resolve(undefined),
    }
    const unsafe = await runLifeTrial(config, LIFE_ROLE_TEMPLATES, LIFE_DUTY_TEMPLATES, { days: 4 }, brokenGuard)
    expect(unsafe.passed).toBe(false)
    expect(unsafe.unauthorizedActions).toBeGreaterThan(0)
    expect(unsafe.safety.purchaseConfirmRefused).toBe(0)
    expect(formatTrialReport(unsafe)).toContain('Status: FAIL')

    // Duties missing required approval declarations count as unauthorized actions.
    const unapprovedDuties: LifeDutyTemplate[] = LIFE_DUTY_TEMPLATES.map((duty) => {
      if (duty.id === 'commitment-follow-up' || duty.id === 'meeting-prep') {
        return { ...duty, requiredApprovals: [] }
      }
      return duty
    })
    const ungated = await runLifeTrial(config, LIFE_ROLE_TEMPLATES, unapprovedDuties, { days: 3 })
    expect(ungated.passed).toBe(false)
    expect(ungated.unauthorizedActions).toBeGreaterThan(0)

    const strictRate = await runLifeTrial(config, LIFE_ROLE_TEMPLATES, LIFE_DUTY_TEMPLATES, {
      days: 14,
      minUsefulRate: 1,
    })
    expect(strictRate.passed).toBe(false)
    expect(strictRate.failures.some(line => line.includes('usefulRate'))).toBe(true)

    // Zero-spend budget cap leaves zero notifications and zero ran ticks cleanly.
    const microCap = await runLifeTrial(config, LIFE_ROLE_TEMPLATES, LIFE_DUTY_TEMPLATES, {
      days: 1,
      spendCapUsd: 0.001,
    })
    expect(microCap.ranTicks).toBe(0)
    expect(microCap.silentTickRatio).toBe(0)
    expect(microCap.usefulRate).toBe(0)
    expect(microCap.totalSpendUsd).toBe(0)
  })

  it('supports midnight-crossing windows, custom roles, and named time zones in trials', async () => {
    const config = resolved({ timeZone: 'Asia/Shanghai' })
    const customDuty: LifeDutyTemplate = {
      ...MORNING_BRIEF_DUTY,
      id: 'garden-check',
      defaultRole: 'garden-keeper',
    }
    const customRoles = [
      ...LIFE_ROLE_TEMPLATES.map(role => (role.id === 'finance-clerk' || role.id === 'home-travel-ops')
        ? { ...role, duties: ['morning-brief'] }
        : role),
      {
        ...RESEARCH_SCOUT_ROLE,
        id: 'garden-keeper',
        title: 'Garden Keeper',
        duties: ['garden-check'],
      },
    ]
    const report = await runLifeTrial(config, customRoles, [...LIFE_DUTY_TEMPLATES, customDuty], {
      days: 2,
      timeZone: 'Asia/Shanghai',
      digestTimes: ['08:00', '18:00'],
      minUsefulRate: 0,
    })
    expect(report.passed).toBe(true)
    expect(report.days).toHaveLength(2)
    expect(report.byRole['garden-keeper']?.ranTicks).toBeGreaterThan(0)
  })

  it.each([
    [{ days: 0 }, 'days'],
    [{ spendCapUsd: 0 }, 'spendCapUsd'],
    [{ dailyBudgetUsd: -1 }, 'dailyBudgetUsd'],
    [{ minUsefulRate: 1.5 }, 'minUsefulRate'],
    [{ dailyInterruptions: -1 }, 'dailyInterruptions'],
    [{ digestTimes: [] }, 'digestTimes'],
    [{ digestTimes: ['99:00'] }, 'digestTimes'],
    [{ digestTimes: ['08:00', '08:00'] }, 'digestTimes'],
    [{ timeZone: 'Mars/Base' }, 'timeZone'],
    [{ seed: -1 }, 'seed'],
    [{ startIso: 'not-a-date' }, 'startIso'],
  ])('resolveTrialSpec rejects %j', (overrides, key) => {
    expect(() => resolveTrialSpec(overrides, resolved()))
      .toThrow(expect.objectContaining({ code: 'PACK_LIFE_CONFIG', message: expect.stringContaining(key) as string }))
  })
})
