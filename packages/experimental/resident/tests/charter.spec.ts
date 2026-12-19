import { describe, expect, it, vi } from 'vitest'
import {
  CharterApprovalRejected, CharterApprovalRequired, CharterInvalid, CharterVerificationFailed, DutyId, ResidentId,
  ResidentInputInvalid,
} from '../src/index.ts'
import type { ApprovalRef, CharterResolver } from '../src/index.ts'
import * as residentPlugin from '../src/index.ts'
import { directoryResolver } from './charter-fixtures.ts'
import type { Directory } from './charter-fixtures.ts'
import { approval, bootStorage, charterDraft, makeRoot, provisionRequest } from './harness.ts'

const directory: Directory = {
  presets: ['default', 'analyst'],
  skills: ['digest', 'triage'],
  pages: ['page-research', 'page-ops'],
  objects: ['project-1'],
  humans: ['principal-owner', 'principal-lead'],
  approvers: {
    'principal-owner': 'accepted',
    'principal-lead': 'accepted',
    'agent-principal': 'not-human',
    'principal-viewer': 'not-an-editor',
    'principal-denied': 'request-not-granted',
  },
}

/** Boot the resident plugin with only the directory's knowledge, unlike the harness `boot`. */
async function bootCharter(resolver: CharterResolver = directoryResolver(directory)) {
  const booted = await bootStorage(await makeRoot())
  await booted.ctx.plugin(residentPlugin, residentPlugin.Config({}))
  const remove = booted.ctx.residents.registerCharterResolver(resolver)
  return { ...booted, residents: booted.ctx.residents, remove }
}

const approvedBy = (principal: string): ApprovalRef => ({ ...approval, principal })

