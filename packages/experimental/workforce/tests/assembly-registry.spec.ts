import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import { AUTONOMY_CAPS, charterPatchSchema } from '@moonweaveai/dsh-experimental-resident'
import {
  AssemblyStepFailed, EVALUATION_ROLE_CLASSES, RequisitionId, RoleTemplateId, RoleTemplateRegistry, SEED_ROLE_TEMPLATES,
  TemplateConflict, TemplateInvalid, assemblyProgressSchema,
  normalizeRoleName, roleTemplateDomainSpec, roleTemplateSchema, templateKey, templateRef, type RoleTemplate,
} from '../src/index.ts'
import { KNOWLEDGE_ASSISTANT_V1 } from '../src/assembly-templates.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function open(seed = false, limit = 1024): Promise<RoleTemplateRegistry> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  const domain = await ctx.storageDomain.open(roleTemplateDomainSpec)
  ctx.effect(() => () => domain.close(), 'registry.test.domain')
  const registry = new RoleTemplateRegistry(domain, limit)
  if (seed) await registry.seed(SEED_ROLE_TEMPLATES)
  return registry
}

const sample = (overrides: Partial<RoleTemplate> = {}): RoleTemplate => ({
  ...SEED_ROLE_TEMPLATES[0] as RoleTemplate,
  id: RoleTemplateId('custom'),
  name: 'Custom',
  ...overrides,
})

const failure = async (run: Promise<unknown>): Promise<unknown> => run.then(() => undefined, (error: unknown) => error)

describe('seed templates', () => {
  it('ships the eight roles, each valid, with unique ids and names', () => {
    expect(SEED_ROLE_TEMPLATES.map(template => template.name)).toEqual([
      'Analyst', 'PM Coordinator', 'Engineer', 'Reviewer', 'Librarian', 'Workforce Assistant', 'Chief of Staff', 'Knowledge Assistant',
    ])
    expect(new Set(SEED_ROLE_TEMPLATES.map(template => template.id)).size).toBe(8)
    for (const template of SEED_ROLE_TEMPLATES) {
      expect(roleTemplateSchema.safeParse(template).success, template.name).toBe(true)
      expect(template.version).toBe(template.id === KNOWLEDGE_ASSISTANT_V1.id ? 2 : 1)
      expect(EVALUATION_ROLE_CLASSES).toContain(template.evaluationSet.roleClass)
    }
  })

  it('respects the autonomy caps, and no duty exceeds the highest level its template grants', () => {
    for (const template of SEED_ROLE_TEMPLATES) {
      for (const [action, cap] of Object.entries(AUTONOMY_CAPS)) {
        expect(template.defaultAutonomy[action as keyof typeof template.defaultAutonomy], `${template.name} ${action}`)
          .toBeLessThanOrEqual(cap)
      }
      const ceiling = Math.max(...Object.values(template.defaultAutonomy))
      for (const duty of template.defaultDuties) expect(duty.autonomy).toBeLessThanOrEqual(ceiling)
      expect(charterPatchSchema.safeParse({ duties: template.defaultDuties, autonomy: template.defaultAutonomy }).success).toBe(true)
      expect(template.defaultBudget.dailyCostLimitUsd).toBeGreaterThan(0)
    }
  })

  it('gives every duty a schedule trigger and an id unique within its template', () => {
    for (const template of SEED_ROLE_TEMPLATES) {
      const ids = template.defaultDuties.map(duty => duty.id)
      expect(new Set(ids).size).toBe(ids.length)
      for (const duty of template.defaultDuties) expect(duty.triggers.every(trigger => trigger.kind === 'schedule')).toBe(true)
    }
  })
})

describe('reading templates', () => {
  it('lists the latest version of every template ordered by name', async () => {
    const registry = await open(true)
    await registry.register({ ...(registry.get(RoleTemplateId('analyst')) as RoleTemplate), version: 2, persona: 'v2 persona' })
    const listed = registry.list()
    expect(listed.map(template => template.name)).toEqual([
      'Analyst', 'Chief of Staff', 'Engineer', 'Knowledge Assistant', 'Librarian', 'PM Coordinator', 'Reviewer', 'Workforce Assistant',
    ])
    expect(listed[0]?.version).toBe(2)
  })

  it('reads the latest version by default and an older one by version', async () => {
    const registry = await open(true)
    const id = RoleTemplateId('analyst')
    await registry.register({ ...(registry.get(id) as RoleTemplate), version: 2, persona: 'v2 persona' })
    expect(registry.get(id)?.version).toBe(2)
    expect(registry.get(id, 1)?.persona).not.toBe('v2 persona')
    expect(registry.get(id, 2)?.persona).toBe('v2 persona')
    expect(registry.get(id, 3)).toBeUndefined()
    expect(registry.get(RoleTemplateId('ghost'))).toBeUndefined()
  })

  it('finds a template by role name ignoring case and spacing, and reports none for an unknown role', async () => {
    const registry = await open(true)
    expect(registry.forRole('  pm   COORDINATOR ')?.id).toBe('pm-coordinator')
    expect(registry.forRole('Astronaut')).toBeUndefined()
    expect(normalizeRoleName('  A   b ')).toBe('a b')
  })

  it('names a reference by id and version', () => {
    expect(templateRef({ id: RoleTemplateId('analyst'), version: 3 })).toBe('analyst@3')
    expect(templateKey(RoleTemplateId('analyst'), 3)).toBe('analyst@000003')
  })
})

