/**
 * Deterministic 120-frame render-budget diagnostic for the single-canvas screen overlay renderer.
 * Exercises cursor glide, click ripples, dark-outlined action label, target bounds, 10 numbered
 * `cua.annotate` teach marks with leader arrows and callout pills, and pulsing edge glow at 60 fps.
 */

import { performance } from 'node:perf_hooks'
import type { ScreenMark } from '../src/host-protocol.ts'
import type { ScreenOverlayUpdatePayload } from '../src/screen-ipc.ts'
import {
  ScreenOverlayCanvasRenderer,
  type ScreenOverlayAnimationHost,
  type ScreenOverlayCanvas2DContext,
  type ScreenOverlayCanvasGradientLike,
} from '../src/screen-overlay-window.ts'

/** Summary statistics from one 120-frame overlay render diagnostic run. */
export interface OverlayFrameDiagnosticResult {
  readonly frames: number
  readonly budgetMs: number
  readonly minMs: number
  readonly medianMs: number
  readonly p95Ms: number
  readonly maxMs: number
  readonly meanMs: number
  readonly drawOperationsTotal: number
  readonly gradientAllocations: number
}

/**
 * Create a lightweight deterministic 2D canvas context counting draw calls and gradient allocations.
 * @returns Instrumentable 2D canvas context and operation counters.
 */
export function createDiagnosticCanvasContext(): {
  readonly ctx: ScreenOverlayCanvas2DContext
  readonly counts: { drawOps: number; gradients: number }
} {
  const counts = { drawOps: 0, gradients: 0 }
  const noopGradient: ScreenOverlayCanvasGradientLike = {
    addColorStop: () => {},
  }
  const ctx: ScreenOverlayCanvas2DContext = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    globalAlpha: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    clearRect: () => { counts.drawOps += 1 },
    save: () => {},
    restore: () => {},
    setTransform: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => {},
    fill: () => { counts.drawOps += 1 },
    stroke: () => { counts.drawOps += 1 },
    fillRect: () => { counts.drawOps += 1 },
    strokeRect: () => { counts.drawOps += 1 },
    fillText: () => { counts.drawOps += 1 },
    measureText: (text: string) => ({ width: text.length * 7.2 }),
    createLinearGradient: () => {
      counts.gradients += 1
      return noopGradient
    },
  }
  return { ctx, counts }
}

/**
 * Build 10 realistic `cua.annotate` teach marks distributed across a 1920x1080 display.
 * @returns Ordered list of 10 numbered teach marks.
 */
export function buildBenchmarkTeachMarks(): readonly ScreenMark[] {
  const labels = [
    'File menu',
    'Export To',
    'PDF…',
    'Image Quality: Best',
    'Include presenter notes',
    'Next…',
    'Save As filename',
    'Documents folder',
    'Export button',
    'Confirm overwrite',
  ]
  return labels.map((label, index) => ({
    n: index + 1,
    x: 110 + (index % 5) * 340,
    y: 120 + Math.floor(index / 5) * 380,
    width: 196,
    height: 44,
    label,
  }))
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))
  return sorted[idx]!
}

/**
 * Execute the deterministic 120-frame overlay render budget diagnostic (`<= 2 ms`/frame at 60 fps).
 * @param frames - Number of measured frames (defaults to `120`).
 * @param budgetMs - Target per-frame render ceiling in milliseconds (defaults to `2`).
 * @returns Measured frame-time distribution and cache/operation telemetry.
 */
export function runScreenOverlayFrameDiagnostic(
  frames = 120,
  budgetMs = 2,
): OverlayFrameDiagnosticResult {
  const { ctx, counts } = createDiagnosticCanvasContext()
  const marks = buildBenchmarkTeachMarks()
  let virtualNow = 0
  let nextHandle = 1
  const pending = new Map<number, (ts: number) => void>()

  const host: ScreenOverlayAnimationHost = {
    requestAnimationFrame: (callback) => {
      const id = nextHandle++
      pending.set(id, callback)
      return id
    },
    cancelAnimationFrame: (handle) => {
      pending.delete(handle)
    },
    now: () => virtualNow,
    reducedMotion: () => false,
    viewport: () => ({ width: 1920, height: 1080, scaleFactor: 2 }),
    hidden: () => false,
  }

  const renderer = new ScreenOverlayCanvasRenderer(ctx, host)
  const stepMs = 1000 / 60

  const makePayload = (frameIndex: number): ScreenOverlayUpdatePayload => {
    const angle = (frameIndex / 30) * Math.PI
    const point = {
      x: 960 + Math.cos(angle) * 420,
      y: 540 + Math.sin(angle) * 260,
    }
    return {
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'working', step: { label: 'Exporting Q4 deck as PDF' } },
      activity: {
        displayId: 1,
        kind: frameIndex % 15 === 0 ? 'click' : 'move',
        point,
        bounds: { x: point.x - 48, y: point.y - 20, width: 96, height: 40 },
        label: 'Export To › PDF…',
        marks,
      },
    }
  }

  // Warmup pass to stabilize V8 JIT before measuring the 120-frame window.
  for (let i = 0; i < 12; i += 1) {
    virtualNow = i * stepMs
    renderer.applyUpdate(makePayload(i))
    pending.clear()
    renderer.renderFrame(virtualNow)
  }

  counts.drawOps = 0
  counts.gradients = 0
  const durations: number[] = []

  for (let frame = 0; frame < frames; frame += 1) {
    virtualNow = (frame + 12) * stepMs
    // Update target cursor every 10 frames so cubic glide and click ripples stay active across all 120 frames.
    if (frame % 10 === 0) {
      renderer.applyUpdate(makePayload(frame + 12))
    }
    pending.clear()
    const t0 = performance.now()
    renderer.renderFrame(virtualNow)
    const elapsedMs = performance.now() - t0
    durations.push(elapsedMs)
  }

  renderer.dispose()

  const sorted = [...durations].sort((a, b) => a - b)
  const total = durations.reduce((sum, value) => sum + value, 0)
  return {
    frames,
    budgetMs,
    minMs: sorted[0] ?? 0,
    medianMs: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted[sorted.length - 1] ?? 0,
    meanMs: frames > 0 ? total / frames : 0,
    drawOperationsTotal: counts.drawOps,
    gradientAllocations: counts.gradients,
  }
}
