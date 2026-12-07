import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import * as evidencePlugin from '@moonweaveai/cantilune-experimental-evidence'
import { afterEach, describe, expect, it } from 'vitest'
import * as verifyPlugin from '../src/index.ts'
import { Config, resolveSettings, type SettingsInput } from '../src/index.ts'
import { createParentAgent } from './support/parent-agent.ts'
import { callOptions, rejectedCode } from './support/harness.ts'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

async function bootModule(config: verifyPlugin.ConfigInput = {}): Promise<Context> {
  context = new Context()
  await mountMemoryStorageDomain(context)
  await context.plugin(evidencePlugin, evidencePlugin.Config({}))
  await context.plugin(verifyPlugin, Config(config))
  return context
}

describe('verify plugin', () => {
  it('mounts from the module and fails a verifier whose service is not mounted', async () => {
    const ctx = await bootModule()
    expect(verifyPlugin.name).toBe('verify')
    expect(verifyPlugin.inject).toEqual(['evidence'])
    expect(ctx.verifiers.kinds()).toHaveLength(7)
    expect(await rejectedCode(ctx.verifiers.verify('executable', { argv: ['true'] }, callOptions()))).toBe('VERIFY_SERVICE_UNAVAILABLE')
    expect(await rejectedCode(ctx.verifiers.verify('latex-compile-log', { log: { path: 'main.log' } }, callOptions()))).toBe('VERIFY_SERVICE_UNAVAILABLE')
    expect(ctx.evidence.listClaims()).toEqual([])
  })

  it('fails a model verifier whose subagent service is not mounted', async () => {
    const ctx = await bootModule({ rubricProvider: 'p', rubricModel: 'm' })
    const parent = await createParentAgent()
    const artifact = { subject: 's', passScore: 0.5, criteria: [{ id: 'c', description: 'd', anchors: [{ score: 0, example: 'a' }, { score: 1, example: 'b' }] }] }
    expect(await rejectedCode(ctx.verifiers.verify('rubric', artifact, callOptions({ parent: parent.agent })))).toBe('VERIFY_SERVICE_UNAVAILABLE')
    await parent.dispose()
  })

  it('refuses a tool command without its program', () => {
    const input: SettingsInput = {
      maxFileBytes: 1,
      processTimeoutMs: 1,
      processGraceMs: 1,
      maxOutputBytes: 1,
      maxExcerptChars: 1,
      maxFindings: 2,
      maxDataRows: 1,
      leanCommand: ['lean'],
      z3Command: ['z3'],
      pythonCommand: ['python3'],
      subagentProvider: 'spawn',
      rubricProvider: '',
      rubricModel: '',
      crossModelProvider: '',
      crossModelModel: '',
      overfullBoundPt: 1,
      headlineEnvironments: [],
      tableEnvironments: [],
      exemptLiterals: [],
      allowUnverifiedMacros: false,
    }
    expect(() => resolveSettings({ ...input, leanCommand: [] })).toThrow(/leanCommand must start with a program/)
    expect(() => resolveSettings({ ...input, z3Command: [''] })).toThrow(/z3Command must start with a program/)
    expect(resolveSettings(input).pythonCommand).toEqual(['python3'])
  })

  it('applies the documented defaults', () => {
    expect(Config({})).toMatchObject({
      maxFileBytes: 8_388_608,
      processTimeoutMs: 600_000,
      leanCommand: ['lake', 'env', 'lean', '--stdin'],
      z3Command: ['z3', '-in'],
      pythonCommand: ['python3'],
      subagentProvider: 'spawn',
      rubricProvider: '',
      crossModelModel: '',
      overfullBoundPt: 5,
      headlineEnvironments: ['abstract'],
      allowUnverifiedMacros: false,
    })
  })

  it('withdraws ctx.verifiers when the context is disposed', async () => {
    const ctx = await bootModule()
    const verifiers = ctx.verifiers
    await ctx.fiber.dispose()
    context = undefined
    expect(await rejectedCode(verifiers.verify('executable', { argv: ['true'] }, callOptions()))).toBe('VERIFY_CLOSED')
  })

  it('refuses an unknown key before anything registers', async () => {
    context = new Context()
    await mountMemoryStorageDomain(context)
    await context.plugin(evidencePlugin, evidencePlugin.Config({}))
    await expect(context.plugin(verifyPlugin, Object.assign(Config({}), { surprise: 1 }))).rejects.toThrow(/unknown config key "surprise"/)
    expect(context.get('verifiers')).toBeUndefined()
  })

  it.each([
    ['a provider without a model', { rubricProvider: 'p' }, /rubricProvider and rubricModel must be set together/],
    ['a model without a provider', { crossModelModel: 'm' }, /crossModelProvider and crossModelModel must be set together/],
  ])('refuses %s at load', async (_name, config, message) => {
    context = new Context()
    await mountMemoryStorageDomain(context)
    await context.plugin(evidencePlugin, evidencePlugin.Config({}))
    await expect(context.plugin(verifyPlugin, Config(config))).rejects.toThrow(message)
  })

  it('refuses invalid limits through the schema', () => {
    expect(() => Config({ maxFindings: 1 })).toThrow()
    expect(() => Config({ leanCommand: [] })).toThrow()
    expect(() => Config({ maxFileBytes: 0 })).toThrow()
  })
})
