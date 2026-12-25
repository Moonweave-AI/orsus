import { Context } from '@moonweaveai/cordis'
import type { ToolClassifier } from '@moonweaveai/orsus-experimental-autonomy'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { SkillRegistration } from '@moonweaveai/orsus-skill'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { describe, expect, it } from 'vitest'
import {
  apply,
  Config,
  DESIGN_CONTRAST_TOOL,
  DESIGN_DUTY_TEMPLATES,
  DESIGN_ROLE_TEMPLATES,
  DESIGN_SKILL_NAMES,
  DESIGN_SVG_TOOL,
  DESIGN_TOKENS_TOOL,
  designSystemStewardCharter,
  isPublishToolCall,
  PackDesignError,
  productDesignerCharter,
  resolveConfig,
} from '../src/index.ts'
import { loadBundledDesignSkill } from '../src/skills.ts'

describe('design pack plugin, autonomy classifier, skills, and role/duty templates', () => {
  it('validates configuration and rejects invalid limits, prefixes, APCA bounds, and regexes', () => {
    const valid = resolveConfig(Config({}))
    expect(valid.cssVariablePrefix).toBe('ds')
    expect(valid.enableFigmaMcp).toBe(false)
    expect(isPublishToolCall('mcp__penpot__publish_library', valid)).toBe(true)
    expect(isPublishToolCall('mcp__figma__write_file', valid)).toBe(true)
    expect(isPublishToolCall('design_publish', valid)).toBe(true)
    expect(isPublishToolCall('mcp__penpot__get_file', valid)).toBe(false)

    expect(() => resolveConfig(Config({ cssVariablePrefix: '123-bad' }))).toThrow(PackDesignError)
    expect(() => resolveConfig(Config({ maxTokenDepth: 0 }))).toThrow(PackDesignError)
    expect(() => resolveConfig(Config({ minApcaLargeLc: 80, minApcaBodyLc: 60 }))).toThrow(PackDesignError)
    expect(() => resolveConfig(Config({ publishToolPatterns: ['[invalid'] }))).toThrow(PackDesignError)
  })

  it('registers tools, read attestations, autonomy publish classifier, and all five skills on mount and cleans up on dispose', async () => {
    const registeredTools = new Map<string, ToolDefinition>()
    const attested = new Map<string, string>()
    const classifiers: ToolClassifier[] = []
    const registeredSkills = new Map<string, SkillRegistration>()

    const ctx = new Context()
    ctx.provide('tools', {
      register(tool: ToolDefinition) {
        registeredTools.set(tool.name, tool)
        return () => { registeredTools.delete(tool.name) }
      },
      attestEffect(tool: ToolDefinition, entry: { effect: string }) {
        attested.set(tool.name, entry.effect)
        return () => { attested.delete(tool.name) }
      },
    } as never)
    ctx.provide('autonomy', {
      registerClassifier(classifier: ToolClassifier) {
        classifiers.push(classifier)
        return () => {
          const idx = classifiers.indexOf(classifier)
          if (idx >= 0) classifiers.splice(idx, 1)
        }
      },
    } as never)
    ctx.provide('skills', {
      register(skill: SkillRegistration) {
        registeredSkills.set(skill.name, skill)
        return () => { registeredSkills.delete(skill.name) }
      },
    } as never)

    const fiber = ctx.plugin({ name: 'pack-design', inject: ['tools'], Config, apply }, {})
    await fiber

    expect([...registeredTools.keys()].sort()).toEqual([DESIGN_CONTRAST_TOOL, DESIGN_SVG_TOOL, DESIGN_TOKENS_TOOL])
    expect(attested.get(DESIGN_TOKENS_TOOL)).toBe('read')
    expect(attested.get(DESIGN_CONTRAST_TOOL)).toBe('read')
    expect(attested.get(DESIGN_SVG_TOOL)).toBe('read')

    expect(classifiers).toHaveLength(1)
    const classify = classifiers[0]!
    const baseCall = { writeRoots: ['/workspace'], residentId: ResidentId('design-1') }
    expect(classify({ ...baseCall, toolName: 'mcp__penpot__publish_library', input: {} })).toEqual({ kind: 'class', actionClass: 'publish' })
    expect(classify({ ...baseCall, toolName: DESIGN_TOKENS_TOOL, input: {} })).toEqual({ kind: 'class', actionClass: 'read' })
    expect(classify({ ...baseCall, toolName: 'bash', input: {} })).toBeUndefined()

    expect([...registeredSkills.keys()].sort()).toEqual([...DESIGN_SKILL_NAMES].sort())

    // Execute the three tools directly to verify end-to-end tool wiring.
    const execCtx = { signal: new AbortController().signal } as never
    const tokenOut = await registeredTools.get(DESIGN_TOKENS_TOOL)!.execute(
      {
        tokensJson: JSON.stringify({ color: { $type: 'color', ink: { $value: '#0f172a' } }, text: { primary: { $value: '{color.ink}' } } }),
        exportFormat: 'css',
      },
      execCtx,
    ) as { valid: boolean; css?: string }
    expect(tokenOut.valid).toBe(true)
    expect(tokenOut.css).toContain('--ds-text-primary: #0f172a;')

    const contrastOut = await registeredTools.get(DESIGN_CONTRAST_TOOL)!.execute(
      { pairs: [{ name: 'ink', foreground: '#0f172a', background: '#ffffff' }] },
      execCtx,
    ) as { passed: boolean; failedCount: number }
    expect(contrastOut).toMatchObject({ passed: true, failedCount: 0 })

    const svgOut = await registeredTools.get(DESIGN_SVG_TOOL)!.execute(
      { svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" stroke="currentColor" fill="none"/></svg>', requireCurrentColor: true },
      execCtx,
    ) as { valid: boolean }
    expect(svgOut.valid).toBe(true)

    await fiber.dispose()
    expect(registeredTools.size).toBe(0)
    expect(classifiers).toHaveLength(0)
    expect(registeredSkills.size).toBe(0)
  })

  it('exports least-privilege design role and duty templates', () => {
    expect(DESIGN_ROLE_TEMPLATES.map(template => template.id)).toEqual(['product-designer', 'design-systems-steward'])
    expect(DESIGN_DUTY_TEMPLATES.map(template => template.id)).toEqual([
      'design-token-audit',
      'visual-qa-review',
      'asset-hygiene-patrol',
    ])

    const input = {
      presetId: 'design-resident',
      personaPage: { spaceId: 'space-1', pageId: 'page-1' },
      domains: [{ kind: 'space-page' as const, id: 'page-design-system' }],
      timeZone: 'America/Los_Angeles',
    }
    const designer = productDesignerCharter(input)
    const steward = designSystemStewardCharter(input)
    expect(designer.autonomy['merge-deploy']).toBe(0)
    expect(designer.autonomy['external-send']).toBe(0)
    expect(designer.duties).toHaveLength(1)
    expect(steward.duties).toHaveLength(2)
    expect(steward.duties[0]?.triggers[0]?.config['timeZone']).toBe('America/Los_Angeles')
  })
})

describe('a bundled skill file without front matter', () => {
  it('stops the load', () => {
    expect(() => loadBundledDesignSkill(new URL(import.meta.url))).toThrow(/front matter|name, description/)
  })
})
