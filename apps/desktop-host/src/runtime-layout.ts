/** Physical Desktop runtime directory beside a production Orsus package tree. */
import { basename, dirname, join } from 'node:path'

/**
 * Locate the Desktop runtime directory that holds the primary-runtime payload and Node launchers.
 * A packaged tree inside `app.asar`, or its copy in `app.asar.unpacked`, uses `Contents/Resources/runtime`;
 * a prepared tree uses the `runtime` directory beside it.
 * @param runtimeDir - Prepared, ASAR-contained, or ASAR-unpacked production Orsus package tree.
 * @returns The Desktop runtime directory.
 */
export function desktopSupportDir(runtimeDir: string): string {
  const parent = dirname(runtimeDir)
  const packaged = basename(parent) === 'app.asar' || basename(parent) === 'app.asar.unpacked'
  return join(dirname(packaged ? parent : runtimeDir), 'runtime')
}
