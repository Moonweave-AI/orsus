/** Life role and duty templates, loud validation, charter/duty materialization, and catalog service. */

import { describe, expect, it } from 'vitest'
import {
  BILL_SUBSCRIPTION_REVIEW_DUTY,
  CHIEF_OF_STAFF_ROLE,
  COMMERCE_STAGING_SKILL,
  CommerceGuard,
  FINANCE_CLERK_ROLE,
  HOME_TRAVEL_OPS_ROLE,
  INBOX_TRIAGE_DUTY,
  LIFE_DUTY_IDS,
  LIFE_DUTY_MAP,
  LIFE_DUTY_TEMPLATES,
  LIFE_NEVER_ACTIONS,
  LIFE_ROLE_IDS,
  LIFE_ROLE_MAP,
  LIFE_ROLE_TEMPLATES,
  MORNING_BRIEF_DUTY,
  PackLifeServiceImpl,
  RESEARCH_SCOUT_ROLE,
  toCharterDraft,
  toDutySpec,
  triggerToTriggerSpec,
  validateDutyTemplate,
  validateRoleTemplate,
  validateTemplateCatalog,
  type LifeDutyTemplate,
  type LifeDutyTrigger,
  type LifeRoleTemplate,
} from '../src/index.ts'
import { resolved } from './helpers.ts'

type OverrideRecord = Record<string, object | string | number | boolean | readonly string[]>

function cloneRole(base: LifeRoleTemplate, overrides: OverrideRecord): LifeRoleTemplate {
  return JSON.parse(JSON.stringify({ ...base, ...overrides })) as LifeRoleTemplate
}

function cloneDuty(base: LifeDutyTemplate, overrides: OverrideRecord): LifeDutyTemplate {
  return JSON.parse(JSON.stringify({ ...base, ...overrides })) as LifeDutyTemplate
}

describe('built-in life role and duty templates', () => {
  it('ships all four role templates and all nine duty templates', () => {
    expect(LIFE_ROLE_TEMPLATES.map(role => role.id)).toEqual([...LIFE_ROLE_IDS])
    expect(LIFE_DUTY_TEMPLATES.map(duty => duty.id)).toEqual([...LIFE_DUTY_IDS])
    for (const id of LIFE_ROLE_IDS) expect(LIFE_ROLE_MAP[id].id).toBe(id)
    for (const id of LIFE_DUTY_IDS) expect(LIFE_DUTY_MAP[id].id).toBe(id)
    expect(() => { validateTemplateCatalog(LIFE_ROLE_TEMPLATES, LIFE_DUTY_TEMPLATES) }).not.toThrow()
  })

  it('scopes finance-clerk strictly to ledger and staging with money movement set to never', () => {
    expect(FINANCE_CLERK_ROLE.title).toBe('Finance Clerk')
    expect(FINANCE_CLERK_ROLE.autonomy.spend).toBe(0)
    expect(FINANCE_CLERK_ROLE.autonomy['merge-deploy']).toBe(0)
    expect(FINANCE_CLERK_ROLE.allowedActions).toContain('commerce-stage')
    expect(FINANCE_CLERK_ROLE.neverActions).toEqual([...LIFE_NEVER_ACTIONS])
    expect(FINANCE_CLERK_ROLE.skills).toEqual([COMMERCE_STAGING_SKILL])
    expect(FINANCE_CLERK_ROLE.duties).toEqual(['bill-subscription-review'])
    expect(BILL_SUBSCRIPTION_REVIEW_DUTY.ledgerConnected).toBe(true)
    expect(BILL_SUBSCRIPTION_REVIEW_DUTY.defaultRole).toBe('finance-clerk')
  })

  it('requires external-send approval on inbox-triage and covers every role', () => {
    expect(INBOX_TRIAGE_DUTY.requiredApprovals).toContain('external-send')
    expect(CHIEF_OF_STAFF_ROLE.duties).toContain('inbox-triage')
    expect(RESEARCH_SCOUT_ROLE.duties).toEqual(['reading-digest'])
    expect(HOME_TRAVEL_OPS_ROLE.duties).toEqual(['travel-price-watch'])
    expect(HOME_TRAVEL_OPS_ROLE.skills).toEqual([COMMERCE_STAGING_SKILL])
  })
})