/** Run a promise to its failure. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => { throw new Error('expected the call to fail') }, (error: unknown) => error)
}

describe('provision', () => {
  it('stores a charter whose references all resolve', async () => {
    const { residents } = await bootCharter()
    const draft = charterDraft({
      presetId: 'analyst',
      duties: [{ ...charterDraft().duties[0]!, procedure: { skill: 'digest' } }],
      domains: [{ kind: 'project-object', id: 'project-1' }],
      escalation: [{ kind: 'human', principal: 'principal-lead' }],
    })
    const resident = await residents.provision({ name: 'Ada', charter: draft }, approval)
    expect(resident.charter).toMatchObject({ presetId: 'analyst', revision: 1 })
  })

  it('lists every unresolved reference and every policy violation in one CharterInvalid', async () => {
    const { residents } = await bootCharter()
    const duty = charterDraft().duties[0]!
    const draft = charterDraft({
      presetId: 'ghost-preset',
      duties: [
        { ...duty, id: DutyId('a'), procedure: { skill: 'ghost-skill' } },
        { ...duty, id: DutyId('b'), procedure: 'Inline text needs no skill.' },
        { ...duty, id: DutyId('c'), autonomy: 4 },
      ],
      domains: [{ kind: 'space-page', id: 'ghost-page' }, { kind: 'project-object', id: 'ghost-object' }],
      scopes: [{ scope: { kind: 'space-page', id: 'ghost-grant' }, access: 'read' }],
      escalation: [{ kind: 'human', principal: 'ghost-human' }, { kind: 'agent', resident: ResidentId('ghost-resident') }],
      autonomy: { ...charterDraft().autonomy, 'read': 4, 'spend': 3 },
    })
    const refusal = await failure(residents.provision({ name: 'Ada', charter: draft }, approval))
    expect(refusal).toBeInstanceOf(CharterInvalid)
    expect(refusal).toMatchObject({ code: 'charter-invalid' })
    expect((refusal as CharterInvalid).issues.map(issue => [issue.kind, issue.path])).toEqual([
      ['autonomy-cap', 'autonomy.spend'],
      ['unknown-preset', 'presetId'],
      ['unknown-skill', 'duties.0.procedure.skill'],
      ['unknown-scope', 'domains.0.id'],
      ['unknown-scope', 'domains.1.id'],
      ['unknown-scope', 'scopes.0.scope.id'],
      ['unknown-member', 'escalation.0'],
      ['unknown-member', 'escalation.1'],
    ])
    expect((refusal as CharterInvalid).message).toContain('The charter is invalid (8 issues): autonomy.spend: level 3 exceeds the cap L2')
    expect(residents.list()).toEqual([])
  })

  it('asks the resolvers once per distinct reference', async () => {
    const hasSkill = vi.fn((name: string) => name === 'digest')
    const hasScope = vi.fn(() => true)
    const { residents } = await bootCharter({ ...directoryResolver(directory), hasSkill, hasScope })
    const duty = charterDraft().duties[0]!
    const draft = charterDraft({
      duties: [
        { ...duty, id: DutyId('a'), procedure: { skill: 'digest' } },
        { ...duty, id: DutyId('b'), procedure: { skill: 'digest' } },
      ],
      domains: [{ kind: 'space-page', id: 'page-research' }],
      scopes: [{ scope: { kind: 'space-page', id: 'page-research' }, access: 'read' }],
    })
    await residents.provision({ name: 'Ada', charter: draft }, approval)
    expect(hasSkill).toHaveBeenCalledTimes(1)
    expect(hasScope).toHaveBeenCalledTimes(1)
  })

  it('reports the single-issue form of the message', async () => {
    const { residents } = await bootCharter()
    const refusal = await failure(residents.provision({ name: 'Ada', charter: charterDraft({ presetId: 'ghost' }) }, approval))
    expect((refusal as CharterInvalid).message).toBe(
      'The charter is invalid (1 issue): presetId: preset \'ghost\' is not registered; choose a registered agent preset. Nothing was written.',
    )
  })

  it.each([
    ['agent-principal', 'not-human', 'is not a human principal'],
    ['principal-viewer', 'not-an-editor', 'does not have editor rights on the persona page'],
    ['principal-denied', 'request-not-granted', 'did not grant the approval request'],
    ['principal-stranger', 'not-a-member', 'is not a member of the persona page\'s Space'],
  ] as const)('refuses an approval from %s (%s) and writes nothing', async (principal, verdict, reason) => {
    const { residents } = await bootCharter()
    const refusal = await failure(residents.provision(provisionRequest('Ada'), approvedBy(principal)))
    expect(refusal).toBeInstanceOf(CharterApprovalRejected)
    expect(refusal).toMatchObject({ code: 'approval-rejected', principal, verdict })
    expect((refusal as Error).message).toBe(`Principal '${principal}' ${reason}, so its approval was refused. Nothing was written.`)
    expect(residents.list()).toEqual([])
  })

  it('judges the approval before the charter content', async () => {
    const { residents } = await bootCharter()
    const refusal = await failure(residents.provision(
      { name: 'Ada', charter: charterDraft({ presetId: 'ghost' }) },
      approvedBy('agent-principal'),
    ))
    expect(refusal).toBeInstanceOf(CharterApprovalRejected)
  })

  it('reports structurally invalid input as ResidentInputInvalid before asking any resolver', async () => {
    const verifyApproval = vi.fn((): 'accepted' => 'accepted')
    const { residents } = await bootCharter({ verifyApproval })
    await expect(residents.provision(provisionRequest(''), approval)).rejects.toBeInstanceOf(ResidentInputInvalid)
    expect(verifyApproval).not.toHaveBeenCalled()
  })

  it('fails with CharterVerificationFailed, not CharterInvalid, when nothing can resolve a reference', async () => {
    const { residents } = await bootCharter({ verifyApproval: () => 'accepted' })
    const refusal = await failure(residents.provision(provisionRequest('Ada'), approval))
    expect(refusal).toBeInstanceOf(CharterVerificationFailed)
    expect(refusal).toMatchObject({ check: 'preset' })
    expect(residents.list()).toEqual([])
  })

  it('stops using a resolver after the provider removes it', async () => {
    const { residents, remove } = await bootCharter()
    remove()
    await expect(residents.provision(provisionRequest('Ada'), approval)).rejects.toBeInstanceOf(CharterVerificationFailed)
  })
})

describe('amendCharter protected fields', () => {
  it.each([
    ['autonomy', { autonomy: { ...charterDraft().autonomy, 'read': 4 } }],
    ['budget', { budget: { dailyTokenLimit: 5 } }],
    ['scopes', { scopes: [] }],
    ['escalation', { escalation: [{ kind: 'human', principal: 'principal-lead' }] }],
  ] as const)('rejects a change to %s without an approval', async (field, patch) => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const refusal = await failure(residents.amendCharter(resident.id, patch, 1))
    expect(refusal).toBeInstanceOf(CharterApprovalRequired)
    expect(refusal).toMatchObject({ code: 'approval-required', fields: [field] })
    expect(residents.get(resident.id)).toEqual(resident)
  })

  it('names every protected field the patch changes', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const refusal = await failure(residents.amendCharter(resident.id, { budget: {}, scopes: [], purpose: 'New' }, 1))
    expect(refusal).toMatchObject({ fields: ['budget', 'scopes'] })
    expect((refusal as Error).message).toBe(
      'Changing \'budget\', \'scopes\' needs approval from a human with editor rights on the resident\'s persona page. Nothing was written.',
    )
  })

  it('accepts a protected change with a human editor approval and records it', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const lead = approvedBy('principal-lead')
    const amended = await residents.amendCharter(resident.id, { budget: { dailyTokenLimit: 5 } }, 1, lead)
    expect(amended.charter.budget).toEqual({ dailyTokenLimit: 5 })
    expect(amended.charterRevision).toBe(2)
  })

  it('does not ask for an approval when a protected field keeps its value', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const same = await residents.amendCharter(resident.id, { budget: { dailyTokenLimit: 100_000 }, purpose: 'New' }, 1)
    expect(same.charter.purpose).toBe('New')
  })

  it.each([
    ['agent-principal', 'not-human'],
    ['principal-viewer', 'not-an-editor'],
    ['principal-stranger', 'not-a-member'],
  ] as const)('rejects a protected change approved by %s', async (principal, verdict) => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const refusal = await failure(residents.amendCharter(resident.id, { scopes: [] }, 1, approvedBy(principal)))
    expect(refusal).toMatchObject({ code: 'approval-rejected', verdict })
    expect(residents.get(resident.id)).toEqual(resident)
  })

  it('also judges an approval attached to an unprotected change', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    await expect(residents.amendCharter(resident.id, { purpose: 'New' }, 1, approvedBy('agent-principal')))
      .rejects.toBeInstanceOf(CharterApprovalRejected)
  })

  it('judges the approval against the current persona page, not the one in the patch', async () => {
    const verifyApproval = vi.fn((): 'accepted' => 'accepted')
    const { residents } = await bootCharter({ ...directoryResolver(directory), verifyApproval })
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    verifyApproval.mockClear()
    const patch = { personaPage: { spaceId: 'space-2', pageId: 'elsewhere' } }
    await residents.amendCharter(resident.id, patch, 1, approval)
    expect(verifyApproval).toHaveBeenCalledWith(approval, resident.charter.personaPage, patch)
  })

  it('forwards trimmed name together with patch when verifying a rename amendment', async () => {
    const verifyApproval = vi.fn((): 'accepted' => 'accepted')
    const { residents } = await bootCharter({ ...directoryResolver(directory), verifyApproval })
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    verifyApproval.mockClear()
    await residents.rename(resident.id, '  Ada II  ', 1, approval, { purpose: 'Renamed' })
    expect(verifyApproval).toHaveBeenCalledWith(approval, resident.charter.personaPage, { name: 'Ada II', purpose: 'Renamed' })
  })
})

describe('amendCharter references and caps', () => {
  it('resolves a changed preset, skill, scope, and escalation target', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const duty = resident.charter.duties[0]!
    const amended = await residents.amendCharter(resident.id, {
      presetId: 'analyst',
      duties: [{ ...duty, procedure: { skill: 'triage' } }],
      domains: [{ kind: 'project-object', id: 'project-1' }],
      scopes: [{ scope: { kind: 'space-page', id: 'page-ops' }, access: 'read' }],
      escalation: [{ kind: 'human', principal: 'principal-lead' }],
    }, 1, approval)
    expect(amended.charterRevision).toBe(2)
  })

  it('lists every unresolved changed reference and leaves the charter alone', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const refusal = await failure(residents.amendCharter(resident.id, {
      presetId: 'ghost',
      escalation: [{ kind: 'human', principal: 'ghost' }],
    }, 1, approval))
    expect((refusal as CharterInvalid).issues.map(issue => issue.kind)).toEqual(['unknown-preset', 'unknown-member'])
    expect(residents.get(resident.id)).toEqual(resident)
  })

  it('does not re-resolve references the patch leaves unchanged', async () => {
    const { residents, remove } = await bootCharter()
    const duty = charterDraft().duties[0]!
    const resident = await residents.provision({
      name: 'Ada',
      charter: charterDraft({ duties: [{ ...duty, procedure: { skill: 'digest' } }] }),
    }, approval)
    remove()
    residents.registerCharterResolver({ ...directoryResolver({ ...directory, skills: [], presets: [], humans: [] }), verifyApproval: () => 'accepted' })
    const amended = await residents.amendCharter(resident.id, { purpose: 'New purpose', presetId: 'default' }, 1)
    expect(amended.charter.purpose).toBe('New purpose')
  })

  it('accepts an escalation target that is a live resident and rejects an archived one', async () => {
    const { residents } = await bootCharter()
    const lead = await residents.provision(provisionRequest('Lead'), approval)
    const worker = await residents.provision(provisionRequest('Worker'), approval)
    const amended = await residents.amendCharter(worker.id, { escalation: [{ kind: 'agent', resident: lead.id }] }, 1, approval)
    expect(amended.charter.escalation).toEqual([{ kind: 'agent', resident: lead.id }])
    await residents.archive(lead.id, approval)
    const refusal = await failure(residents.amendCharter(worker.id, { escalation: [{ kind: 'agent', resident: lead.id }, { kind: 'human', principal: 'principal-owner' }] }, 2, approval))
    expect((refusal as CharterInvalid).issues).toEqual([{
      kind: 'unknown-member',
      path: 'escalation.0',
      message: `resident '${lead.id}' does not exist or is archived`,
    }])
  })

  it('rejects a level above a cap and a duty above the lowered charter level', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const capped = await failure(residents.amendCharter(resident.id, { autonomy: { ...resident.charter.autonomy, 'spend': 3 } }, 1, approval))
    expect((capped as CharterInvalid).issues.map(issue => issue.path)).toEqual(['autonomy.spend'])
    const all0 = { ...resident.charter.autonomy, 'read': 0, 'write-domain': 0, 'task': 0, 'message-agent': 0, 'message-human': 0, 'external-send': 0 } as const
    const lowered = await failure(residents.amendCharter(resident.id, { autonomy: all0 }, 1, approval))
    expect((lowered as CharterInvalid).issues).toMatchObject([{ kind: 'duty-autonomy', path: 'duties.0.autonomy' }])
    expect(residents.get(resident.id)?.charterRevision).toBe(1)
  })

  it('reports a structurally invalid patch as ResidentInputInvalid', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    await expect(residents.amendCharter(resident.id, { presetId: '' }, 1, approval)).rejects.toBeInstanceOf(ResidentInputInvalid)
  })

  it('keeps the precise refusal for an unknown, archived, or stale target', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    await expect(residents.amendCharter(ResidentId('ghost'), { scopes: [] }, 1)).rejects.toMatchObject({ code: 'not-found' })
    await expect(residents.amendCharter(resident.id, { scopes: [] }, 7)).rejects.toMatchObject({ code: 'revision-conflict', current: 1 })
    await residents.archive(resident.id, approval)
    await expect(residents.amendCharter(resident.id, { scopes: [] }, 1)).rejects.toMatchObject({ code: 'archived' })
  })

  it('validates a queued amendment against the revision it actually builds on', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const outcomes = await Promise.allSettled([
      residents.amendCharter(resident.id, { purpose: 'First' }, 1),
      residents.amendCharter(resident.id, { scopes: [] }, 2),
      residents.amendCharter(resident.id, { budget: { dailyTokenLimit: 1 } }, 2, approval),
    ])
    expect(outcomes.map(outcome => outcome.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
    expect(outcomes[1]).toMatchObject({ reason: { code: 'approval-required', fields: ['scopes'] } })
    expect(residents.get(resident.id)).toMatchObject({ charterRevision: 3, charter: { purpose: 'First', budget: { dailyTokenLimit: 1 } } })
    expect(residents.get(resident.id)?.charter.scopes).toEqual(resident.charter.scopes)
  })

  it('does not let a failed amendment block the next one for the same resident', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    const outcomes = await Promise.allSettled([
      residents.amendCharter(resident.id, { scopes: [] }, 1),
      residents.amendCharter(resident.id, { purpose: 'After' }, 1),
    ])
    expect(outcomes.map(outcome => outcome.status)).toEqual(['rejected', 'fulfilled'])
  })

  it('reports a failing resolver as a verification failure and writes nothing', async () => {
    const hasPreset = vi.fn((): boolean => { throw new Error('registry offline') })
    const { residents } = await bootCharter({ ...directoryResolver(directory), hasPreset })
    await expect(residents.provision(provisionRequest('Ada'), approval)).rejects.toMatchObject({ code: 'verification-failed', check: 'preset' })
    expect(residents.list()).toEqual([])
  })
})

describe('archive', () => {
  it('requires an approval from a human editor of the persona page', async () => {
    const { residents } = await bootCharter()
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    await expect(residents.archive(resident.id, approvedBy('agent-principal'))).rejects.toMatchObject({ code: 'approval-rejected', verdict: 'not-human' })
    expect(residents.get(resident.id)?.state).toBe('active')
    const archived = await residents.archive(resident.id, approvedBy('principal-lead'))
    expect(archived).toMatchObject({ state: 'archived', archivedBy: { principal: 'principal-lead' } })
  })

  it('keeps the precise refusal for an unknown or archived resident without judging the approval', async () => {
    const verifyApproval = vi.fn((): 'accepted' => 'accepted')
    const { residents } = await bootCharter({ ...directoryResolver(directory), verifyApproval })
    const resident = await residents.provision(provisionRequest('Ada'), approval)
    await residents.archive(resident.id, approval)
    verifyApproval.mockClear()
    await expect(residents.archive(ResidentId('ghost'), approval)).rejects.toMatchObject({ code: 'not-found' })
    await expect(residents.archive(resident.id, approval)).rejects.toMatchObject({ code: 'archived' })
    expect(verifyApproval).not.toHaveBeenCalled()
  })
})

describe('resolver lifetime', () => {
  it('forgets resolvers when the plugin unloads', async () => {
    const { ctx } = await bootStorage(await makeRoot())
    const fiber = await ctx.plugin(residentPlugin, residentPlugin.Config({}))
    const residents = ctx.residents
    residents.registerCharterResolver(directoryResolver(directory))
    await fiber.dispose()
    await expect(residents.provision(provisionRequest('Late'), approval)).rejects.toBeInstanceOf(CharterVerificationFailed)
  })
})


it('preflights charter references and autonomy without writing a resident or checking page approval', async () => {
  const verifyApproval = vi.fn<NonNullable<CharterResolver['verifyApproval']>>()
  const { residents } = await bootCharter({ ...directoryResolver(directory), verifyApproval })
  await expect(residents.validateCharter(charterDraft())).resolves.toBeUndefined()
  await expect(residents.validateCharter(charterDraft({ presetId: 'missing' }))).rejects.toBeInstanceOf(CharterInvalid)
  const draft = charterDraft()
  await expect(residents.validateCharter({ ...draft, autonomy: { ...draft.autonomy, spend: 4 } }))
    .rejects.toBeInstanceOf(CharterInvalid)
  expect(verifyApproval).not.toHaveBeenCalled()
  expect(residents.list()).toEqual([])
})
