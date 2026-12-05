import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ALLOWED_TARGET_PREFIXES,
  HarnessLearningError,
  assertAllowedTargetPrefixes,
  assertProposalEditAllowed,
  validateProposalDraft,
} from '../src/index.ts'
import { sampleProposalDraft, sampleSkillEdit } from './support.ts'

function expectErrorCode(fn: () => unknown, expectedCode: string): void {
  try {
    fn()
    expect.fail(`Expected HarnessLearningError with code ${expectedCode}`)
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(HarnessLearningError)
    expect((error as HarnessLearningError).code).toBe(expectedCode)
  }
}

describe('hard target-path security guard', () => {
  it('accepts valid skill and charter prompt edits under allowed prefixes', () => {
    expect(() =>{  assertProposalEditAllowed(sampleSkillEdit(), DEFAULT_ALLOWED_TARGET_PREFIXES) }).not.toThrow()
    expect(() =>{  assertProposalEditAllowed(
      sampleSkillEdit({
        targetKind: 'charter',
        targetName: 'research-resident',
        targetPath: 'charters/research-resident.md',
      }),
      DEFAULT_ALLOWED_TARGET_PREFIXES,
    ) }).not.toThrow()
  })

  it.each([
    ['agent-loop package source', 'packages/core/agent-loop/src/index.ts'],
    ['agent-loop segment nested under skills', 'skills/agent-loop/SKILL.md'],
    ['cordis plugin source', 'packages/experimental/harness-learning/src/service.ts'],
    ['plugins directory edit', 'plugins/custom/SKILL.md'],
    ['plugin segment nested under skills', 'skills/plugin/SKILL.md'],
    ['cordis manifest edit', 'skills/triage/cordis.yml'],
    ['vendor cordis edit', 'vendor/cordis/src/index.ts'],
    ['apps cli edit', 'apps/cli/src/index.ts'],
    ['path traversal escaping skills/', 'skills/../packages/core/agent-loop/src/index.ts'],
    ['absolute POSIX path', '/etc/passwd'],
    ['Windows drive path', 'C:/skills/triage/SKILL.md'],
    ['backslash path', 'skills\\triage\\SKILL.md'],
    ['TypeScript file inside skills/', 'skills/triage/helper.ts'],
    ['JavaScript file inside charters/', 'charters/resident.js'],
    ['JSON config file inside skills/', 'skills/triage/package.json'],
    ['outside allowed prefix', 'docs/architecture.md'],
  ])('refuses loudly with HARNESS_LEARNING_FORBIDDEN_TARGET for %s (%s)', (_label, targetPath) => {
    expectErrorCode(
      () =>{  assertProposalEditAllowed(sampleSkillEdit({ targetPath }), DEFAULT_ALLOWED_TARGET_PREFIXES) },
      'HARNESS_LEARNING_FORBIDDEN_TARGET',
    )
  })

  it('refuses non-skill/non-charter targetKind via validateProposalDraft with HARNESS_LEARNING_FORBIDDEN_TARGET', () => {
    const raw = {
      ...sampleProposalDraft(),
      edits: [{ ...sampleSkillEdit(), targetKind: 'plugin', targetPath: 'skills/triage/SKILL.md' }],
    }
    expectErrorCode(() => validateProposalDraft(raw, DEFAULT_ALLOWED_TARGET_PREFIXES), 'HARNESS_LEARNING_FORBIDDEN_TARGET')

    const loopKind = {
      ...sampleProposalDraft(),
      edits: [{ ...sampleSkillEdit(), targetKind: 'agent-loop', targetPath: 'packages/core/agent/src/index.ts' }],
    }
    expectErrorCode(() => validateProposalDraft(loopKind, DEFAULT_ALLOWED_TARGET_PREFIXES), 'HARNESS_LEARNING_FORBIDDEN_TARGET')
  })

  it('refuses malformed skill/charter names and identical baseVersion/proposedVersion', () => {
    expectErrorCode(
      () =>{  assertProposalEditAllowed(sampleSkillEdit({ targetName: 'Invalid_Skill!' }), DEFAULT_ALLOWED_TARGET_PREFIXES) },
      'HARNESS_LEARNING_LEARNER_INVALID',
    )
    expectErrorCode(
      () =>{  assertProposalEditAllowed(
        sampleSkillEdit({ targetKind: 'charter', targetName: 'Bad Charter', targetPath: 'charters/bad.md' }),
        DEFAULT_ALLOWED_TARGET_PREFIXES,
      ) },
      'HARNESS_LEARNING_LEARNER_INVALID',
    )
    expectErrorCode(
      () =>{  assertProposalEditAllowed(sampleSkillEdit({ baseVersion: '1.0.0', proposedVersion: '1.0.0' }), DEFAULT_ALLOWED_TARGET_PREFIXES) },
      'HARNESS_LEARNING_LEARNER_INVALID',
    )
  })

  it('refuses forbidden or invalid allowedTargetPrefixes at config validation time', () => {
    expect(assertAllowedTargetPrefixes(['skills', 'charters/'])).toEqual(['skills/', 'charters/'])
    expectErrorCode(() => assertAllowedTargetPrefixes([]), 'HARNESS_LEARNING_INVALID_CONFIG')
    expectErrorCode(() => assertAllowedTargetPrefixes(['skills/', 'skills']), 'HARNESS_LEARNING_INVALID_CONFIG')
    expectErrorCode(() => assertAllowedTargetPrefixes(['packages/core/']), 'HARNESS_LEARNING_FORBIDDEN_TARGET')
    expectErrorCode(() => assertAllowedTargetPrefixes(['plugins/']), 'HARNESS_LEARNING_FORBIDDEN_TARGET')
    expectErrorCode(() => assertAllowedTargetPrefixes(['agent-loop/']), 'HARNESS_LEARNING_FORBIDDEN_TARGET')
    expectErrorCode(() => assertAllowedTargetPrefixes(['/skills/']), 'HARNESS_LEARNING_FORBIDDEN_TARGET')
    expectErrorCode(() => assertAllowedTargetPrefixes(['../skills/']), 'HARNESS_LEARNING_FORBIDDEN_TARGET')
  })
})
