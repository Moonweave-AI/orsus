import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import * as evidencePlugin from '@moonweaveai/orsus-experimental-evidence'
import { EvidenceActorId } from '@moonweaveai/orsus-experimental-evidence'
import * as verifyPlugin from '@moonweaveai/orsus-experimental-verify'
import { SessionId } from '@moonweaveai/orsus-session'
import SkillRegistry from '@moonweaveai/orsus-skill'
import { afterEach, describe, expect, it } from 'vitest'
import * as algorithmsPack from '../src/index.ts'
import {
  ALGORITHMS_SKILL_NAMES,
  AlgorithmsPackError,
  Config,
  SOLVER_MODEL_VERIFIER_KIND,
  name,
  packName,
  resolveConfig,
} from '../src/index.ts'
import { loadBundledSkill } from '../src/skills.ts'

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

describe('pack-algorithms Cordis plugin', () => {
  it('mounts ctx.algorithmsPack, registers bundled skills and solver-model verifier, and cleans up on dispose', async () => {
    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(SkillRegistry, {})
    await ctx.plugin(evidencePlugin, evidencePlugin.Config({}))
    await ctx.plugin(verifyPlugin.createVerifyPlugin({}), verifyPlugin.Config({}))
    await ctx.plugin(algorithmsPack, Config({}))

    expect(packName).toBe('algorithms')
    expect(name).toBe('pack-algorithms')
    expect(ctx.algorithmsPack).toBeDefined()
    expect(ctx.algorithmsPack.roles().map(role => role.id)).toEqual([
      'algorithm-engineer',
      'performance-optimizer',
      'combinatorial-modeler',
    ])
    expect(ctx.algorithmsPack.duties().map(duty => duty.id)).toEqual([
      'correctness-audit',
      'hotpath-evolution',
      'solver-verification',
    ])

    const loadedSkillNames = ctx.algorithmsPack.skills().map(skill => skill.name)
    expect(loadedSkillNames).toEqual([...ALGORITHMS_SKILL_NAMES])
    for (const skillName of ALGORITHMS_SKILL_NAMES) {
      expect(await ctx.skills.get(skillName)).toBeDefined()
    }

    expect(ctx.verifiers.kinds()).toContain(SOLVER_MODEL_VERIFIER_KIND)

    const validCnf = 'p cnf 2 2\n1 2 0\n-1 2 0\n'
    const okResult = await ctx.verifiers.verifyDetailed(
      SOLVER_MODEL_VERIFIER_KIND,
      { format: 'dimacs-cnf', model: validCnf, assignment: { '1': false, '2': true } },
      {
        claim: 'CNF model and assignment satisfy all clauses',
        createdBy: { kind: 'resident', id: EvidenceActorId('algo-tester') },
        session: SessionId('session-algo-1'),
        seq: 1,
        cwd: '/workspace',
      },
    )
    expect(okResult.status).toBe('supported')
    expect(okResult.findings).toEqual([])

    const badAssignmentResult = await ctx.verifiers.verifyDetailed(
      SOLVER_MODEL_VERIFIER_KIND,
      { format: 'dimacs-cnf', model: validCnf, assignment: { '1': true, '2': false } },
      {
        claim: 'Invalid assignment should be contradicted',
        createdBy: { kind: 'resident', id: EvidenceActorId('algo-tester') },
        session: SessionId('session-algo-1'),
        seq: 2,
        cwd: '/workspace',
      },
    )
    expect(badAssignmentResult.status).toBe('contradicted')
    expect(badAssignmentResult.findings[0]?.code).toBe('DIMACS_ASSIGNMENT_UNSAT')

    const badModelResult = await ctx.verifiers.verifyDetailed(
      SOLVER_MODEL_VERIFIER_KIND,
      { format: 'smt-lib2', model: '(declare-const x Int)\n(assert (> x 0)' },
      {
        claim: 'Malformed SMT-LIB2 model should be contradicted',
        createdBy: { kind: 'resident', id: EvidenceActorId('algo-tester') },
        session: SessionId('session-algo-1'),
        seq: 3,
        cwd: '/workspace',
      },
    )
    expect(badModelResult.status).toBe('contradicted')
    expect(badModelResult.findings.some(f => f.code === 'SMT_UNBALANCED_OPEN')).toBe(true)

    await ctx.fiber.dispose()
    ctx = undefined
  })

  it('rejects unknown config keys and wall-clock-only instructionWeight loudly before mounting', () => {
    expect(() => resolveConfig(Object.assign({}, Config({}), { instructionWeight: 0 }))).toThrow(AlgorithmsPackError)
    expect(() => resolveConfig(Object.assign({}, Config({}), { defaultRepetitions: 1 }))).toThrow(AlgorithmsPackError)
    expect(() => resolveConfig(Object.assign({}, Config({}), { cgroupMemoryPeakPath: 'relative/path' }))).toThrow(AlgorithmsPackError)
    const withUnknown = Object.assign({}, Config({}), { bogusKey: 123 })
    expect(() => resolveConfig(withUnknown)).toThrow(/unknown configuration key/)
  })
})

describe('a bundled skill file without front matter', () => {
  it('stops the load', () => {
    expect(() => loadBundledSkill(new URL(import.meta.url))).toThrow(/front matter|name, description/)
  })
})
