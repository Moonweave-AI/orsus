/** Motion constants and reduced-motion utilities for the Memory workspace and Graph camera. */

/** Coordinated motion durations in milliseconds. */
export const MOTION = {
  hoverMs: 100,
  labelFadeMs: 130,
  dropdownMs: 140,
  viewSwitchMs: 170,
  inspectorMs: 190,
  scopeTransitionMs: 300,
  cameraFocusMs: 360,
} as const

/**
 * Check whether the host environment prefers reduced motion.
 * @returns true when the user enabled reduced motion.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Evaluate a cubic ease-out curve for smooth camera transitions.
 * @param t - normalized progress between 0 and 1.
 * @returns eased progress value.
 */
export function easeOutCubic(t: number): number {
  const k = Math.max(0, Math.min(1, t))
  return 1 - (1 - k) * (1 - k) * (1 - k)
}