describe('registering templates', () => {
  it('stores a new version and keeps the older one readable', async () => {
    const registry = await open()
    await registry.register(sample())
    await registry.register(sample({ version: 2, persona: 'second' }))
    expect(registry.get(RoleTemplateId('custom'))?.persona).toBe('second')
    expect(registry.get(RoleTemplateId('custom'), 1)?.persona).not.toBe('second')
  })

  it.each([[1], [2]])('refuses a version that is not above the stored version (%i)', async (version) => {
    const registry = await open()
    await registry.register(sample({ version: 2 }))
    const error = await failure(registry.register(sample({ version })))
    expect(error).toBeInstanceOf(TemplateConflict)
    expect(error).toMatchObject({ code: 'template-conflict' })
    expect((error as Error).message).toContain('is not above the stored version 2')
  })

  it('refuses a name another template serves, ignoring case, and allows the name once that template renamed', async () => {
    const registry = await open(true)
    const error = await failure(registry.register(sample({ name: ' analyst ' })))
    expect(error).toBeInstanceOf(TemplateConflict)
    expect((error as Error).message).toContain("template 'analyst' already serves the role 'Analyst'")
    await registry.register({ ...(registry.get(RoleTemplateId('analyst')) as RoleTemplate), version: 2, name: 'Data Analyst' })
    await expect(registry.register(sample({ name: 'Analyst' }))).resolves.toMatchObject({ name: 'Analyst' })
  })

  it('stores nothing when the registration is refused', async () => {
    const registry = await open(true)
    await failure(registry.register(sample({ name: 'Analyst' })))
    expect(registry.get(RoleTemplateId('custom'))).toBeUndefined()
  })

  it.each<[string, Partial<Record<keyof RoleTemplate, unknown>>, string]>([
    ['missing duties', { defaultDuties: undefined }, 'defaultDuties: not a valid charter duties'],
    ['a blank name', { name: '  ' }, 'name: name must not be blank'],
    ['an empty id', { id: '' }, 'id:'],
    ['version zero', { version: 0 }, 'version:'],
    ['a fractional version', { version: 1.5 }, 'version:'],
    ['a blank persona', { persona: ' \n ' }, 'persona: persona must not be blank'],
    ['an empty preset', { presetId: '' }, 'presetId:'],
    ['a blank skill', { skills: [''] }, 'skills.0:'],
    ['a duty of an unknown kind', { defaultDuties: [{ id: 'd', kind: 'nap' }] }, 'defaultDuties: not a valid charter duties'],
    ['a partial autonomy matrix', { defaultAutonomy: { read: 1 } }, 'defaultAutonomy: not a valid charter autonomy'],
    ['an autonomy level above 4', { defaultAutonomy: { ...(SEED_ROLE_TEMPLATES[0] as RoleTemplate).defaultAutonomy, read: 5 } }, 'defaultAutonomy:'],
    ['a budget without a cost limit', { defaultBudget: { dailyTokenLimit: 10 } }, 'defaultBudget needs a positive dailyCostLimitUsd'],
    ['a zero cost limit', { defaultBudget: { dailyCostLimitUsd: 0 } }, 'defaultBudget needs a positive dailyCostLimitUsd'],
    ['a negative token limit', { defaultBudget: { dailyCostLimitUsd: 1, dailyTokenLimit: -1 } }, 'defaultBudget: not a valid charter budget'],
    ['an unknown evaluation class', { evaluationSet: { roleClass: 'pilot', taskIds: [] } }, 'evaluationSet.roleClass:'],
    ['a blank task id', { evaluationSet: { roleClass: 'analyst', taskIds: [''] } }, 'evaluationSet.taskIds.0:'],
  ])('rejects %s with every reason named', async (_name, overrides, expected) => {
    const registry = await open()
    const error = await failure(registry.register(sample(overrides as Partial<RoleTemplate>)))
    expect(error).toBeInstanceOf(TemplateInvalid)
    expect(error).toMatchObject({ code: 'template-invalid' })
    expect((error as TemplateInvalid).reason).toContain(expected)
    expect(registry.list()).toEqual([])
  })

  it('names the template itself when the value is not an object', async () => {
    const registry = await open()
    const error = await failure(registry.register(null as never))
    expect((error as TemplateInvalid).reason).toContain('template:')
  })

  it('joins several violations in one reason', async () => {
    const registry = await open()
    const error = await failure(registry.register(sample({ name: '', persona: '' })))
    expect((error as TemplateInvalid).reason.split('; ').length).toBeGreaterThanOrEqual(2)
  })
})

