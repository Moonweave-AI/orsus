import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import SpaceRegistry from '../src/index.ts'
import {
  UNASSIGNED_MEMBER_KEY, formatMemberValue, legacyAssigneeMembers, matchesMemberFilter, memberGroupKeys, memberRefKey,
  memberValueProblem, parseMemberValue, type SpaceMemberRef, type SpaceResidentId,
} from '../src/properties.ts'

const human: SpaceMemberRef = { kind: 'human', principal: 'p1' }
const agent: SpaceMemberRef = { kind: 'agent', resident: 'r1' as SpaceResidentId }

describe('member values', () => {
  it('round-trips humans and agents through canonical text', () => {
    expect(formatMemberValue([])).toBe('')
    const text = formatMemberValue([human, agent])
    expect(parseMemberValue(text)).toEqual([human, agent])
    expect(parseMemberValue('')).toEqual([])
    expect(parseMemberValue(null)).toEqual([])
    expect(parseMemberValue('not json')).toEqual([])
  })

  it('reports why text is not a member value', () => {
    expect(memberValueProblem('', false)).toBeNull()
    expect(memberValueProblem(formatMemberValue([human]), false)).toBeNull()
    expect(memberValueProblem('{', true)).toMatch(/not JSON/)
    expect(memberValueProblem('[]x', true)).toMatch(/not JSON/)
    expect(memberValueProblem('[{"kind":"robot"}]', true)).toMatch(/must be a list/)
    expect(memberValueProblem('[{"kind":"human","principal":""}]', true)).toMatch(/must be a list/)
    expect(memberValueProblem(formatMemberValue([human, human]), true)).toMatch(/twice/)
    expect(memberValueProblem(formatMemberValue([human, agent]), false)).toMatch(/admits one/)
    expect(memberValueProblem(formatMemberValue([human, agent]), true)).toBeNull()
  })

  it('keys a human and an agent with equal ids differently', () => {
    expect(memberRefKey(human)).toBe('human:p1')
    expect(memberRefKey({ kind: 'agent', resident: 'p1' as SpaceResidentId })).toBe('agent:p1')
  })

  it('presents the legacy assignee as an agent member and groups every kind alike', () => {
    expect(legacyAssigneeMembers(null)).toEqual([])
    expect(legacyAssigneeMembers('r1')).toEqual([agent])
    expect(memberGroupKeys([])).toEqual([UNASSIGNED_MEMBER_KEY])
    expect(memberGroupKeys([human, agent])).toEqual(['human:p1', 'agent:r1'])
  })

  it('filters members by kind or selection without agent-specific cases', () => {
    expect(matchesMemberFilter({ kind: 'all' }, agent)).toBe(true)
    expect(matchesMemberFilter({ kind: 'humans' }, human)).toBe(true)
    expect(matchesMemberFilter({ kind: 'humans' }, agent)).toBe(false)
    expect(matchesMemberFilter({ kind: 'agents' }, agent)).toBe(true)
    expect(matchesMemberFilter({ kind: 'agents' }, human)).toBe(false)
    expect(matchesMemberFilter({ kind: 'selected', memberIds: ['agent:r1'] }, agent)).toBe(true)
    expect(matchesMemberFilter({ kind: 'selected', memberIds: ['p1'] }, human)).toBe(true)
    expect(matchesMemberFilter({ kind: 'selected', memberIds: ['p2'] }, human)).toBe(false)
  })
})

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function boot() {
  const directory = await mkdtemp(join(tmpdir(), 'space-member-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = directory
  cleanups.push(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  })
  const backend = new JsonStorageBackend(directory)
  cleanups.push(() => backend.close())
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  return { registry, space: await registry.createSpace('Org') }
}

describe('member property definitions in a Space', () => {
  it('stores validated member values and keeps multiplicity in the definition', async () => {
    const { registry, space } = await boot()
    const page = await registry.createPage({ spaceId: space.id, title: 'Row', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const single = await registry.savePropertyDefinition({ pageId: page.page.id, scope: 'page', name: 'Owner', type: 'member',
      actorId: 'owner', expectedRevision: 0 })
    const many = await registry.savePropertyDefinition({ pageId: page.page.id, scope: 'page', name: 'Reviewers', type: 'member',
      multiple: true, actorId: 'owner', expectedRevision: single.revision ?? -1 })
    if (single.propertyId === null || many.propertyId === null) throw new Error('definition was not stored')
    const properties = registry.snapshot(space.id).pageMeta.find(meta => meta.pageId === page.page.id)?.properties
    expect(properties).toEqual([expect.objectContaining({ id: single.propertyId, type: 'member', multiple: false }),
      expect.objectContaining({ id: many.propertyId, type: 'member', multiple: true })])

    const both = formatMemberValue([human, agent])
    await expect(registry.setProperty(page.page.id, single.propertyId, both, 'owner', null))
      .rejects.toMatchObject({ code: 'property/invalid-value' })
    await registry.setProperty(page.page.id, many.propertyId, both, 'owner', null)
    await registry.setProperty(page.page.id, single.propertyId, formatMemberValue([agent]), 'owner', null)
    const values = registry.snapshot(space.id).propertyValues
    expect(parseMemberValue(values.find(value => value.propertyId === many.propertyId)?.text ?? null)).toEqual([human, agent])
  })

  it('refuses invalid member text from a form submission', async () => {
    const { registry, space } = await boot()
    const table = await registry.createPage({ spaceId: space.id, title: 'Table', kind: 'organization', bodyKind: 'prose',
      mediaType: 'text/plain', organizationRole: 'database' })
    const defined = await registry.defineDatabase(table.page.id, [{ name: 'Owner', type: 'member' }], 'owner')
    const propertyId = defined.database.properties[0]?.id ?? ''
    await expect(registry.submitForm(table.page.id, 'Bad', [{ propertyId, text: 'oops' }], null))
      .rejects.toMatchObject({ code: 'property/invalid-value' })
    const row = await registry.submitForm(table.page.id, 'Good', [{ propertyId, text: formatMemberValue([human]) }], null)
    expect(row.title).toBe('Good')
  })
})
