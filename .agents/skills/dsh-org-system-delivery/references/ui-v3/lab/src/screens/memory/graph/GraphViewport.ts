/**
 * World <-> Screen Camera & Smooth Animation Viewport (`GraphViewport.ts`).
 * Decoupled from React state so panning, zooming, and fly-to run at pure 60fps.
 */
import { easeOutCubic, prefersReducedMotion } from '../design/motion.ts'
import type { CameraSnapshot } from '../state/graphStore.ts'

export const MIN_ZOOM = 0.06
export const MAX_ZOOM = 5.5

interface CameraAnim {
  readonly from: CameraSnapshot
  readonly to: CameraSnapshot
  readonly startMs: number
  readonly durationMs: number
}

export class GraphViewport {
  tx = 0
  ty = 0
  zoom = 1
  width = 800
  height = 600
  dpr = 1

  private anim: CameraAnim | null = null

  setSize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    this.dpr = Math.max(1, Math.min(3, dpr))
  }

  getSnapshot(): CameraSnapshot {
    return { tx: this.tx, ty: this.ty, zoom: this.zoom }
  }

  setSnapshot(snap: CameraSnapshot): void {
    this.anim = null
    this.tx = snap.tx
    this.ty = snap.ty
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, snap.zoom))
  }

  isAnimating(): boolean {
    return this.anim !== null
  }

  worldToScreenX(wx: number): number {
    return wx * this.zoom + this.tx
  }

  worldToScreenY(wy: number): number {
    return wy * this.zoom + this.ty
  }

  screenToWorldX(sx: number): number {
    return (sx - this.tx) / this.zoom
  }

  screenToWorldY(sy: number): number {
    return (sy - this.ty) / this.zoom
  }

  panBy(dx: number, dy: number): void {
    this.anim = null
    this.tx += dx
    this.ty += dy
  }

  zoomAt(screenX: number, screenY: number, factor: number): void {
    this.anim = null
    const nextZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * factor))
    const k = nextZ / this.zoom
    this.tx = screenX - (screenX - this.tx) * k
    this.ty = screenY - (screenY - this.ty) * k
    this.zoom = nextZ
  }

  animateTo(target: CameraSnapshot, durationMs: number): void {
    const clamped: CameraSnapshot = {
      tx: target.tx,
      ty: target.ty,
      zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, target.zoom)),
    }
    if (prefersReducedMotion() || durationMs <= 16) {
      this.setSnapshot(clamped)
      return
    }
    this.anim = {
      from: this.getSnapshot(),
      to: clamped,
      startMs: performance.now(),
      durationMs,
    }
  }

  /** Compute camera snapshot that neatly frames the given world bounds. */
  computeFit(
    bounds: { minX: number; minY: number; maxX: number; maxY: number },
    padding = 72,
    maxZoom = 1.45,
  ): CameraSnapshot {
    const bw = Math.max(120, bounds.maxX - bounds.minX)
    const bh = Math.max(120, bounds.maxY - bounds.minY)
    const usableW = Math.max(120, this.width - padding * 2)
    const usableH = Math.max(120, this.height - padding * 2)
    const zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, usableW / bw, usableH / bh))
    const cx = (bounds.minX + bounds.maxX) * 0.5
    const cy = (bounds.minY + bounds.maxY) * 0.5
    return {
      zoom,
      tx: this.width * 0.5 - cx * zoom,
      ty: this.height * 0.5 - cy * zoom,
    }
  }

  /** Compute camera snapshot centering a specific world point at a readable zoom. */
  computeFocusPoint(wx: number, wy: number, targetZoom?: number): CameraSnapshot {
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom ?? Math.max(this.zoom, 1.35)))
    return {
      zoom: z,
      tx: this.width * 0.5 - wx * z,
      ty: this.height * 0.5 - wy * z,
    }
  }

  /** Step active camera transition. Returns true while animating. */
  step(nowMs: number): boolean {
    if (!this.anim) return false
    const elapsed = nowMs - this.anim.startMs
    const t = Math.min(1, elapsed / this.anim.durationMs)
    const e = easeOutCubic(t)
    this.tx = this.anim.from.tx + (this.anim.to.tx - this.anim.from.tx) * e
    this.ty = this.anim.from.ty + (this.anim.to.ty - this.anim.from.ty) * e
    this.zoom = this.anim.from.zoom + (this.anim.to.zoom - this.anim.from.zoom) * e
    if (t >= 1) {
      this.anim = null
      return false
    }
    return true
  }
}
