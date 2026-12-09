/** World-to-screen camera transform and eased viewport animation controller. */

import { easeOutCubic, prefersReducedMotion } from '../design/motion.ts'
import type { CameraSnapshot } from '../state/model.ts'

/** Minimum supported graph zoom scale. */
export const MIN_ZOOM = 0.06

/** Maximum supported graph zoom scale. */
export const MAX_ZOOM = 5.5

interface CameraAnim {
  readonly from: CameraSnapshot
  readonly to: CameraSnapshot
  readonly startMs: number
  readonly durationMs: number
}

/** Imperative camera viewport decoupled from React renders. */
export class GraphViewport {
  /** Horizontal camera translation in CSS pixels. */
  tx = 0
  /** Vertical camera translation in CSS pixels. */
  ty = 0
  /** Active camera zoom multiplier. */
  zoom = 1
  /** Viewport width in CSS pixels. */
  width = 800
  /** Viewport height in CSS pixels. */
  height = 600
  /** Clamped device pixel ratio. */
  dpr = 1

  private anim: CameraAnim | null = null

  /**
   * Update viewport dimensions and pixel density.
   * @param width - CSS width in pixels.
   * @param height - CSS height in pixels.
   * @param dpr - clamped device pixel ratio.
   */
  setSize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    this.dpr = Math.max(1, Math.min(3, dpr))
  }

  /**
   * Read the current camera translation and zoom snapshot.
   * @returns camera snapshot.
   */
  getSnapshot(): CameraSnapshot {
    return { tx: this.tx, ty: this.ty, zoom: this.zoom }
  }

  /**
   * Jump immediately to a camera snapshot, cancelling any running transition.
   * @param snap - target camera snapshot.
   */
  setSnapshot(snap: CameraSnapshot): void {
    this.anim = null
    this.tx = snap.tx
    this.ty = snap.ty
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, snap.zoom))
  }

  /**
   * Project world X to screen X in CSS pixels.
   * @param wx - world x coordinate.
   * @returns screen x coordinate.
   */
  worldToScreenX(wx: number): number {
    return wx * this.zoom + this.tx
  }

  /**
   * Project world Y to screen Y in CSS pixels.
   * @param wy - world y coordinate.
   * @returns screen y coordinate.
   */
  worldToScreenY(wy: number): number {
    return wy * this.zoom + this.ty
  }

  /**
   * Unproject screen X to world X.
   * @param sx - screen x coordinate.
   * @returns world x coordinate.
   */
  screenToWorldX(sx: number): number {
    return (sx - this.tx) / this.zoom
  }

  /**
   * Unproject screen Y to world Y.
   * @param sy - screen y coordinate.
   * @returns world y coordinate.
   */
  screenToWorldY(sy: number): number {
    return (sy - this.ty) / this.zoom
  }

  /**
   * Zoom smoothly around a fixed screen focal point.
   * @param screenX - focal screen x.
   * @param screenY - focal screen y.
   * @param factor - multiplicative zoom delta.
   */
  zoomAt(screenX: number, screenY: number, factor: number): void {
    this.anim = null
    const nextZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * factor))
    const k = nextZ / this.zoom
    this.tx = screenX - (screenX - this.tx) * k
    this.ty = screenY - (screenY - this.ty) * k
    this.zoom = nextZ
  }

  /**
   * Animate the camera smoothly toward a target snapshot (instant when reduced motion is preferred).
   * @param target - destination camera snapshot.
   * @param durationMs - animation duration in milliseconds.
   */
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

  /**
   * Compute a camera snapshot that frames the provided world bounds cleanly inside the viewport.
   * @param bounds - world bounding box.
   * @param padding - screen margin around the framed bounds.
   * @param maxZoom - ceiling zoom scale.
   * @returns framing camera snapshot.
   */
  computeFit(
    bounds: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number },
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

  /**
   * Compute a camera snapshot centered on a specific world coordinate.
   * @param wx - target world x.
   * @param wy - target world y.
   * @param targetZoom - optional explicit zoom scale.
   * @returns focusing camera snapshot.
   */
  computeFocusPoint(wx: number, wy: number, targetZoom?: number): CameraSnapshot {
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom ?? Math.max(this.zoom, 1.35)))
    return {
      zoom: z,
      tx: this.width * 0.5 - wx * z,
      ty: this.height * 0.5 - wy * z,
    }
  }

  /**
   * Step an active camera transition for the current frame timestamp.
   * @param nowMs - RAF timestamp in milliseconds.
   * @returns true while the animation is still running.
   */
  step(nowMs: number): boolean {
    if (this.anim === null) return false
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
