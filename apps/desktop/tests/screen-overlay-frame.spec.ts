import { describe, expect, it, vi } from 'vitest'
import { runScreenOverlayFrameDiagnostic } from './screen-overlay-frame.perf.ts'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  screen: {},
}))

describe('ScreenOverlayCanvasRenderer 60 fps frame-time budget', () => {
  it('stays within the <= 2 ms/frame render budget across 120 frames with cursor, label, 10 teach marks, ripples, and edge glow', () => {
    // A busy machine can delay single frames of a run; a slower renderer delays every run.
    const runs = [1, 2, 3].map(() => runScreenOverlayFrameDiagnostic(120, 2))
    const result = runs.reduce((best, run) => run.maxMs < best.maxMs ? run : best)

    expect(result.frames).toBe(120)
    expect(result.drawOperationsTotal).toBeGreaterThan(120 * 20)
    // Edge glow linear gradients are cached after warmup: zero steady-state reallocations.
    expect(result.gradientAllocations).toBe(0)
    expect(result.medianMs).toBeLessThanOrEqual(2)
    expect(result.p95Ms).toBeLessThanOrEqual(2)
    expect(result.maxMs).toBeLessThanOrEqual(2)
  })
})
