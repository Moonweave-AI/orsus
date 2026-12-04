/**
 * Gate of the real-API suites. They spend money, so they run only when `CANTILUNE_MEDIA_CLOUD_E2E=1` is set
 * and the provider's key is present in the environment.
 * @module
 */

/** Environment variable that opts in to the paid suites. */
export const OPT_IN = 'CANTILUNE_MEDIA_CLOUD_E2E'

/**
 * Decide whether a real-API suite runs.
 * @param keyVariable - environment variable holding the provider key.
 * @returns true only with the explicit opt-in and a non-empty key.
 */
export function e2eEnabled(keyVariable: string): boolean {
  return process.env[OPT_IN] === '1' && (process.env[keyVariable] ?? '') !== ''
}

/**
 * Credential lookup that reads a key from the process environment, for real-API suites only.
 * @param ref - credential reference name.
 * @returns the value of the variable of that name.
 */
export function envCredentials(ref: string): Promise<string | undefined> {
  return Promise.resolve(process.env[ref])
}
