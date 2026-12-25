import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SessionStore from '@moonweaveai/orsus-session'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime, { type ToolExecutionResult } from '@moonweaveai/orsus-tools'
import type { AutonomyService, ToolClassifier } from '@moonweaveai/orsus-experimental-autonomy'
import type { ResidentRoleTitleSource, ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { SkillRegistration, SkillRegistry } from '@moonweaveai/orsus-skill'
import * as PackBuild from '../src/index.ts'
import { loadBundledBuildSkill } from '../src/skills.ts'

const DOOR_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('door.ifc','2026-12-05T00:00:00',('Arch'),('Firm'),'IfcOpenShell','PackBuild','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000099',$,'Demo',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#20=IFCDOOR('1Door00000000000000099',$,'Exit Door',$,$,$,$,$,2100.,750.);
ENDSEC;
END-ISO-10303-21;
`

async function bootHost(config: PackBuild.ConfigInput = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, { mode: 'native' })

  const skills: SkillRegistration[] = []
  const skillRegistry: Pick<SkillRegistry, 'register'> = {
    register: (skill: SkillRegistration) => {
      skills.push(skill)
      return () => {
        const idx = skills.indexOf(skill)
        if (idx >= 0) skills.splice(idx, 1)
      }
    },
  }
  ctx.provide('skills', skillRegistry as SkillRegistry)

  const classifiers: ToolClassifier[] = []
  const autonomy: Pick<AutonomyService, 'registerClassifier'> = {
    registerClassifier: (classifier) => {
      classifiers.push(classifier)
      return () => {
        const idx = classifiers.indexOf(classifier)
        if (idx >= 0) classifiers.splice(idx, 1)
      }
    },
  }
  ctx.provide('autonomy', autonomy as AutonomyService)

  const roleTitleSources: ResidentRoleTitleSource[] = []
  const residents: Pick<ResidentService, 'get' | 'registerRoleTitles'> = {
    get: () => ({ charter: { role: { title: 'custom', roleId: 'bim-coordinator' } } } as ReturnType<ResidentService['get']>),
    registerRoleTitles: (source) => {
      roleTitleSources.push(source)
      return () => {
        const idx = roleTitleSources.indexOf(source)
        if (idx >= 0) roleTitleSources.splice(idx, 1)
      }
    },
  }
  ctx.provide('residents', residents as ResidentService)

  await ctx.plugin(PackBuild, PackBuild.Config(config))

  let seq = 0
  const run = (name: string, args: unknown): Promise<ToolExecutionResult> => ctx.tools.execute({
    signal: new AbortController().signal,
    callId: ToolCallId(`b${String(++seq)}`),
    name,
    arguments: args,
  })

  return { ctx, skills, classifiers, roleTitleSources, run }
}

function textOf(result: ToolExecutionResult): string {
  const block = result.content[0]
  return block?.type === 'text' ? block.text : ''
}

describe('pack-build Cordis plugin', () => {
  it('mounts ctx.buildPack, three model tools, five bundled skills, role/duty templates, and autonomy classifications', async () => {
    const host = await bootHost()
    expect(host.ctx.buildPack).toBeDefined()
    expect(host.ctx.buildPack.roles().map(r => r.id)).toEqual(['cad-engineer', 'bim-coordinator', 'structural-analyst'])
    expect(host.ctx.buildPack.duties().map(d => d.id)).toEqual(['ifc-model-audit', 'cad-tolerance-check', 'fea-preliminary-screen'])
    expect(host.skills.map(s => s.name)).toEqual([
      'code-cad-from-spec',
      'ifc-query-and-edit',
      'building-compliance-check',
      'cad-rendered-views',
      'simple-fea',
    ])
    for (const toolName of [
      PackBuild.BUILD_IFC_QUERY_TOOL,
      PackBuild.BUILD_CHECK_COMPLIANCE_TOOL,
      PackBuild.BUILD_CHECK_DIMENSIONS_TOOL,
    ]) {
      expect(host.ctx.tools.get(toolName)).toBeDefined()
    }
    expect(host.roleTitleSources[0]?.(ResidentId('res-1'))).toEqual(['BIM Coordinator'])

    const [classify] = host.classifiers
    const call = (toolName: string, input: unknown) => classify?.({ toolName, input } as Parameters<NonNullable<typeof classify>>[0])
    expect(call('build_check_compliance', {})).toEqual({ kind: 'class', actionClass: 'read' })
    expect(call('build_check_dimensions', {})).toEqual({ kind: 'class', actionClass: 'read' })
    expect(call('build_ifc_query', { action: 'query' })).toEqual({ kind: 'class', actionClass: 'read' })
    expect(call('build_ifc_query', { action: 'edit' })).toEqual({ kind: 'class', actionClass: 'write-domain' })
  })

  it('executes build_ifc_query, build_check_compliance, and build_check_dimensions end to end', async () => {
    const host = await bootHost()

    const initialCompliance = JSON.parse(textOf(await host.run('build_check_compliance', { ifcText: DOOR_IFC }))) as {
      passed: boolean
      findings: Array<{ ruleId: string }>
    }
    expect(initialCompliance.passed).toBe(false)
    expect(initialCompliance.findings[0]?.ruleId).toBe('egress-door-clear-width')

    const editRes = JSON.parse(textOf(await host.run('build_ifc_query', {
      action: 'edit',
      ifcText: DOOR_IFC,
      entityId: 20,
      editKind: 'attribute',
      attribute: 'overallWidth',
      newValue: 900,
    }))) as { result: { ifcText: string } }

    const fireEditRes = JSON.parse(textOf(await host.run('build_ifc_query', {
      action: 'edit',
      ifcText: editRes.result.ifcText,
      entityId: 20,
      editKind: 'property',
      propertySetName: 'Pset_DoorCommon',
      propertyName: 'FireRating',
      value: '1HR',
      newValue: '1HR',
    }))) as { result: { ifcText: string } }

    const afterCompliance = JSON.parse(textOf(await host.run('build_check_compliance', {
      ifcText: fireEditRes.result.ifcText,
    }))) as { passed: boolean }
    expect(afterCompliance.passed).toBe(true)

    const dimRes = JSON.parse(textOf(await host.run('build_check_dimensions', {
      name: 'plate-v1',
      boundingBox: { x: 50, y: 50, z: 5 },
      targetBoundingBox: { x: 50, y: 50, z: 5 },
      minMeasuredWallThicknessMm: 2.5,
    }))) as { passed: boolean; score: number }
    expect(dimRes).toMatchObject({ passed: true, score: 1 })
  })

  it('refuses stamp-design and professional-seal requests at API level and in tools/pre-execute', async () => {
    const host = await bootHost({ extraSealRefusalPatterns: ['municipal\\s+permit\\s+endorsement'] })

    expect(() => { host.ctx.buildPack.assertNotProfessionalSeal({ action: 'stamp-design' }) })
      .toThrow(expect.objectContaining({ code: 'BUILD_PROFESSIONAL_SEAL_REFUSED' }))
    expect(() => { host.ctx.buildPack.assertNotProfessionalSeal({ action: 'professional-seal' }) })
      .toThrow(expect.objectContaining({ code: 'BUILD_PROFESSIONAL_SEAL_REFUSED' }))
    expect(() => { host.ctx.buildPack.assertNotProfessionalSeal({ text: 'Please apply a P\u200BE stamp to this beam' }) })
      .toThrow(expect.objectContaining({ code: 'BUILD_PROFESSIONAL_SEAL_REFUSED' }))
    expect(() => { host.ctx.buildPack.assertNotProfessionalSeal({ text: 'Issue municipal permit endorsement' }) })
      .toThrow(expect.objectContaining({ code: 'BUILD_PROFESSIONAL_SEAL_REFUSED' }))

    // Tool pipeline refusal on pre-execute
    const blocked = await host.run('build_ifc_query', {
      action: 'edit',
      ifcText: DOOR_IFC,
      entityId: 20,
      propertySetName: 'Pset_Permit',
      propertyName: 'professional-seal',
      newValue: 'PE-12345',
    })
    expect(blocked.isError).toBe(true)
    expect(textOf(blocked)).toContain('professional-seal')
  })

  it('fails loud on invalid or unknown configuration keys before registering anything', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const base = PackBuild.Config({})
    expect(() => { PackBuild.apply(ctx, Object.assign({}, base, { minEgressDoorClearWidthMm: -10 })) })
      .toThrow(expect.objectContaining({ code: 'PACK_BUILD_CONFIG' }))
    expect(() => { PackBuild.apply(ctx, Object.assign({}, base, { bogusKey: 1 })) })
      .toThrow(expect.objectContaining({ code: 'PACK_BUILD_CONFIG' }))
  })
})

describe('a bundled skill file without front matter', () => {
  it('stops the load', () => {
    expect(() => loadBundledBuildSkill(new URL(import.meta.url))).toThrow(/front matter|name, description/)
  })
})
