/**
 * Verifies the installed baseline task definitions before the probation composition uses them.
 * @module @moonweaveai/dsh-experimental-workforce/probation-baseline
 */

import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EVALUATION_ROLE_CLASSES } from './assembly-types.ts'
import { ProbationError } from './probation-errors.ts'

const BASELINE_V1_DIGEST = 'd2b6f197724ca95762b960276b1067ee98092eb3bce2b98c0d5033e699f4683b'

/**
 * Read the approved v1 task bytes. The package layout keeps the catalog beside both `src` and `lib`.
 * @param root - catalog directory, including its trailing slash.
 * @returns trusted task files by role-relative path.
 * @throws ProbationError when a task is missing, added, modified, or fails to read.
 */
export async function readBaselineProbationFiles(
  root = new URL('../role-eval/v1/', import.meta.url),
): Promise<Readonly<Record<string, string>>> {
  try {
    const catalogPath = fileURLToPath(root)
    const paths = (await Promise.all(EVALUATION_ROLE_CLASSES.map(async (role) => {
      const directory = join(catalogPath, role)
      const entries = await readdir(directory, { withFileTypes: true })
      return entries.filter(entry => entry.isFile() && entry.name.endsWith('.yml')).map(entry => `${role}/${entry.name}`)
    }))).flat().sort()
    const files = await Promise.all(paths.map(async path => ({ path, bytes: await readFile(join(catalogPath, path)) })))
    const manifest = files.map(({ path, bytes }) => [path, createHash('sha256').update(bytes).digest('hex')])
    const digest = createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
    if (digest !== BASELINE_V1_DIGEST) throw new Error('v1 catalog SHA-256 mismatch')
    return Object.fromEntries(files.map(({ path, bytes }) => [path, bytes.toString('utf8')]))
  } catch (cause) {
    throw new ProbationError('invalid-task', 'Cannot verify the v1 probation tasks. Reinstall the workforce package.', { cause })
  }
}