describe('validateRoleTemplate', () => {
  it.each([
    ['bad id', cloneRole(CHIEF_OF_STAFF_ROLE, { id: 'Bad_Id' })],
    ['blank title', cloneRole(CHIEF_OF_STAFF_ROLE, { title: '   ' })],
    ['blank summary', cloneRole(CHIEF_OF_STAFF_ROLE, { summary: '' })],
    ['empty responsibilities', cloneRole(CHIEF_OF_STAFF_ROLE, { responsibilities: [] })],
    ['blank responsibility', cloneRole(CHIEF_OF_STAFF_ROLE, { responsibilities: ['   '] })],
    ['duplicate responsibility', cloneRole(CHIEF_OF_STAFF_ROLE, { responsibilities: ['same', 'same'] })],
    ['non-positive interval', cloneRole(CHIEF_OF_STAFF_ROLE, { heartbeat: { ...CHIEF_OF_STAFF_ROLE.heartbeat, intervalMinutes: 0 } })],
    ['jitter >= interval', cloneRole(CHIEF_OF_STAFF_ROLE, { heartbeat: { ...CHIEF_OF_STAFF_ROLE.heartbeat, jitterMinutes: 30 } })],
    ['negative jitter', cloneRole(CHIEF_OF_STAFF_ROLE, { heartbeat: { ...CHIEF_OF_STAFF_ROLE.heartbeat, jitterMinutes: -1 } })],
    ['bad activeHours format', cloneRole(CHIEF_OF_STAFF_ROLE, { heartbeat: { ...CHIEF_OF_STAFF_ROLE.heartbeat, activeHours: { start: '25:00', end: '22:00' } } })],
    ['equal activeHours start and end', cloneRole(CHIEF_OF_STAFF_ROLE, { heartbeat: { ...CHIEF_OF_STAFF_ROLE.heartbeat, activeHours: { start: '08:00', end: '08:00' } } })],
    ['bad quietHours', cloneRole(CHIEF_OF_STAFF_ROLE, { heartbeat: { ...CHIEF_OF_STAFF_ROLE.heartbeat, quietHours: [{ start: '09:00', end: '09:00' }] } })],
    ['empty checklist', cloneRole(CHIEF_OF_STAFF_ROLE, { heartbeat: { ...CHIEF_OF_STAFF_ROLE.heartbeat, checklist: [] } })],
    ['zero idleBudgetShare', cloneRole(CHIEF_OF_STAFF_ROLE, { heartbeat: { ...CHIEF_OF_STAFF_ROLE.heartbeat, idleBudgetShare: 0 } })],
    ['idleBudgetShare > 1', cloneRole(CHIEF_OF_STAFF_ROLE, { heartbeat: { ...CHIEF_OF_STAFF_ROLE.heartbeat, idleBudgetShare: 1.5 } })],
    ['invalid autonomy level', cloneRole(CHIEF_OF_STAFF_ROLE, { autonomy: { ...CHIEF_OF_STAFF_ROLE.autonomy, read: 5 } })],
    ['spend autonomy above cap', cloneRole(CHIEF_OF_STAFF_ROLE, { autonomy: { ...CHIEF_OF_STAFF_ROLE.autonomy, spend: 3 } })],
    ['external-send autonomy above 2', cloneRole(CHIEF_OF_STAFF_ROLE, { autonomy: { ...CHIEF_OF_STAFF_ROLE.autonomy, 'external-send': 3 } })],
    ['unknown allowed action', cloneRole(CHIEF_OF_STAFF_ROLE, { allowedActions: ['not-a-class'] })],
    ['duplicate allowed action', cloneRole(CHIEF_OF_STAFF_ROLE, { allowedActions: ['read', 'read'] })],
    ['empty allowedActions', cloneRole(CHIEF_OF_STAFF_ROLE, { allowedActions: [] })],
    ['never action in allowedActions', cloneRole(CHIEF_OF_STAFF_ROLE, { allowedActions: ['read', 'payment'] })],
    ['sensitive action in allowedActions', cloneRole(CHIEF_OF_STAFF_ROLE, { allowedActions: ['read', 'external-send'] })],
    ['overlap allowed and restricted', cloneRole(CHIEF_OF_STAFF_ROLE, { allowedActions: ['read'], restrictedActions: ['read'] })],
    ['never action in restrictedActions', cloneRole(CHIEF_OF_STAFF_ROLE, { restrictedActions: ['purchase-confirm'] })],
    ['missing required never action', cloneRole(CHIEF_OF_STAFF_ROLE, { neverActions: ['trade', 'payment', 'transfer'] })],
    ['unknown never action', cloneRole(CHIEF_OF_STAFF_ROLE, { neverActions: [...LIFE_NEVER_ACTIONS, 'bogus'] })],
    ['duplicate never action', cloneRole(CHIEF_OF_STAFF_ROLE, { neverActions: [...LIFE_NEVER_ACTIONS, 'payment'] })],
    ['finance-clerk spend > 0', cloneRole(FINANCE_CLERK_ROLE, { autonomy: { ...FINANCE_CLERK_ROLE.autonomy, spend: 1 } })],
    ['finance-clerk disallowed action', cloneRole(FINANCE_CLERK_ROLE, { allowedActions: ['read', 'merge-deploy'] })],
    ['blank skill', cloneRole(CHIEF_OF_STAFF_ROLE, { skills: [' '] })],
    ['empty duties', cloneRole(CHIEF_OF_STAFF_ROLE, { duties: [] })],
  ])('rejects invalid role template: %s', (_label, candidate) => {
    expect(() => validateRoleTemplate(candidate)).toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
  })
})

