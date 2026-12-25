/** Deterministic hue of a person or agent name, shared by initials portraits and agent tiles. */

const OKLCH_HUES = [300, 250, 172, 25, 330, 85, 200, 280] as const

function hashSeed(seed: string): number {
  let h = 0
  for (const ch of seed) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return h
}

/**
 * Compute a deterministic OKLCH hue angle in degrees for a seed string.
 * @param seed - Display name or immutable id to hash.
 * @returns OKLCH hue angle.
 */
export function hueAngleOf(seed: string): number {
  return OKLCH_HUES[hashSeed(seed) % OKLCH_HUES.length] as number
}
