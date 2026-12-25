/**
 * Recursive source listing shared by repository verification scripts.
 * @module scripts/walk-files
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * List the files below a directory whose names pass `accept`.
 * @param dir - directory to walk; a missing directory yields no files.
 * @param accept - decides by file name whether a file is listed.
 * @returns file paths in directory read order.
 */
export function walkFiles(dir: string, accept: (name: string) => boolean): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walkFiles(full, accept))
    else if (accept(entry)) out.push(full)
  }
  return out
}

/**
 * Whether a file name is TypeScript source rather than a declaration file.
 * @param name - file name.
 * @returns `true` for `.ts` files that do not end in `.d.ts`.
 */
export function isTypeScriptSource(name: string): boolean {
  return name.endsWith('.ts') && !name.endsWith('.d.ts')
}
