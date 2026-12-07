import { readFileSync } from 'node:fs'
import { Context } from '@moonweaveai/cordis'
import type { AutonomyService, ToolClassifier } from '@moonweaveai/cantilune-experimental-autonomy'
import type { Verifier, VerifierService } from '@moonweaveai/cantilune-experimental-verify'
import type { SkillRegistration, SkillRegistry } from '@moonweaveai/cantilune-skill'
import { describe, expect, it } from 'vitest'
import {
  createScienceDutyTemplates,
  createSciencePackPlugin,
  createScienceRoleTemplates,
  packName,
  SCIENCE_CONNECTORS,
  SCIENCE_HASH_VERIFIER_ID,
  SCIENCE_SKILL_NAMES,
} from '../src/index.ts'

describe('science pack plugin, skills, templates, and declarative files', () => {
  it('mounts ctx.scienceConnectors, registers skills, verifier, and read-only autonomy classification', async () => {
    const registeredSkills: SkillRegistration[] = []
    const registeredVerifiers = new Map<string, Verifier<unknown>>()
    const classifiers: ToolClassifier[] = []

    const ctx = new Context()
    const skillsDouble: Pick<SkillRegistry, 'register'> = {
      register(skill: SkillRegistration) {
        registeredSkills.push(skill)
        return () => {
          const idx = registeredSkills.indexOf(skill)
          if (idx >= 0) registeredSkills.splice(idx, 1)
        }
      },
    }
    const verifiersDouble: Pick<VerifierService, 'register'> = {
      register(id, verifier) {
        registeredVerifiers.set(id, verifier)
        return () => {
          registeredVerifiers.delete(id)
        }
      },
    }
    const autonomyDouble: Pick<AutonomyService, 'registerClassifier'> = {
      registerClassifier(classifier: ToolClassifier) {
        classifiers.push(classifier)
        return () => {
          const idx = classifiers.indexOf(classifier)
          if (idx >= 0) classifiers.splice(idx, 1)
        }
      },
    }
    ctx.provide('skills', skillsDouble as SkillRegistry)
    ctx.provide('verifiers', verifiersDouble as VerifierService)
    ctx.provide('autonomy', autonomyDouble as AutonomyService)

    const plugin = createSciencePackPlugin({
      transport: {
        async send() {
          return { status: 404, headers: {}, body: new Uint8Array(0) }
        },
      },
    })
    const fork = ctx.plugin(plugin, { contact: 'plugin@example.org' })
    await fork

    expect(packName).toBe('science')
    expect(ctx.scienceConnectors).toBeDefined()
    expect(registeredSkills.map(s => s.name)).toEqual([...SCIENCE_SKILL_NAMES])
    expect(registeredVerifiers.has(SCIENCE_HASH_VERIFIER_ID)).toBe(true)
    expect(classifiers).toHaveLength(1)

    const classify = classifiers[0]!
    const call = (toolName: string, input: unknown) => classify({ toolName, input } as Parameters<ToolClassifier>[0])
    expect(call('science_ncbi_sequence', {})).toEqual({ kind: 'class', actionClass: 'read' })
    expect(call('mcp__science-connectors__science_pdb_structure', {})).toEqual({ kind: 'class', actionClass: 'read' })
    expect(call('shell_exec', {})).toBeUndefined()

    await fork.dispose()
    expect(registeredSkills).toHaveLength(0)
    expect(registeredVerifiers.size).toBe(0)
    expect(classifiers).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('exports validated role and duty templates referencing bundled skills and connectors', () => {
    const roles = createScienceRoleTemplates()
    const duties = createScienceDutyTemplates()
    expect(roles.length).toBe(4)
    expect(duties.length).toBe(4)
    const roleIds = new Set(roles.map(r => r.id))
    for (const role of roles) {
      for (const skill of role.skills) expect(SCIENCE_SKILL_NAMES).toContain(skill.skill)
      for (const connector of role.connectors) expect(SCIENCE_CONNECTORS).toContain(connector)
    }
    for (const template of duties) {
      expect(roleIds.has(template.roleTemplateId)).toBe(true)
      expect(template.duty.cooldownMs).toBeGreaterThan(0)
      expect(template.duty.maxActivationsPerDay).toBeGreaterThan(0)
    }
  })

  it('declares required scientific stacks in pixi.toml and cache-friendly layout in Dockerfile', () => {
    const pixi = readFileSync(new URL('../pixi.toml', import.meta.url), 'utf8')
    for (const token of ['rdkit', 'biopython', 'scanpy', 'bioconductor-biostrings', 'nextflow', 'elan', 'sympy', 'mujoco', 'z3-solver', 'env-docparse-mineru', 'env-docparse-docling', 'env-docparse-grobid', '/cache/pixi', '/cache/mathlib']) {
      expect(pixi).toContain(token)
    }
    const dockerfile = readFileSync(new URL('../image/Dockerfile', import.meta.url), 'utf8')
    expect(dockerfile).toContain('FROM ${PARENT_IMAGE}')
    expect(dockerfile).toContain('PIXI_CACHE_DIR=/cache/pixi')
    expect(dockerfile).toContain('MATHLIB_CACHE_DIR=/cache/mathlib')
    const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
    expect(patch).toContain('@moonweaveai/cantilune-experimental-pack-science')
    expect(patch).toContain('@moonweaveai/cantilune-mcp-client')
  })
})
