import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import type { AutonomyService, ToolClassifier } from '@moonweaveai/orsus-experimental-autonomy'
import type { SkillRegistration, SkillRegistry } from '@moonweaveai/orsus-skill'
import { describe, expect, it, vi } from 'vitest'
import {
  AI_RESEARCH_DUTY_TEMPLATES,
  AI_RESEARCH_ROLE_TEMPLATES,
  AI_RESEARCH_SKILL_NAMES,
  Config,
  apply,
  createAiResearchPackPlugin,
  inject,
  name,
  packName,
  resolveAiResearchConfig,
} from '../src/index.ts'
import { loadBundledAiResearchSkill } from '../src/skills.ts'

describe('pack-ai-research Cordis plugin and pack anatomy', () => {
  it('exports plugin metadata, validates config loudly, and mounts ctx.aiResearchPack via ctx.effect()', async () => {
    expect(packName).toBe('ai-research')
    expect(name).toBe('pack-ai-research')
    expect(inject).toEqual([])
    expect(Config({})).toMatchObject({
      defaultVariant: 'cpu',
      cacheRoot: '/cache',
      maxAblationRuns: 64,
    })

    expect(() => resolveAiResearchConfig({ unknownKey: true } as Record<string, unknown>)).toThrow(/unknown config key/u)
    expect(() => resolveAiResearchConfig({ cacheRoot: 'relative/cache' })).toThrow(/absolute POSIX path/u)
    expect(() => resolveAiResearchConfig({ ownedRepositories: ['not-a-valid-repo'] })).toThrow(/owner\/repo/u)

    const ctx = new Context()
    const registeredClassifiers: ToolClassifier[] = []
    const registeredSkills: SkillRegistration[] = []
    const classifierDisposer = vi.fn()
    const skillDisposer = vi.fn()

    ctx.provide('autonomy', {
      registerClassifier(classifier: ToolClassifier) {
        registeredClassifiers.push(classifier)
        return classifierDisposer
      },
    } as Pick<AutonomyService, 'registerClassifier'> as AutonomyService)

    ctx.provide('skills', {
      register(skill: SkillRegistration) {
        registeredSkills.push(skill)
        return skillDisposer
      },
    } as Pick<SkillRegistry, 'register'> as SkillRegistry)

    const fork = ctx.plugin({ name, inject, Config, apply }, {
      defaultVariant: 'cuda',
      ownedRepositories: ['Moonweave-AI/orsus'],
    })
    await fork

    expect(ctx.aiResearchPack).toBeDefined()
    expect(ctx.aiResearchPack.spec.defaultVariant).toBe('cuda')
    expect(ctx.aiResearchPack.roleTemplates).toEqual(AI_RESEARCH_ROLE_TEMPLATES)
    expect(ctx.aiResearchPack.dutyTemplates).toEqual(AI_RESEARCH_DUTY_TEMPLATES)
    expect(AI_RESEARCH_ROLE_TEMPLATES.map(item => item.id)).toEqual([
      'ml-researcher',
      'reproducibility-engineer',
      'submission-chair',
    ])
    expect(AI_RESEARCH_DUTY_TEMPLATES.map(item => item.id)).toEqual([
      'literature-scout',
      'ablation-sweep',
      'manuscript-preflight',
    ])

    // All 4 bundled Agent Skills registered cleanly on ctx.skills
    expect(registeredSkills.map(skill => skill.name)).toEqual([...AI_RESEARCH_SKILL_NAMES])
    expect(registeredSkills.every(skill => skill.source === 'bundled')).toBe(true)

    // Classifier registered on ctx.autonomy and classifies foreign PRs as publish
    expect(registeredClassifiers).toHaveLength(1)
    const result = registeredClassifiers[0]?.({
      toolName: 'mcp__github__create_pull_request',
      input: { owner: 'external-org', repo: 'paper-code' },
      writeRoots: [],
      residentId: 'res-1' as never,
    })
    expect(result).toEqual({ kind: 'class', actionClass: 'publish' })

    // Disposal withdraws service, classifier, and skills cleanly
    await fork.dispose()
    expect(ctx.get('aiResearchPack')).toBeUndefined()
    expect(classifierDisposer).toHaveBeenCalledTimes(1)
    expect(skillDisposer).toHaveBeenCalledTimes(4)
  })

  it('supports createAiResearchPackPlugin factory and ships Dockerfile, pixi.toml, and cordis.patch.yml', async () => {
    const plugin = createAiResearchPackPlugin({})
    expect(plugin.name).toBe('pack-ai-research')
    expect(plugin.inject).toEqual([])

    const dockerfile = readFileSync(fileURLToPath(new URL('../image/Dockerfile', import.meta.url)), 'utf8')
    expect(dockerfile).toContain('ARG VARIANT=cpu')
    expect(dockerfile).toContain('latexmk')
    expect(dockerfile).toContain('tectonic')
    expect(dockerfile).toContain('quarto')
    expect(dockerfile).toContain('texlive-publishers')

    const pixi = readFileSync(fileURLToPath(new URL('../pixi.toml', import.meta.url)), 'utf8')
    expect(pixi).toContain('[feature.cpu.dependencies]')
    expect(pixi).toContain('[feature.cuda.dependencies]')
    expect(pixi).toContain('[feature.jax.pypi-dependencies]')
    expect(pixi).toContain('mlflow')
    expect(pixi).toContain('optuna')
    expect(pixi).toContain('dvc')
    expect(pixi).toContain('ray')
    expect(pixi).toContain('huggingface_hub')
    expect(pixi).toContain('jupyterlab')

    const patch = readFileSync(fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)), 'utf8')
    expect(patch).toContain('@moonweaveai/orsus-experimental-pack-ai-research')
    expect(patch).toContain('@moonweaveai/orsus-experimental-scholar')
    expect(patch).toContain('@moonweaveai/orsus-experimental-evidence')
    expect(patch).toContain('@moonweaveai/orsus-experimental-verify')
    expect(patch).toContain('@moonweaveai/orsus-experimental-research-loop')
    expect(patch).toContain('@moonweaveai/orsus-experimental-evolve')
    expect(patch).toContain('serverName: scholar')
    expect(patch).toContain('serverName: huggingface-hub')
    expect(patch).toContain('serverName: github')
    expect(patch).toContain('serverName: mlflow')
  })
})

describe('a bundled skill file without front matter', () => {
  it('stops the load', () => {
    expect(() => loadBundledAiResearchSkill(new URL(import.meta.url))).toThrow(/front matter|name, description/)
  })
})
