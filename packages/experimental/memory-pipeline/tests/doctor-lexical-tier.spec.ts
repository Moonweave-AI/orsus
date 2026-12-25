/** The default lexical tier is a healthy engine; a missing model route is not. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { OrsusLocalModelManager } from '@moonweaveai/orsus-experimental-memory-models'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import { createTestPipeline } from './helpers.ts'

describe('doctor report with the local lexical tier', () => {
  it.each([
    [true, 'ready', 'OK', 'Tier 0'],
    [false, 'degraded', 'MODEL_UNAVAILABLE', 'no model route'],
  ] as const)('with a model route %j reports %s', async (routed, status, code, detail) => {
    const storageDir = await mkdtemp(join(tmpdir(), 'orsus-doctor-'))
    onTestFinished(() => rm(storageDir, { recursive: true, force: true }))
    const { pipeline, models } = createTestPipeline()
    vi.spyOn(models, 'checkHealth').mockResolvedValue({ ready: routed, degraded: true, detail: 'no model route' })
    const ctx = new Context()
    const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, {
      pipeline, tenantId: 'doctor', localModelManager: new OrsusLocalModelManager({ storageDir }),
    })
    onTestFinished(() => fiber.dispose())
    await fiber
    const report = await ctx.memoryEngine?.runDoctor?.()
    expect(report).toMatchObject({ status, models: { code, degraded: !routed } })
    expect(report?.models.detail).toContain(detail)
  })
})