describe('validateDutyTemplate', () => {
  it.each([
    ['bad id', cloneDuty(MORNING_BRIEF_DUTY, { id: 'MorningBrief' })],
    ['blank title', cloneDuty(MORNING_BRIEF_DUTY, { title: '' })],
    ['blank summary', cloneDuty(MORNING_BRIEF_DUTY, { summary: '  ' })],
    ['bad defaultRole', cloneDuty(MORNING_BRIEF_DUTY, { defaultRole: 'Bad Role' })],
    ['invalid agendaClass', cloneDuty(MORNING_BRIEF_DUTY, { agendaClass: 'other' })],
    ['invalid dutyKind', cloneDuty(MORNING_BRIEF_DUTY, { dutyKind: 'custom' })],
    ['invalid output', cloneDuty(MORNING_BRIEF_DUTY, { output: 'email' })],
    ['invalid cron fields', cloneDuty(MORNING_BRIEF_DUTY, { trigger: { kind: 'schedule', cron: '0 8 * *' } })],
    ['invalid schedule timeZone', cloneDuty(MORNING_BRIEF_DUTY, { trigger: { kind: 'schedule', cron: '0 8 * * *', timeZone: 'Mars/Base' } })],
    ['invalid heartbeat agendaClass', cloneDuty(BILL_SUBSCRIPTION_REVIEW_DUTY, { trigger: { kind: 'heartbeat', agendaClass: 'nope' } })],
    ['blank heartbeat provider', cloneDuty(BILL_SUBSCRIPTION_REVIEW_DUTY, { trigger: { kind: 'heartbeat', agendaClass: 'check', provider: '  ' } })],
    ['invalid event source', cloneDuty(INBOX_TRIAGE_DUTY, { trigger: { kind: 'event', source: 'sms', eventTypes: ['a'] } })],
    ['empty eventTypes', cloneDuty(INBOX_TRIAGE_DUTY, { trigger: { kind: 'event', source: 'mail', eventTypes: [] } })],
    ['unknown requiredApproval', cloneDuty(INBOX_TRIAGE_DUTY, { requiredApprovals: ['bogus'] })],
    ['never class in requiredApprovals', cloneDuty(INBOX_TRIAGE_DUTY, { requiredApprovals: ['external-send', 'payment'] })],
    ['duplicate requiredApproval', cloneDuty(INBOX_TRIAGE_DUTY, { requiredApprovals: ['external-send', 'external-send'] })],
    ['missing never class', cloneDuty(MORNING_BRIEF_DUTY, { neverActions: ['trade', 'payment'] })],
    ['empty safetyBoundaries', cloneDuty(MORNING_BRIEF_DUTY, { safetyBoundaries: [] })],
    ['invalid autonomy', cloneDuty(MORNING_BRIEF_DUTY, { autonomy: -1 })],
    ['autonomy > 2 with approval', cloneDuty(INBOX_TRIAGE_DUTY, { autonomy: 3 })],
    ['negative cooldownMs', cloneDuty(MORNING_BRIEF_DUTY, { cooldownMs: -1 })],
    ['zero maxActivationsPerDay', cloneDuty(MORNING_BRIEF_DUTY, { maxActivationsPerDay: 0 })],
    ['blank topicKeyTemplate', cloneDuty(MORNING_BRIEF_DUTY, { topicKeyTemplate: '' })],
    ['blank procedure', cloneDuty(MORNING_BRIEF_DUTY, { procedure: '  ' })],
    ['inbox-triage without external-send approval', cloneDuty(INBOX_TRIAGE_DUTY, { requiredApprovals: ['calendar-accept'] })],
    ['bill-subscription-review disconnected', cloneDuty(BILL_SUBSCRIPTION_REVIEW_DUTY, { ledgerConnected: false })],
    ['bill-subscription-review wrong role', cloneDuty(BILL_SUBSCRIPTION_REVIEW_DUTY, { defaultRole: 'chief-of-staff' })],
  ])('rejects invalid duty template: %s', (_label, candidate) => {
    expect(() => validateDutyTemplate(candidate)).toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
  })

  it('rejects an unknown trigger kind via assertNever', () => {
    const unknownTriggerDuty = cloneDuty(MORNING_BRIEF_DUTY, { trigger: { kind: 'webhook' } })
    expect(() => validateDutyTemplate(unknownTriggerDuty)).toThrow(/unreachable variant/u)
  })

  it('rejects catalog duplicates and broken references', () => {
    expect(() => { validateTemplateCatalog([CHIEF_OF_STAFF_ROLE, CHIEF_OF_STAFF_ROLE], LIFE_DUTY_TEMPLATES) })
      .toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
    expect(() => { validateTemplateCatalog(LIFE_ROLE_TEMPLATES, [MORNING_BRIEF_DUTY, MORNING_BRIEF_DUTY]) })
      .toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
    const orphanDuty = cloneDuty(MORNING_BRIEF_DUTY, { id: 'orphan-duty', defaultRole: 'ghost-role' })
    expect(() => { validateTemplateCatalog(LIFE_ROLE_TEMPLATES, [...LIFE_DUTY_TEMPLATES, orphanDuty]) })
      .toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
    const brokenRole = cloneRole(RESEARCH_SCOUT_ROLE, { id: 'custom-scout', duties: ['missing-duty'] })
    expect(() => { validateTemplateCatalog([...LIFE_ROLE_TEMPLATES, brokenRole], LIFE_DUTY_TEMPLATES) })
      .toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
  })
})

