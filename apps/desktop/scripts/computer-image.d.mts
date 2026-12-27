/** Name of the pin file, in the release and in the Desktop runtime. */
export const PIN_FILE: string
/** Engine platforms every release ships an image for. */
export const PLATFORMS: readonly string[]
/**
 * @param version - release version without `v`.
 * @param platform - engine platform.
 * @returns release asset name of that platform's image.
 */
export function archiveName(version: string, platform: string): string
/**
 * Write the pin of the archives in a directory.
 * @param options - release facts.
 * @returns the written pin.
 */
export function writePin(options: { version: string; tag: string; repository: string; directory: string }): Promise<object>
/**
 * Release gate: the pin names both platforms of this version and matches the files beside it.
 * @param options - release facts.
 */
export function verifyRelease(options: { version: string; directory: string }): Promise<void>
/**
 * Put the release's pin into a Desktop runtime.
 * @param runtime - prepared Desktop runtime.
 * @param arch - target CPU.
 * @param env - packaging environment.
 */
export function stageComputerImage(runtime: string, arch: string, env?: NodeJS.ProcessEnv): Promise<void>
