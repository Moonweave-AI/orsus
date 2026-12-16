import { describe, expect, it, vi } from 'vitest'
import { runScreenOverlayFrameDiagnostic } from './screen-overlay-frame.perf.ts'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  screen: {},
}))

describe('ScreenOverlayCanvasRenderer 60 fps frame-time budget', () => {
  it('stays within the <= 2 ms/frame render budget across 120 frames with cursor, label, 10 teach marks, ripples, and edge glow', () => {
    const result = runScreenOverlayFrameDiagnostic(120, 2)

    expect(result.frames).toBe(120)
    expect(result.drawOperationsTotal).toBeGreaterThan(120 * 20)
    // Edge glow linear gradients are cached after warmup: zero steady-state reallocations.
    expect(result.gradientAllocations).toBe(0)
    expect(result.medianMs).toBeLessThanOrEqual(2)
    expect(result.p95Ms).toBeLessThanOrEqual(2)
    expect(result.maxMs).toBeLessThanOrEqual(2)
  })
})
