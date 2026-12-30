/**
 * Working-directory resolution shared by the model-facing shell tools.
 * @module
 */

import { isAbsolute, posix } from 'node:path'

/**
 * Resolve a relative per-call override against the Session's current directory.
 * @param modelWorkdir - `workdir` argument of the tool call, when given.
 * @param sessionCwd - current directory of the Session, when known.
 * @param joinWindows - combines the Session directory with a relative override when the target platform is win32.
 * @param targetPlatform - platform the command runs on.
 * @returns the Session directory when there is no override, otherwise the override, combined with the Session directory if it is relative.
 */
export function resolveSessionWorkdir(
  modelWorkdir: string | undefined,
  sessionCwd: string | undefined,
  joinWindows: (sessionCwd: string, modelWorkdir: string) => string,
  targetPlatform: NodeJS.Platform = process.platform,
): string | undefined {
  if (modelWorkdir === undefined) return sessionCwd
  if (targetPlatform !== 'win32') {
    if (sessionCwd !== undefined && !posix.isAbsolute(modelWorkdir)) {
      return posix.resolve(sessionCwd, modelWorkdir)
    }
    return modelWorkdir
  }
  if (sessionCwd !== undefined && !isAbsolute(modelWorkdir)) {
    return joinWindows(sessionCwd, modelWorkdir)
  }
  return modelWorkdir
}
