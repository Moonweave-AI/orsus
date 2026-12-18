/** L5 trajectory recording, deterministic verify_and_retry compilation, zero-token replay, and ctx.skills registration. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ensureCuaRouter, type ActionTier } from '../src/router.ts'
import {
  CuaTraceRecorder,
  compileTraceToSkill,
  registerCompiledSkill,
  replayCompiledSkill,
} from '../src/skill-compiler.ts'
import { assignStableShortIds, computeTreeStateHash } from '../src/tree-diff.ts'

describe('L5 CuaTraceRecorder & deterministic skill compiler', () => {
  it('records verified trajectories, compiles verify_and_retry skills, replays at 0 tokens, and retries across tiers on drift', async () => {
    const recorder = new CuaTraceRecorder()
    const traceId = recorder.startTrace({
      name: 'Search Orsus Docs',
      description: 'Type a search query and open the results view.',
      targetUrl: 'https://docs.orsus.dev',
    })

    const initialNodes = assignStableShortIds([
      { index: 0, depth: 0, role: 'textbox', name: 'Search', value: '' },
      { index: 1, depth: 0, role: 'button', name: 'Go' },
    ])
    const typedNodes = assignStableShortIds([
      { index: 0, depth: 0, role: 'textbox', name: 'Search', value: 'cua' },
      { index: 1, depth: 0, role: 'button', name: 'Go' },
    ])
    const resultsNodes = assignStableShortIds([
      { index: 0, depth: 0, role: 'text', name: 'Search Results' },
    ])

    const searchId = initialNodes[0]?.shortId ?? 'inp_0000'
    const goId = initialNodes[1]?.shortId ?? 'btn_0000'

    recorder.recordStep(traceId, {
      preStateHash: computeTreeStateHash(initialNodes),
      postStateHash: computeTreeStateHash(typedNodes),
      intent: 'Enter search query',
      action: 'setValue',
      tier: 'L0',
      semanticAnchor: { shortId: searchId, role: 'input', name: 'Search', ariaRef: 'aria-search' },
      inputValue: 'cua',
      parameterName: 'query',
      postAssertion: { requireStateChange: true },
      latencyMs: 3,
      verified: true,
    })
    recorder.recordStep(traceId, {
      preStateHash: computeTreeStateHash(typedNodes),
      postStateHash: computeTreeStateHash(resultsNodes),
      intent: 'Click Go button',
      action: 'click',
      tier: 'L0',
      semanticAnchor: { shortId: goId, role: 'button', name: 'Go', ariaRef: 'aria-go' },
      fallbackCoords: [320, 80],
      postAssertion: { expectedNodeName: 'Search Results', expectedUrlPattern: '/search' },
      latencyMs: 4,
      verified: true,
    })

    const trace = recorder.finishTrace(traceId)
    const skill = compileTraceToSkill(trace, { maxRetries: 2 })
    expect(skill.name).toBe('search-orsus-docs')
    expect(skill.parameters).toEqual([
      { name: 'query', description: 'Enter search query', defaultValue: 'cua', required: false },
    ])
    expect(skill.sourceCode).toContain('verify_and_retry')
    expect(skill.skillMarkdown).toContain('# search-orsus-docs')

    // Simulate state drift on step 1: L0 attempt leaves page unchanged, retry escalates to L1 and succeeds!
    const dispatched: Array<{ readonly step: number; readonly tier: ActionTier; readonly value?: string | undefined }> = []
    let currentNodes = initialNodes
    let currentUrl = 'https://docs.orsus.dev'
    let goAttempts = 0

    const replay = await replayCompiledSkill(skill, {
      executeStep: async (step, tier, value) => {
        dispatched.push({ step: step.index, tier, value })
        if (step.index === 0) {
          currentNodes = assignStableShortIds([
            { index: 0, depth: 0, role: 'textbox', name: 'Search', value: value ?? '' },
            { index: 1, depth: 0, role: 'button', name: 'Go' },
          ])
        } else {
          goAttempts += 1
          if (goAttempts >= 2) {
            currentNodes = resultsNodes
            currentUrl = 'https://docs.orsus.dev/search?q=playwright'
          }
        }
      },
      observeState: async () => ({
        nodes: currentNodes,
        stateHash: computeTreeStateHash(currentNodes),
        url: currentUrl,
      }),
    }, { query: 'playwright' })

    expect(replay.ok).toBe(true)
    expect(replay.tokensUsed).toBe(0)
    expect(replay.stepsExecuted).toBe(2)
    expect(replay.retries).toBe(1)
    expect(replay.tiersUsed).toEqual(['L0', 'L1'])
    expect(dispatched).toEqual([
      { step: 0, tier: 'L0', value: 'playwright' },
      { step: 1, tier: 'L0', value: undefined },
      { step: 1, tier: 'L1', value: undefined },
    ])
  })

  it('does not repeat input after an unknown driver outcome or a failed post-action observation', async () => {
    const recorder = new CuaTraceRecorder()
    const id = recorder.startTrace({ name: 'open-dashboard', description: 'Open dashboard' })
    recorder.recordStep(id, {
      preStateHash: 'before', postStateHash: 'after', intent: 'Open dashboard', action: 'click', tier: 'L1',
      semanticAnchor: { role: 'button', name: 'Dashboard' }, postAssertion: { requireStateChange: true },
      latencyMs: 1, verified: true,
    })
    const skill = compileTraceToSkill(recorder.finishTrace(id))
    for (const failAfterDispatch of [false, true]) {
      let attempts = 0
      const result = await replayCompiledSkill(skill, {
        executeStep: async () => {
          attempts += 1
          if (!failAfterDispatch) throw new Error('Timed out')
        },
        observeState: async () => {
          if (attempts > 0) throw new Error('Observation failed')
          return { stateHash: 'before', nodes: [] }
        },
      })
      expect(result).toMatchObject({ ok: false, retries: 0 })
      expect(attempts).toBe(1)
    }
  })

  it('registers compiled skills into ctx.skills, updates ctx.cuaRouter count, and persists atomically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cua-skill-'))
    const ctx = new Context()
    try {
      const router = ensureCuaRouter(ctx)
      const registered: Array<{ readonly name: string; readonly provider: string }> = []
      const unregister = vi.fn()
      ctx.provide('skills' as never, {
        register: (entry: { readonly name: string; readonly provider: string }) => {
          registered.push(entry)
          return unregister
        },
      } as never)

      const recorder = new CuaTraceRecorder()
      const id = recorder.startTrace({ name: 'Open Dashboard', description: 'Opens main dashboard.' })
      recorder.recordStep(id, {
        preStateHash: 'aaa',
        postStateHash: 'bbb',
        intent: 'Click Dashboard',
        action: 'click',
        tier: 'L1',
        semanticAnchor: { shortId: 'btn_1234', role: 'button', name: 'Dashboard' },
        postAssertion: { requireStateChange: true },
        latencyMs: 12,
        verified: true,
      })
      const skill = compileTraceToSkill(recorder.finishTrace(id))
      const saved = await registerCompiledSkill(ctx, skill, { persistDir: dir })

      expect(saved.registeredInCatalog).toBe(true)
      expect(registered).toHaveLength(1)
      expect(registered[0]).toMatchObject({ name: 'open-dashboard', provider: 'cua-skill-compiler' })
      expect(router.compiledSkillsCount).toBe(1)
      expect(saved.persistedSkillPath).toBeDefined()
      expect(saved.persistedSourcePath).toBeDefined()
      expect(await readFile(saved.persistedSkillPath ?? '', 'utf8')).toContain('# open-dashboard')
      expect(await readFile(saved.persistedSourcePath ?? '', 'utf8')).toContain('verify_and_retry')

      saved.dispose()
      expect(unregister).toHaveBeenCalledOnce()
    } finally {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
