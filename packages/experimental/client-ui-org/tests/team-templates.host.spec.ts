/** Export allowlisting, Markdown validation, and owner-confirmed roster drafting. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { CircleId, RoleId } from '@moonweaveai/dsh-experimental-org'
import { DutyId, ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { RequisitionId, type RequisitionDraft } from '@moonweaveai/dsh-experimental-workforce'
import { OrgTeamTemplatesController } from '../src/team-templates/controller.ts'
import { readTemplate } from '../src/team-templates/markdown.ts'
import { templateMarkdown } from '../src/team-templates/types.ts'

const SPACE = 'org-space' as VerifiedSpaceMember['spaceId']
const OWNER = 'owner' as VerifiedSpaceMember['principalId']
const CIRCLE = CircleId('circle')
const ROLE = RoleId('reviewer')
const AGENT = ResidentId('reviewer-1')
const FOREIGN = ResidentId('outside')
const SIGNAL = new AbortController().signal
const contexts: Context[] = []

function fixture(drafts: (RequisitionDraft & { id: ReturnType<typeof RequisitionId> })[] = []) {
  const ctx = new Context()
  contexts.push(ctx)
  const owner: VerifiedSpaceMember = { kind: 'space-member', spaceId: SPACE, principalId: OWNER }
  const verify = vi.fn<() => VerifiedSpaceMember | undefined>(() => owner)
  const resident = (id: ResidentView['id'], spaceId: string): ResidentView => ({
    id, name: 'Loom "Chief"', state: 'active', charterRevision: 1, createdAt: 0,
    charter: {
      residentId: id, revision: 1,
      role: { title: 'Reviewer', roleId: ROLE },
      purpose: 'private purpose',
      domains: [], accountabilities: [], budget: {}, escalation: [], quietHours: [], presetId: 'resident', kpis: [],
      personaPage: { spaceId, pageId: 'personal-identity' },
      capabilities: { systemPrompt: 'private prompt', model: 'secret model', mcpServers: ['private integration'], skills: [], plugins: [] },
      duties: [{
        id: DutyId('private-duty'), procedure: 'private task', kind: 'routine', triggers: [], output: 'report-page',
        autonomy: 0, topicKey: { template: '{dutyId}' }, cooldownMs: 0, maxActivationsPerDay: 1,
      }],
      autonomy: {
        'read': 0, 'write-domain': 0, 'task': 0, 'message-agent': 0, 'message-human': 0,
        'external-send': 0, 'merge-deploy': 0, 'spend': 0, 'workforce': 0,
      },
      scopes: [{ scope: { id: 'private binding', kind: 'space-page' }, access: 'read' }],
    },
  })
  const rows = [resident(AGENT, SPACE), resident(FOREIGN, 'elsewhere')]
  const scope = { id: CIRCLE, name: 'Release [v2]' }
  ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
  ctx.provide('verifiedSpaceMember', verify)
  ctx.provide('spaceRegistry', {
    getPrincipal: () => ({ kind: 'local-user' }),
    listMembers: () => [{ principalId: OWNER, status: 'active' }],
    assertPageAction: () => {},
  } as never)
  ctx.provide('residents', { list: () => rows, get: (id: string) => rows.find(row => row.id === id) } as never)
  ctx.provide('org', {
    isOwner: (principal: string) => principal === OWNER,
    circles: () => [scope],
    circle: (id: string) => id === CIRCLE ? scope : undefined,
    roles: () => [{ id: ROLE, name: 'Reviewer' }],
    assignments: () => [{ member: { kind: 'agent', resident: AGENT } }, { member: { kind: 'agent', resident: FOREIGN } }],
  } as never)
  ctx.provide('roleTemplates', {
    list: () => [{ name: 'Reviewer' }],
    forRole: (name: string) => name === 'Reviewer' ? { name } : undefined,
  } as never)
  const failures = new Set<string>()
  const draft = vi.fn(async (_actor: object, input: RequisitionDraft) => {
    if (failures.delete(input.portableImport?.residentName ?? '')) throw new Error('temporary failure')
    const row = { ...input, id: RequisitionId(`req-${drafts.length + 1}`) }
    drafts.push(row)
    return row
  })
  ctx.provide('workforce', { requisitions: () => drafts, draftRequisition: draft } as never)
  const controller = new OrgTeamTemplatesController(ctx, { spaceId: SPACE })
  return { controller, verify, draft, drafts, failures, rows }
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

describe('portable templates', () => {
  it('refuses to export a resident whose charter names no role', () => {
    const { controller, rows } = fixture()
    const [first] = rows
    const { role: _role, ...charter } = first!.charter
    rows[0] = { ...first!, charter }
    expect(() => controller.exportTemplate({ kind: 'bot', residentId: AGENT }, SIGNAL))
      .toThrow(expect.objectContaining({ details: { reason: 'invalid' } }))
  })

  it('exports single and team Markdown with only authorized roster metadata and accepts both in the same version', () => {
    const { controller } = fixture()
    expect(controller.directory(SIGNAL)?.residents).toEqual([{ id: AGENT, name: 'Loom "Chief"' }])
    expect(() => controller.exportTemplate({ kind: 'bot', residentId: FOREIGN }, SIGNAL)).toThrow(expect.objectContaining({ details: { reason: 'target' } }))
    const single = controller.exportTemplate({ kind: 'bot', residentId: AGENT }, SIGNAL)
    const team = controller.exportTemplate({ kind: 'team', circleId: CIRCLE }, SIGNAL)
    expect(single.filename).toBe('bot.md')
    expect(team.filename).toBe('team.md')
    for (const result of [single, team]) {
      expect(result.markdown).not.toMatch(/secret|private|personal-identity|charter|reviewer-1/)
      expect(controller.previewTemplate(result, SIGNAL).template.members).toEqual([{ name: 'Loom "Chief"', role: 'Reviewer' }])
    }
  })

  it('shows actionable refusals for configurations the Host cannot import', () => {
    const { controller, draft } = fixture()
    const markdown = '---\nbotmrr: 2\nname: Review\nmodel: unknown\nruntime: local-vm\nplugins: [plugin]\n'
      + 'routines: [{ title: unsafe, enabledAfterInstall: true }]\n---\n\n## SOUL / System Instructions\nExample\n'
    expect(() => controller.previewTemplate({ markdown }, SIGNAL)).toThrow(expect.objectContaining({
      details: { reason: 'unsupported', fields: ['model', 'runtime', 'plugins', 'system instructions', 'routines'] },
    }))
    expect(readTemplate('---\nbotmrr: 2\nname: &value test\nrole: *value\n---\n')).toEqual({ kind: 'invalid' })
    expect(readTemplate('---\nbotmrr: 2\nname: test\nname: duplicate\n---\n')).toEqual({ kind: 'invalid' })
    expect(draft).not.toHaveBeenCalled()
  })

  it('validates role choices and fingerprint, drafts with no requested permissions, and reuses previous entries after reload', async () => {
    const { controller, draft, drafts } = fixture()
    const { markdown } = controller.exportTemplate({ kind: 'team', circleId: CIRCLE }, SIGNAL)
    const { fingerprint } = controller.previewTemplate({ markdown }, SIGNAL)
    const request = { markdown, fingerprint, roles: ['Reviewer'], circleId: CIRCLE }
    expect(draft).not.toHaveBeenCalled()
    await expect(controller.importTemplate({ ...request, fingerprint: 'stale' }, SIGNAL)).rejects.toMatchObject({ details: { reason: 'stale' } })
    await expect(controller.importTemplate({ ...request, roles: ['missing'] }, SIGNAL)).rejects.toMatchObject({ details: { reason: 'role' } })
    const [created, replay] = await Promise.all([controller.importTemplate(request, SIGNAL), controller.importTemplate(request, SIGNAL)])
    expect(created.entries[0]).toMatchObject({ status: 'created', name: 'Loom "Chief"' })
    expect(replay.entries[0]).toMatchObject({ status: 'existing', id: created.entries[0]?.id })
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ kind: 'standing', tools: [], scopes: [], skills: [], portableImport: { residentName: 'Loom "Chief"' } })
    expect(drafts[0]?.credentials).toBeUndefined()
    expect(drafts[0]?.capabilities).toBeUndefined()
    const { controller: reloaded } = fixture(drafts)
    await expect(reloaded.importTemplate(request, SIGNAL)).resolves.toEqual(replay)
  })

  it('finds an already-drafted roster entry and retries the remaining row after a partial failure', async () => {
    const { controller, failures } = fixture()
    const markdown = templateMarkdown({
      kind: 'team', name: 'Release',
      members: [{ name: 'One', role: 'Reviewer' }, { name: 'Two', role: 'Reviewer' }],
    })
    failures.add('Two')
    const { fingerprint } = controller.previewTemplate({ markdown }, SIGNAL)
    const request = { markdown, fingerprint, roles: ['Reviewer', 'Reviewer'], circleId: CIRCLE }
    const result = await controller.importTemplate(request, SIGNAL)
    expect(result).toMatchObject({ status: 'partial', entries: [{ id: 'req-1', name: 'One', status: 'created' }] })
    await expect(controller.importTemplate(request, SIGNAL)).resolves.toEqual({
      status: 'complete',
      entries: [{ id: 'req-1', name: 'One', status: 'existing' }, { id: 'req-2', name: 'Two', status: 'created' }],
    })
  })

  it('refuses directory, export, preview and import when the verified peer is not the bound human owner', async () => {
    const { controller, verify, draft } = fixture()
    const { markdown } = controller.exportTemplate({ kind: 'bot', residentId: AGENT }, SIGNAL)
    const { fingerprint } = controller.previewTemplate({ markdown }, SIGNAL)
    const owner = verify()
    if (owner === undefined) throw new Error('missing fixture owner')
    verify.mockReturnValue({ ...owner, spaceId: 'foreign' as VerifiedSpaceMember['spaceId'] })
    expect(controller.directory(SIGNAL)).toBeNull()
    expect(() => controller.previewTemplate({ markdown }, SIGNAL)).toThrow(expect.objectContaining({ details: { reason: 'forbidden' } }))
    expect(() => controller.exportTemplate({ kind: 'bot', residentId: AGENT }, SIGNAL)).toThrow(expect.objectContaining({ details: { reason: 'forbidden' } }))
    verify.mockReturnValue({ ...owner, principalId: 'member' as VerifiedSpaceMember['principalId'] })
    await expect(controller.importTemplate({ markdown, fingerprint, roles: ['Reviewer'], circleId: CIRCLE }, SIGNAL))
      .rejects.toMatchObject({ details: { reason: 'forbidden' } })
    expect(draft).not.toHaveBeenCalled()
  })
})
