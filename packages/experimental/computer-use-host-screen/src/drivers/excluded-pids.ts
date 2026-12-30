/**
 * Process ids excluded from the host screen through the `ORSUS_EXCLUDED_PIDS` environment variable.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/excluded-pids
 */

/**
 * Add the ids listed in the comma-separated `ORSUS_EXCLUDED_PIDS` variable; entries outside the
 * positive 32-bit process id range are ignored.
 * @param pids - set receiving the ids.
 */
export function addExcludedPidsFromEnvironment(pids: Set<number>): void {
  const fromEnv = process.env.ORSUS_EXCLUDED_PIDS
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    for (const part of fromEnv.split(',')) {
      const parsed = Number.parseInt(part.trim(), 10)
      if (Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 2 ** 31 - 1) {
        pids.add(parsed)
      }
    }
  }
}
