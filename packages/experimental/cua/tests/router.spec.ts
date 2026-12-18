/** L4 deterministic-first L0 -> L1 -> L2 escalation router and ctx.cuaRouter telemetry. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { DeterministicActionRouter, ensureCuaRouter } from '../src/router.ts'
import { assignStableShortIds, type CompressedUiNode } from '../src/tree-diff.ts'

function sampleTree(queryValue = ''): CompressedUiNode[] {
  return assignStableShortIds([
    { index: 0, depth: 0, role: 'window', name: 'App' },
    { index: 1, depth: 1, role: 'textbox', name: 'Query', value: queryValue, bounds: [20, 40, 200, 32] },
    { index: 2, depth: 1, role: 'button', name: 'Submit', actions: ['AXPress'], bounds: [240, 40, 90, 32] },
  ])
}

describe('DeterministicActionRouter', () => {
  it('bounds a stalled tree read, propagates cancellation, and never dispatches a visual action while waiting', async () => {
    const getTree = vi.fn(async () => new Promise<readonly CompressedUiNode[]>(() => {}))
    const groundAndExecute = vi.fn(async () => ({ handled: true as const, coords: [12, 20] as const }))
    const router = new DeterministicActionRouter({
      l1Adapter: { getTree, clickNode: vi.fn(), setValue: vi.fn() },
      l2Adapter: { groundAndExecute },
    })
    const outcome = await router.waitForNode(() => false, { timeoutMs: 10 })
    expect(outcome).toMatchObject({ ok: false, tier: 'L1', error: 'Timed out waiting for node after 10ms' })
    const controller = new AbortController()
    const waiting = router.waitForNode(() => false, { signal: controller.signal })
    controller.abort(new Error('View disconnected'))
    await expect(waiting).rejects.toThrow('View disconnected')
    expect(getTree).toHaveBeenCalledTimes(2)
    expect(groundAndExecute).not.toHaveBeenCalled()
  })

  it('skips the accessibility read for unverified protocol hits and never retries an uncertain input', async () => {
    const getTree = vi.fn(async () => sampleTree(''))
    const execute = vi.fn(async () => ({ handled: true as const }))
    const clickNode = vi.fn()
    const groundAndExecute = vi.fn()
    const router = new DeterministicActionRouter({
      l0Adapters: [{ name: 'protocol', canHandle: () => true, execute }],
      l1Adapter: { getTree, clickNode, setValue: vi.fn() },
      l2Adapter: { groundAndExecute },
    })
    expect((await router.execute({ kind: 'click', verify: false })).ok).toBe(true)
    expect(getTree).not.toHaveBeenCalled()
    execute.mockRejectedValueOnce(new Error('No acknowledgement'))
    await expect(router.execute({ kind: 'click', verify: false })).rejects.toThrow('No acknowledgement')
    expect(clickNode).not.toHaveBeenCalled()
    expect(groundAndExecute).not.toHaveBeenCalled()
  })

  it('resolves at L0 with 0 tokens first, escalates to L1 on L0 miss, and falls back to L2 SoM only when needed', async () => {
    let query = ''
    let ticks = 0
    const l0Exec = vi.fn(async (req: { readonly ariaRef?: string | undefined }) => {
      if (req.ariaRef === 'aria-submit') {
        query = 'submitted'
        return { handled: true as const, stateChanged: true }
      }
      return { handled: false as const, reason: 'No ARIA ref for target' }
    })
    const l1Click = vi.fn(async () => { query = 'clicked-l1' })
    const l1SetValue = vi.fn(async (_node: CompressedUiNode, val: string) => { query = val })
    const l2Ground = vi.fn(async () => ({ handled: true as const, coords: [512, 320] as const, markId: 2 }))

    const router = new DeterministicActionRouter({
      now: () => { ticks += 3; return ticks },
      l0Adapters: [{ name: 'cdp-aria', canHandle: req => req.ariaRef !== undefined, execute: l0Exec }],
      l1Adapter: {
        getTree: async () => sampleTree(query),
        clickNode: l1Click,
        setValue: l1SetValue,
      },
      l2Adapter: { groundAndExecute: l2Ground },
    })

    // 1. L0 hit (0 tokens, no L1/L2 calls).
    const l0Result = await router.execute({ kind: 'click', ariaRef: 'aria-submit', intent: 'Submit form' })
    expect(l0Result.ok).toBe(true)
    expect(l0Result.tier).toBe('L0')
    expect(l0Result.tokensEstimated).toBe(0)
    expect(l0Result.verified).toBe(true)
    expect(l0Result.stateChanged).toBe(true)
    expect(l1Click).not.toHaveBeenCalled()
    expect(l2Ground).not.toHaveBeenCalled()

    // 2. L1 hit via stable shortId after L0 declines.
    const tree = sampleTree(query)
    const inputNode = tree.find(node => node.name === 'Query')
    expect(inputNode).toBeDefined()
    const l1Result = await router.setValue(inputNode?.shortId ?? '', 'hello world')
    expect(l1Result.ok).toBe(true)
    expect(l1Result.tier).toBe('L1')
    expect(l1Result.attemptedTiers).toEqual(['L1'])
    expect(l1Result.verified).toBe(true)
    expect(l1Result.stateChanged).toBe(true)
    expect(l1SetValue).toHaveBeenCalledOnce()

    // 3. L2 SoM visual grounding fallback when target is unexposed in A11y (e.g. WebGL canvas).
    const l2Result = await router.execute({
      kind: 'click',
      intent: 'Click WebGL canvas node',
      shortId: 'btn_missing',
      fallbackCoords: [512, 320],
    })
    expect(l2Result.ok).toBe(true)
    expect(l2Result.tier).toBe('L2')
    expect(l2Result.attemptedTiers).toEqual(['L1', 'L2'])
    expect(l2Result.escalations.length).toBeGreaterThanOrEqual(1)
    expect(l2Result.somMarks?.length).toBeGreaterThanOrEqual(2)
    expect(l2Result.coords).toEqual([512, 320])
    expect(l2Ground).toHaveBeenCalledOnce()

    // Telemetry counters track exact tier ratios and average latency.
    expect(router.l0Hits).toBe(1)
    expect(router.l1Hits).toBe(1)
    expect(router.l2Fallbacks).toBe(1)
    expect(router.zeroTokenRatio).toBeCloseTo(1 / 3, 3)
    expect(router.avgLatencyMs).toBeGreaterThan(0)
    expect(router.telemetry()).toMatchObject({ l0Hits: 1, l1Hits: 1, l2Fallbacks: 1, totalActions: 3 })
  })

  it('polls waitForNode until a matching node appears and mounts cleanly onto ctx.cuaRouter', async () => {
    const ctx = new Context()
    try {
      let reads = 0
      const router = ensureCuaRouter(ctx, {
        sleep: async () => {},
        l1Adapter: {
          getTree: async () => {
            reads += 1
            return reads < 3 ? sampleTree('') : assignStableShortIds([
              { index: 0, depth: 0, role: 'window', name: 'App' },
              { index: 1, depth: 1, role: 'button', name: 'Done', bounds: [10, 10, 60, 24] },
            ])
          },
          clickNode: async () => {},
          setValue: async () => {},
        },
      })
      expect(ctx.cuaRouter).toBe(router)
      expect(ensureCuaRouter(ctx)).toBe(router)

      const waited = await router.waitForNode(node => node.name === 'Done', { timeoutMs: 500, pollIntervalMs: 10 })
      expect(waited.ok).toBe(true)
      expect(waited.tier).toBe('L1')
      expect(waited.matchedNode?.name).toBe('Done')
      expect(reads).toBe(3)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
