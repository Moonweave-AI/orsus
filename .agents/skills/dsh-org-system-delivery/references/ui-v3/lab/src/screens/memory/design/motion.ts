/** Motion constants and prefers-reduced-motion helpers (Section 08.5). */

export const MOTION = {
  hoverMs: 100,
  labelFadeMs: 130,
  dropdownMs: 140,
  viewSwitchMs: 170,
  inspectorMs: 190,
  scopeTransitionMs: 300,
  cameraFocusMs: 360,
} as const

/** Check if the user has requested reduced motion. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Smooth cubic ease-out for camera transitions. */
export function easeOutCubic(t: number): number {
  const k = Math.max(0, Math.min(1, t))
  return 1 - (1 - k) * (1 - k) * (1 - k)
}
