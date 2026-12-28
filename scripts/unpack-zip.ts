/** Unpack ZIP archives for build scripts without letting an entry write outside the target folder. */

import { createWriteStream } from 'node:fs'
import { mkdir, symlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { text } from 'node:stream/consumers'
import { pipeline } from 'node:stream/promises'
import { openPromise } from 'yauzl'

const FILE_TYPE = 0o170000
const DIRECTORY = 0o040000
const SYMBOLIC_LINK = 0o120000
const PERMISSIONS = 0o777

/** Target folder and entry check of one extraction. */
export interface UnpackZipOptions {
  /** Folder that receives the entries; created when it is missing. */
  readonly dir: string
  /** Called with each entry name before the entry is written; throwing stops the extraction. */
  readonly onEntry?: (name: string) => void
}

/**
 * Extract every file, folder and symbolic link of an archive, keeping their permissions.
 *
 * Links are created after all files, so no entry of the archive is written through one. A link target must be
 * relative and free of `..`: a chain of such links cannot leave the target folder. Links that were in the target
 * folder before the call are followed, so the caller supplies a folder it filled itself.
 * @param archive - ZIP archive path.
 * @param options - Target folder and optional entry check.
 * @returns Resolves after the last entry is written; rejects unsafe entry names and link targets.
 */
export async function unpackZip(archive: string, { dir, onEntry }: UnpackZipOptions): Promise<void> {
  const links: { path: string; target: string }[] = []
  await mkdir(dir, { recursive: true })
  // yauzl rejects absolute names and names with `..` before it yields an entry.
  const zip = await openPromise(archive)
  try {
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName
      onEntry?.(name)
      const path = join(dir, name)
      const mode = entry.externalFileAttributes >>> 16
      const permissions = mode & PERMISSIONS
      if (name.endsWith('/') || (mode & FILE_TYPE) === DIRECTORY) {
        await mkdir(path, { recursive: true, mode: permissions || 0o755 })
        continue
      }
      await mkdir(dirname(path), { recursive: true })
      const content = await zip.openReadStreamPromise(entry)
      if ((mode & FILE_TYPE) === SYMBOLIC_LINK) {
        const target = await text(content)
        if (/^(?:[/\\]|[a-z]:)|(?:^|[/\\])\.\.(?:[/\\]|$)|\0/iu.test(target) || target === '') {
          throw new Error(`unpack zip: link leaves the target folder: ${name} -> ${target}`)
        }
        links.push({ path, target })
      } else await pipeline(content, createWriteStream(path, { mode: permissions || 0o644 }))
    }
  } finally {
    zip.close()
  }
  for (const { path, target } of links) await symlink(target, path)
}
