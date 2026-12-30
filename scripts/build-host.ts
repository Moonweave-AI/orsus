/** Which release targets the build machine can start. */

/** Platform and processor of the running Node. */
interface BuildHost {
  readonly platform: NodeJS.Platform
  readonly arch: string
}

/**
 * Tell whether this machine starts programs of a target, so that a build can install and check them.
 * An Apple Silicon Mac starts Intel programs through Rosetta.
 * @param platform - Platform of the target.
 * @param arch - Processor architecture of the target.
 * @param host - Build machine; the running Node when absent.
 * @returns False for a target whose programs need another machine.
 */
export function startsOnBuildHost(platform: string, arch: string, host: BuildHost = process): boolean {
  if (platform !== host.platform) return false
  return arch === host.arch || (platform === 'darwin' && host.arch === 'arm64' && arch === 'x64')
}
