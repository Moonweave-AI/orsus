/** Time limits of the checks a build runs on its own output. */

/**
 * Lengthen a time limit on a machine that runs the target's programs under emulation.
 * @param milliseconds - Limit on a machine with the target's own processor.
 * @param environment - Environment whose `ORSUS_BUILD_TIME_SCALE` holds a whole factor from 1 to 20; absent means 1.
 * @returns The limit multiplied by that factor.
 */
export function buildTimeLimit(milliseconds: number, environment: NodeJS.ProcessEnv = process.env): number {
  const scale = Number(environment.ORSUS_BUILD_TIME_SCALE ?? '1')
  if (!Number.isSafeInteger(scale) || scale < 1 || scale > 20) throw new Error('ORSUS_BUILD_TIME_SCALE must be a whole number from 1 to 20')
  return milliseconds * scale
}