describe('seeding', () => {
  it('stores every seed once and leaves later seeding a no-op', async () => {
    const registry = await open()
    await registry.seed(SEED_ROLE_TEMPLATES)
    await registry.seed(SEED_ROLE_TEMPLATES)
    expect(registry.list()).toHaveLength(8)
  })

  it('upgrades the exact original Knowledge Assistant template and preserves pinned versions', async () => {
    const registry = await open()
    const original = await registry.register(KNOWLEDGE_ASSISTANT_V1)
    await registry.seed(SEED_ROLE_TEMPLATES, [KNOWLEDGE_ASSISTANT_V1])
    await registry.seed(SEED_ROLE_TEMPLATES, [KNOWLEDGE_ASSISTANT_V1])
    const latest = registry.forRole('Knowledge Assistant')
    expect(latest?.version).toBe(2)
    expect(latest?.defaultDuties).toEqual([])
    expect(Math.max(...Object.values(latest?.defaultAutonomy ?? {}))).toBe(1)
    expect(registry.get(original.id, 1)).toEqual(original)
  })

  it('preserves an operator-customized predecessor under the same identity', async () => {
    const registry = await open()
    const original = await registry.register({ ...KNOWLEDGE_ASSISTANT_V1, persona: 'Operator policy' })
    await registry.seed(SEED_ROLE_TEMPLATES, [KNOWLEDGE_ASSISTANT_V1])
    expect(registry.get(original.id)).toEqual(original)
  })

  it('does not replace a template an operator registered under the seed id with a newer version', async () => {
    const registry = await open()
    await registry.register({ ...(SEED_ROLE_TEMPLATES[0] as RoleTemplate), version: 4, persona: 'operator' })
    await registry.seed(SEED_ROLE_TEMPLATES)
    expect(registry.get(RoleTemplateId('analyst'))?.persona).toBe('operator')
    expect(registry.get(RoleTemplateId('analyst'), 1)).toBeUndefined()
  })

  it('skips a seed whose name another template already serves', async () => {
    const registry = await open()
    await registry.register(sample({ name: 'Analyst' }))
    await registry.seed(SEED_ROLE_TEMPLATES)
    expect(registry.get(RoleTemplateId('analyst'))).toBeUndefined()
    expect(registry.forRole('Analyst')?.id).toBe('custom')
    expect(registry.list()).toHaveLength(8)
  })
})

describe('assembly progress records', () => {
  it('parse into branded ids with optional role and page', () => {
    const base = { requisitionId: 'req-1', template: { id: 'analyst', version: 1 } }
    expect(assemblyProgressSchema.parse(base)).toEqual({ requisitionId: RequisitionId('req-1'), template: { id: RoleTemplateId('analyst'), version: 1 } })
    expect(assemblyProgressSchema.parse({ ...base, roleId: 'role-1', personaPage: { spaceId: 's', pageId: 'p' } }))
      .toMatchObject({ roleId: RoleId('role-1'), personaPage: { spaceId: 's', pageId: 'p' } })
    expect(assemblyProgressSchema.safeParse({ ...base, template: { id: 'analyst', version: 0 } }).success).toBe(false)
    expect(assemblyProgressSchema.safeParse({ ...base, roleId: '' }).success).toBe(false)
  })
})

describe('AssemblyStepFailed', () => {
  it('names a cause that is not an Error by its text', () => {
    const error = new AssemblyStepFailed(RequisitionId('req-1'), 'budget-account', { cause: 'quota' })
    expect(error.message).toBe("Assembly of requisition 'req-1' failed at step 'budget-account': quota.")
    expect(error.cause).toBe('quota')
  })
})


it('stores parsed template fields without unknown nested properties', async () => {
  const registry = await open()
  const template = sample()
  const autonomy = { ...template.defaultAutonomy, extra: 'discard' }
  const duties = template.defaultDuties.map(duty => ({ ...duty, extra: 'discard' }))
  const budget = { ...template.defaultBudget, extra: 'discard' }
  const stored = await registry.register({ ...template, defaultAutonomy: autonomy, defaultDuties: duties, defaultBudget: budget })
  expect(stored).toMatchObject({ defaultAutonomy: template.defaultAutonomy, defaultDuties: template.defaultDuties })
  expect(stored.defaultAutonomy).not.toHaveProperty('extra')
  expect(stored.defaultDuties[0]).not.toHaveProperty('extra')
  expect(stored.defaultBudget).not.toHaveProperty('extra')
  expect(registry.get(template.id)).toEqual(stored)
})

it('bounds all stored versions and preserves pinned older versions when full', async () => {
  const registry = await open(false, 2)
  await registry.register(sample())
  await registry.register(sample({ version: 2 }))
  await expect(registry.register(sample({ version: 3 }))).rejects.toBeInstanceOf(TemplateConflict)
  await expect(registry.register(sample({ id: RoleTemplateId('other'), name: 'Other' }))).rejects.toBeInstanceOf(TemplateConflict)
  expect(registry.get(RoleTemplateId('custom'), 1)?.version).toBe(1)
  expect(registry.get(RoleTemplateId('custom'))?.version).toBe(2)
})
