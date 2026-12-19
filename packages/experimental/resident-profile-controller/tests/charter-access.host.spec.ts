/** Authorization and scoped catalog references from the active Host services. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import { InboxItemId, type HumanInboxItem, type InboxAuditEntry } from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId, type ApprovalRef, type CharterResolver } from '@moonweaveai/orsus-experimental-resident'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import { createResidentGrantBridge } from '../../capability-catalog/src/plugin-installer.ts'
import { charterAmendmentDigest, registerCharterAccess } from '../src/charter-access.ts'

const roots: Context[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

const UPDATE_AMENDMENT = { capabilities: { model: 'provider/m1' } }
const UPDATE_DIGEST = charterAmendmentDigest(UPDATE_AMENDMENT)
const UPDATE_TRIGGER = `resident:update:agent-1:2:${UPDATE_DIGEST}`

function setup(bound = true) {
  const ctx = new Context()
  roots.push(ctx)
  const owner = { kind: 'human', principal: 'real-owner' } as const
  const persona = { spaceId: 'org-space', pageId: 'analyst-persona' }
  const item: HumanInboxItem = {
    id: InboxItemId('approval-1'), kind: 'draft', state: 'approved', section: 'resident-lifecycle',
    to: [owner.principal], from: owner, title: 'Analyst', body: UPDATE_TRIGGER, createdAt: 10,
    basis: { trigger: UPDATE_TRIGGER },
  }
  const request: ApprovalRef = { ...owner, requestId: item.id, at: new Date(20) }
  const audit: InboxAuditEntry = { seq: 2, itemId: item.id, actor: owner, action: 'approved', at: 20 }
  const creator = { state: 'active', charter: { autonomy: { workforce: 3 }, personaPage: persona } }
  const values = { item, audit, role: 'owner', active: true, canWrite: true, persona, revision: 2, creator, bound: 'real-owner', boundSpace: 'org-space' }
  const resolvers: CharterResolver[] = []
  ctx.provide('residents', {
    get: (id: string) => id === 'agent-1'
      ? { charterRevision: values.revision, charter: { personaPage: values.persona } }
      : id === 'agent-2' ? values.creator : undefined,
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
    readOwner: () => ({ kind: 'space-member', spaceId: brandString(values.boundSpace), principalId: brandString(values.bound) }),
  })
  ctx.provide('agentPresets', { list: () => Promise.resolve([{ id: 'resident' }, { id: 'unusable', broken: 'Bad preset' }]) } as never)
  ctx.provide('skills', { list: () => Promise.resolve([{ name: 'review' }]) } as never)
  const mount = () => ctx.plugin({ apply: registerCharterAccess })
  const verify = (approval: ApprovalRef = request, page = persona, amendment: unknown = UPDATE_AMENDMENT) =>
    resolvers.find(resolver => resolver.verifyApproval !== undefined)?.verifyApproval?.(approval, page, amendment)
  return { values, resolvers, mount, verify, request, persona }
}

describe('resident charter verification', () => {
  it('accepts the owner decision for the exact persona, revision, and amendment digest', async () => {
    const fixture = setup()
    await fixture.mount()
    expect(fixture.verify()).toBe('accepted')
    expect(fixture.verify(fixture.request, fixture.persona, { capabilities: { model: 'provider/other' } })).toBe('request-not-granted')
    expect(fixture.resolvers.find(resolver => resolver.verifyApproval !== undefined)?.verifyApproval?.(fixture.request, fixture.persona)).toBe('request-not-granted')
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

describe('agent-origin approvals', () => {
  const brief = (fixture: ReturnType<typeof setup>, trigger = UPDATE_TRIGGER) => {
    const from = { kind: 'agent', resident: ResidentId('agent-2') } as const
    fixture.values.item = {
      ...fixture.values.item, kind: 'brief', state: 'open', from, basis: { trigger },
    }
    fixture.values.audit = { ...fixture.values.audit, action: 'posted', actor: from }
  }

  it('accepts a brief from an agent that still holds workforce autonomy of L2 or more', async () => {
    const fixture = setup()
    await fixture.mount()
    brief(fixture)
    expect(fixture.verify()).toBe('accepted')
    fixture.values.creator.charter.autonomy.workforce = 2
    expect(fixture.verify()).toBe('accepted')
    fixture.values.creator.charter.autonomy.workforce = 1
    expect(fixture.verify()).toBe('request-not-granted')
    fixture.values.creator.charter.autonomy.workforce = 3
    fixture.values.creator.state = 'archived'
    expect(fixture.verify()).toBe('request-not-granted')
  })

  it('refuses a brief that is not the agent\u2019s own post to the approver for the named operation', async () => {
    const fixture = setup()
    await fixture.mount()
    brief(fixture)
    fixture.values.item = { ...fixture.values.item, kind: 'draft' }
    expect(fixture.verify()).toBe('request-not-granted')
    brief(fixture)
    fixture.values.item = { ...fixture.values.item, to: ['somebody-else'] }
    expect(fixture.verify()).toBe('request-not-granted')
    brief(fixture)
    fixture.values.audit = { ...fixture.values.audit, actor: { kind: 'human', principal: 'real-owner' } }
    expect(fixture.verify()).toBe('request-not-granted')
    brief(fixture)
    expect(fixture.verify({ ...fixture.request, at: new Date(99) })).toBe('request-not-granted')
    brief(fixture, `resident:update:agent-1:9:${UPDATE_DIGEST}`)
    expect(fixture.verify()).toBe('request-not-granted')
    brief(fixture, 'resident:update:agent-1:2')
    expect(fixture.verify()).toBe('request-not-granted')
    brief(fixture)
    fixture.values.item = { ...fixture.values.item, from: { kind: 'agent', resident: ResidentId('ghost') } }
    expect(fixture.verify()).toBe('request-not-granted')
  })

  it('refuses a decision that is not a draft from the approving human', async () => {
    const fixture = setup()
    await fixture.mount()
    fixture.values.item = { ...fixture.values.item, kind: 'approval' }
    expect(fixture.verify()).toBe('request-not-granted')
    fixture.values.item = { ...fixture.values.item, kind: 'draft', from: { kind: 'human', principal: 'someone-else' } }
    expect(fixture.verify()).toBe('request-not-granted')
  })

  it('accepts an admin of the organization Space and an owner only when bound to this one', async () => {
    const fixture = setup()
    await fixture.mount()
    fixture.values.role = 'admin'
    expect(fixture.verify()).toBe('accepted')
    fixture.values.bound = 'another-owner'
    expect(fixture.verify()).toBe('accepted')
    fixture.values.role = 'owner'
    expect(fixture.verify()).toBe('not-an-editor')
  })

  it('refuses an admin when the organization is bound to another Space', async () => {
    const fixture = setup()
    await fixture.mount()
    fixture.values.role = 'admin'
    fixture.values.boundSpace = 'elsewhere'
    expect(fixture.verify()).toBe('not-an-editor')
  })

  it('accepts the verified Space owner when the resident persona page was previously purged', async () => {
    const fixture = setup()
    await fixture.mount()
    fixture.values.persona = { spaceId: fixture.persona.spaceId, pageId: 'purged-persona-page' }
    expect(fixture.verify(fixture.request, fixture.values.persona)).toBe('accepted')
  })

  it('Q01-02: wires createResidentGrantBridge drafts through real registerCharterAccess approval verification', async () => {
    const ctx = new Context()
    roots.push(ctx)
    const owner = { kind: 'human', principal: 'real-owner' } as const
    const persona = { spaceId: 'org-space', pageId: 'analyst-persona' }
    const resident = {
      id: ResidentId('agent-1'),
      name: 'Analyst',
      state: 'active',
      charterRevision: 2,
      charter: {
        personaPage: persona,
        autonomy: { workforce: 3 },
        capabilities: { plugins: [] as string[], mcpServers: [] as string[], pluginPermissions: {} as Record<string, string> },
      },
    }
    const items: HumanInboxItem[] = []
    const audits: InboxAuditEntry[] = []
    const resolvers: CharterResolver[] = []
    let amended = 0
    const verify = (approval: ApprovalRef, amendment?: unknown) =>
      resolvers.find(resolver => resolver.verifyApproval !== undefined)?.verifyApproval?.(approval, persona, amendment)
    ctx.provide('residents', {
      list: () => [resident],
      get: (id: string) => id === resident.id ? resident : undefined,
      registerCharterResolver: (resolver: CharterResolver) => {
        resolvers.push(resolver)
        return () => { resolvers.splice(resolvers.indexOf(resolver), 1) }
      },
      amendCharter: async (
        _id: string,
        patch: { capabilities?: typeof resident.charter.capabilities },
        rev: number,
        approval: ApprovalRef,
      ) => {
        if (rev !== resident.charterRevision) throw new Error('revision mismatch')
        const verdict = verify(approval, patch)
        if (verdict !== 'accepted') throw new Error(`charter approval rejected: ${JSON.stringify(verdict)}`)
        if (patch.capabilities !== undefined) resident.charter.capabilities = patch.capabilities
        resident.charterRevision += 1
        amended += 1
      },
    } as never)
    ctx.provide('residentCharters', {} as never)
    ctx.provide('humanInbox', {
      list: (_principal: string, section: string) => {
        const filtered = items.filter(entry => entry.section === section)
        return { items: filtered, total: filtered.length }
      },
      get: (id: string) => items.find(entry => entry.id === id),
      audit: (id: string) => audits.filter(entry => entry.itemId === id),
      post: async (draft: Omit<HumanInboxItem, 'id' | 'state' | 'createdAt'>) => {
        const entry: HumanInboxItem = {
          ...draft,
          id: InboxItemId(`draft-${items.length + 1}`),
          state: 'open',
          createdAt: 100,
        }
        items.push(entry)
        return entry
      },
    } as never)
    ctx.provide('spaceRegistry', {
      getPrincipal: (id: string) => id === owner.principal ? { id, kind: 'local-user' } : undefined,
      getPage: (id: string) => id === persona.pageId
        ? { id, spaceId: persona.spaceId, lifecycle: 'active', kind: 'content' }
        : undefined,
      listSpaces: () => [{ id: persona.spaceId }],
      listMembers: (id: string) => id === persona.spaceId
        ? [{ principalId: owner.principal, role: 'owner', status: 'active' }]
        : [],
      assertPageAction: () => undefined,
      spaceById: (id: string) => id === persona.spaceId ? { id, kind: 'org' } : undefined,
    } as never)
    ctx.provide('localOrganizationSpace', {
      readOwner: () => ({
        kind: 'space-member',
        spaceId: brandString(persona.spaceId),
        principalId: brandString(owner.principal),
      }),
    })
    ctx.provide('agentPresets', {} as never)
    await ctx.plugin({ apply: registerCharterAccess })
    expect(resolvers.some(resolver => resolver.verifyApproval !== undefined)).toBe(true)

    const bridge = createResidentGrantBridge(ctx)
    await bridge.grantPlugins(['@test/plugin'], persona.spaceId, { approverId: owner.principal })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      section: 'resident-lifecycle',
      basis: { trigger: expect.stringMatching(/^resident:update:agent-1:2:[0-9a-f]{64}$/) as string },
    })
    expect(items[0]?.body).toContain('@test/plugin')
    expect(amended).toBe(0)

    // Wrong section, legacy trigger format, and fake agent actor must all be rejected by real verifyApproval.
    const draft = items[0]!
    items.push({ ...draft, id: InboxItemId('bad-section'), state: 'approved', section: 'agent-approval' })
    audits.push({ seq: 1, itemId: InboxItemId('bad-section'), actor: owner, action: 'approved', at: 200 })
    expect(verify({ ...owner, requestId: 'bad-section', at: new Date(200) }, { capabilities: resident.charter.capabilities })).toBeUndefined()

    items.push({ ...draft, id: InboxItemId('bad-trigger'), state: 'approved', basis: { trigger: 'agent:update:agent-1:r2' } })
    audits.push({ seq: 2, itemId: InboxItemId('bad-trigger'), actor: owner, action: 'approved', at: 200 })
    expect(verify({ ...owner, requestId: 'bad-trigger', at: new Date(200) }, { capabilities: resident.charter.capabilities })).toBe('request-not-granted')

    items.push({ ...draft, id: InboxItemId('fake-agent'), state: 'approved', from: { kind: 'agent', resident: ResidentId('ghost') } })
    audits.push({ seq: 3, itemId: InboxItemId('fake-agent'), actor: owner, action: 'approved', at: 200 })
    expect(verify({ ...owner, requestId: 'fake-agent', at: new Date(200) }, { capabilities: resident.charter.capabilities })).toBe('request-not-granted')

    // Authentic human approval settles the real grant end-to-end.
    items[0] = { ...draft, state: 'approved' }
    audits.push({ seq: 4, itemId: draft.id, actor: owner, action: 'approved', at: 300 })
    await bridge.grantPlugins(['@test/plugin'], persona.spaceId, { approverId: owner.principal })
    expect(amended).toBe(1)
    expect(resident.charter.capabilities.plugins).toContain('@test/plugin')
    expect(resident.charter.capabilities.pluginPermissions['@test/plugin']).toBe('write')
  })
})
