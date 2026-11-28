/** Authorization and scoped catalog references from the active Host services. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/dsh-brand'
import { InboxItemId, type HumanInboxItem, type InboxAuditEntry } from '@moonweaveai/dsh-experimental-human-inbox'
import { ResidentId, type ApprovalRef, type CharterResolver } from '@moonweaveai/dsh-experimental-resident'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { registerCharterAccess } from '../src/charter-access.ts'

const roots: Context[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

function setup(bound = true) {
  const ctx = new Context()
  roots.push(ctx)
  const owner = { kind: 'human', principal: 'real-owner' } as const
  const persona = { spaceId: 'org-space', pageId: 'analyst-persona' }
  const item: HumanInboxItem = {
    id: InboxItemId('approval-1'), kind: 'draft', state: 'approved', section: 'resident-lifecycle',
    to: [owner.principal], from: owner, title: 'Analyst', body: 'resident:update:agent-1:2', createdAt: 10,
    basis: { trigger: 'resident:update:agent-1:2' },
  }
  const request: ApprovalRef = { ...owner, requestId: item.id, at: new Date(20) }
  const audit: InboxAuditEntry = { seq: 2, itemId: item.id, actor: owner, action: 'approved', at: 20 }
  const values = { item, audit, role: 'owner', active: true, canWrite: true, persona, revision: 2 }
  const resolvers: CharterResolver[] = []
  ctx.provide('residents', {
    get: (id: string) => id === 'agent-1'
      ? { charterRevision: values.revision, charter: { personaPage: values.persona } } : undefined,
    registerCharterResolver: (resolver: CharterResolver) => {
      resolvers.push(resolver)
      return () => { resolvers.splice(resolvers.indexOf(resolver), 1) }
    },
  } as never)
  ctx.provide('residentCharters', {} as never)
  ctx.provide('humanInbox', {
    get: (id: string) => id === item.id ? values.item : undefined,
    audit: (id: string) => id === item.id ? [values.audit] : [],
  } as never)
  ctx.provide('spaceRegistry', {
    getPrincipal: (id: string) => id === owner.principal ? { id, kind: 'local-user' } : undefined,
    getPage: (id: string) => ({
      [persona.pageId]: { id, spaceId: persona.spaceId, lifecycle: 'active', kind: 'content' },
      'task-1': { id, spaceId: persona.spaceId, lifecycle: 'active', kind: 'task' },
      foreign: { id, spaceId: 'other-space', lifecycle: 'active', kind: 'content' },
      archived: { id, spaceId: persona.spaceId, lifecycle: 'trashed', kind: 'content' },
    })[id],
    listMembers: (id: string) => id === persona.spaceId ? [{
      principalId: owner.principal, role: values.role, status: values.active ? 'active' : 'removed',
    }] : [],
    assertPageAction: (_id: string, principal: string) => {
      if (!values.canWrite || principal !== owner.principal) {
        throw new SpaceStateError('page/forbidden', 'write denied')
      }
    },
  } as never)
  if (bound) ctx.provide('localOrganizationSpace', {
    readOwner: () => ({ kind: 'space-member', spaceId: brandString(persona.spaceId), principalId: brandString(owner.principal) }),
  })
  ctx.provide('agentPresets', { list: () => Promise.resolve([{ id: 'resident' }, { id: 'unusable', broken: 'Bad preset' }]) } as never)
  ctx.provide('skills', { list: () => Promise.resolve([{ name: 'review' }]) } as never)
  const mount = () => ctx.plugin({ apply: registerCharterAccess })
  const verify = (approval: ApprovalRef = request, page = persona) =>
    resolvers.find(resolver => resolver.verifyApproval !== undefined)?.verifyApproval?.(approval, page)
  return { values, resolvers, mount, verify, request, persona }
}

describe('resident charter verification', () => {
  it('accepts the owner decision for the exact persona and the revision it replaces', async () => {
    const fixture = setup()
    await fixture.mount()
    expect(fixture.verify()).toBe('accepted')
    fixture.values.revision = 3
    expect(fixture.verify()).toBe('request-not-granted')
    fixture.values.revision = 2
    fixture.values.persona = { ...fixture.persona, pageId: 'another-persona' }
    expect(fixture.verify()).toBe('request-not-granted')
  })

  it.each([
    'workforce:requisition:req-1:2', 'workforce:assembly-approval:req-1:2',
    'workforce:offboarding:proposal-1', 'workforce:rehire:proposal-1',
  ])('answers nothing for a stored %s decision', async (trigger) => {
    const fixture = setup()
    await fixture.mount()
    fixture.values.item = { ...fixture.values.item, kind: 'approval', section: 'approval', basis: { trigger } }
    expect(fixture.verify()).toBeUndefined()
  })

  it('refuses reused, foreign and non-owner decisions before granting approval', async () => {
    const fixture = setup()
    await fixture.mount()
    expect(fixture.verify({ ...fixture.request, at: new Date(21) })).toBe('request-not-granted')
    fixture.values.audit = { ...fixture.values.audit, actor: { kind: 'agent', resident: ResidentId('other') } }
    expect(fixture.verify()).toBe('request-not-granted')
    fixture.values.audit = { ...fixture.values.audit, actor: { kind: 'human', principal: fixture.request.principal } }
    fixture.values.role = 'member'
    expect(fixture.verify()).toBe('not-an-editor')
    fixture.values.role = 'owner'
    fixture.values.active = false
    expect(fixture.verify()).toBe('not-a-member')
    fixture.values.active = true
    fixture.values.canWrite = false
    expect(fixture.verify()).toBe('not-an-editor')
  })

  it('uses live same-Space references and only usable registered presets', async () => {
    const { mount, resolvers, persona, request } = setup()
    await mount()
    const references = resolvers.find(resolver => resolver.hasScope !== undefined)
    expect(references?.hasScope?.({ kind: 'space-page', id: persona.pageId })).toBe(true)
    expect(references?.hasScope?.({ kind: 'space-page', id: 'foreign' })).toBe(false)
    expect(references?.hasScope?.({ kind: 'space-page', id: 'archived' })).toBe(false)
    expect(references?.hasScope?.({ kind: 'project-object', id: persona.pageId })).toBe(false)
    expect(references?.hasScope?.({ kind: 'project-object', id: 'task-1' })).toBe(true)
    expect(references?.hasHuman?.(request.principal)).toBe(true)
    const presets = resolvers.find(resolver => resolver.hasPreset !== undefined)
    expect(await presets?.hasPreset?.('resident')).toBe(true)
    expect(await presets?.hasPreset?.('unusable')).toBe(false)
    const skills = resolvers.find(resolver => resolver.hasSkill !== undefined)
    expect(await skills?.hasSkill?.('review')).toBe(true)
    expect(await skills?.hasSkill?.('absent')).toBe(false)
  })

  it('refuses a decided draft that names no operation', async () => {
    const fixture = setup()
    await fixture.mount()
    fixture.values.item = { ...fixture.values.item, basis: {} }
    expect(fixture.verify()).toBe('request-not-granted')
  })
})

describe('direct agent management verification', () => {
  it('grants nothing for a persona editor\u2019s charter draft approval', async () => {
    const { mount, values, verify } = setup()
    await mount()
    values.item = {
      ...values.item, kind: 'draft', section: 'resident-charter', basis: { trigger: 'charter:agent-1:proposal-1' },
    }
    expect(verify()).toBeUndefined()
  })

  it.each(['resident:create:agent-1', 'resident:rehire:agent-1'])(
    'refuses %s while no such operation is in progress', async (trigger) => {
      const { mount, values, verify } = setup()
      await mount()
      values.item = {
        ...values.item, kind: 'draft', section: 'resident-lifecycle', basis: { trigger },
      }
      expect(verify()).toBe('request-not-granted')
    })
})