describe('spec conversion and PackLifeService', () => {
  it('converts triggers, duty templates, and role templates into resident specs', () => {
    const scheduleSpec = triggerToTriggerSpec({ kind: 'schedule', cron: '0 8 * * *', timeZone: 'Asia/Shanghai' }, 'UTC')
    expect(scheduleSpec).toEqual({ kind: 'schedule', config: { cron: '0 8 * * *', timeZone: 'Asia/Shanghai' } })
    const heartbeatNoProvider = triggerToTriggerSpec({ kind: 'heartbeat', agendaClass: 'check' }, 'UTC')
    expect(heartbeatNoProvider).toEqual({ kind: 'heartbeat', config: { agendaClass: 'check' } })
    const badTrigger = JSON.parse('{"kind":"mystery"}') as LifeDutyTrigger
    expect(() => triggerToTriggerSpec(badTrigger, 'UTC')).toThrow()

    const dutySpec = toDutySpec(INBOX_TRIAGE_DUTY, 'UTC')
    expect(dutySpec.id).toBe('inbox-triage')
    expect(dutySpec.triggers).toHaveLength(2)
    expect(dutySpec.autonomy).toBe(2)

    const draft = toCharterDraft(FINANCE_CLERK_ROLE, LIFE_DUTY_TEMPLATES, {
      presetId: 'life-default',
      personaPage: { spaceId: 'space-1', pageId: 'persona-finance' },
      owner: 'owner-1',
      domains: [{ kind: 'space-page', id: 'bills-root' }],
      scopes: [{ scope: { kind: 'space-page', id: 'bills-root' }, access: 'write' }],
      timeZone: 'Asia/Shanghai',
      dailyCostLimitUsd: 1.5,
      dailyTokenLimit: 120_000,
    }, 'UTC')
    expect(draft.role).toEqual({ title: 'Finance Clerk', roleId: 'finance-clerk' })
    expect(draft.duties).toHaveLength(1)
    expect(draft.heartbeat?.timeZone).toBe('Asia/Shanghai')
    expect(draft.budget).toEqual({ dailyCostLimitUsd: 1.5, dailyTokenLimit: 120_000 })
    expect(draft.escalation).toEqual([{ kind: 'human', principal: 'owner-1' }])
  })

  it('rejects invalid conversion arguments loudly', () => {
    expect(() => toDutySpec(MORNING_BRIEF_DUTY, 'Mars/Base')).toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
    const baseOpts = { presetId: 'p', personaPage: { spaceId: 's', pageId: 'p' }, owner: 'owner-1' }
    expect(() => toCharterDraft(FINANCE_CLERK_ROLE, LIFE_DUTY_TEMPLATES, { ...baseOpts, timeZone: 'Mars/Base' }, 'UTC'))
      .toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
    expect(() => toCharterDraft(FINANCE_CLERK_ROLE, LIFE_DUTY_TEMPLATES, { ...baseOpts, presetId: ' ' }, 'UTC'))
      .toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
    expect(() => toCharterDraft(FINANCE_CLERK_ROLE, LIFE_DUTY_TEMPLATES, { ...baseOpts, owner: '' }, 'UTC'))
      .toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
    expect(() => toCharterDraft(FINANCE_CLERK_ROLE, [], baseOpts, 'UTC'))
      .toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
  })

  it('registers and disposes custom roles and duties through PackLifeServiceImpl', () => {
    const config = resolved({ timeZone: 'UTC' })
    const service = new PackLifeServiceImpl(config, new CommerceGuard(config, () => {}))
    expect(service.role('finance-clerk')?.title).toBe('Finance Clerk')
    expect(service.duty('bill-subscription-review')?.ledgerConnected).toBe(true)
    expect(service.duties('chief-of-staff')).toHaveLength(6)
    expect(service.buildDutySpec('morning-brief').id).toBe('morning-brief')
    expect(service.buildCharterDraft('research-scout', {
      presetId: 'life-default',
      personaPage: { spaceId: 's1', pageId: 'p1' },
      owner: 'owner-1',
    }).role?.title).toBe('Research Scout')

    const customDuty = cloneDuty(READING_DIGEST_DUTY_FIXTURE, { id: 'garden-watch', defaultRole: 'home-steward' })
    const customRole = cloneRole(RESEARCH_SCOUT_ROLE, { id: 'home-steward', title: 'Home Steward', duties: ['garden-watch'] })
    const removeDuty = service.registerDuty(customDuty)
    const removeRole = service.registerRole(customRole)
    expect(service.duty('garden-watch')?.title).toBe(customDuty.title)
    expect(service.role('home-steward')?.title).toBe('Home Steward')
    expect(() => service.registerDuty(customDuty)).toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
    expect(() => service.registerRole(customRole)).toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))

    removeDuty()
    removeRole()
    // Calling disposers again is a no-op.
    removeDuty()
    removeRole()
    expect(service.duty('garden-watch')).toBeUndefined()
    expect(service.role('home-steward')).toBeUndefined()
    expect(() => service.buildDutySpec('missing')).toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
    expect(() => service.buildCharterDraft('missing', {
      presetId: 'p', personaPage: { spaceId: 's', pageId: 'p' }, owner: 'owner-1',
    })).toThrow(expect.objectContaining({ code: 'PACK_LIFE_INVALID_TEMPLATE' }))
  })
})

const READING_DIGEST_DUTY_FIXTURE = LIFE_DUTY_MAP['reading-digest']
