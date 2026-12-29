import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import * as Autonomy from '../src/index.ts'
import { AutonomyConfigInvalid, AutonomyPolicySeatMissing, DEFAULT_MERGE_DEPLOY_PATTERNS } from '../src/index.ts'
import { WORKTREE, agentOf, boot, charter } from './harness.ts'

describe('plugin', () => {
  it('exposes the plugin identity and defaults', () => {
    expect(Autonomy.name).toBe('autonomy')
    expect(Autonomy.inject).toEqual([
      'tools', 'sessions', 'storageDomain', 'residentBindings', 'residentCharters', 'residentControls', 'residents', 'workingDirectory',
    ])
    expect(Autonomy.Config({})).toEqual({
      mergeDeployPatterns: [...DEFAULT_MERGE_DEPLOY_PATTERNS], fallbackApprovers: [], maxArgumentChars: 2000,
      maxApprovalArgumentChars: 100000, maxRefusalsInRow: 5, verifyHumanPrompts: false,
      sessionAllowanceMinutes: 480, allowanceSweepSeconds: 60, allowanceRetentionDays: 30, continuationTtlMinutes: 1440,
      riskRules: [],
    })
  })

  it('treats the Session worktree as the write scope', async () => {
    const host = await boot()
    const agent = agentOf('s1')
    expect(host.service.classify(agent, 'write', { file_path: `${WORKTREE}/a` }, charter()).kind).toBe('class')
    expect(host.service.classify(agent, 'write', { file_path: '/elsewhere/a' }, charter()).kind).toBe('scope-violation')
  })

  it('uses configured merge/deploy patterns', async () => {
    const host = await boot({ mergeDeployPatterns: ['^ship it$'] })
    const agent = agentOf('s1')
    expect(host.service.classify(agent, 'bash', { command: 'ship it' }, charter())).toEqual({ kind: 'class', actionClass: 'merge-deploy' })
    expect(host.service.classify(agent, 'bash', { command: 'git push' }, charter())).toEqual({ kind: 'class', actionClass: 'write-domain' })
  })

  it('fails at load on an invalid pattern', () => {
    const ctx = new Context()
    const invalid: Autonomy.Config = {
      mergeDeployPatterns: ['('], fallbackApprovers: [], maxArgumentChars: 2000, maxApprovalArgumentChars: 100000, verifyHumanPrompts: true,
      sessionAllowanceMinutes: 480, allowanceSweepSeconds: 60, allowanceRetentionDays: 30, continuationTtlMinutes: 1440,
      riskRules: [], maxRefusalsInRow: 5,
    }
    expect(() => Autonomy.apply(ctx, invalid)).toThrow(AutonomyConfigInvalid)
    try { void Autonomy.apply(ctx, invalid) } catch (error) {
      expect(error).toMatchObject({ code: 'config-invalid', pattern: '(', name: 'AutonomyConfigInvalid' })
    }
  })

  it('fails at load when the resident plugin mounted no tool policy seat', () => {
    const ctx = new Context()
    expect(() => Autonomy.apply(ctx, Autonomy.Config({}))).toThrow(AutonomyPolicySeatMissing)
    expect(() => Autonomy.apply(ctx, Autonomy.Config({}))).toThrow(/requireToolPolicy: true/)
  })

  it('stays unloaded without the tool registry', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt, {})
    expect(ctx.get('autonomy')).toBeUndefined()
    await ctx.plugin(ToolRuntime)
  })
})
