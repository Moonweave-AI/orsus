import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { ToolClassifier } from '@moonweaveai/orsus-experimental-autonomy'
import type { ClaimId, ClaimInput, EvidenceService, SourceId, SourceInput } from '@moonweaveai/orsus-experimental-evidence'
import type { SkillRegistration } from '@moonweaveai/orsus-skill'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { brandString } from '@moonweaveai/orsus-brand'
import * as PackSystems from '../src/index.ts'
import { loadBundledSkill } from '../src/skills.ts'

describe('pack-systems Cordis plugin', () => {
  it('provides ctx.systemsPack, registers tools, autonomy classifier, and all four skills, and records evidence', async () => {
    const ctx = new Context()
    const registeredTools = new Map<string, ToolDefinition>()
    const classifiers: ToolClassifier[] = []
    const skills: SkillRegistration[] = []
    const recordedSources: SourceInput[] = []
    const recordedClaims: ClaimInput[] = []

    const fakeTools = {
      register(tool: ToolDefinition) {
        registeredTools.set(tool.name, tool)
        return () => { registeredTools.delete(tool.name) }
      },
      attestEffect() {
        return () => {}
      },
    }
    const fakeAutonomy = {
      registerClassifier(classifier: ToolClassifier) {
        classifiers.push(classifier)
        return () => {
          const idx = classifiers.indexOf(classifier)
          if (idx >= 0) classifiers.splice(idx, 1)
        }
      },
    }
    const fakeSkills = {
      register(skill: SkillRegistration) {
        skills.push(skill)
        return () => {
          const idx = skills.indexOf(skill)
          if (idx >= 0) skills.splice(idx, 1)
        }
      },
    }
    const fakeEvidence: Pick<EvidenceService, 'addSource' | 'addClaim'> = {
      async addSource(input) {
        recordedSources.push(input)
        return {
          id: brandString<SourceId>(`source-${String(recordedSources.length)}`),
          kind: input.kind,
          locator: input.locator,
          contentHash: input.contentHash,
          retrievedAt: 0,
        }
      },
      async addClaim(input) {
        recordedClaims.push(input)
        return {
          id: brandString<ClaimId>(`claim-${String(recordedClaims.length)}`),
          text: input.text,
          kind: input.kind,
          status: input.status ?? 'unverified',
          verifier: input.verifier,
          confidence: input.confidence,
          createdBy: input.createdBy,
          session: input.session,
          seq: input.seq,
          createdAt: 0,
        }
      },
    }

    ctx.provide('tools', fakeTools as never)
    ctx.provide('autonomy', fakeAutonomy as typeof ctx.autonomy)
    ctx.provide('skills', fakeSkills as typeof ctx.skills)
    ctx.provide('evidence', fakeEvidence as typeof ctx.evidence)

    const fiber = ctx.plugin(PackSystems, {})
    await fiber.await()

    expect(ctx.systemsPack).toBeDefined()
    expect(registeredTools.has(PackSystems.IAC_REVIEW_TOOL)).toBe(true)
    expect(registeredTools.has(PackSystems.TRACE_ANALYZE_TOOL)).toBe(true)
    expect(skills.map(skill => skill.name)).toEqual([...PackSystems.SYSTEMS_SKILL_NAMES])
    expect(classifiers.length).toBe(1)

    const classify = classifiers[0]
    expect(classify?.({ toolName: 'bash', input: { command: 'tofu apply tfplan' }, writeRoots: ['/w'], residentId: ResidentId('res-1') })).toEqual({
      kind: 'class',
      actionClass: 'deploy',
    })
    expect(classify?.({ toolName: 'bash', input: { command: 'git push origin main' }, writeRoots: ['/w'], residentId: ResidentId('res-1') })).toEqual({
      kind: 'class',
      actionClass: 'publish',
    })

    const iacTool = registeredTools.get(PackSystems.IAC_REVIEW_TOOL)
    const fakeExec = {
      signal: new AbortController().signal,
      agent: { session: { id: SessionId('sess-1'), seq: 1 } },
    }
    const planJson = JSON.stringify({
      resource_changes: [
        {
          address: 'aws_security_group.open',
          type: 'aws_security_group',
          name: 'open',
          change: {
            actions: ['create'],
            after: { ingress: [{ from_port: 22, to_port: 22, cidr_blocks: ['0.0.0.0/0'] }], tags: { owner: 'sre', env: 'prod' } },
          },
        },
      ],
    })
    const iacResult = await iacTool?.execute({ planJson, recordEvidence: true }, fakeExec as Parameters<NonNullable<typeof iacTool>['execute']>[1])
    expect(iacResult).toMatchObject({ passed: false, critical: 1, recordedClaimIds: ['claim-1'] })
    expect(recordedSources.length).toBe(1)
    expect(recordedClaims.length).toBe(1)

    const traceTool = registeredTools.get(PackSystems.TRACE_ANALYZE_TOOL)
    const traceJson = JSON.stringify({
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'svc' } }] },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 't-1',
                  spanId: 'sp-1',
                  name: 'op',
                  startTimeUnixNano: '1000000000',
                  endTimeUnixNano: '2500000000',
                  status: { code: 2, message: 'boom' },
                },
              ],
            },
          ],
        },
      ],
    })
    const traceResult = await traceTool?.execute({ traceJson, recordEvidence: true }, fakeExec as Parameters<NonNullable<typeof traceTool>['execute']>[1])
    expect(traceResult).toMatchObject({ spanCount: 1, errorSpanCount: 1 })
    expect(recordedClaims.length).toBeGreaterThan(1)

    // Verify role & duty templates exported cleanly.
    expect(ctx.systemsPack.roleTemplates().length).toBe(2)
    expect(ctx.systemsPack.dutyTemplates().length).toBe(4)
    const role = PackSystems.getSystemsRoleTemplate('systems-architect')
    expect(role?.autonomy['merge-deploy']).toBe(2)
    const duty = PackSystems.getSystemsDutyTemplate('iac-plan-review-patrol')
    expect(duty).toBeDefined()
    if (duty !== undefined) {
      const spec = PackSystems.buildSystemsDutySpec(duty, { autonomy: 1 })
      expect(spec.autonomy).toBe(1)
      expect(spec.procedure).toEqual({ skill: 'iac-plan-review' })
    }

    await fiber.dispose()
    expect(registeredTools.size).toBe(0)
    expect(classifiers.length).toBe(0)
    expect(skills.length).toBe(0)
    await ctx.fiber.dispose()
  })

  it('fails at load when configuration is invalid', async () => {
    const ctx = new Context()
    const base = PackSystems.Config({})
    const invalid = Object.assign({}, base, { maxFindings: 0 })
    expect(() => { PackSystems.apply(ctx, invalid) }).toThrow(expect.objectContaining({ code: 'PACK_SYSTEMS_CONFIG' }))
    await ctx.fiber.dispose()
  })
})

describe('a bundled skill file without front matter', () => {
  it('stops the load', () => {
    expect(() => loadBundledSkill(new URL(import.meta.url))).toThrow(/front matter|name, description/)
  })
})
